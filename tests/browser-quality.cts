const { clickCanvasMenu } = require('./browser-menu.cts');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const root = path.join(__dirname, '..');
  const worker = await import(pathToFileURL(path.join(root, 'dist/server/index.js')).href);
  const scene = JSON.parse(fs.readFileSync(path.join(__dirname, 'theme-scene.json')));
  const boat = scene.drawings[0];
  boat.primitives.find((p) => p.id === 'hull').motion = 'reveal';
  boat.primitives.find((p) => p.id === 'seam').motion = 'draw';
  boat.primitives.find((p) => p.id === 'waterline').motion = 'flow';
  scene.drawings[2].primitives.find((p) => p.id === 'ground').motion = 'grow';
  const artifacts = '/workspace/artifacts/davinci-quality';
  fs.mkdirSync(artifacts, { recursive: true });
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
    colorScheme: 'light',
    reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  const errors = [];
  const calls = [];
  let reused = 0;
  let invalidDrawingSent = false;
  let invalidDrawingRepaired = false;
  let wireBytes = 0;
  let expandedBytes = 0;
  let shouldHoldReview = false;
  let releaseReview;
  let confirmReviewStarted;
  page.on('pageerror', (error) => errors.push(error.stack || error.message));
  try {
    await page.addInitScript(() => {
      window.speechFixture = {
        peers: [],
        captures: [],
        sent: [],
        emit(event, index = this.peers.length - 1) {
          this.peers[index].channel.dispatchEvent(
            new MessageEvent('message', { data: JSON.stringify(event) }),
          );
        },
      };
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        value: async () => {
          const audio = new AudioContext();
          const destination = audio.createMediaStreamDestination();
          window.speechFixture.captures.push(destination.stream);
          window.speechFixture.audio = audio;
          return destination.stream;
        },
      });
      window.RTCPeerConnection = class extends EventTarget {
        constructor() {
          super();
          this.connectionState = 'new';
          this.tracks = [];
          window.speechFixture.peers.push(this);
        }
        addTrack(track) {
          this.tracks.push(track);
        }
        createDataChannel() {
          const channel = new EventTarget();
          channel.readyState = 'connecting';
          channel.send = (text) => window.speechFixture.sent.push(JSON.parse(text));
          channel.close = () => {
            channel.readyState = 'closed';
          };
          return (this.channel = channel);
        }
        async createOffer() {
          return { type: 'offer', sdp: 'fixture-sdp-offer' };
        }
        async setLocalDescription(description) {
          this.localDescription = description;
        }
        async setRemoteDescription(description) {
          this.remoteDescription = description;
          this.connectionState = 'connected';
          this.channel.readyState = 'open';
          this.channel.dispatchEvent(new Event('open'));
        }
        close() {
          this.closed = true;
          this.connectionState = 'closed';
        }
      };
    });
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === 'https://api.openai.com') {
        assert.equal(url.pathname, '/v1/realtime/calls');
        assert.equal(request.headers().authorization, 'Bearer ephemeral-browser-fixture');
        return route.fulfill({
          contentType: 'application/sdp',
          body: 'fixture-sdp-answer',
          headers: { 'Access-Control-Allow-Origin': '*' },
        });
      }
      if (url.origin !== 'https://canvas.test') return route.abort();
      const response = url.pathname.startsWith('/api/')
        ? await worker.handleRequest(
            new Request(request.url(), {
              method: request.method(),
              headers: await request.allHeaders(),
              ...(request.method() === 'POST' ? { body: request.postData() } : {}),
            }),
            {
              OPENAI_API_KEY: 'permanent-browser-fixture',
              CANVAS_OWNER_EMAIL: 'owner@example.test',
            },
            async (providerUrl, options) => {
              const payload = JSON.parse(options.body);
              if (providerUrl.endsWith('/client_secrets')) {
                calls.push({
                  role: 'transcription',
                  payload: payload.session.audio.input.transcription,
                });
                return Response.json({
                  value: 'ephemeral-browser-fixture',
                  expires_at: Math.floor(Date.now() / 1000) + 600,
                });
              }
              const content = payload.input[0].content;
              const input = JSON.parse(
                (typeof content === 'string' ? content : content[0].text).split('\n')[0],
              );
              const role = payload.text.format.name;
              calls.push({ role, input });
              let result;
              if (role === 'scoped_visual_refinement')
                result = {
                  action: 'done',
                  scope_id: input.scope_id,
                  base_version: input.base_version,
                  primitives: [],
                  remove_ids: [],
                };
              else if (role === 'scoped_pixel_review') {
                if (shouldHoldReview) {
                  confirmReviewStarted();
                  await new Promise((resolve) => (releaseReview = resolve));
                }
                result = {
                  verdict: 'accept',
                  needs_more: false,
                  summary: 'Browser fixture: canonical pixels reviewed.',
                  findings: {
                    alignment: [],
                    recognizability: [],
                    quantities: [],
                    relationships: [],
                    legibility: [],
                  },
                };
              } else {
                if (!invalidDrawingSent) {
                  invalidDrawingSent = true;
                  const invalidBoat = structuredClone(boat);
                  invalidBoat.primitives[0].x = boat.width + 5000;
                  result = {
                    action: 'update',
                    title: scene.title,
                    drawings: [invalidBoat],
                    remove_ids: [],
                    focus_ids: [boat.id],
                  };
                } else if (input.correction_request) {
                  assert.match(
                    input.correction_request.validation_error,
                    /outside its drawing scope/,
                  );
                  assert.ok(JSON.parse(input.correction_request.rejected_patch).drawings.length);
                  invalidDrawingRepaired = true;
                  result = {
                    action: 'update',
                    title: scene.title,
                    drawings: scene.drawings,
                    remove_ids: [],
                    focus_ids: [boat.id],
                  };
                } else {
                  const match = input.reusable_components?.find((c) => c.name.includes('sails'));
                  if (match && input.latest_change.includes('again')) {
                    const copy = {
                      ...boat,
                      id: 'boat-copy',
                      x: 620,
                      y: 105,
                      primitives: [
                        { id: 'second-boat', kind: 'reuse', component_id: match.id, x: 0, y: 0 },
                      ],
                      parts: [],
                    };
                    result = {
                      action: 'update',
                      title: scene.title,
                      drawings: [copy],
                      remove_ids: [],
                      focus_ids: ['boat-copy'],
                    };
                    reused++;
                    wireBytes = JSON.stringify(copy).length;
                    expandedBytes = JSON.stringify({ ...copy, primitives: boat.primitives }).length;
                  } else
                    result = {
                      action: 'update',
                      title: scene.title,
                      drawings: scene.drawings,
                      remove_ids: [],
                      focus_ids: scene.drawings.map((d) => d.id),
                    };
                }
              }
              return new Response(
                `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(result) })}\n\ndata: ${JSON.stringify({ type: 'response.completed' })}\n\n`,
                { headers: { 'Content-Type': 'text/event-stream' } },
              );
            },
          )
        : await worker.default.fetch(new Request(request.url()), {});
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
    await page.locator('#session-settings').evaluate((details) => (details.open = true));
    await page.locator('#speech-glossary').fill('PixiJS, Kubernetes, PostgreSQL');
    await page.locator('#mic').click();
    await page.waitForFunction(() =>
      document.getElementById('status').textContent.includes('AI speech'),
    );
    assert.equal(calls.find((c) => c.role === 'transcription').payload.delay, 'medium');
    assert.deepEqual(calls.find((c) => c.role === 'transcription').payload.keywords, [
      'PixiJS',
      'Kubernetes',
      'PostgreSQL',
    ]);
    const sentence = 'Draw a launch team as a boat with two red sails.';
    await page.evaluate(
      (text) =>
        window.speechFixture.emit({
          type: 'conversation.item.input_audio_transcription.delta',
          item_id: 'turn-1',
          delta: text,
        }),
      sentence,
    );
    assert.equal(
      await page.locator('#transcript').inputValue(),
      sentence,
      'Interim words appear immediately',
    );
    await page.evaluate((text) => {
      window.speechFixture.emit({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'turn-1',
        transcript: text,
      });
      window.speechFixture.emit({
        type: 'input_audio_buffer.committed',
        item_id: 'turn-1',
        previous_item_id: null,
      });
    }, sentence);
    await page.waitForFunction(
      () => document.querySelectorAll('[data-freeform-scope]').length === 4,
    );
    assert.equal(
      invalidDrawingRepaired,
      true,
      'Invalid model geometry is repaired without interrupting speech.',
    );
    await page.waitForFunction(
      () =>
        Number(document.getElementById('component-memory-count').textContent.split(' ')[0]) >= 4,
    );
    assert.equal(await page.locator('#paint').getAttribute('data-freeform-motion'), 'true');
    await page.waitForFunction(() => !document.querySelector('[data-completed-drawing]'));
    const firstPixels = await page.locator('#paint').screenshot();
    await page.waitForTimeout(200);
    const secondPixels = await page.locator('#paint').screenshot();
    assert.ok(!firstPixels.equals(secondPixels), 'Flow particles change native Pixi pixels');
    await page.locator('#pause-motion').click();
    const still = await page.locator('#paint').screenshot();
    await page.waitForTimeout(180);
    assert.ok(
      still.equals(await page.locator('#paint').screenshot()),
      'Pause settles freeform motion',
    );
    const canonical = await page.locator('#visual').evaluate((svg) => {
      const copy = svg.cloneNode(true);
      for (const element of copy.querySelectorAll('[style]')) element.removeAttribute('style');
      return copy.innerHTML;
    });
    await clickCanvasMenu(page, '#toggle-theme');
    assert.equal(
      await page.locator('#visual').evaluate((svg) => {
        const copy = svg.cloneNode(true);
        for (const element of copy.querySelectorAll('[style]')) element.removeAttribute('style');
        return copy.innerHTML;
      }),
      canonical,
      'Theme preserves canonical drawings',
    );
    assert.ok(!still.equals(await page.locator('#paint').screenshot()));
    await page.screenshot({ path: path.join(artifacts, 'dark.png') });
    await clickCanvasMenu(page, '#toggle-theme');
    await page.screenshot({ path: path.join(artifacts, 'light.png') });
    await page.locator('#mute').click();
    assert.equal(await page.evaluate(() => window.speechFixture.peers[0].tracks[0].enabled), false);
    await page.evaluate(() =>
      window.speechFixture.emit({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'muted-noise',
        transcript: 'Do not draw these words',
      }),
    );
    assert.equal(await page.locator('#transcript').inputValue(), sentence);
    await page.locator('#mute').click();
    assert.equal(await page.evaluate(() => window.speechFixture.peers[0].tracks[0].enabled), true);
    assert.equal(
      await page.evaluate(() => window.speechFixture.peers.length),
      1,
      'Unmuting reuses the active connection',
    );
    await page.locator('#transcript').fill('Draw the same boat again.');
    await page.waitForFunction(() => document.querySelector('[data-freeform-scope="boat-copy"]'));
    assert.equal(reused, 1);
    assert.ok(wireBytes < expandedBytes / 2);
    assert.equal(
      await page.evaluate(() => window.speechFixture.peers[0].closed),
      true,
      'Manual correction closes the old ASR epoch',
    );
    assert.equal(
      await page.evaluate(() => window.speechFixture.captures[0].getTracks()[0].readyState),
      'ended',
    );
    await page.evaluate(() =>
      window.speechFixture.emit(
        {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'late',
          transcript: 'Old microphone result',
        },
        0,
      ),
    );
    assert.equal(await page.locator('#transcript').inputValue(), 'Draw the same boat again.');
    const clone = await page
      .locator('[data-freeform-scope="boat-copy"] [data-freeform-primitive]')
      .count();
    assert.equal(clone, boat.primitives.length);
    assert.equal(
      await page.locator('[data-freeform-scope="boat-copy"]').textContent(),
      await page.locator('[data-freeform-scope="product-boat"]').textContent(),
    );
    await page.waitForFunction(
      () => document.getElementById('painters-active').textContent === 'Ready',
    );
    const count = await page.locator('#component-memory-count').textContent();
    await page.reload();
    await page.waitForFunction(
      (expected) => document.getElementById('component-memory-count').textContent === expected,
      count,
    );
    await page.locator('#session-settings').evaluate((details) => (details.open = true));
    assert.equal(
      await page.locator('#speech-glossary').inputValue(),
      'PixiJS, Kubernetes, PostgreSQL',
    );
    const reviewStarted = new Promise((resolve) => (confirmReviewStarted = resolve));
    shouldHoldReview = true;
    await page.locator('#transcript').fill('Draw the same boat again.');
    await reviewStarted;
    const otherTab = await context.newPage();
    await otherTab.addInitScript(() => localStorage.setItem('davinci:onboarding-complete', 'yes'));
    await otherTab.goto('https://canvas.test/');
    await otherTab.waitForFunction(
      () => Number(document.getElementById('component-memory-count').textContent.split(' ')[0]) > 0,
    );
    await page.locator('#clear-visual-memory').click();
    await page.waitForFunction(() =>
      document.getElementById('component-memory-count').textContent.startsWith('0 '),
    );
    await otherTab.waitForFunction(() =>
      document.getElementById('component-memory-count').textContent.startsWith('0 '),
    );
    shouldHoldReview = false;
    releaseReview();
    await page.waitForFunction(
      () => document.getElementById('painters-active').textContent === 'Ready',
    );
    assert.ok(
      (await page.locator('#component-memory-count').textContent()).startsWith('0 '),
      'An older accepted review cannot repopulate forgotten memory',
    );
    await otherTab.close();
    await page.reload();
    await page.waitForTimeout(200);
    assert.ok((await page.locator('#component-memory-count').textContent()).startsWith('0 '));
    const nativeMotion = await page.evaluate(async () => {
      const { CanvasRenderer } = await import('/canvas.ts');
      const { PixiStage } = await import('/pixi-stage.ts');
      const { validateFreeformScene } = await import('/freeform.ts');
      const { sampleDrawingPath } = await import('/freeform-motion.ts');
      const host = document.createElement('div');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 500 300');
      svg.setAttribute('width', '500');
      svg.setAttribute('height', '300');
      host.append(svg);
      document.body.append(host);
      const renderer = new CanvasRenderer(svg, () => {});
      const stage = new PixiStage(svg, host, renderer);
      await stage.initializing;
      renderer.onDraw = () => stage.sync();
      const base = {
        id: 'shape',
        kind: 'rect',
        x: 40,
        y: 40,
        width: 60,
        height: 40,
        path: '',
        text: '',
        fill: '#669977',
        stroke: 'none',
        strokeWidth: 1,
        opacity: 1,
        fontSize: 0,
        fontFamily: 'sans',
        rotation: 0,
        motion: 'grow',
      };
      const path = {
        ...base,
        id: 'pen',
        kind: 'path',
        x: 0,
        y: 0,
        path: 'M 20 120 L 80 120 M 180 120 L 240 120',
        fill: 'none',
        stroke: '#669977',
        motion: 'draw',
      };
      const drawing = {
        id: 'test-drawing',
        label: 'Motion test',
        description: '',
        x: 0,
        y: 0,
        width: 400,
        height: 240,
        primitives: [base, path],
      };
      const paint = (value) => {
        renderer.paint(validateFreeformScene({ title: '', type: 'freeform', drawings: [value] }), {
          layout: 'freeform',
        });
        stage.app.ticker.stop();
      };
      const find = (id) =>
        stage.nodes
          .get('test-drawing')
          .freeformMotion.find((object) => object.freeformMotion.id === id);
      try {
        paint(drawing);
        stage.update(0);
        stage.app.ticker.stop();
        const entrance = { scale: find('shape').scale.x, alpha: find('shape').alpha };
        const canonical = await stage.captureDrawing(drawing);
        const pen = find('pen').freeformMotion;
        const points = pen.points;
        const penLifts = points.filter((point) => point.isMove).length;
        const avoidsGap = points.every((point) => point.x <= 80.01 || point.x >= 179.99);
        stage.update(1);
        const settled = { scale: find('shape').scale.x, alpha: find('shape').alpha };
        const laterCapture = await stage.captureDrawing(drawing);
        const next = {
          ...drawing,
          primitives: [{ ...base, x: 120, width: 120, motion: 'none' }, path],
        };
        paint(next);
        stage.update(0);
        stage.app.ticker.stop();
        const start = {
          x: find('shape').x + 120 * find('shape').scale.x,
          scale: find('shape').scale.x,
        };
        stage.update(0.16);
        const middle = find('shape').x + 120 * find('shape').scale.x;
        stage.setMotionPaused(true);
        stage.update(0);
        const end = {
          x: find('shape').x + 120 * find('shape').scale.x,
          scale: find('shape').scale.x,
        };
        const relative = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        relative.setAttribute('d', 'm 20 20 30 0 m 10 10 20 0');
        const sampled = sampleDrawingPath(relative);
        return {
          entrance,
          settled,
          start,
          middle,
          end,
          penLifts,
          avoidsGap,
          canonicalCapture: canonical.data_url === laterCapture.data_url,
          relativeEnd: sampled.at(-1),
        };
      } finally {
        renderer.clear();
        stage.dispose();
        host.remove();
      }
    });
    assert.equal(nativeMotion.entrance.scale, 0.82);
    assert.equal(nativeMotion.entrance.alpha, 0);
    assert.deepEqual(nativeMotion.settled, { scale: 1, alpha: 1 });
    assert.deepEqual(nativeMotion.start, { x: 40, scale: 0.5 });
    assert.ok(nativeMotion.middle > 40 && nativeMotion.middle < 120);
    assert.deepEqual(nativeMotion.end, { x: 120, scale: 1 });
    assert.equal(nativeMotion.penLifts, 2);
    assert.equal(nativeMotion.avoidsGap, true);
    assert.equal(nativeMotion.canonicalCapture, true);
    assert.equal(nativeMotion.relativeEnd.x, 80);
    assert.equal(nativeMotion.relativeEnd.y, 30);
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(artifacts, 'results.json'),
      JSON.stringify(
        {
          provider: 'fixture responses, real browser/Pixi/IndexedDB/audio tracks',
          calls: calls.length,
          reused,
          wireBytes,
          expandedBytes,
          nativeMotion,
          errors,
        },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify({
        checks:
          'AI transcript → drawing → review → remembered vectors → reuse; native animation and mute; reload/clear',
        reused,
        wireBytes,
        expandedBytes,
        errors,
      }),
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
