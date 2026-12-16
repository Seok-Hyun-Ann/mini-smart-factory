// Modbus screen render regression test: open the real page (vite dev server) in
// headless Chrome at ?mode=modbus, connected to a live OT backend (plc + station
// + attacker), and read the rendered DOM. This guards against render-time crashes
// that a bridge round-trip alone cannot catch.
//
// Deterministic and light on purpose: NO floods / denial attacks here (those live
// in ot-run-dos). The only attack exercised is one A2 click, asserting that a
// single detection alert reaches the screen.
//
// Chrome: CHROME_PATH, otherwise the default install location.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

const DEFAULT_CHROME = {
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srv = (f) => path.join(root, 'ot', 'server', f);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Disjoint band from ot-run-dos (15400..17410) so parallel test files never
// bind the same port.
const base = 17600 + Math.floor(Math.random() * 200) * 10;
const P = { station: base, hmi: base + 1, ws: base + 2, src: base + 3 };

const kids = [];
const startKid = (f, a) => {
  const c = fork(f, a, { cwd: root, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  c.on('error', () => {});
  kids.push(c);
  return c;
};
const sendIpc = (c, m) => { try { if (c.connected) c.send(m); } catch { /* ignore */ } };

let server;
let browser;
let url;

before(async () => {
  const plc = startKid(srv('plc-runtime.mjs'), ['--station', String(P.station), '--hmi', String(P.hmi), '--src-port', String(P.src)]);
  const station = startKid(srv('station-runtime.mjs'), ['--port', String(P.station), '--hmi', String(P.hmi), '--ws', String(P.ws), '--plc-src', String(P.src)]);
  startKid(path.join(root, 'ot', 'attack', 'runtime.mjs'), ['--ws', String(P.ws), '--station', String(P.station), '--hmi', String(P.hmi)]);
  // Relay the PLC master's traffic summaries to the station detector (run-mode
  // wiring: the two are separate processes).
  plc.on('message', (m) => { if (m?.type === 'traffic' && station.connected) sendIpc(station, m); });
  await sleep(1800);

  server = await createServer({
    configFile: path.join(root, 'vite.config.js'),
    logLevel: 'error',
    server: { port: 0, strictPort: false, watch: null },
  });
  await server.listen();
  url = server.resolvedUrls.local[0];
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || DEFAULT_CHROME[process.platform],
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
});

after(async () => {
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.close(); } catch { /* ignore */ }
  for (const c of kids) sendIpc(c, 'shutdown');
  await Promise.all(kids.map((c) => new Promise((res) => {
    if (c.exitCode != null) return res();
    c.once('exit', res);
    setTimeout(res, 1500);
  })));
  for (const c of kids) if (c.exitCode == null) c.kill();
});

const io = (name, value) => `[data-io="${name}"][data-value="${value}"]`;

test('modbus view: renders, 5 attack buttons live, line runs, A2 is detected', async () => {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`${url}?mode=modbus&ws=ws://127.0.0.1:${P.ws}`);
  // (2) page initialised
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });

  // (3) all 5 attack buttons wired (data-impl=1) and enabled. The button list
  // arrives over the bridge (getAttackList), so wait for it to populate.
  await page.waitForFunction(() => {
    const els = [...document.querySelectorAll('#ot-attacks button')];
    const five = ['A1', 'A2', 'A3', 'A4', 'A5'];
    return els.length === 5 && five.every((id) => {
      const b = els.find((e) => e.dataset.attack === id);
      return b && b.dataset.impl === '1' && !b.disabled;
    });
  }, null, { timeout: 15000 });

  // (4) normal one line: start the line, push a B box, CNT_B rises to 1.
  // Start is ignored until the PLC restart delay passes, so press until it takes.
  const deadline = Date.now() + 15000;
  for (;;) {
    await page.click('#btn-start');
    try { await page.waitForSelector(io('MC_FWD', 1), { timeout: 1000 }); break; }
    catch (e) { if (Date.now() > deadline) throw e; }
  }
  await page.click('#btn-box-b');
  await page.waitForSelector(io('CNT_B', 1), { timeout: 15000 });

  // A2 (unauthorized command): one click must surface one detection alert on the
  // screen. NET-UNAUTH-WRITE fires on the forced write, independent of the plant.
  await page.click('button[data-attack="A2"]');
  await page.waitForFunction(
    () => [...document.querySelectorAll('#ot-alerts li')].some(
      (li) => !li.classList.contains('empty') && li.textContent.includes('NET-UNAUTH-WRITE')),
    null,
    { timeout: 10000 },
  );
  await page.click('button[data-attack="A2"]'); // toggle: stop

  // (1) no page errors through all of the above.
  assert.deepEqual(errors, []);
  await page.close();
});

test('direct mode (no params): Stage-0 page still initialises without errors', async () => {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  // (5) direct mode unbroken.
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  assert.deepEqual(errors, []);
  await page.close();
});
