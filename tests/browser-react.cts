const { clickCanvasMenu } = require('./browser-menu.cts');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const { build } = require('esbuild');
const sharp = require('sharp');

(async () => {
  const project = path.join(__dirname, '..');
  const worker = await import(pathToFileURL(path.join(project, 'dist/server/index.js')).href);
  const scene = JSON.parse(fs.readFileSync(path.join(__dirname, 'theme-scene.json')));
  const artifacts = '/workspace/artifacts/spoken-react';
  fs.mkdirSync(artifacts, { recursive: true });
  // Mount controls exist only in this fixture, never in the published bundle.
  const fixture = await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client'; import {App} from './client/ui/App.tsx';
      window.mountCanvas=()=>{window.canvasRoot=createRoot(document.getElementById('app'));window.canvasRoot.render(<App/>)};
      window.mountCanvas();`,
      loader: 'tsx',
      resolveDir: project,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    jsx: 'automatic',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
    ],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'reduce',
    colorScheme: 'light',
  });
  const page = await context.newPage();
  const errors = [];
  let configurationRequests = 0,
    sceneRequests = 0,
    delayedConfiguration;
  page.on('pageerror', (error) => errors.push(error.stack || error.message));
  try {
    await page.route('**/*', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== 'https://canvas.test') return route.abort();
      if (url.pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript', body: fixture.outputFiles[0].text });
      if (url.pathname === '/api/config') {
        configurationRequests++;
        if (configurationRequests === 2) {
          delayedConfiguration = route;
          return;
        }
        return route.fulfill({
          json: {
            configured: configurationRequests === 1,
            canManageModel: configurationRequests !== 1,
            model: 'gpt-4.1-mini',
          },
        });
      }
      const nativeRequest = new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(request.method() === 'POST' ? { body: request.postData() } : {}),
      });
      const response = url.pathname.startsWith('/api/')
        ? await worker.handleRequest(
            nativeRequest,
            { OPENAI_API_KEY: 'react-browser-fixture', CANVAS_OWNER_EMAIL: 'owner@example.test' },
            async (_, options) => {
              const payload = JSON.parse(options.body),
                format = payload.text.format.name;
              const content = payload.input[0].content;
              const body = JSON.parse(
                (typeof content === 'string' ? content : content[0].text).split('\n')[0],
              );
              let result;
              if (format === 'scoped_visual_refinement')
                result = {
                  action: 'done',
                  scope_id: body.scope_id,
                  base_version: body.base_version,
                  primitives: [],
                  remove_ids: [],
                };
              else if (format === 'scoped_pixel_review')
                result = {
                  verdict: 'accept',
                  needs_more: false,
                  summary: 'React regression fixture.',
                  findings: {
                    alignment: [],
                    recognizability: [],
                    quantities: [],
                    relationships: [],
                    legibility: [],
                  },
                };
              else {
                sceneRequests++;
                result = {
                  action: 'update',
                  title: scene.title,
                  drawings: scene.drawings.slice(0, 2),
                  remove_ids: [],
                  focus_ids: scene.drawings.slice(0, 2).map((drawing) => drawing.id),
                };
              }
              return new Response(
                'data: ' +
                  JSON.stringify({
                    type: 'response.output_text.delta',
                    delta: JSON.stringify(result),
                  }) +
                  '\n\ndata: ' +
                  JSON.stringify({ type: 'response.completed' }) +
                  '\n\n',
                { headers: { 'Content-Type': 'text/event-stream' } },
              );
            },
          )
        : await worker.default.fetch(nativeRequest, {});
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    await page.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));
    await page.goto('https://canvas.test/');
    await page.waitForFunction(
      () =>
        document.body.dataset.framework === 'react' &&
        document.body.dataset.model === 'connected' &&
        !!document.getElementById('paint'),
    );
    await page
      .locator('#transcript')
      .fill('Sketch a sailboat for the launch team and a mountain river for the customer journey.');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-freeform-scope]').length === 2 &&
        document.getElementById('painter-main-state').textContent === 'Up to date',
    );
    await page.evaluate(() => {
      window.originalPaint = document.getElementById('paint');
      window.originalDrawing = document.querySelector('[data-freeform-scope]');
    });
    const transcript = await page.locator('#transcript').inputValue();
    await page.locator('#transcript').evaluate((element) => {
      element.focus();
      element.setSelectionRange(6, 6);
    });
    await page.waitForTimeout(1100);
    assert.equal(
      await page.locator('#transcript').evaluate((element) => element.selectionStart),
      6,
      'Painter status updates preserve the text cursor',
    );
    for (let count = 0; count < 4; count++) await clickCanvasMenu(page, '#toggle-transcript');
    assert.equal(await page.locator('#transcript').inputValue(), transcript);
    await clickCanvasMenu(page, '#settings');
    assert.equal(await page.locator('#key').isVisible(), false);
    assert.equal(await page.locator('#owner-signin').isVisible(), true);
    assert.equal(
      await page
        .locator('#close-connection')
        .evaluate((element) => element === document.activeElement),
      true,
    );
    await page.keyboard.press('Escape');
    assert.equal(
      await page
        .locator('#view-menu > summary')
        .evaluate((element) => element === document.activeElement),
      true,
    );
    await clickCanvasMenu(page, '#toggle-theme');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.equal(
      await page.evaluate(() => window.originalPaint === document.getElementById('paint')),
      true,
      'UI updates retain the native Pixi canvas',
    );
    assert.equal(
      await page.evaluate(
        () => window.originalDrawing === document.querySelector('[data-freeform-scope]'),
      ),
      true,
      'UI updates retain existing drawing nodes',
    );
    await page.screenshot({ path: path.join(artifacts, 'react-dark.png') });

    await page.evaluate(() => window.canvasRoot.unmount());
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#paint').count(), 0);
    await page.evaluate(() => window.mountCanvas());
    await page.waitForFunction(() => !!document.getElementById('transcript'));
    await page.waitForTimeout(100);
    assert.ok(delayedConfiguration);
    await page.locator('#transcript').fill('This unfinished thought belongs to the old canvas.');
    const previousRequests = sceneRequests;
    await page.evaluate(() => window.canvasRoot.unmount());
    await page.waitForTimeout(100);
    await page.evaluate(() => window.mountCanvas());
    await page.waitForFunction(
      () => document.body.dataset.model === 'missing' && !!document.getElementById('paint'),
    );
    await delayedConfiguration
      .fulfill({ json: { configured: true, canManageModel: false, model: 'gpt-4.1-mini' } })
      .catch(() => {});
    await page.waitForTimeout(500);
    assert.equal(
      sceneRequests,
      previousRequests,
      'A disposed controller cannot start a model request from a late connection response',
    );
    assert.equal(await page.locator('#transcript').inputValue(), '');
    assert.equal(await page.locator('body').getAttribute('data-model'), 'missing');
    await clickCanvasMenu(page, '#toggle-examples');
    await page.locator('#examples > button').first().click();
    await page.waitForFunction(() => document.querySelectorAll('[data-node]').length === 6);
    await page.waitForTimeout(350);
    assert.equal(await page.locator('body').getAttribute('data-renderer'), 'pixi');
    const pixels = await page.locator('#paint').screenshot();
    const stats = await sharp(pixels).stats();
    assert.ok(
      stats.channels[0].stdev > 4,
      'A new Pixi renderer still draws visible content after the previous one is destroyed',
    );
    await page.screenshot({ path: path.join(artifacts, 'react-remounted.png') });
    assert.deepEqual(errors, []);
    console.log(
      'PASS React-owned controls, stable canvas/drawing identity, caret retention, accessible readonly dialog, theme, clean remounts, stale connection isolation and native Pixi pixels. No recording capture was run.',
    );
  } catch (error) {
    await page.screenshot({ path: path.join(artifacts, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await context.close();
    await browser.close();
  }
})().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
