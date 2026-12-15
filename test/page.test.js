// Page test: open the real page (vite dev server) in headless Chrome, press the
// panel buttons and read the I/O panel from the DOM. Nothing inside the page is
// touched from the test.
//
// Chrome: CHROME_PATH, otherwise the default install location.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';


const DEFAULT_CHROME = {
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
};

let server;
let browser;
let url;

before(async () => {
  server = await createServer({
    configFile: fileURLToPath(new URL('../vite.config.js', import.meta.url)),
    logLevel: 'error',
    // no file watching: a file change during the test must not restart or reload the page
    server: { port: 0, strictPort: false, watch: null },
  });
  await server.listen();
  url = server.resolvedUrls.local[0];
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || DEFAULT_CHROME[process.platform],
    headless: true,
    // WebGL without a GPU (CI runners): software rendering through SwiftShader.
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const io = (name, value) => `[data-io="${name}"][data-value="${value}"]`;

// Open the page and wait until the WebAssembly PLC is loaded and the loop runs.
async function openPage() {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  return { page, errors };
}

// Start is ignored until the motor restart delay (0.5 s of PLC time) after
// power-up has passed (io-contract 6). PLC time follows the page's frame loop,
// so press start until the line runs instead of waiting a fixed time.
async function startForward(page) {
  const deadline = Date.now() + 15000;
  for (;;) {
    await page.click('#btn-start');
    try {
      await page.waitForSelector(io('MC_FWD', 1), { timeout: 1000 });
      break;
    } catch (e) {
      if (Date.now() > deadline) throw e;
    }
  }
  await page.waitForSelector(io('STATE', 1), { timeout: 5000 });
}

const readIo = (page) =>
  page.$$eval('[data-io]', (els) => Object.fromEntries(els.map((e) => [e.dataset.io, e.dataset.value])));

test('page: factory runs, B box is pushed (CNT_B), A box passes (CNT_A)', async () => {
  const { page, errors } = await openPage();
  await page.click('#btn-box-b');
  await startForward(page);
  await page.waitForSelector(io('CNT_B', 1), { timeout: 15000 });

  await page.click('#btn-box-a');
  await page.waitForSelector(io('CNT_A', 1), { timeout: 15000 });

  const values = await readIo(page);
  assert.equal(values.CNT_A, '1');
  assert.equal(values.CNT_B, '1');
  assert.equal(values.ALARM_CODE, '0');
  assert.equal(values.STATE, '1');
  assert.deepEqual(errors, []);
  await page.close();
});

test('page: overload fault button -> alarm code 2, line stops; clear + reset -> STOP', async () => {
  const { page, errors } = await openPage();
  await startForward(page);

  await page.click('#fault-overload');
  await page.waitForSelector(io('ALARM_CODE', 2), { timeout: 5000 });
  await page.waitForSelector(io('STATE', 9), { timeout: 5000 });
  let values = await readIo(page);
  assert.equal(values.OL_OK, '0');
  assert.equal(values.MC_FWD, '0');
  assert.equal(values.LAMP_ALARM, '1');
  assert.equal(await page.getAttribute('[data-lamp="LAMP_ALARM"]', 'data-value'), '1');

  // Clear the fault, then reset the alarm (io-contract 5: reset needs the cause gone).
  await page.click('#fault-overload');
  await page.waitForSelector(io('OL_OK', 1), { timeout: 5000 });
  await page.click('#btn-reset');
  await page.waitForSelector(io('STATE', 0), { timeout: 5000 });
  values = await readIo(page);
  assert.equal(values.ALARM_CODE, '0');
  assert.equal(values.LAMP_ALARM, '0');
  assert.deepEqual(errors, []);
  await page.close();
});
