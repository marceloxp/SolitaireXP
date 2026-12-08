#!/usr/bin/env node
// Offline test: real Chrome + real service worker; "no network" = the local server is shut down.
//   1. first online visit, then offline -> game must boot and deal with all card images
//   2. a new release is published (new ?v= + CACHE_NAME), user ignores the update banner,
//      closes the app, goes offline -> must still boot
// Runs on a temp copy of the working tree. Usage: npm run test:offline
const fs = require('fs');
const path = require('path');
const {
  sleep, loadPlaywright, launchPersistent, makeTempDir, copySite, cleanupTempDirs, createStaticServer,
} = require('./lib.cjs');

const { chromium } = loadPlaywright();

async function bootCheck(context, url, label) {
  const page = await context.newPage();
  const problems = [];
  page.on('requestfailed', (r) => problems.push(`${r.url().replace(url, '/')} (${r.failure()?.errorText})`));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  try {
    await page.goto(url, { timeout: 8000 });
    await page.waitForSelector('body[data-screen="menu"]', { timeout: 8000 });
    await page.click('#btn-new-game', { timeout: 3000 });
    await page.waitForSelector('body[data-screen="game"] .card', { timeout: 5000 });
    const broken = await page.evaluate(() => {
      const urls = new Set();
      document.querySelectorAll('.card').forEach((el) => {
        const m = /url\("?([^")]+)"?\)/.exec(el.style.backgroundImage);
        if (m) urls.add(m[1]);
      });
      return Promise.all([...urls].map((src) => new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(null);
        img.onerror = () => resolve(src);
        img.src = src;
      }))).then((r) => r.filter(Boolean));
    });
    problems.push(...broken.map((b) => `card image failed: ${b}`));
  } catch (e) {
    problems.push(`boot: ${e.message.split('\n')[0]}`);
  }
  await page.close();
  const ok = problems.length === 0;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  problems.forEach((p) => console.log(`        - ${p}`));
  return ok;
}

(async () => {
  const site = copySite();
  const profile = makeTempDir('profile');
  const server = createStaticServer(site);
  let context = null;
  let allOk = false;

  try {
    context = await launchPersistent(chromium, profile);

    await server.start();
    const { url } = server;
    let page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 })
      .catch(() => { throw new Error('service worker never took control of the page'); });
    await page.waitForLoadState('load');
    await sleep(2500);
    await page.close();

    await server.stop();
    const first = await bootCheck(context, url, 'offline right after the first online visit');

    const idx = path.join(site, 'index.html');
    const sw = path.join(site, 'service-worker.js');
    fs.writeFileSync(idx, fs.readFileSync(idx, 'utf8').replace(/\?v=[\d.]+/g, '?v=9.9.9'));
    fs.writeFileSync(sw, fs.readFileSync(sw, 'utf8').replace(/CACHE_NAME = '([^']+)'/, "CACHE_NAME = '$1-next'"));
    await server.start();
    page = await context.newPage();
    await page.goto(url);
    await page.waitForSelector('body[data-screen="menu"]');
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    await page.waitForFunction(
      async () => !!(await navigator.serviceWorker.getRegistration()).waiting,
      null,
      { timeout: 15000, polling: 300 },
    );
    await page.close();
    await sleep(2500);
    await server.stop();
    const second = await bootCheck(context, url, 'offline after a release the user ignored (app closed, no reload)');

    allOk = first && second;
  } catch (e) {
    console.log(`FAIL  ${e.message.split('\n')[0]}`);
  } finally {
    await context?.close();
    await server.stop();
    cleanupTempDirs([site, profile]);
  }
  process.exit(allOk ? 0 : 1);
})();
