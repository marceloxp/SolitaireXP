#!/usr/bin/env node
// Browser checks in headless Chrome (no service worker), on a temp copy of the working tree:
//   undo keeps the clock, stock draws reset the idle penalty, clock pauses while hidden,
//   auto-complete reaches the win screen, "No more moves" notice, smoke play (clicks, drags, undo) with no JS errors.
// Usage: npm run test:browser            (add -- --perf for the CPU-throttled animation benchmark)
const {
  sleep, loadPlaywright, launchChromium, copySite, cleanupTempDirs, createStaticServer,
} = require('./lib.cjs');

const { chromium } = loadPlaywright();
const PERF = process.argv.includes('--perf');

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

// 52 face-up cards, one suit per column K..A (Ace on top) -> auto-complete moves all 52.
function nearWinState() {
  const tableau = [[], [], [], [], [], [], []];
  ['hearts', 'diamonds', 'clubs', 'spades'].forEach((suit, col) => {
    for (let rank = 13; rank >= 1; rank -= 1) {
      tableau[col].push({
        id: `${suit}-${rank}-t`, suit, rank, color: suit === 'hearts' || suit === 'diamonds' ? 'red' : 'black', faceUp: true,
      });
    }
  });
  return { stock: [], waste: [], foundations: [[], [], [], []], tableau, won: false, moves: 0 };
}

async function openApp(browser, url, { state, css } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(({ state, css }) => {
    if (state && !sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('solitairexp-game-state', JSON.stringify(state));
      localStorage.setItem('solitairexp-score-state', JSON.stringify({ score: 0, elapsedSeconds: 0, idleSeconds: 0 }));
    }
    if (css) {
      document.addEventListener('DOMContentLoaded', () => {
        const s = document.createElement('style');
        s.textContent = css;
        document.head.appendChild(s);
      });
    }
  }, { state, css });
  await page.goto(url);
  await page.waitForSelector('body[data-screen="menu"]');
  await page.waitForFunction(() => !document.querySelector('#splash'));
  return { ctx, page, errors };
}

const seconds = (mmss) => {
  const [m, s] = mmss.split(':').map(Number);
  return m * 60 + s;
};
const hudSeconds = async (page) => seconds(await page.textContent('[data-time]'));
const savedScore = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('solitairexp-score-state')));

async function setHidden(page, hidden) {
  await page.evaluate((h) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

async function testUndoKeepsClock(browser, url) {
  const { ctx, page } = await openApp(browser, url);
  await page.click('#btn-new-game');
  await sleep(3200);
  await page.click('.pile-stock');
  await sleep(3200);
  const before = await hudSeconds(page);
  await page.click('#btn-undo');
  await sleep(600);
  const after = await hudSeconds(page);
  check('undo does not rewind the clock', after >= before, `${before}s -> ${after}s`);
  await ctx.close();
}

async function testStockDrawIsActivity(browser, url) {
  const { ctx, page } = await openApp(browser, url);
  await page.click('#btn-new-game');
  let maxIdle = 0;
  for (let i = 0; i < 12; i += 1) {
    await page.click('.pile-stock');
    await sleep(1000);
    maxIdle = Math.max(maxIdle, (await savedScore(page)).idleSeconds);
  }
  check('drawing from the stock resets the idle penalty', maxIdle < 3, `max idle ${maxIdle}s while drawing every 1s`);
  await ctx.close();
}

async function testClockPausesWhenHidden(browser, url) {
  const { ctx, page } = await openApp(browser, url);
  await page.click('#btn-new-game');
  await sleep(1100);
  const t0 = await hudSeconds(page);
  await setHidden(page, true);
  await sleep(4200);
  const t1 = await hudSeconds(page);
  await setHidden(page, false);
  await sleep(2200);
  const t2 = await hudSeconds(page);
  check('clock pauses while hidden and resumes', t1 - t0 <= 1 && t2 > t1, `${t0}s -> hidden ${t1}s -> visible ${t2}s`);
  await ctx.close();
}

async function testAutoCompleteWins(browser, url) {
  const { ctx, page, errors } = await openApp(browser, url, { state: nearWinState() });
  await page.click('#btn-continue');
  await page.waitForSelector('#btn-auto-complete:not([hidden])');
  await page.click('#btn-auto-complete');
  const won = await page.waitForSelector('.win-overlay', { timeout: 20000 }).then(() => true, () => false);
  check('auto-complete reaches the win screen', won && !errors.length, errors.join(' | '));
  await ctx.close();
}

// One useful move left: A♠ to the foundation flips 5♥, and then nothing helps.
function oneMoveFromStuckState() {
  const c = (suit, rank, faceUp = true) => ({
    id: `${suit}-${rank}-s`, suit, rank, color: suit === 'hearts' || suit === 'diamonds' ? 'red' : 'black', faceUp,
  });
  const tableau = [[c('hearts', 5, false), c('spades', 1)], [c('clubs', 4, false), c('diamonds', 9)], [], [], [], [], []];
  return { stock: [c('clubs', 3), c('hearts', 3)], waste: [], foundations: [[], [], [], []], tableau, won: false, moves: 0 };
}

async function testNoMoreMoves(browser, url) {
  const { ctx, page, errors } = await openApp(browser, url, { state: oneMoveFromStuckState() });
  const notice = () => page.isVisible('.stuck-overlay');
  const tapAce = async () => {
    await page.click('[data-card-id="spades-1-s"]');
    await sleep(900);
  };
  await page.click('#btn-continue');
  await page.waitForSelector('.pile-tableau .card');
  const quietWhileMovesLeft = !(await notice());
  await tapAce();
  const shownWhenStuck = await notice();
  await page.click('.stuck-keep');
  await page.click('.pile-stock');
  await sleep(700);
  const keepPlayingSilences = !(await notice());
  await page.click('#btn-undo');
  await sleep(700);
  await page.click('#btn-undo');
  await sleep(900);
  await tapAce();
  const backAfterUndo = await notice();
  await page.click('.stuck-new');
  await sleep(600);
  const newGameDeals = !(await notice()) && (await page.$$('.pile-tableau .card')).length === 28;
  check('no more moves: quiet while moves remain, shown when stuck', quietWhileMovesLeft && shownWhenStuck);
  check('no more moves: Keep playing silences it until undo makes moves again', keepPlayingSilences && backAfterUndo);
  check('no more moves: New game deals a fresh game', newGameDeals && !errors.length, errors.join(' | '));
  await ctx.close();
}

async function testSmokePlay(browser, url) {
  const { ctx, page, errors } = await openApp(browser, url);
  await page.click('#btn-new-game');
  await page.waitForSelector('.pile-tableau .card');
  for (let i = 0; i < 30; i += 1) {
    await page.click('.pile-stock');
    await sleep(600);
    if (await page.$('.pile-waste .card')) {
      await page.click('.pile-waste .card', { timeout: 3000 });
      await sleep(450);
    }
  }
  const foundation = await (await page.$('.pile-foundation[data-index="0"]')).boundingBox();
  for (const card of (await page.$$('.pile-tableau .card.draggable')).slice(0, 7)) {
    const box = await card.boundingBox();
    if (!box) continue;
    await page.mouse.move(box.x + box.width / 2, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + 60, { steps: 5 });
    await page.mouse.move(foundation.x + foundation.width / 2, foundation.y + foundation.height / 2, { steps: 8 });
    await page.mouse.up();
    await sleep(500);
  }
  if (await page.isVisible('#btn-undo')) {
    await page.click('#btn-undo');
    await sleep(600);
  }
  const counts = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('solitairexp-game-state'));
    return {
      total: s.stock.length + s.waste.length + s.foundations.flat().length + s.tableau.flat().length,
      stray: document.querySelectorAll('#drag-layer .card').length,
      moves: s.moves,
    };
  });
  check(
    'smoke play: clicks, drags, undo',
    counts.total === 52 && counts.stray === 0 && !errors.length,
    `${counts.moves} moves, ${counts.total} cards, ${counts.stray} stray on drag layer${errors.length ? `, errors: ${errors.join(' | ')}` : ''}`,
  );
  await ctx.close();
}

async function benchmarkAutoComplete(browser, url, label, css) {
  const { ctx, page } = await openApp(browser, url, { state: nearWinState(), css });
  await page.click('#btn-continue');
  await page.waitForSelector('#btn-auto-complete:not([hidden])');
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const loop = (t) => {
      window.__frames.push(t - last);
      last = t;
      if (!window.__stop) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  await page.click('#btn-auto-complete');
  await page.waitForFunction(() => document.querySelector('#game-root').classList.contains('is-winning'), null, { timeout: 30000 });
  const frames = await page.evaluate(() => {
    window.__stop = true;
    return window.__frames.slice(2);
  });
  await ctx.close();
  frames.sort((a, b) => a - b);
  const q = (p) => frames[Math.min(frames.length - 1, Math.floor(p * frames.length))].toFixed(1);
  return { label, frames: frames.length, p50: q(0.5), p95: q(0.95), max: frames[frames.length - 1].toFixed(1), over33ms: frames.filter((f) => f > 33.4).length };
}

(async () => {
  const site = copySite();
  const server = createStaticServer(site);
  let browser = null;
  try {
    await server.start();
    browser = await launchChromium(chromium);
    const { url } = server;
    await testUndoKeepsClock(browser, url);
    await testStockDrawIsActivity(browser, url);
    await testClockPausesWhenHidden(browser, url);
    await testAutoCompleteWins(browser, url);
    await testNoMoreMoves(browser, url);
    await testSmokePlay(browser, url);
    if (PERF) {
      console.log('\nAuto-complete animation, CPU throttled 6x (frame times in ms):');
      const rows = [];
      for (const [label, css] of [
        ['current', ''],
        ['no-card-shadow', '.card, .card.face-down, .card.dragging { filter: none !important; }'],
      ]) {
        rows.push(await benchmarkAutoComplete(browser, url, label, css));
      }
      console.table(rows);
    }
  } catch (e) {
    check('test run', false, e.message.split('\n')[0]);
  } finally {
    await browser?.close();
    await server.stop();
    cleanupTempDirs([site]);
  }
  process.exit(results.every(Boolean) ? 0 : 1);
})();
