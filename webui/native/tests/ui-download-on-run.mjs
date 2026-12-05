import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(process.env.UI_BROWSER_TOOLS
  ? path.resolve(process.env.UI_BROWSER_TOOLS, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const tinyVoca = 'tiny_voca_orig';
const kaleNano = 'kale_tts_1_nano_f32';
const m5Q8 = 'm5_tts_50m_customvoice_q8_0';
const m5F16 = 'm5_tts_50m_customvoice_f16';
const packages = [
  { id: tinyVoca, family: 'tiny_voca' },
  { id: kaleNano, family: 'kale_tts' },
  { id: m5Q8, family: 'm5_tts' },
  { id: m5F16, family: 'm5_tts' }
].map(({ id, family }) => ({
  id, installed: id === m5F16, state: 'ok', size_bytes: 1024,
  load_target: { family, model_path: `/fixture/${id}.gguf`, load_options: {}, session_options: {} }
}));
const states = new Map();
const installs = [];
const loads = [];
const speeches = [];
const registered = new Map();

function job(id) {
  const state = states.get(id) || 'idle';
  return {
    id, state, message: state === 'failed' ? 'Fixture download failed' : '',
    total_bytes: 1024, downloaded_bytes: state === 'complete' ? 1024 : 512,
    progress_percent: state === 'complete' ? 100 : 50, started_at_ms: 1,
    finished_at_ms: state === 'complete' ? 2 : 0, exit_code: state === 'complete' ? 0 : -1
  };
}

function finish(id) {
  packages.find(pkg => pkg.id === id).installed = true;
  states.set(id, 'complete');
}

const browser = await chromium.launch({ channel: process.env.UI_BROWSER_CHANNEL || 'chrome', headless: true });
try {
  const page = await browser.newPage({ locale: 'en-US' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/health', route => route.fulfill({ json: {
    status: 'ok', backend: 'fixture', ui: true, ui_management: true
  } }));
  await page.route('**/v1/**', route => {
    const req = route.request();
    const url = new URL(req.url());
    const body = req.postDataJSON();
    let json = { data: [], voices: [] };
    switch (url.pathname) {
      case '/v1/models':
        json = { data: [...registered.values()] };
        break;
      case '/v1/models/load':
        loads.push(body.id);
        registered.set(body.id, { ...body, loaded: true, configured: false });
        break;
      case '/v1/models/unload':
        registered.delete(body.id);
        break;
      case '/v1/ui/models-root':
        json = { models_root: '/fixture', default_models_root: '/fixture', is_default: true };
        break;
      case '/v1/ui/path-status':
        json = { exists: packages.some(pkg => pkg.load_target.model_path === body.path && pkg.installed) };
        break;
      case '/v1/ui/models/package-sizes':
        json = { state: 'complete', message: '', data: packages };
        break;
      case '/v1/ui/models/install':
        installs.push(body.id);
        states.set(body.id, 'running');
        json = job(body.id);
        break;
      case '/v1/ui/models/install-status': {
        const id = url.searchParams.get('id');
        json = id ? job(id) : { data: [...states.keys()].map(job) };
        break;
      }
      case '/v1/audio/speech':
        speeches.push(body.model);
        return route.fulfill({ contentType: 'audio/wav', body: Buffer.alloc(44) });
    }
    return route.fulfill({ json });
  });
  await page.goto(process.env.UI_BASE_URL || 'http://127.0.0.1:8080');
  const select = page.locator('#model');
  const run = page.locator('button.run');
  const status = page.locator('.runbar .status');
  const textInput = page.locator('#text');
  const progress = page.getByRole('progressbar', { name: 'Model download progress' });

  await page.getByRole('button', { name: /^Text to speech/ }).click();
  await select.selectOption('tiny-voca');
  await page.getByRole('button', { name: 'Download and run' }).waitFor();
  assert.deepEqual(installs, []);

  await textInput.fill('');
  await run.click();
  await status.getByText('Enter text to generate.').waitFor();
  assert.deepEqual(installs, []);

  await textInput.fill('The train arrives at noon.');
  await run.click();
  await progress.waitFor();
  assert.deepEqual(installs, [tinyVoca]);
  assert.deepEqual(loads, []);
  states.set(tinyVoca, 'failed');
  await status.getByText('Fixture download failed').waitFor();
  assert.deepEqual(speeches, []);

  await run.click();
  await progress.waitFor();
  assert.deepEqual(installs, [tinyVoca, tinyVoca]);
  finish(tinyVoca);
  await status.getByText(/Complete in/).waitFor();
  assert.deepEqual(loads, ['tiny-voca']);
  assert.deepEqual(speeches, ['tiny-voca']);
  await run.click();
  await status.getByText(/Complete in/).waitFor();
  assert.deepEqual(installs, [tinyVoca, tinyVoca]);
  assert.deepEqual(loads, ['tiny-voca']);
  assert.deepEqual(speeches, ['tiny-voca', 'tiny-voca']);

  await select.selectOption('kale-tts-nano');
  states.set(kaleNano, 'running'); // Another tab already started this package.
  await run.click();
  await progress.waitFor();
  assert.deepEqual(installs, [tinyVoca, tinyVoca]);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await status.getByText(/download continues in Models/).waitFor();
  finish(kaleNano);
  await page.getByRole('button', { name: /Run Ctrl/ }).waitFor();
  assert.deepEqual(loads, ['tiny-voca']);
  assert.deepEqual(speeches, ['tiny-voca', 'tiny-voca']);
  await run.click();
  await status.getByText(/Complete in/).waitFor();
  assert.deepEqual(installs, [tinyVoca, tinyVoca]);
  assert.deepEqual(loads, ['tiny-voca', 'kale-tts-nano']);
  assert.deepEqual(speeches, ['tiny-voca', 'tiny-voca', 'kale-tts-nano']);

  await select.selectOption('m5-tts');
  const q8 = page.locator('.studio-package-buttons').getByRole('button', { name: 'GGUF Q8', exact: true });
  await q8.click();
  await page.waitForFunction(el => el.getAttribute('aria-pressed') === 'true', await q8.elementHandle());
  assert.deepEqual(installs, [tinyVoca, tinyVoca]);
  await page.getByRole('button', { name: 'Download and run' }).click();
  await progress.waitFor();
  assert.deepEqual(installs, [tinyVoca, tinyVoca, m5Q8]);
  finish(m5Q8);
  await status.getByText(/Complete in/).waitFor();
  assert.equal(registered.get('m5-tts').path, `/fixture/${m5Q8}.gguf`);

  assert.deepEqual(errors, []);
  console.log('PASS Studio downloads, retries, joins active installs, and reuses model files.');
} finally {
  await browser.close();
}
