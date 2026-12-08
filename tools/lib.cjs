// Shared helpers for the browser test scripts in tools/ (dev only, not shipped to players).
const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const TMP_PREFIX = path.join(os.tmpdir(), 'solitairexp-test-');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadPlaywright() {
  const candidates = ['playwright-core', 'playwright'];
  try {
    const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
    candidates.push(
      path.join(globalRoot, '@playwright/cli/node_modules/playwright-core'),
      path.join(globalRoot, 'playwright-core'),
      path.join(globalRoot, 'playwright'),
    );
  } catch {
    // npm not on PATH: only local candidates
  }
  for (const id of candidates) {
    try {
      return require(id);
    } catch {
      // try next
    }
  }
  console.error('Playwright not found. Install it globally: npm i -g playwright-core (or @playwright/cli).');
  process.exit(2);
}

async function launchChromium(chromium, options = {}) {
  try {
    return await chromium.launch({ channel: 'chrome', headless: true, ...options });
  } catch {
    return chromium.launch({ headless: true, ...options });
  }
}

async function launchPersistent(chromium, userDir) {
  try {
    return await chromium.launchPersistentContext(userDir, { channel: 'chrome', headless: true });
  } catch {
    return chromium.launchPersistentContext(userDir, { headless: true });
  }
}

/** Fresh temp dir owned by this run (prefix makes it safe to clean up). */
function makeTempDir(label) {
  return fs.mkdtempSync(`${TMP_PREFIX}${label}-`);
}

/**
 * Copy the site to a temp dir; tests never touch the repo.
 * Default: working tree (tracked + new untracked files). SITE_REF=<commit|tag> tests an old version.
 */
function copySite() {
  const dir = makeTempDir('site');
  const ref = process.env.SITE_REF;
  if (ref) {
    const archive = execFileSync('git', ['archive', '--format=tar', ref], { cwd: REPO, maxBuffer: 256 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', dir], { input: archive });
    console.log(`(testing ${ref})`);
    return dir;
  }
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: REPO, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .filter((f) => fs.existsSync(path.join(REPO, f)));
  for (const file of files) {
    const dest = path.join(dir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(REPO, file), dest);
  }
  return dir;
}

/** Remove only temp dirs created by makeTempDir in this run. */
function cleanupTempDirs(dirs) {
  for (const dir of dirs) {
    if (dir && dir.startsWith(TMP_PREFIX)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

/** Tiny static server bound to localhost (SW needs localhost or https). stop() kills keep-alive sockets too. */
function createStaticServer(rootDir) {
  let server = null;
  let port = 0;

  const handler = (req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let filePath = path.normalize(path.join(rootDir, urlPath));
    if (!filePath.startsWith(rootDir)) {
      res.writeHead(403).end();
      return;
    }
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    });
  };

  return {
    get url() {
      return `http://localhost:${port}/`;
    },
    async start() {
      server = http.createServer(handler);
      await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
      port = server.address().port;
    },
    async stop() {
      if (!server) return;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      server = null;
      await sleep(300);
    },
  };
}

module.exports = {
  REPO,
  sleep,
  loadPlaywright,
  launchChromium,
  launchPersistent,
  makeTempDir,
  copySite,
  cleanupTempDirs,
  createStaticServer,
};
