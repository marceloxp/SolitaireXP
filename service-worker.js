const CACHE_NAME = 'solitairexp-v66';

const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];
const RANK_LABELS = ['A', '02', '03', '04', '05', '06', '07', '08', '09', '10', 'J', 'Q', 'K'];
const CARD_ASSETS = SUITS.flatMap((suit) => RANK_LABELS.map((rank) => `./assets/cards/card_${suit}_${rank}.png`));

const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './css/cards.css',
  './js/vendor/gsap.min.js',
  './js/vendor/Draggable.min.js',
  './js/card.js',
  './js/theme-palette.js',
  './js/themes.js',
  './js/deck.js',
  './js/game-state.js',
  './js/score.js',
  './js/storage.js',
  './js/render.js',
  './js/drag-handler.js',
  './js/win-animation.js',
  './js/pwa-install.js',
  './js/pwa-update.js',
  './js/splash.js',
  './js/move-animation.js',
  './js/motion.js',
  './js/main.js',
  './assets/logo.png',
  './assets/icons/icon-192.png',
  './assets/icons/apple-touch-icon.png',
  './assets/cards/card_back.png',
  './assets/themes/alice/card_back.jpg',
  './assets/themes/alice/selector.jpg',
  ...CARD_ASSETS,
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
    )).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') {
    return;
  }

  // ignoreSearch: index.html asks for `js/main.js?v=x.y.z`, precache stores `./js/main.js`.
  // Safe because each release gets its own CACHE_NAME.
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      if (cached) {
        return cached;
      }
      return fetch(event.request).then((response) => {
        if (!response || response.status !== 200 || response.type !== 'basic') {
          return response;
        }
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return response;
      }).catch(() => {
        if (event.request.mode === 'navigate') {
          return caches.match('./index.html');
        }
        return Response.error();
      });
    }),
  );
});
