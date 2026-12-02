const { clickCanvasMenu } = require('./browser-menu.cts');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const sharp = require('sharp');

(async () => {
  const root = path.join(__dirname, '..'),
    scene = JSON.parse(fs.readFileSync(path.join(__dirname, 'theme-scene.json')));
  const worker = await import(pathToFileURL(path.join(root, 'dist/server/index.js')).href);
  const out = process.env.CANVAS_THEME_ARTIFACTS || '/workspace/artifacts/davinci-theme';
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({
    executablePath: process.env.CANVAS_CHROMIUM || '/usr/bin/chromium',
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
    colorScheme: 'light',
    reducedMotion: 'reduce',
    acceptDownloads: true,
  });
  const errors = [],
    calls = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await context.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== 'https://canvas.test') return route.abort();
      const request = new Request(req.url(), {
        method: req.method(),
        headers: await req.allHeaders(),
        ...(req.method() === 'POST' ? { body: req.postData() } : {}),
      });
      const response = url.pathname.startsWith('/api/')
        ? await worker.handleRequest(
            request,
            { OPENAI_API_KEY: 'theme-test-provider-fixture' },
            async (_, options) => {
              const payload = JSON.parse(options.body),
                input = payload.input[0].content;
              const body = JSON.parse(
                (typeof input === 'string' ? input : input[0].text).split('\n')[0],
              );
              calls.push({
                role: payload.text.format.name,
                appearance: body.appearance,
                images: Array.isArray(input)
                  ? input.filter((c) => c.type === 'input_image').map((c) => c.image_url)
                  : [],
              });
              const result =
                payload.text.format.name === 'scoped_visual_refinement'
                  ? {
                      action: 'done',
                      scope_id: body.scope_id,
                      base_version: body.base_version,
                      primitives: [],
                      remove_ids: [],
                    }
                  : payload.text.format.name === 'scoped_pixel_review'
                    ? {
                        verdict: 'accept',
                        needs_more: false,
                        summary: 'Theme regression fixture.',
                        findings: {
                          alignment: [],
                          recognizability: [],
                          quantities: [],
                          relationships: [],
                          legibility: [],
                        },
                      }
                    : {
                        action: 'update',
                        title: scene.title,
                        drawings: scene.drawings,
                        focus_ids: scene.drawings.map((d) => d.id),
                        remove_ids: [],
                      };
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
        : await worker.default.fetch(request, {});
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
        document.body.dataset.model === 'connected' && document.body.dataset.renderer === 'pixi',
    );
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    if (!(await page.locator('#transcript').isVisible()))
      await clickCanvasMenu(page, '#toggle-transcript');
    await page
      .locator('#transcript')
      .fill('Sketch the launch meeting, customer journey and proposed support team.');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-freeform-scope]').length === 4 &&
        document.querySelectorAll('[data-drawing-cursor]').length === 0,
    );
    await clickCanvasMenu(page, '#toggle-transcript');
    await clickCanvasMenu(page, '#fit');
    await page.waitForTimeout(500);
    const canonical = () =>
      page.evaluate(() => ({
        view: document.getElementById('visual').getAttribute('viewBox'),
        marks: [
          ...document.querySelectorAll('[data-freeform-scope] [data-freeform-primitive]'),
        ].map((e) => ({
          id: e.getAttribute('data-freeform-primitive'),
          d: e.getAttribute('d'),
          fill: e.getAttribute('fill'),
          stroke: e.getAttribute('stroke'),
          text: e.textContent,
        })),
      }));
    const before = await canonical(),
      modelCalls = calls.length;
    // Element screenshots include overlays above the native canvas. Compare
    // settled theme pixels after the finite completion accent has finished.
    await page.waitForFunction(() => !document.querySelector('[data-completed-drawing]'));
    const light = await page.locator('#paint').screenshot();
    await page.screenshot({ path: path.join(out, 'light.png') });
    await clickCanvasMenu(page, '#toggle-theme');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.equal(
      await page.locator('#toggle-theme').getAttribute('aria-label'),
      'Switch to light mode',
    );
    assert.deepEqual(
      await canonical(),
      before,
      'A theme switch preserves geometry, IDs, exact words, canonical colors and camera',
    );
    assert.equal(
      calls.length,
      modelCalls,
      'Switching appearance never requests a redraw or restarts refinement',
    );
    const dark = await page.locator('#paint').screenshot();
    assert.ok(!light.equals(dark), 'Actual native Pixi drawing pixels adapt');
    await page.screenshot({ path: path.join(out, 'dark.png') });
    const capture = await page.evaluate(async (drawing) => {
      const { PixiStage } = await import('/pixi-stage.ts'),
        { CanvasRenderer } = await import('/canvas.ts');
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-10000px;width:800px;height:600px';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', 800);
      svg.setAttribute('height', 600);
      host.append(svg);
      document.body.append(host);
      const stage = new PixiStage(svg, host, new CanvasRenderer(svg, () => {}));
      await stage.initializing;
      const dark = await stage.captureDrawing(drawing, { theme: 'dark' });
      // An in-flight task can capture its candidate in its original theme after
      // the visible UI changes, without producing mixed reviewer images.
      stage.setTheme('light');
      const pinnedDark = await stage.captureDrawing(drawing, { theme: 'dark' }),
        light = await stage.captureDrawing(drawing, { theme: 'light' });
      // Keep this second renderer alive until context teardown; Pixi's global
      // default textures can be shared between independently created apps.
      stage.observer.disconnect();
      stage.app.ticker.stop();
      window.themeCaptureStage = stage;
      host.remove();
      return { dark, pinnedDark, light };
    }, scene.drawings[0]);
    assert.equal(
      capture.dark.data_url,
      capture.pinnedDark.data_url,
      'Reviewer framing, paper and colors remain pinned to the task theme',
    );
    for (const [name, image, rgb] of [
      ['capture-dark', capture.dark, [21, 27, 30]],
      ['capture-light', capture.light, [247, 245, 240]],
    ]) {
      const bytes = Buffer.from(image.data_url.split(',')[1], 'base64');
      fs.writeFileSync(path.join(out, name + '.png'), bytes);
      const pixel = await sharp(bytes)
        .ensureAlpha()
        .extract({ left: 0, top: 0, width: 1, height: 1 })
        .raw()
        .toBuffer();
      assert.deepEqual([...pixel], [...rgb, 255]);
    }
    const download = page.waitForEvent('download');
    await page.locator('#view-menu > summary').click();
    await page.locator('#export').click();
    await (await download).saveAs(path.join(out, 'dark.svg'));
    await page.locator('#view-menu > summary').click();
    const exported = fs.readFileSync(path.join(out, 'dark.svg'), 'utf8');
    assert.match(exported, /fill="#151b1e"/);
    assert.match(exported, /fill: rgb\(225, 232, 229\)/);
    assert.equal(
      await page.evaluate(
        (xml) =>
          !!new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('parsererror'),
        exported,
      ),
      false,
    );
    await clickCanvasMenu(page, '#toggle-theme');
    await page.waitForTimeout(300);
    assert.deepEqual(await canonical(), before);
    assert.equal(
      await page.locator('body').getAttribute('data-renderer'),
      'pixi',
      (await page.locator('#canvas').getAttribute('data-graphics-error')) || 'Pixi remains active',
    );
    assert.ok(
      light.equals(await page.locator('#paint').screenshot()),
      'Returning to light restores identical drawing pixels',
    );
    await clickCanvasMenu(page, '#toggle-theme');
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.model === 'connected');
    assert.equal(
      await page.locator('html').getAttribute('data-theme'),
      'dark',
      'A saved choice is restored before first paint',
    );
    await page.locator('#view-menu > summary').click();
    await page.locator('#system-theme').click();
    await page.locator('#view-menu > summary').click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await clickCanvasMenu(page, '#toggle-theme');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.equal(
      await page.locator('html').getAttribute('data-theme'),
      'light',
      'An explicit choice overrides subsequent OS changes',
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await clickCanvasMenu(page, '#toggle-theme');
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    assert.equal(await page.locator('#view-menu > summary').isVisible(), true);
    await page.screenshot({ path: path.join(out, 'mobile-dark.png') });
    assert.ok(calls.every((c) => c.appearance.mode === 'light'));
    const darkStart = calls.length;
    if (!(await page.locator('#transcript').isVisible()))
      await clickCanvasMenu(page, '#toggle-transcript');
    await page.locator('#transcript').fill('Draw the launch meeting again in this appearance.');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-freeform-scope]').length === 4 &&
        document.querySelectorAll('[data-drawing-cursor]').length === 0,
    );
    assert.ok(calls.slice(darkStart).every((c) => c.appearance.mode === 'dark'));
    const actualReview = calls.slice(darkStart).find((c) => c.role === 'scoped_pixel_review');
    assert.ok(actualReview);
    for (const image of actualReview.images) {
      const pixel = await sharp(Buffer.from(image.split(',')[1], 'base64'))
        .ensureAlpha()
        .extract({ left: 0, top: 0, width: 1, height: 1 })
        .raw()
        .toBuffer();
      assert.deepEqual(
        [...pixel],
        [21, 27, 30, 255],
        'Both real in-app reviewer images match the declared dark appearance',
      );
    }
    await clickCanvasMenu(page, '#toggle-transcript');
    await clickCanvasMenu(page, '#fit');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(out, 'mobile-dark.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await clickCanvasMenu(page, '#toggle-examples');
    await page.locator('#examples > button').first().click();
    await page.waitForTimeout(300);
    const contrast = await page.evaluate(async () => {
      const { canvasContrast } = await import('/theme.ts'),
        color = (c) =>
          '#' +
          c
            .match(/[\d.]+/g)
            .slice(0, 3)
            .map((n) => Math.round(Number(n)).toString(16).padStart(2, '0'))
            .join('');
      return [...document.querySelectorAll('.concept-content')].flatMap((group) => {
        const shell = group.querySelector('.node-shell');
        if (!shell) return [];
        return [...group.querySelectorAll('text')].map((text) =>
          canvasContrast(color(getComputedStyle(text).fill), color(getComputedStyle(shell).fill)),
        );
      });
    });
    assert.ok(contrast.length);
    assert.ok(
      contrast.every((r) => r >= 4.5),
      'Component-library labels also contrast against their actual panel fills',
    );
    await page.screenshot({ path: path.join(out, 'catalog-dark.png') });
    assert.deepEqual(errors, []);
    console.log(
      'PASS native Pixi + SVG colors, dark reviewer PNGs, pinned candidate appearance, export background, unchanged geometry/camera/API calls, persistence, OS changes and mobile layout. Provider responses are fixtures.',
    );
  } finally {
    await context.close();
    await browser.close();
  }
})().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
