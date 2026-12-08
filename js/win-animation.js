import { PILE } from './game-state.js';
import { createCardElement } from './render.js';
import { prefersReducedMotion } from './motion.js';

// Win celebration: the foundation cards fly out in a swirl and draw a heart,
// which then keeps beating behind the "You win!" overlay. Tap to skip.

const BACKDROP_CLASS = 'win-celebration-backdrop';
const CELEBRATING_CLASS = 'is-celebrating';
const WIN_TEXT_HEIGHT = 170; // "You win!" + subtitle + button
const WIN_TEXT_GAP = 20;
const STAGE_CLASS = 'win-stage';

let activeTimeline = null;
let beatTween = null;
let skipListener = null;

function measureCardSize(container) {
  const sample = container.querySelector('.card');
  if (sample) {
    const rect = sample.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
  }
  return { width: 72, height: 100 };
}

function mountWinBackdrop() {
  let backdrop = document.querySelector(`.${BACKDROP_CLASS}`);
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.className = BACKDROP_CLASS;
    document.body.appendChild(backdrop);
  }
  gsap.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: 0.45, ease: 'power1.out' });
  return backdrop;
}

function mountStage() {
  const stage = document.createElement('div');
  stage.className = STAGE_CLASS;
  document.body.appendChild(stage);
  return stage;
}

/** Foundation cards as flying elements, ordered Aces first, then 2s... round-robin by suit. */
function buildFlyingCards(gameState, container, stage, size) {
  const piles = [...container.querySelectorAll('.pile-foundation')];
  const flying = [];

  gameState.foundations.forEach((pile, foundationIndex) => {
    const pileRect = piles[foundationIndex]?.getBoundingClientRect();
    if (!pileRect) {
      return;
    }
    pile.forEach((card) => {
      const el = createCardElement(card, { pile: PILE.FOUNDATION, index: foundationIndex, draggable: false });
      el.classList.add('win-flying-card');
      stage.appendChild(el);
      gsap.set(el, {
        position: 'absolute',
        left: pileRect.left,
        top: pileRect.top,
        width: size.width,
        height: size.height,
        x: 0,
        y: 0,
        transformOrigin: '50% 50%',
      });
      flying.push({ el, rank: card.rank, foundationIndex, left: pileRect.left, top: pileRect.top });
    });
  });

  return flying.sort((a, b) => (a.rank - b.rank) || (a.foundationIndex - b.foundationIndex));
}

/**
 * Heart outline (classic parametric curve). t in [0, PI] is the right half, from the
 * top cusp to the bottom tip; the left half mirrors it. Sized to fit between the HUD
 * and the "You win!" text, with cards scaled to the heart (not to the board).
 */
function heartGeometry(cardSize) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const hudBottom = document.querySelector('#hud')?.getBoundingClientRect().bottom ?? 60;
  const areaTop = hudBottom + 12;
  const available = vh - 16 - areaTop;
  const curve = (t) => ({
    x: 16 * Math.sin(t) ** 3,
    y: 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t),
  });

  // arc-length table so cards are evenly spaced (uniform t bunches them at cusp and tip);
  // also gives the real vertical bounds (the lobes rise above the top cusp)
  const SAMPLES = 720;
  const table = [{ t: 0, len: 0 }];
  let prev = curve(0);
  let yMin = prev.y;
  let yMax = prev.y;
  for (let i = 1; i <= SAMPLES; i += 1) {
    const t = (i / SAMPLES) * Math.PI;
    const pt = curve(t);
    table.push({ t, len: table[i - 1].len + Math.hypot(pt.x - prev.x, pt.y - prev.y) });
    yMin = Math.min(yMin, pt.y);
    yMax = Math.max(yMax, pt.y);
    prev = pt;
  }
  const yCenter = (yMin + yMax) / 2;

  // card width = 3.6 units; rotated cards need ~6 units of margin around the outline.
  // Heart + "You win!" text form one block, centered vertically below the HUD.
  const heightUnits = yMax - yMin + 6;
  const heartMaxH = Math.max(180, available - WIN_TEXT_HEIGHT - WIN_TEXT_GAP);
  const unit = Math.min((vw * 0.92) / (32 + 6), heartMaxH / heightUnits);
  const cardScale = (unit * 3.6) / cardSize.width;
  const heartH = heightUnits * unit;
  const blockTop = areaTop + Math.max(0, (available - (heartH + WIN_TEXT_GAP + WIN_TEXT_HEIGHT)) / 2);
  const cx = vw / 2;
  const cy = blockTop + heartH / 2;
  const textTop = blockTop + heartH + WIN_TEXT_GAP;
  const total = table[SAMPLES].len;
  const tAtFraction = (f) => {
    const target = f * total;
    let lo = 0;
    let hi = SAMPLES;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (table[mid].len < target) lo = mid; else hi = mid;
    }
    const a = table[lo];
    const b = table[hi];
    return a.t + ((target - a.len) / (b.len - a.len || 1)) * (b.t - a.t);
  };

  const point = (fraction, side) => {
    const t = tAtFraction(fraction);
    const here = curve(t);
    const ahead = curve(Math.min(Math.PI, t + 0.01));
    const back = curve(Math.max(0, t - 0.01));
    const sx = cx + side * here.x * unit;
    const sy = cy - (here.y - yCenter) * unit;
    const tangent = (Math.atan2(-(ahead.y - back.y), side * (ahead.x - back.x)) * 180) / Math.PI;
    return { x: sx, y: sy, rotation: tangent };
  };

  return { vw, vh, cx, cy, unit, cardScale, textTop, point };
}

function heartTargets(count, geometry) {
  const pairs = Math.ceil(count / 2);
  const targets = [];
  for (let p = 0; p < pairs; p += 1) {
    // build from the bottom tip up to the top cusp
    const fraction = 1 - (p + 0.5) / pairs;
    targets.push({ pair: p, ...geometry.point(fraction, 1) });
    targets.push({ pair: p, ...geometry.point(fraction, -1) });
  }
  return targets.slice(0, count);
}

function normalizeRotation(deg) {
  // keep cards mostly upright: fold into [-90, 90]
  let r = ((deg + 180) % 360 + 360) % 360 - 180;
  if (r > 90) r -= 180;
  if (r < -90) r += 180;
  return r;
}

function finalProps(item, target, geometry, size) {
  return {
    x: target.x - item.left - size.width / 2,
    y: target.y - item.top - size.height / 2,
    rotation: normalizeRotation(target.rotation),
    scale: geometry.cardScale,
  };
}

function startHeartbeat(stage, geometry) {
  gsap.set(stage, { transformOrigin: `${geometry.cx}px ${geometry.cy}px` });
  beatTween = gsap.timeline({ repeat: -1, repeatDelay: 1.1 })
    .to(stage, { scale: 1.06, duration: 0.14, ease: 'power2.out' })
    .to(stage, { scale: 1, duration: 0.18, ease: 'power2.in' })
    .to(stage, { scale: 1.04, duration: 0.12, ease: 'power2.out' })
    .to(stage, { scale: 1, duration: 0.3, ease: 'power2.inOut' });
}

function bindSkip(timeline) {
  skipListener = () => {
    if (timeline.progress() < 1) {
      timeline.progress(1);
    }
  };
  window.addEventListener('pointerdown', skipListener, { once: true });
}

function unbindSkip() {
  if (skipListener) {
    window.removeEventListener('pointerdown', skipListener);
    skipListener = null;
  }
}

export function playWinAnimation(container, gameState) {
  clearWinAnimation({ keepRoot: true });
  const size = measureCardSize(container);
  const stage = mountStage();
  const flying = gameState?.foundations ? buildFlyingCards(gameState, container, stage, size) : [];

  mountWinBackdrop();
  container.classList.add('is-winning');
  document.body.classList.add(CELEBRATING_CLASS);

  if (!flying.length) {
    return Promise.resolve();
  }

  const geometry = heartGeometry(size);
  const targets = heartTargets(flying.length, geometry);
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--heart-x', `${geometry.cx}px`);
  rootStyle.setProperty('--heart-y', `${geometry.cy}px`);
  rootStyle.setProperty('--win-text-top', `${geometry.textTop}px`);

  if (prefersReducedMotion()) {
    flying.forEach((item, i) => gsap.set(item.el, finalProps(item, targets[i], geometry, size)));
    return Promise.resolve();
  }

  const tl = gsap.timeline({ onComplete: unbindSkip });
  activeTimeline = tl;
  const pairGap = 0.09;
  const flight = 1.7;
  // big mirrored spirals: each card swings out on a wide loop (partly off-screen)
  // and winds in to its spot; right side turns one way, left side the other
  const radius = Math.max(geometry.vw, geometry.vh) * 0.55;
  const sweep = Math.PI * 1.6;

  flying.forEach((item, i) => {
    const target = targets[i];
    const end = finalProps(item, target, geometry, size);
    const side = i % 2 === 0 ? 1 : -1;
    const startX = item.left + size.width / 2;
    const startY = item.top + size.height / 2;
    const theta0 = Math.PI / 2 + target.pair * 0.28;
    const spin = side * (540 + target.pair * 6);
    const proxy = { p: 0 };

    tl.to(proxy, {
      p: 1,
      duration: flight,
      ease: 'sine.inOut',
      onStart: () => gsap.set(item.el, { zIndex: 10 + i }),
      onUpdate: () => {
        const p = proxy.p;
        const theta = theta0 + sweep * p;
        const r = radius * (1 - p) ** 1.35;
        const spiralX = target.x + side * Math.cos(theta) * r;
        const spiralY = target.y + Math.sin(theta) * r * 0.8;
        // ease out of the foundation into the spiral during the first 20%
        const k = Math.min(1, p / 0.2);
        const blend = k * k * (3 - 2 * k);
        const x = startX + (spiralX - startX) * blend;
        const y = startY + (spiralY - startY) * blend;
        gsap.set(item.el, {
          x: x - item.left - size.width / 2,
          y: y - item.top - size.height / 2,
          rotation: end.rotation + spin * (1 - p),
          scale: 1 + (end.scale - 1) * p + 0.25 * Math.sin(Math.PI * p),
        });
      },
    }, target.pair * pairGap);
  });

  // lub-dub once every card has landed, then keep a gentle beat behind the overlay
  tl.add(() => startHeartbeat(stage, geometry), '+=0.15');
  tl.to({}, { duration: 0.35 });

  bindSkip(tl);
  return tl;
}

export function clearWinAnimation({ keepRoot = false } = {}) {
  unbindSkip();
  activeTimeline?.kill();
  activeTimeline = null;
  beatTween?.kill();
  beatTween = null;
  document.querySelectorAll(`.${STAGE_CLASS}`).forEach((el) => el.remove());
  document.querySelectorAll('.win-flying-card').forEach((el) => el.remove());
  document.querySelectorAll('.win-overlay').forEach((el) => el.remove());
  document.querySelector(`.${BACKDROP_CLASS}`)?.remove();
  document.body.classList.remove(CELEBRATING_CLASS);
  if (!keepRoot) {
    document.querySelector('#game-root')?.classList.remove('is-winning');
  }
}

export function showWinOverlay(root, onPlayAgain) {
  const overlay = document.createElement('div');
  overlay.className = 'win-overlay';
  overlay.innerHTML = `
    <div class="win-overlay-content">
      <h2>You win!</h2>
      <p>Game complete.</p>
      <button type="button" class="win-overlay-btn">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
        <span>Play again</span>
      </button>
    </div>
  `;
  overlay.querySelector('.win-overlay-btn').addEventListener('click', () => {
    onPlayAgain?.();
  });
  root.appendChild(overlay);
  gsap.fromTo(overlay, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power2.out' });
  return overlay;
}
