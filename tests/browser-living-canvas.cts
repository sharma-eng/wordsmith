const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const worker = await import(pathToFileURL(path.join(__dirname, '../dist/server/index.js')).href);
  const browser = await chromium.launch({
    executablePath: process.env.CANVAS_CHROMIUM || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox'],
  });
  const base = {
    title: 'An idea taking shape',
    type: 'architecture',
    nodes: [
      { id: 'client', label: 'Client', kind: 'actor', detail: 'A person with an idea' },
      { id: 'api', label: 'API', kind: 'process', detail: 'Application requests' },
      { id: 'db', label: 'Postgres', kind: 'database', detail: 'Persistent data' },
    ],
    edges: [
      { from: 'client', to: 'api', label: 'Calls' },
      { from: 'api', to: 'db', label: 'Writes' },
    ],
  };
  const expanded = {
    ...base,
    nodes: [
      ...base.nodes,
      {
        id: 'queue',
        label: 'Event queue',
        kind: 'queue',
        detail: 'Proposed \u0000 If traffic increases',
      },
      { id: 'worker', label: 'Worker', kind: 'code', detail: 'Processes events' },
    ],
    edges: [
      ...base.edges,
      { from: 'api', to: 'queue', label: 'Publishes' },
      { from: 'queue', to: 'worker', label: 'Consumes' },
    ],
  };
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
      acceptDownloads: true,
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const errors = [],
      requests = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem('wordsmith-speech-provider', 'browser');
      window.SpeechRecognition = class {
        constructor() {
          window.canvasSpeech = this;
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
        ? await worker.handleRequest(
            request,
            { OPENAI_API_KEY: 'test-provider-key' },
            async (_, options) => {
              const payload = JSON.parse(options.body),
                input = JSON.parse(payload.input[0].content);
              assert.equal(payload.text.format.name, 'live_visual_decision');
              requests.push(input);
              const latest = input.latest_change;
              let decision;
              if (latest.includes('doorbell'))
                decision = { action: 'hold', focus_ids: [], scene: null };
              else if (latest.includes('database next'))
                decision = { action: 'focus', focus_ids: ['db'], scene: null };
              else if (latest.includes('Actually'))
                decision = {
                  action: 'update',
                  focus_ids: ['db'],
                  scene: {
                    ...expanded,
                    nodes: expanded.nodes.map((n) =>
                      n.id === 'db' ? { ...n, label: 'MySQL' } : n,
                    ),
                  },
                };
              else if (latest.includes('queue'))
                decision = { action: 'update', focus_ids: ['queue', 'worker'], scene: expanded };
              else decision = { action: 'update', focus_ids: ['api', 'db'], scene: base };
              const text = JSON.stringify(decision),
                chunks = [];
              for (let i = 0; i < text.length; i += 85)
                chunks.push(
                  'data: ' +
                    JSON.stringify({
                      type: 'response.output_text.delta',
                      delta: text.slice(i, i + 85),
                    }) +
                    '\n\n',
                );
              return new Response(
                chunks.join('') +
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
    await page.locator('#mic').click();
    let transcript = 'Um, uh...';
    async function say(text) {
      transcript = text;
      await page.evaluate((value) => window.canvasSpeech.emit(value), text);
      await page.waitForFunction(() =>
        document.getElementById('render-status').textContent.startsWith('LIVE ·'),
      );
    }
    await say(transcript);
    assert.equal(requests.length, 0, 'Pure filler needs no paid model request');
    assert.equal(await page.locator('[data-node]').count(), 0);

    await say(transcript + ' The client calls an API that writes to Postgres.');
    assert.equal(requests.length, 1);
    assert.equal(await page.locator('[data-node]').count(), 3);
    const entrance = await page.evaluate(() =>
      document
        .getAnimations()
        .some(
          (a) =>
            a.effect?.target?.closest('#visual') &&
            a.effect.getKeyframes().some((k) => k.strokeDashoffset !== undefined),
        ),
    );
    assert.equal(entrance, true, 'Connections draw themselves in with real browser animations');
    await page.waitForTimeout(750);
    await page.evaluate(() => {
      window.keptAPI = document.querySelector('[data-node="api"]');
      window.keptDB = document.querySelector('[data-node="db"]');
    });
    const still = await page.locator('#visual').innerHTML();
    await say(transcript + ' um, uh...');
    assert.equal(requests.length, 1);
    assert.equal(
      await page.locator('#visual').innerHTML(),
      still,
      'Filler does not repaint or move the picture',
    );
    assert.match(
      await page.locator('#transcript').inputValue(),
      /um, uh/,
      'The original transcript stays intact',
    );

    const before = await page.locator('[data-node="db"]').getAttribute('transform');
    await say(transcript + ' The API publishes to a queue and a worker consumes it.');
    assert.equal(requests.length, 2);
    assert.equal(await page.locator('[data-node]').count(), 5);
    assert.equal(
      await page.locator('[data-node="queue"] .node-shell').getAttribute('stroke-dasharray'),
      '4 3',
    );
    assert.match(await page.locator('[data-node="queue"]').textContent(), /PROPOSED/);
    assert.equal(
      await page.evaluate(() => window.keptAPI === document.querySelector('[data-node="api"]')),
      true,
    );
    assert.equal(
      await page.evaluate(() => window.keptDB === document.querySelector('[data-node="db"]')),
      true,
    );
    await page.waitForTimeout(200);
    const during = await page.locator('[data-node="db"]').getAttribute('transform');
    await page.waitForTimeout(500);
    const after = await page.locator('[data-node="db"]').getAttribute('transform');
    assert.notEqual(before, after);
    assert.notEqual(during, after, 'Existing concepts move through intermediate positions');
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: '/tmp/spoken-living-canvas-desktop.png' });
    const assembled = await page.locator('#visual').innerHTML();
    await say(transcript + ' Sorry, one second, my doorbell.');
    assert.equal(requests.length, 3);
    assert.equal(
      await page.locator('#visual').innerHTML(),
      assembled,
      'Semantic hold leaves the exact SVG alone',
    );
    await say(transcript + ' Let us look at the database next.');
    assert.equal(requests.length, 4);
    assert.equal(await page.locator('[data-node="db"]').getAttribute('data-focused'), 'true');
    assert.equal(await page.locator('[data-node="api"]').getAttribute('data-focused'), 'false');
    assert.equal(
      await page.evaluate(() => window.keptDB === document.querySelector('[data-node="db"]')),
      true,
      'Focus retains the actual component',
    );

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await say(transcript + ' Actually use MySQL instead of Postgres.');
    assert.equal(requests.length, 5);
    assert.match(await page.locator('[data-node="db"]').textContent(), /MySQL/);
    assert.equal(
      await page.evaluate(() => window.keptDB === document.querySelector('[data-node="db"]')),
      true,
    );
    assert.equal(
      await page.evaluate(
        () => document.getAnimations().filter((a) => a.effect?.target?.closest('#visual')).length,
      ),
      0,
      'Reduced motion disables entrances, movement, and ambient animation',
    );
    const download = page.waitForEvent('download');
    await page.locator('#view-menu > summary').click();
    await page.locator('#export').click();
    await (await download).saveAs('/tmp/spoken-living-canvas-export.svg');
    const exported = fs.readFileSync('/tmp/spoken-living-canvas-export.svg', 'utf8');
    assert.equal(exported.includes('\u0000'), false);
    const xmlError = await page.evaluate(
      (xml) =>
        new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('parsererror')
          ?.textContent || null,
      exported,
    );
    assert.equal(
      xmlError,
      null,
      'The exported diagram remains valid XML despite malformed provider text',
    );
    await page.locator('#view-menu > summary').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(50);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    assert.deepEqual(
      await page
        .locator('[data-node][data-focused="true"]')
        .evaluateAll((nodes) => nodes.map((node) => node.dataset.node)),
      ['db'],
      'Resizing preserves the idea being discussed',
    );
    await page.screenshot({ path: '/tmp/spoken-living-canvas-mobile.png' });
    await page.locator('#mic').click();
    await page.locator('#view-menu > summary').click();
    await page.locator('#undo').click();
    assert.equal(await page.locator('[data-node]').count(), 5);
    await page.locator('#undo').click();
    assert.equal(await page.locator('[data-node]').count(), 3);
    await page.locator('#undo').click();
    assert.equal(
      await page.locator('[data-node]').count(),
      0,
      'Hold and focus never add undo entries',
    );
    assert.deepEqual(errors, []);
    console.log(
      'PASS real-browser semantic protocol, unchanged filler/aside canvas, persistent component identity, animated connections and layout, model-directed focus, corrections, reduced motion, mobile, undo, and SVG export. Provider decisions were mocked.',
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
