const { clickCanvasMenu } = require('./browser-menu.cts');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const project = path.join(__dirname, '..');
  const worker = await import(pathToFileURL(path.join(project, 'dist/server/index.js')).href);
  const scene = JSON.parse(fs.readFileSync(path.join(__dirname, 'theme-scene.json')));
  const artifacts = '/workspace/artifacts/davinci-presence';
  fs.mkdirSync(artifacts, { recursive: true });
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
    reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.addInitScript(() => {
      const originalFetch = window.fetch;
      window.presenceFixture = {
        calls: [],
        send(index, text, shouldFinish = true, shouldFail = false) {
          const call = this.calls[index];
          const packet = (event) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
          if (text)
            call.controller.enqueue(packet({ type: 'response.output_text.delta', delta: text }));
          if (shouldFail) call.controller.enqueue(packet({ type: 'response.failed' }));
          else if (shouldFinish) call.controller.enqueue(packet({ type: 'response.completed' }));
          if (shouldFinish || shouldFail) {
            call.isClosed = true;
            call.controller.close();
          }
        },
      };
      window.fetch = function (url, options) {
        if (!['/api/scene', '/api/refine', '/api/review'].includes(url))
          return originalFetch.apply(this, arguments);
        const call = { url, body: JSON.parse(options.body), isClosed: false, isAborted: false };
        window.presenceFixture.calls.push(call);
        const stream = new ReadableStream({
          start(controller) {
            call.controller = controller;
          },
          cancel() {
            call.isClosed = true;
          },
        });
        options.signal.addEventListener('abort', () => {
          call.isAborted = true;
          if (!call.isClosed) {
            call.isClosed = true;
            call.controller.error(new DOMException('Fixture cancelled', 'AbortError'));
          }
        });
        return Promise.resolve(
          new Response(stream, {
            headers: {
              'Content-Type': 'text/event-stream',
              'X-Model': url === '/api/scene' ? 'gpt-6.2-sol' : 'gpt-6.2-astra',
            },
          }),
        );
      };
    });
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== 'https://canvas.test') return route.abort();
      const nativeRequest = new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(request.method() === 'POST' ? { body: request.postData() } : {}),
      });
      const response = url.pathname.startsWith('/api/')
        ? await worker.handleRequest(nativeRequest, {
            OPENAI_API_KEY: 'presence-fixture-only',
            CANVAS_OWNER_EMAIL: 'owner@example.test',
          })
        : await worker.default.fetch(nativeRequest, {});
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    const calls = () =>
      page.evaluate(() =>
        window.presenceFixture.calls.map((call, index) => ({
          index,
          url: call.url,
          body: call.body,
          isAborted: call.isAborted,
        })),
      );
    const waitCalls = (url, count) =>
      page.waitForFunction(
        ({ url, count }) =>
          window.presenceFixture.calls.filter((call) => call.url === url).length >= count,
        { url, count },
      );
    const send = (index, text, shouldFinish = true, shouldFail = false) =>
      page.evaluate(
        (args) => window.presenceFixture.send(...args),
        [index, text, shouldFinish, shouldFail],
      );
    const patch = (drawings) => ({
      action: 'update',
      title: scene.title,
      drawings,
      remove_ids: [],
      focus_ids: drawings.map((drawing) => drawing.id),
    });
    const completion = (scopeId) => `[data-completed-drawing="${scopeId}"]`;
    const main = '[data-drawing-cursor="main"]';

    await page.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));

    await page.goto('https://canvas.test/');
    await page.waitForFunction(
      () =>
        document.body.dataset.model === 'connected' && document.body.dataset.renderer === 'pixi',
    );
    assert.equal(
      await page.locator('[data-drawing-cursor^="refine-"]').count(),
      0,
      'Minion cursors are absent before refinement starts',
    );
    assert.equal(
      await page.locator('.painter-row[aria-hidden="true"]').count(),
      2,
      'Idle minions are absent from the visible session rail',
    );
    const firstText =
      'Draw our launch team as a boat with two red sails beside a customer journey landscape.';
    await page.locator('#transcript').fill(firstText);
    await waitCalls('/api/scene', 1);
    const first = JSON.stringify(patch(scene.drawings.slice(0, 2)));
    const cut =
      first.indexOf(JSON.stringify(scene.drawings[0].primitives[0])) +
      JSON.stringify(scene.drawings[0].primitives[0]).length;
    await send(0, first.slice(0, cut), false);
    await page.waitForFunction(() =>
      document.querySelector('[data-drawing-cursor="main"] [data-cursor-glow]'),
    );
    await page.evaluate(() => {
      window.retainedMainCursor = document.querySelector('[data-drawing-cursor="main"]');
      window.firstGlowOpacity = window.retainedMainCursor
        .querySelector('[data-cursor-glow]')
        .getAttribute('opacity');
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-drawing-cursor="main"] [data-cursor-glow]')
          .getAttribute('opacity') !== window.firstGlowOpacity,
    );
    assert.equal(
      await page.evaluate(
        () => document.querySelector('[data-drawing-cursor="main"]') === window.retainedMainCursor,
      ),
      true,
      'Pulsing retains cursor DOM identity',
    );
    await page.screenshot({ path: path.join(artifacts, 'main-active-light.png') });

    await page
      .locator('#transcript')
      .fill(firstText + ' Add a customer waiting under a blue umbrella.');
    await send(0, first.slice(cut));
    await page.waitForFunction(
      (id) =>
        Number(
          document.querySelector(`[data-completed-drawing="${id}"]`)?.getAttribute('opacity'),
        ) > 0.2,
      scene.drawings[0].id,
    );
    assert.equal(
      await page.locator(completion(scene.drawings[0].id)).getAttribute('data-completed-by'),
      'main',
    );
    assert.equal(
      await page.locator(completion(scene.drawings[1].id)).getAttribute('data-completed-by'),
      'main',
    );
    await waitCalls('/api/refine', 2);
    await waitCalls('/api/scene', 2);
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-drawing-cursor][data-cursor-active="true"]').length === 3,
    );
    await page.waitForFunction(() => {
      const mainChip = document
        .querySelector('[data-drawing-cursor="main"] rect')
        ?.getBoundingClientRect();
      const refinerChip = document
        .querySelector('[data-drawing-cursor="refine-1"] rect')
        ?.getBoundingClientRect();
      if (!mainChip || !refinerChip) return false;
      return (
        mainChip.bottom <= refinerChip.top ||
        refinerChip.bottom <= mainChip.top ||
        mainChip.right <= refinerChip.left ||
        refinerChip.right <= mainChip.left
      );
    });
    const halos = await page.evaluate(() => {
      const glow = (id) =>
        [...document.querySelectorAll(`[data-drawing-cursor="${id}"] [data-cursor-glow]`)].map(
          (element) => ({
            radius: Number(element.getAttribute('r')),
            opacity: Number(element.getAttribute('opacity')),
          }),
        );
      return { main: glow('main'), first: glow('refine-1'), second: glow('refine-2') };
    });
    assert.ok(
      halos.main[0].radius > halos.first[0].radius && halos.main[0].radius > halos.second[0].radius,
      'Refiner halos are smaller',
    );
    assert.ok(
      halos.main[0].opacity > halos.first[0].opacity &&
        halos.main[0].opacity > halos.second[0].opacity,
      'Refiner glow is quieter',
    );
    await page.screenshot({ path: path.join(artifacts, 'painters-and-completion-light.png') });
    const lightPaper = await page.locator(`${main} [data-cursor-pointer]`).getAttribute('stroke');
    await clickCanvasMenu(page, '#toggle-theme');
    await page.waitForFunction(
      (light) =>
        document
          .querySelector('[data-drawing-cursor="main"] [data-cursor-pointer]')
          .getAttribute('stroke') !== light,
      lightPaper,
    );
    assert.equal(
      await page.evaluate(
        () => document.querySelector('[data-drawing-cursor="main"]') === window.retainedMainCursor,
      ),
      true,
      'Theme changes retain the active cursor',
    );
    await page.screenshot({ path: path.join(artifacts, 'painters-and-completion-dark.png') });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(120);
    const reducedGlow = await page
      .locator(`${main} [data-cursor-glow]`)
      .evaluateAll((elements) =>
        elements.map((element) => [element.getAttribute('opacity'), element.getAttribute('r')]),
      );
    await page.waitForTimeout(200);
    assert.deepEqual(
      await page
        .locator(`${main} [data-cursor-glow]`)
        .evaluateAll((elements) =>
          elements.map((element) => [element.getAttribute('opacity'), element.getAttribute('r')]),
        ),
      reducedGlow,
      'Reduced motion keeps active emphasis static',
    );
    await page.waitForFunction(
      () => document.querySelectorAll('[data-completed-drawing]').length === 0,
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    const background = (await calls()).filter((call) => call.url === '/api/refine');
    const finishDrawing = async (call) => {
      await send(
        call.index,
        JSON.stringify({
          action: 'done',
          scope_id: call.body.scope_id,
          base_version: call.body.base_version,
          primitives: [],
          remove_ids: [],
        }),
      );
    };
    await finishDrawing(background[0]);
    await waitCalls('/api/review', 1);
    const firstReview = (await calls()).find((call) => call.url === '/api/review');
    await send(
      firstReview.index,
      JSON.stringify({
        verdict: 'accept',
        needs_more: false,
        summary: 'The finished drawing is readable.',
        findings: {
          alignment: [],
          recognizability: [],
          quantities: [],
          relationships: [],
          legibility: [],
        },
      }),
    );
    await page.waitForFunction(
      (id) =>
        document
          .querySelector(`[data-completed-drawing="${id}"]`)
          ?.getAttribute('data-completed-by')
          ?.startsWith('refine-'),
      background[0].body.scope_id,
    );
    await page.screenshot({ path: path.join(artifacts, 'refinement-completed-dark.png') });
    await finishDrawing(background[1]);
    await waitCalls('/api/review', 2);
    const secondReview = (await calls()).filter((call) => call.url === '/api/review').at(-1);
    await send(
      secondReview.index,
      JSON.stringify({
        verdict: 'reject',
        needs_more: true,
        summary: 'This candidate needs another pass.',
        findings: {
          alignment: ['Keep the drawing aligned.'],
          recognizability: [],
          quantities: [],
          relationships: [],
          legibility: [],
        },
      }),
    );
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.painter-state')].some(
        (element) => element.textContent === 'Queued',
      ),
    );
    assert.equal(
      await page.locator(completion(background[1].body.scope_id)).count(),
      0,
      'A rejected review does not announce completion',
    );

    const secondMain = (await calls()).filter((call) => call.url === '/api/scene').at(-1);
    await send(secondMain.index, JSON.stringify(patch([scene.drawings[2]])));
    await waitCalls('/api/refine', 4);
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-drawing-cursor^="refine-"][data-cursor-active="true"]')
          .length === 2,
    );
    await page.locator('#pause-refinement').click();
    await page.waitForFunction(
      () => document.querySelectorAll('[data-drawing-cursor^="refine-"]').length === 0,
    );
    assert.ok(
      (await calls())
        .filter((call) => call.url === '/api/refine')
        .slice(-2)
        .every((call) => call.isAborted),
      'Pausing cancels the active scoped requests',
    );
    await page.waitForFunction(
      () => document.querySelectorAll('[data-completed-drawing]').length === 0,
    );
    await page.locator('#pause-refinement').click();
    await waitCalls('/api/refine', 6);
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-drawing-cursor^="refine-"][data-cursor-active="true"]')
          .length === 2,
    );
    await page.locator('#cancel-refinement').click();
    await page.waitForFunction(
      () => document.querySelectorAll('[data-drawing-cursor^="refine-"]').length === 0,
    );
    assert.equal(
      await page.locator('[data-completed-by^="refine-"]').count(),
      0,
      'Cancelled painters do not announce completion',
    );
    await page.locator('#transcript').fill(firstText + ' Add a customer and a lighthouse.');
    await waitCalls('/api/scene', 3);
    const errorMain = (await calls()).filter((call) => call.url === '/api/scene').at(-1);
    await page.waitForFunction(() =>
      document.querySelector('[data-drawing-cursor="main"][data-cursor-active="true"]'),
    );
    await send(errorMain.index, '', false, true);
    await page.waitForFunction(
      () => document.getElementById('painter-main-state').textContent === 'Needs attention',
    );
    await page.waitForFunction(
      () => document.querySelectorAll('[data-drawing-cursor]').length === 0,
    );
    await page.waitForFunction(
      () => document.querySelectorAll('[data-completed-drawing]').length === 0,
    );
    assert.equal(
      await page.locator('#cursor-overlay').getAttribute('hidden'),
      '',
      'Idle/error state eventually leaves no lingering attention layer',
    );
    await page.locator('#clear').click();
    assert.equal(await page.locator('#cursor-overlay').getAttribute('hidden'), '');
    assert.equal(
      await page
        .locator('#cursor-overlay')
        .locator('[data-drawing-cursor], [data-completed-drawing], [data-refining-region]')
        .count(),
      0,
      'Clear cancels every cursor and completion effect immediately',
    );
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(artifacts, 'results.json'),
      JSON.stringify(
        {
          provider: 'controlled fixture streams; real Chromium/Pixi/SVG',
          checks: [
            'retained cursor identity',
            'active glow and pulse',
            'quieter background painters',
            'main completion',
            'accepted refinement completion',
            'rejected review stays unfinished',
            'dark and light themes',
            'static reduced motion',
            'pause/cancel/error/clear cleanup',
          ],
          halos,
          errors,
        },
        null,
        2,
      ),
    );
    console.log(
      'PASS graceful painter presence, retained pulsing cursors, subtler refiners, main/accepted-review attention, rejected-review isolation, themes, reduced motion and cleanup. Provider streams are fixtures; no recording capture.',
    );
  } catch (error) {
    await page.screenshot({ path: path.join(artifacts, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await context.close();
    await browser.close();
  }
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
