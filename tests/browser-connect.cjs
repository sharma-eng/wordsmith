const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const worker = await import(pathToFileURL(path.join(__dirname, '../dist/server/index.js')).href);
  const browser = await chromium.launch({ executablePath: process.env.CANVAS_CHROMIUM || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [], sceneRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.SpeechRecognition = class {
        constructor() { window.canvasTestSpeech = this; }
        start() { this.onstart?.(); }
        stop() { this.onend?.(); }
        emit(text) { const result = [{ transcript: text }]; result.isFinal = true; this.onresult({ results: [result] }); }
      };
    });
    const diagram = { title: 'A live system diagram', type: 'architecture', nodes: [{ id: 'app', label: 'Web application', kind: 'process', detail: '' }, { id: 'api', label: 'API', kind: 'process', detail: 'Application requests' }, { id: 'db', label: 'Postgres', kind: 'database', detail: 'Persistent data' }], edges: [{ from: 'app', to: 'api', label: 'Calls' }, { from: 'api', to: 'db', label: 'Writes' }] };
    let rejectConnection = false;
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== 'https://canvas.test') { await route.fulfill({ status: 200, body: '' }); return; }
      if (url.pathname === '/api/config') { await route.fulfill({ json: { configured: false, model: 'gpt-4.1-mini' } }); return; }
      if (url.pathname === '/api/connection') {
        await route.fulfill(rejectConnection ? { status: 401, json: { error: 'The API key was rejected. Reconnect with a valid key.' } } : { json: { connected: true, model: 'gpt-4.1-mini' } }); return;
      }
      if (url.pathname === '/api/scene') {
        sceneRequests.push(JSON.parse(request.postData()).transcript);
        await route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(diagram) }) + '\n\ndata: ' + JSON.stringify({ type: 'response.completed' }) + '\n\n' }); return;
      }
      const response = await worker.default.fetch(new Request(request.url()), {});
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    });
    await page.goto('https://canvas.test/');
    await page.locator('#settings').click();
    await page.locator('#key').fill('test-session-key');
    await page.locator('#connect').click();
    await page.locator('#config').waitFor({ state: 'hidden' });
    assert.match(await page.locator('#model-message').textContent(), /Connected to gpt-4.1-mini/);
    assert.match(await page.locator('#mode').textContent(), /AI connected/);
    await page.locator('#transcript').fill('The web application calls an API that writes to Postgres.');
    await page.waitForFunction(() => document.querySelectorAll('#visual [data-node]').length === 3);
    assert.match(await page.locator('#count').textContent(), /3 components · 2 connections/);
    assert.equal(sceneRequests.length, 1);
    await page.locator('#mic').click();
    await page.evaluate(() => window.canvasTestSpeech.emit('The API stores data in Postgres.'));
    await page.waitForFunction(() => document.getElementById('render-status').textContent.startsWith('LIVE ·'));
    await page.waitForTimeout(450);
    assert.ok(sceneRequests.length >= 2, 'Speech schedules a second model update');
    await page.locator('#mic').click();
    await page.locator('#clear').click();
    assert.match(await page.locator('#count').textContent(), /0 components/);
    await page.locator('#examples button').first().click();
    assert.match(await page.locator('#count').textContent(), /6 components · 5 connections/);
    await page.screenshot({ path: '/tmp/spoken-canvas-browser-regression.png' });
    rejectConnection = true;
    await page.locator('#settings').click(); await page.locator('#connect').click();
    await page.waitForFunction(() => document.getElementById('connection-feedback').textContent.includes('API key was rejected'));
    assert.equal(await page.locator('#config').isVisible(), true);
    assert.deepEqual(errors, []);
    console.log('PASS real-browser connection confirmation, native timers, typed and spoken diagram updates, clear, samples, and rejected-key feedback. Provider responses were mocked.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
