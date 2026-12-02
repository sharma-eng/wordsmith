const { clickCanvasMenu } = require('./browser-menu.cts');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const root = path.join(__dirname, '..'),
    scene = JSON.parse(fs.readFileSync(path.join(__dirname, 'theme-scene.json')));
  const worker = await import(pathToFileURL(path.join(root, 'dist/server/index.js')).href);
  const out = '/workspace/artifacts/davinci-session';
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
  });
  let page;
  const errors = [];
  try {
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const original = window.fetch;
      window.sessionFixture = {
        calls: [],
        send(index, text, finish = false, fail = false) {
          const call = this.calls[index],
            frame = (value) => new TextEncoder().encode('data: ' + JSON.stringify(value) + '\n\n');
          if (text)
            call.controller.enqueue(frame({ type: 'response.output_text.delta', delta: text }));
          if (fail) call.controller.enqueue(frame({ type: 'response.failed' }));
          else if (finish) call.controller.enqueue(frame({ type: 'response.completed' }));
          if (finish || fail) {
            call.closed = true;
            call.controller.close();
          }
        },
      };
      window.fetch = function (url, options) {
        if (!['/api/scene', '/api/refine', '/api/review'].includes(url))
          return original.apply(this, arguments);
        const call = { url, body: JSON.parse(options.body), closed: false, aborted: false };
        window.sessionFixture.calls.push(call);
        const stream = new ReadableStream({
          start(controller) {
            call.controller = controller;
          },
          cancel() {
            call.closed = true;
          },
        });
        options.signal?.addEventListener('abort', () => {
          call.aborted = true;
          if (!call.closed) {
            call.closed = true;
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
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== 'https://canvas.test') return route.abort();
      const request = new Request(req.url(), {
        method: req.method(),
        headers: await req.allHeaders(),
        ...(req.method() === 'POST' ? { body: req.postData() } : {}),
      });
      const response = url.pathname.startsWith('/api/')
        ? await worker.handleRequest(request, {
            OPENAI_API_KEY: 'session-fixture-key',
            CANVAS_OWNER_EMAIL: 'owner@example.test',
          })
        : await worker.default.fetch(request, {});
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    const callCount = (kind) =>
      page.evaluate((k) => window.sessionFixture.calls.filter((c) => c.url === k).length, kind);
    const waitCalls = (url, count) =>
      page.waitForFunction(
        ({ url, count }) =>
          window.sessionFixture.calls.filter((c) => c.url === url).length >= count,
        { url, count },
      );
    const send = (index, text, finish = false, fail = false) =>
      page.evaluate((args) => window.sessionFixture.send(...args), [index, text, finish, fail]);
    const patch = (drawings) => ({
      action: 'update',
      title: scene.title,
      drawings,
      remove_ids: [],
      focus_ids: drawings.map((d) => d.id),
    });
    await page.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));
    await page.goto('https://canvas.test/');
    await page.waitForFunction(
      () =>
        document.body.dataset.model === 'connected' && document.body.dataset.renderer === 'pixi',
    );
    assert.equal(
      await page.locator('#transcript-panel').isVisible(),
      true,
      'The session rail opens by default on desktop',
    );
    assert.equal(
      await page.locator('#transcript').evaluate((e) => e === document.activeElement),
      false,
      'The default rail does not steal microphone keyboard focus',
    );
    await clickCanvasMenu(page, '#settings');
    assert.equal(await page.locator('#key').isVisible(), false);
    assert.equal(await page.locator('#connect').isVisible(), false);
    await page.locator('#close-connection').click();
    const firstText =
      'Maya: Our launch team is a sailboat with two red sails. Leo: The customer journey is a mountain valley and a winding river.';
    await page.locator('#transcript').fill(firstText);
    await waitCalls('/api/scene', 1);
    assert.equal(await page.locator('#painter-main-state').textContent(), 'Thinking');
    assert.equal(await page.locator('#last-sent-transcript').textContent(), firstText);
    assert.equal(await page.locator('#transcript-delivery').textContent(), 'Sent');
    await page.screenshot({ path: path.join(out, 'thinking-light.png') });
    const first = JSON.stringify(patch(scene.drawings.slice(0, 2))),
      cut =
        first.indexOf(JSON.stringify(scene.drawings[0].primitives[0])) +
        JSON.stringify(scene.drawings[0].primitives[0]).length;
    await send(0, first.slice(0, cut));
    await page.waitForFunction(
      () => document.getElementById('painter-main-state').textContent === 'Drawing',
    );
    const secondText =
      firstText +
      '\n\nMaya: Add a person holding a blue umbrella for a customer waiting for support.';
    await page.locator('#transcript').fill(secondText);
    assert.match(await page.locator('#transcript-delivery').textContent(), /Queued/);
    assert.equal(await page.locator('#last-sent-transcript').textContent(), firstText);
    assert.equal(await callCount('/api/scene'), 1);
    await send(0, first.slice(cut), true);
    await waitCalls('/api/refine', 2);
    await waitCalls('/api/scene', 2);
    await page.waitForFunction(
      () => document.querySelectorAll('.painter-row[aria-busy=true]').length === 3,
    );
    const calls = await page.evaluate(() =>
      window.sessionFixture.calls.map((c, index) => ({ index, url: c.url, body: c.body })),
    );
    const bg = calls.find((c) => c.url === '/api/refine'),
      textMark = bg.body.scope.primitives.find((p) => p.kind === 'text');
    await send(
      bg.index,
      JSON.stringify({
        action: 'refine',
        scope_id: bg.body.scope_id,
        base_version: bg.body.base_version,
        primitives: [{ ...textMark, x: textMark.x - 3 }],
        remove_ids: [],
      }),
      true,
    );
    await waitCalls('/api/review', 1);
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.painter-state')].some((e) => e.textContent === 'Checking'),
    );
    const selector = `[data-freeform-scope="${bg.body.scope_id}"] [data-freeform-primitive="${textMark.id}"] text`;
    assert.equal(
      Number(await page.locator(selector).first().getAttribute('x')),
      textMark.x,
      'Checking a candidate never reveals it before acceptance',
    );
    assert.equal(await page.locator('#painters-active').textContent(), '3 working');
    await page.screenshot({ path: path.join(out, 'painters-light.png') });
    await clickCanvasMenu(page, '#toggle-theme');
    await page.waitForTimeout(100);
    await page.screenshot({ path: path.join(out, 'painters-dark.png') });
    const review = await page.evaluate(() =>
      window.sessionFixture.calls.findIndex((c) => c.url === '/api/review'),
    );
    await send(
      review,
      JSON.stringify({
        verdict: 'accept',
        needs_more: false,
        summary: 'The label is readable in clear space.',
        findings: {
          alignment: [],
          recognizability: [],
          quantities: [],
          relationships: [],
          legibility: [],
        },
      }),
      true,
    );
    await page.waitForFunction(
      ({ selector, x }) => Number(document.querySelector(selector)?.getAttribute('x')) === x,
      { selector, x: textMark.x - 3 },
    );
    assert.equal(
      await page.locator('#painter-main-state').textContent(),
      'Thinking',
      'An earlier drawing refines while the main painter handles new words',
    );
    await page.locator('#pause-refinement').click();
    assert.equal(await page.locator('#painter-refine-2-state').textContent(), 'Paused');
    await page.locator('#pause-refinement').click();
    await page.locator('#cancel-refinement').click();
    const nextMain = calls.find((c) => c.url === '/api/scene' && c.index !== 0);
    await send(nextMain.index, JSON.stringify(patch([scene.drawings[2]])), true);
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-freeform-scope]').length === 3 &&
        document.getElementById('painter-main-state').textContent === 'Up to date',
    );
    await page.locator('#transcript').fill(secondText + ' Add a lighthouse.');
    await waitCalls('/api/scene', 3);
    const errorMain = await page.evaluate(
      () =>
        window.sessionFixture.calls
          .map((c, i) => ({ c, i }))
          .filter((x) => x.c.url === '/api/scene')
          .at(-1).i,
    );
    await send(errorMain, '', false, true);
    await page.waitForFunction(
      () => document.getElementById('painter-main-state').textContent === 'Needs attention',
    );
    assert.equal(
      await page.locator('.painter-row[aria-busy=true]').count(),
      0,
      'Errors do not leave a decorative loading state running',
    );
    assert.equal(await page.locator('#transcript-delivery').textContent(), 'Needs attention');
    await page.locator('#clear').click();
    assert.equal(await page.locator('#last-sent-details').isVisible(), false);
    assert.equal(await page.locator('#painters-active').textContent(), 'Ready');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#transcript-panel').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#transcript-panel').isVisible(), false);
    await clickCanvasMenu(page, '#toggle-transcript');
    assert.equal(await page.locator('#transcript-panel').isVisible(), true);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({ path: path.join(out, 'session-mobile-dark.png') });
    assert.deepEqual(errors, []);
    console.log(
      'PASS default right rail, exact sent/queued transcript, streamed main painter, three concurrent painter states, reviewed background apply, pause/resume/cancel/error/reset, dark mode, mobile and shared connection UI. Model streams are controlled fixtures.',
    );
  } catch (error) {
    try {
      if (page) await page.screenshot({ path: path.join(out, 'failure.png') });
    } catch {}
    throw error;
  } finally {
    await context.close();
    await browser.close();
  }
})().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
