const { clickCanvasMenu } = require('./browser-menu.cts');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const worker = await import(pathToFileURL(path.join(__dirname, '../dist/server/index.js')).href);
  const { comparisonFixture, timelineFixture, layersFixture } = await import(
    pathToFileURL(path.join(__dirname, 'rich-fixtures.ts')).href
  );
  const browser = await chromium.launch({
    executablePath: process.env.CANVAS_CHROMIUM || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
      acceptDownloads: true,
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = [],
      inputs = [];
    page.on('pageerror', (error) => errors.push(error.message));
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
        ? await worker.handleRequest(
            request,
            { OPENAI_API_KEY: 'fixture-key' },
            async (_, options) => {
              const payload = JSON.parse(options.body),
                input = JSON.parse(payload.input[0].content);
              inputs.push(input);
              assert.ok(
                payload.text.format.schema.properties.scene.anyOf[0].properties.nodes.items.required.includes(
                  'emphasis',
                ),
              );
              const latest = input.latest_change.toLowerCase();
              const decision = latest.includes('focus')
                ? { action: 'focus', focus_ids: ['latency'], scene: null }
                : latest.includes('doorbell')
                  ? { action: 'hold', focus_ids: [], scene: null }
                  : {
                      action: 'update',
                      focus_ids: latest.includes('roadmap')
                        ? ['research', 'prototype']
                        : latest.includes('layers')
                          ? ['api']
                          : ['immediate', 'isolation'],
                      scene: latest.includes('roadmap')
                        ? timelineFixture
                        : latest.includes('layers')
                          ? layersFixture
                          : comparisonFixture,
                    };
              const json = JSON.stringify(decision),
                packets = [];
              for (let i = 0; i < json.length; i += 90)
                packets.push(
                  'data: ' +
                    JSON.stringify({
                      type: 'response.output_text.delta',
                      delta: json.slice(i, i + 90),
                    }) +
                    '\n\n',
                );
              return new Response(
                packets.join('') +
                  'data: ' +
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
    await page.waitForFunction(() => document.body.dataset.model === 'connected');
    await page.evaluate(() => document.fonts.ready);
    await page.locator('#view-menu > summary').click();
    await page.locator('#catalog-mode').click();
    async function sample(index, screenshot) {
      await clickCanvasMenu(page, '#toggle-examples');
      await page.locator('#examples button').nth(index).click();
      await page.screenshot({ path: screenshot });
    }
    await sample(4, '/tmp/spoken-rich-comparison.png');
    assert.equal(await page.locator('#visual').getAttribute('data-composition'), 'comparison');
    assert.equal(await page.locator('[data-region]').count(), 2);
    assert.match(await page.locator('[data-kind="metric"]').textContent(), /80 ms/);
    assert.ok(await page.locator('[data-kind="quote"]').count());
    await sample(3, '/tmp/spoken-rich-timeline.png');
    assert.equal(await page.locator('#visual').getAttribute('data-composition'), 'timeline');
    assert.equal(await page.locator('[data-kind="milestone"]').count(), 4);
    assert.equal(await page.locator('[data-story-mark]').count(), 5);
    await sample(0, '/tmp/spoken-rich-layers.png');
    assert.equal(await page.locator('#visual').getAttribute('data-composition'), 'layers');
    assert.equal(await page.locator('[data-region]').count(), 2);
    if (!(await page.locator('#transcript').isVisible()))
      await clickCanvasMenu(page, '#toggle-transcript');
    await page.locator('#clear').click();
    await page
      .locator('#transcript')
      .fill('Compare synchronous and queued work. The current latency is 80 milliseconds.');
    await page.locator('#close-transcript').click();
    await page.waitForFunction(() => document.querySelector('[data-node="latency"]'));
    await page.waitForFunction(() =>
      document.getElementById('render-status').textContent.startsWith('LIVE ·'),
    );
    assert.equal(inputs.length, 1);
    assert.equal(await page.locator('#follow').getAttribute('aria-pressed'), 'true');
    assert.equal(
      await page.locator('[data-meter]').getAttribute('stroke-dasharray'),
      '80 100',
      'A spoken percentage has an exact visual proportion',
    );
    await page.evaluate(() => {
      window.stableMetric = document.querySelector('[data-node="latency"]');
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const wide = await page.locator('#visual').getAttribute('viewBox');
    if (!(await page.locator('#transcript').isVisible()))
      await clickCanvasMenu(page, '#toggle-transcript');
    await page
      .locator('#transcript')
      .fill(
        'Compare synchronous and queued work. The current latency is 80 milliseconds. Focus on the latency.',
      );
    await page.locator('#close-transcript').click();
    await page.waitForFunction(() =>
      document.getElementById('render-status').textContent.includes('FOLLOWING THIS THREAD'),
    );
    await page.waitForTimeout(120);
    const moving = await page.locator('#visual').getAttribute('viewBox');
    await page.waitForTimeout(1100);
    const close = await page.locator('#visual').getAttribute('viewBox');
    assert.notEqual(wide, close);
    assert.notEqual(moving, close, 'The camera moves through intermediate positions');
    assert.equal(
      await page.evaluate(
        () => window.stableMetric === document.querySelector('[data-node="latency"]'),
      ),
      true,
    );
    assert.equal(await page.locator('[data-node="latency"]').getAttribute('data-focused'), 'true');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(80);
    const metricBounds = await page.locator('[data-node="latency"]').boundingBox();
    assert.ok(metricBounds.width >= 170, 'Following the idea keeps phone text legible');
    assert.ok(metricBounds.x >= 0 && metricBounds.x + metricBounds.width <= 390);
    await page.screenshot({ path: '/tmp/spoken-rich-follow-mobile.png' });
    await clickCanvasMenu(page, '#fit');
    assert.equal(await page.locator('#follow').getAttribute('aria-pressed'), 'false');
    const overview = await page.locator('#visual').getAttribute('viewBox');
    await clickCanvasMenu(page, '#follow');
    assert.equal(await page.locator('#follow').getAttribute('aria-pressed'), 'true');
    assert.notEqual(await page.locator('#visual').getAttribute('viewBox'), overview);
    const rect = await page.locator('#visual').boundingBox();
    await page.mouse.move(rect.x + rect.width / 2, rect.y + 40);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width / 2 + 30, rect.y + 60);
    await page.mouse.up();
    assert.equal(
      await page.locator('#follow').getAttribute('aria-pressed'),
      'false',
      'Manual panning takes precedence over automatic following',
    );
    await clickCanvasMenu(page, '#follow');
    const still = await page.locator('#visual').innerHTML();
    if (!(await page.locator('#transcript').isVisible()))
      await clickCanvasMenu(page, '#toggle-transcript');
    await page
      .locator('#transcript')
      .fill(
        'Compare synchronous and queued work. The current latency is 80 milliseconds. Focus on the latency. Sorry, my doorbell.',
      );
    await page.locator('#close-transcript').click();
    await page.waitForFunction(() =>
      document.getElementById('render-status').textContent.includes('FOLLOWING ALONG'),
    );
    assert.equal(
      await page.locator('#visual').innerHTML(),
      still,
      'A rich composition also stays quiet for irrelevant speech',
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('#transcript-panel').waitFor({ state: 'visible' });
    await page.locator('#clear').click();
    await page
      .locator('#transcript')
      .fill('Our roadmap has research, a prototype, testing, then launch.');
    await page.locator('#close-transcript').click();
    await page.waitForFunction(
      () => document.getElementById('visual').dataset.composition === 'timeline',
    );
    await page.waitForFunction(() =>
      document.getElementById('render-status').textContent.startsWith('LIVE ·'),
    );
    assert.equal(await page.locator('[data-node="launch"]').getAttribute('data-state'), 'proposed');
    const download = page.waitForEvent('download');
    await page.locator('#view-menu > summary').click();
    await page.locator('#export').click();
    await (await download).saveAs('/tmp/spoken-rich-export.svg');
    const exported = fs.readFileSync('/tmp/spoken-rich-export.svg', 'utf8');
    const xmlError = await page.evaluate(
      (xml) =>
        new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('parsererror')
          ?.textContent || null,
      exported,
    );
    assert.equal(xmlError, null);
    assert.match(exported, /A STORY IN SEQUENCE/);
    assert.match(exported, /PROPOSED/);
    assert.deepEqual(errors, []);
    console.log(
      'PASS rich model schema, layered scenes, comparisons, metrics, quotes, timelines, camera animation, readable phone focus, manual pan/fit precedence, semantic hold, proposed state, and SVG export. Provider responses were mocked.',
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
