const { clickCanvasMenu } = require('./browser-menu.cts');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
(async () => {
  const worker = await import(pathToFileURL(path.join(__dirname, '../dist/server/index.js')).href);
  const env = { CANVAS_COOKIE_SECRET: Buffer.alloc(32, 9).toString('base64') };
  const fixtureKey = 'test-remembered-credential';
  const browser = await chromium.launch({
    executablePath: process.env.CANVAS_CHROMIUM || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox'],
  });
  async function routes(context) {
    await context.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== 'https://canvas.test') return route.fulfill({ status: 200, body: '' });
      const request = new Request(req.url(), {
        method: req.method(),
        headers: await req.allHeaders(),
        ...(['POST', 'PUT', 'PATCH'].includes(req.method()) ? { body: req.postData() } : {}),
      });
      const response = url.pathname.startsWith('/api/')
        ? await worker.handleRequest(request, env, async (_, options) => {
            assert.equal(options.headers.Authorization, 'Bearer ' + fixtureKey);
            const input = JSON.parse(options.body);
            if (!input.stream)
              return Response.json({
                status: 'completed',
                output: [{ type: 'message', content: [{ type: 'output_text', text: 'ready' }] }],
              });
            const scene = {
              title: 'Remembered connection works',
              type: 'flow',
              nodes: [{ id: 'idea', label: 'A new idea', kind: 'note', detail: '' }],
              edges: [],
            };
            return new Response(
              'data: ' +
                JSON.stringify({
                  type: 'response.output_text.delta',
                  delta: JSON.stringify(scene),
                }) +
                '\n\ndata: ' +
                JSON.stringify({ type: 'response.completed' }) +
                '\n\n',
              { headers: { 'Content-Type': 'text/event-stream' } },
            );
          })
        : await worker.default.fetch(request, env);
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
  }
  try {
    let context = await browser.newContext();
    await routes(context);
    let page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));
    await page.goto('https://canvas.test/');
    await clickCanvasMenu(page, '#settings');
    await page.locator('#key').fill(fixtureKey);
    await page.locator('#connect').click();
    await page.locator('#config').waitFor({ state: 'hidden' });
    assert.match(await page.locator('#model-message').textContent(), /remember your model/);
    const cookie = (await context.cookies()).find(
      (cookie) => cookie.name === '__Host-spoken-model',
    );
    assert.ok(cookie.httpOnly && cookie.secure);
    assert.ok(!cookie.value.includes(fixtureKey));
    assert.equal(await page.evaluate(() => document.cookie.includes('__Host-spoken-model')), false);
    const state = await context.storageState();
    assert.ok(!JSON.stringify(state).includes(fixtureKey));
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.model === 'connected');
    await context.close();
    context = await browser.newContext({ storageState: state });
    await routes(context);
    page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));
    await page.goto('https://canvas.test/');
    await page.waitForFunction(() => document.body.dataset.model === 'connected');
    await clickCanvasMenu(page, '#settings');
    assert.equal(await page.locator('#key').isDisabled(), true);
    assert.equal(await page.locator('#key').inputValue(), '');
    await page.locator('#close-connection').click();
    await clickCanvasMenu(page, '#type-instead');
    await page.locator('#transcript').fill('A fresh idea after a restart.');
    await page.waitForFunction(() => document.querySelectorAll('#visual [data-node]').length === 1);
    await clickCanvasMenu(page, '#settings');
    await page.locator('#disconnect').click();
    await page.locator('#config').waitFor({ state: 'hidden' });
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.model === 'missing');
    assert.equal(
      (await context.cookies()).some((cookie) => cookie.name === '__Host-spoken-model'),
      false,
    );
    console.log(
      'PASS encrypted persistence across reload and restored browser session, hidden key, generation without re-entry, and Forget. Provider responses were mocked.',
    );
    await context.close();
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
