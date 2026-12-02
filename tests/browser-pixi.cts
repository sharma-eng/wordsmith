const { clickCanvasMenu } = require('./browser-menu.cts');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const root = path.join(__dirname, '..');
  const worker = await import(pathToFileURL(path.join(root, 'dist/server/index.js')).href);
  const { pressureStory } = await import(
    pathToFileURL(path.join(root, 'client/behavior-demo.ts')).href
  );
  const { upgradeScene } = await import(
    pathToFileURL(path.join(root, 'client/rich-scene.ts')).href
  );
  const browser = await chromium.launch({
    executablePath: process.env.CANVAS_CHROMIUM || '/usr/bin/chromium',
    headless: true,
    args: [
      '--no-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
    ],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
      acceptDownloads: true,
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const errors = [],
      calls = [];
    let reply = pressureStory.stages[0].scene;
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem('wordsmith-speech-provider', 'browser');
      window.SpeechRecognition = class {
        constructor() {
          window.testSpeech = this;
        }
        start() {
          this.onstart?.();
        }
        stop() {
          this.onend?.();
        }
        emit(text) {
          const result = [{ transcript: text }];
          result.isFinal = true;
          this.onresult({ results: [result] });
        }
      };
    });
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== 'https://canvas.test') return route.fulfill({ status: 200, body: '' });
      const request = new Request(req.url(), {
        method: req.method(),
        headers: await req.allHeaders(),
        ...(req.method() === 'POST' ? { body: req.postData() } : {}),
      });
      const response = url.pathname.startsWith('/api/')
        ? await worker.handleRequest(request, { OPENAI_API_KEY: 'fixture' }, async (_, options) => {
            const payload = JSON.parse(options.body);
            assert.ok(
              payload.text.format.schema.properties.scene.anyOf[0].required.includes('behaviors'),
            );
            calls.push(JSON.parse(payload.input[0].content));
            const json = JSON.stringify({
                action: 'update',
                focus_ids: reply.nodes.some((n) => n.id === 'workers') ? ['workers'] : ['api'],
                scene: reply,
              }),
              frames = [];
            for (let i = 0; i < json.length; i += 150)
              frames.push(
                'data: ' +
                  JSON.stringify({
                    type: 'response.output_text.delta',
                    delta: json.slice(i, i + 150),
                  }) +
                  '\n\n',
              );
            return new Response(
              frames.join('') + 'data: ' + JSON.stringify({ type: 'response.completed' }) + '\n\n',
              { headers: { 'Content-Type': 'text/event-stream' } },
            );
          })
        : await worker.default.fetch(request, {});
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    await page.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));
    await page.goto('https://canvas.test/');
    await page.waitForFunction(() => document.body.dataset.model === 'connected');
    try {
      await page.waitForFunction(() => document.body.dataset.renderer === 'pixi', {
        timeout: 10000,
      });
    } catch {
      throw Error(
        'Pixi initialization failed: ' +
          (await page.locator('#canvas').getAttribute('data-graphics-error')),
      );
    }
    assert.equal(await page.locator('#paint').getAttribute('data-engine'), 'pixi');
    await page.locator('#view-menu > summary').click();
    await page.locator('#catalog-mode').click();
    await page.locator('#mic').click();
    async function speak(text, scene) {
      reply = scene;
      await page.evaluate((value) => window.testSpeech.emit(value), text);
      await page.waitForFunction(() =>
        document.getElementById('render-status').textContent.startsWith('LIVE ·'),
      );
      await page.waitForTimeout(650);
      assert.equal(
        await page.locator('body').getAttribute('data-renderer'),
        'pixi',
        (await page.locator('#canvas').getAttribute('data-graphics-error')) || 'Pixi stays active',
      );
    }
    await speak(pressureStory.stages[0].text, pressureStory.stages[0].scene);
    await clickCanvasMenu(page, '#fit');
    await page.waitForFunction(
      () => Number(document.getElementById('paint').dataset.waiting) > 3,
      null,
      { timeout: 15000 },
    );
    const before = Number(await page.locator('#paint').getAttribute('data-waiting'));
    assert.ok(before > 3);
    await page.evaluate(() => {
      window.keptSurface = document.getElementById('paint');
      window.keptAPI = document.querySelector('[data-node="api"]');
    });
    const first = await page.locator('#paint').screenshot();
    await page.waitForTimeout(350);
    const moving = await page.locator('#paint').screenshot();
    assert.ok(!first.equals(moving), 'The visible Pixi canvas actually animates');
    await page.screenshot({ path: '/tmp/spoken-pixi-pressure.png' });
    await speak(pressureStory.stages[1].text, pressureStory.stages[1].scene);
    assert.equal(
      await page.evaluate(() => window.keptSurface === document.getElementById('paint')),
      true,
    );
    assert.equal(
      await page.evaluate(() => window.keptAPI === document.querySelector('[data-node="api"]')),
      true,
    );
    assert.equal(await page.locator('#paint').getAttribute('data-flows'), '1');
    const buffered = Number(await page.locator('#paint').getAttribute('data-waiting'));
    assert.ok(buffered >= before - 1, 'Queue insertion preserves waiting work');
    await page.screenshot({ path: '/tmp/spoken-pixi-queue.png' });
    await speak(pressureStory.stages[2].text, pressureStory.stages[2].scene);
    await page.waitForFunction(() => document.getElementById('paint').dataset.workers === '3');
    await page.waitForFunction(
      (limit) => Number(document.getElementById('paint').dataset.waiting) < limit,
      Math.max(2, buffered - 2),
      { timeout: 15000 },
    );
    await page.screenshot({ path: '/tmp/spoken-pixi-workers.png' });
    const corrected = {
      ...reply,
      behaviors: reply.behaviors.map((b) => (b.kind === 'parallel' ? { ...b, quantity: 2 } : b)),
    };
    await speak(pressureStory.stages[2].text + ' Actually two workers.', corrected);
    assert.equal(await page.locator('#paint').getAttribute('data-workers'), '2');
    const mutedText = await page.locator('#transcript').inputValue(),
      callCount = calls.length;
    await page.locator('#mute').click();
    await page.evaluate(() => window.testSpeech.emit('Words spoken while muted'));
    await page.waitForTimeout(450);
    assert.equal(await page.locator('#transcript').inputValue(), mutedText);
    assert.equal(calls.length, callCount);
    await page.locator('#mute').click();
    const wrap = {
      ...upgradeScene({
        title: 'Wrap the handler with validation',
        type: 'flow',
        nodes: [
          { id: 'validation', label: 'Validation', kind: 'code', detail: '', emphasis: 'hero' },
          { id: 'handler', label: 'Handler', kind: 'code', detail: '' },
        ],
        edges: [{ from: 'validation', to: 'handler', label: 'Wraps' }],
      }),
      behaviors: [
        {
          id: 'validation-scope',
          kind: 'wrap',
          sources: ['validation'],
          targets: ['handler'],
          via: '',
          state: 'running',
          quantity: null,
          label: 'Validation',
        },
      ],
    };
    await speak('Now explain a decorator that wraps a handler with validation.', wrap);
    assert.equal(await page.locator('#paint').getAttribute('data-wraps'), '1');
    assert.equal(await page.locator('#paint').getAttribute('data-flows'), '0');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(120);
    const quiet = await page.locator('#paint').screenshot();
    await page.waitForTimeout(300);
    assert.ok(
      quiet.equals(await page.locator('#paint').screenshot()),
      'Reduced motion freezes the visible GPU scene',
    );
    const download = page.waitForEvent('download');
    await page.locator('#view-menu > summary').click();
    await page.locator('#export').click();
    await (await download).saveAs('/tmp/spoken-pixi-export.svg');
    const exported = fs.readFileSync('/tmp/spoken-pixi-export.svg', 'utf8');
    assert.match(exported, /data-illustrative-motion/);
    assert.equal(
      await page.evaluate(
        (xml) =>
          !!new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('parsererror'),
        exported,
      ),
      false,
    );
    await page.locator('#view-menu > summary').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({ path: '/tmp/spoken-pixi-mobile.png' });
    if (!(await page.locator('#transcript').isVisible()))
      await clickCanvasMenu(page, '#toggle-transcript');
    await page.locator('#clear').click();
    await page.waitForFunction(() => document.getElementById('paint').dataset.empty === 'true');
    assert.equal(await page.locator('#paint').getAttribute('data-particles'), '0');
    assert.equal(await page.locator('#paint').getAttribute('data-wraps'), '0');
    assert.deepEqual(errors, []);
    console.log(
      'PASS visible PixiJS GPU rendering under the existing CSP, animated particles, persistent queue insertion, parallel drain, worker correction, wrapping, mute, reduced motion, mobile and vector export. Provider responses were mocked.',
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
