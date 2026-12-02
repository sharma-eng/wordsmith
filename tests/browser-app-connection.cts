const { clickCanvasMenu } = require('./browser-menu.cts');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
(async () => {
  const worker = await import(pathToFileURL(path.join(__dirname, '../dist/server/index.js')).href);
  const { createTestAppStorage } = await import(
    pathToFileURL(path.join(__dirname, 'd1-fixture.ts')).href
  );
  const { env, database } = createTestAppStorage(),
    fixtureKey = 'test-shared-app-credential';
  const browser = await chromium.launch({
    executablePath: process.env.CANVAS_CHROMIUM || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox'],
  });
  let generated = 0;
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
            generated++;
            const scene = {
              title: 'Shared app connection',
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
    const desktop = await browser.newContext();
    await routes(desktop);
    let page = await desktop.newPage();
    await page.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));
    await page.goto('https://canvas.test/');
    await clickCanvasMenu(page, '#settings');
    await page.locator('#key').fill(fixtureKey);
    await page.locator('#connect').click();
    await page.locator('#config').waitFor({ state: 'hidden' });
    assert.match(await page.locator('#model-message').textContent(), /all your devices/);
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await routes(phone);
    const mobile = await phone.newPage();
    await mobile.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));
    await mobile.goto('https://canvas.test/');
    await mobile.waitForFunction(() => document.body.dataset.model === 'connected');
    assert.equal(await mobile.locator('#model-notice').isVisible(), false);
    assert.deepEqual(
      (await phone.cookies()).filter((cookie) => cookie.name === '__Host-spoken-model'),
      [],
    );
    await clickCanvasMenu(mobile, '#settings');
    assert.equal(await mobile.locator('#key').isDisabled(), true);
    assert.equal(await mobile.locator('#key').inputValue(), '');
    assert.equal((await mobile.locator('#connect').textContent()).trim(), 'Test saved connection');
    assert.equal(await mobile.locator('#disconnect').textContent(), 'Disconnect app');
    await mobile.locator('#close-connection').click();
    await clickCanvasMenu(mobile, '#type-instead');
    await mobile.locator('#transcript').fill('An idea from a different device.');
    await mobile.waitForFunction(
      () => document.querySelectorAll('#visual [data-node]').length === 1,
    );
    assert.equal(generated, 1);
    await clickCanvasMenu(mobile, '#settings');
    await mobile.locator('#disconnect').click();
    await mobile.locator('#config').waitFor({ state: 'hidden' });
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.model === 'missing');
    assert.equal(await page.locator('#model-notice').isVisible(), true);
    console.log(
      'PASS one saved server connection across independent desktop and phone contexts with no shared cookies or repeated key entry, plus app-wide disconnect. Provider responses were mocked.',
    );
    await desktop.close();
    await phone.close();
  } finally {
    await browser.close();
    database.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
