const { clickCanvasMenu } = require('./browser-menu.cts');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const worker = await import(pathToFileURL(path.join(__dirname, '../dist/server/index.js')).href);
  const browser = await chromium.launch({
    executablePath: process.env.CANVAS_CHROMIUM || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = [],
      sceneRequests = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem('wordsmith-speech-provider', 'browser');
      window.SpeechRecognition = class {
        constructor() {
          window.canvasTestSpeech = this;
        }
        start() {
          this.starts = (this.starts || 0) + 1;
          this.onstart?.();
        }
        stop() {
          this.stops = (this.stops || 0) + 1;
          this.onend?.();
        }
        emit(text) {
          const result = [{ transcript: text }];
          result.isFinal = true;
          this.onresult({ results: [result] });
        }
      };
    });
    const diagram = {
      title: 'A live system diagram',
      type: 'architecture',
      nodes: [
        { id: 'app', label: 'Web application', kind: 'process', detail: '' },
        { id: 'api', label: 'API', kind: 'process', detail: 'Application requests' },
        { id: 'db', label: 'Postgres', kind: 'database', detail: 'Persistent data' },
      ],
      edges: [
        { from: 'app', to: 'api', label: 'Calls' },
        { from: 'api', to: 'db', label: 'Writes' },
      ],
    };
    let rejectConnection = false;
    await page.route('**/*', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== 'https://canvas.test') {
        await route.fulfill({ status: 200, body: '' });
        return;
      }
      if (url.pathname === '/api/config') {
        await route.fulfill({ json: { configured: false, model: 'gpt-4.1-mini' } });
        return;
      }
      if (url.pathname === '/api/connection') {
        await route.fulfill(
          rejectConnection
            ? {
                status: 401,
                json: { error: 'The API key was rejected. Reconnect with a valid key.' },
              }
            : { json: { connected: true, model: 'gpt-4.1-mini' } },
        );
        return;
      }
      if (url.pathname === '/api/scene') {
        sceneRequests.push(JSON.parse(request.postData()).transcript);
        await route.fulfill({
          contentType: 'text/event-stream',
          body:
            'data: ' +
            JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(diagram) }) +
            '\n\ndata: ' +
            JSON.stringify({ type: 'response.completed' }) +
            '\n\n',
        });
        return;
      }
      const response = await worker.default.fetch(new Request(request.url()), {});
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    await page.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));
    await page.goto('https://canvas.test/');
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('#transcript-panel').isVisible(), true);
    await page.screenshot({ path: '/tmp/spoken-redesign-empty-desktop.png' });
    await clickCanvasMenu(page, '#settings');
    await page.locator('#key').fill('test-session-key');
    await page.locator('#connect').click();
    await page.locator('#config').waitFor({ state: 'hidden' });
    assert.match(await page.locator('#model-message').textContent(), /Connected to gpt-4.1-mini/);
    assert.match(await page.locator('#mode').textContent(), /AI connected/);
    await clickCanvasMenu(page, '#type-instead');
    await page
      .locator('#transcript')
      .fill('The web application calls an API that writes to Postgres.');
    await page.waitForFunction(() => document.querySelectorAll('#visual [data-node]').length === 3);
    assert.match(await page.locator('#count').textContent(), /3 components · 2 connections/);
    assert.equal(sceneRequests.length, 1);
    await page.locator('#mic').click();
    await page.evaluate(() => window.canvasTestSpeech.emit('The API stores data in Postgres.'));
    await page.waitForFunction(() =>
      document.getElementById('render-status').textContent.startsWith('LIVE ·'),
    );
    await page.waitForTimeout(450);
    assert.ok(sceneRequests.length >= 2, 'Speech schedules a second model update');
    const beforeMute = await page.locator('#transcript').inputValue(),
      callsBeforeMute = sceneRequests.length;
    await page.locator('#mute').click();
    assert.equal(await page.locator('#mute-label').textContent(), 'Unmute');
    assert.equal(await page.locator('#mute').getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('#status').textContent(), /Microphone muted/);
    await page.evaluate(() =>
      window.canvasTestSpeech.emit('Words that must never reach the transcript.'),
    );
    await page.waitForTimeout(450);
    assert.equal(await page.locator('#transcript').inputValue(), beforeMute);
    assert.equal(sceneRequests.length, callsBeforeMute);
    await page.screenshot({ path: '/tmp/davinci-mute-desktop.png' });
    await page.locator('#mute').click();
    assert.equal(await page.locator('#mute-label').textContent(), 'Mute');
    await page.evaluate(() => window.canvasTestSpeech.emit('A worker sends email.'));
    await page.waitForFunction(() =>
      document.getElementById('render-status').textContent.startsWith('LIVE ·'),
    );
    assert.equal(
      await page.locator('#transcript').inputValue(),
      beforeMute + ' A worker sends email.',
    );
    assert.equal(sceneRequests.length, callsBeforeMute + 1);
    await page.locator('#mic').click();
    await page.locator('#clear').click();
    assert.match(await page.locator('#count').textContent(), /0 components/);
    await clickCanvasMenu(page, '#toggle-examples');
    await page.locator('#examples button').first().click();
    assert.match(await page.locator('#count').textContent(), /6 components · 5 connections/);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: '/tmp/davinci-browser-regression.png' });
    const beforePan = await page.locator('#visual').getAttribute('viewBox');
    const canvasRect = await page.locator('#visual').boundingBox();
    await page.mouse.move(canvasRect.x + 100, canvasRect.y + 100);
    await page.mouse.down();
    await page.mouse.move(canvasRect.x + 165, canvasRect.y + 130);
    await page.mouse.up();
    assert.notEqual(await page.locator('#visual').getAttribute('viewBox'), beforePan);
    await clickCanvasMenu(page, '#fit');
    await page.locator('#view-menu > summary').click();
    await page.locator('#present').click();
    assert.equal(await page.locator('#exit-presentation').isVisible(), true);
    await page.locator('#exit-presentation').click();
    if (!(await page.locator('#transcript').isVisible()))
      await clickCanvasMenu(page, '#toggle-transcript');
    assert.equal(await page.locator('#transcript-panel').isVisible(), true);
    await page.locator('#close-transcript').click();
    await page.locator('body').click({ position: { x: 8, y: 300 } });
    await page.keyboard.press('t');
    assert.equal(await page.locator('#transcript-panel').isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#transcript-panel').isVisible(), false);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: '/tmp/spoken-redesign-canvas-mobile.png' });
    if (!(await page.locator('#transcript').isVisible()))
      await clickCanvasMenu(page, '#toggle-transcript');
    await page.locator('#clear').click();
    await page.locator('#close-transcript').click();
    await page.screenshot({ path: '/tmp/spoken-redesign-empty-mobile.png' });
    await page.locator('#mic').click();
    await page.locator('#mute').click();
    assert.equal(await page.locator('#mute').getAttribute('aria-pressed'), 'true');
    await page.screenshot({ path: '/tmp/davinci-mute-mobile.png' });
    await page.locator('#mute').click();
    await page.locator('#mic').click();
    await clickCanvasMenu(page, '#settings');
    await page.screenshot({ path: '/tmp/spoken-redesign-settings-mobile.png' });
    await page.locator('#close-connection').click();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(overflow, false, 'Mobile layout stays within viewport');
    await page.setViewportSize({ width: 1280, height: 900 });
    rejectConnection = true;
    await clickCanvasMenu(page, '#settings');
    await page.locator('#connect').click();
    await page.waitForFunction(() =>
      document.getElementById('connection-feedback').textContent.includes('API key was rejected'),
    );
    assert.equal(await page.locator('#config').isVisible(), true);
    assert.deepEqual(errors, []);
    console.log(
      'PASS real-browser connection confirmation, native timers, typed and spoken diagrams, mute/unmute without lost context, mobile controls, clear, samples, and rejected-key feedback. Provider responses were mocked.',
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
