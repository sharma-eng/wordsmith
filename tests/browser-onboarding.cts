const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const artifacts = '/workspace/artifacts/davinci-onboarding';
fs.mkdirSync(artifacts, { recursive: true });

(async () => {
  const worker = await import(pathToFileURL(path.join(root, 'dist/server/index.js')).href);
  const scene = JSON.parse(fs.readFileSync(path.join(__dirname, 'theme-scene.json')));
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
  let lastPage;
  let lastErrors = [];
  let passed = false;

  async function scenario({ denied = false, mobile = false, reduced = false, dark = false } = {}) {
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
      colorScheme: dark ? 'dark' : 'light',
      reducedMotion: reduced ? 'reduce' : 'no-preference',
    });
    const page = await context.newPage();
    const errors = [];
    lastPage = page;
    lastErrors = errors;
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(
      ({ denied }) => {
        localStorage.setItem('wordsmith-speech-provider', 'browser');
        window.introFixture = { denied, microphones: [], contexts: [], calls: [], phases: [] };
        document.addEventListener(
          'DOMContentLoaded',
          () => {
            new MutationObserver(() => {
              window.introFixture.phases.push({
                phase: document.documentElement.dataset.onboarding,
                time: performance.now(),
              });
            }).observe(document.documentElement, {
              attributes: true,
              attributeFilter: ['data-onboarding'],
            });
          },
          { once: true },
        );
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            async getUserMedia() {
              if (window.introFixture.denied)
                throw new DOMException('Denied for this test', 'NotAllowedError');
              const audio = new AudioContext();
              const tone = audio.createOscillator();
              const gain = audio.createGain();
              const destination = audio.createMediaStreamDestination();
              tone.frequency.value = 190;
              gain.gain.value = 0.08;
              tone.connect(gain).connect(destination);
              tone.start();
              // A permission-only capture does not require speaker autoplay.
              // The explicit start button resumes the synthetic input below.
              void audio.resume();
              window.introFixture.contexts.push(audio);
              window.introFixture.microphones.push(destination.stream);
              return destination.stream;
            },
          },
        });
        window.SpeechRecognition = class {
          constructor() {
            window.introFixture.speech = this;
          }
          start() {
            this.onstart?.();
          }
          stop() {
            this.onend?.();
          }
          emit(text) {
            const result = [{ transcript: text }];
            result.isFinal = false;
            this.onresult({ resultIndex: 0, results: [result] });
          }
        };
        const originalFetch = window.fetch;
        window.fetch = function (url, options) {
          if (!['/api/scene', '/api/refine', '/api/review'].includes(url))
            return originalFetch.apply(this, arguments);
          const call = {
            url,
            body: JSON.parse(options.body),
            time: performance.now(),
            closed: false,
          };
          window.introFixture.calls.push(call);
          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  call.controller = controller;
                },
                cancel() {
                  call.closed = true;
                },
              }),
              { headers: { 'Content-Type': 'text/event-stream', 'X-Model': 'gpt-6.2-sol' } },
            ),
          );
        };
        window.introFixture.send = (text, finish = false) => {
          const call = window.introFixture.calls.find(
            (call) => call.url === '/api/scene' && !call.closed,
          );
          const frame = (value) =>
            new TextEncoder().encode('data: ' + JSON.stringify(value) + '\n\n');
          call.controller.enqueue(frame({ type: 'response.output_text.delta', delta: text }));
          if (finish) {
            call.controller.enqueue(frame({ type: 'response.completed' }));
            call.controller.close();
            call.closed = true;
          }
        };
      },
      { denied },
    );
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== 'https://canvas.test') return route.abort();
      const native = new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(request.method() === 'POST' ? { body: request.postData() } : {}),
      });
      const response = url.pathname.startsWith('/api/')
        ? await worker.handleRequest(native, {
            OPENAI_API_KEY: 'onboarding-fixture',
            CANVAS_OWNER_EMAIL: 'owner@example.test',
          })
        : await worker.default.fetch(native, {});
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    await page.goto('https://canvas.test/');
    return { page, context, errors };
  }

  async function drawFirstMark(page) {
    await page.waitForFunction(() =>
      window.introFixture.calls.some((call) => call.url === '/api/scene'),
    );
    const patch = JSON.stringify({
      action: 'update',
      title: 'Your first idea',
      drawings: [scene.drawings[0]],
      remove_ids: [],
      focus_ids: [scene.drawings[0].id],
    });
    const primitive = JSON.stringify(scene.drawings[0].primitives[0]);
    const split = patch.indexOf(primitive) + primitive.length;
    await page.evaluate((text) => window.introFixture.send(text), patch.slice(0, split));
    await page.waitForFunction(() => document.querySelector('[data-freeform-primitive]'));
    return () => page.evaluate((text) => window.introFixture.send(text, true), patch.slice(split));
  }

  try {
    const desktop = await scenario();
    const { page } = desktop;
    await page.waitForFunction(() => document.documentElement.dataset.onboarding === 'intro');
    assert.equal(
      await page.evaluate(() => window.introFixture.calls.length),
      0,
      'Permission preparation must not send speech or model requests',
    );
    assert.equal(
      await page.evaluate(() =>
        window.introFixture.microphones.every((stream) =>
          stream.getTracks().every((track) => track.readyState === 'ended'),
        ),
      ),
      true,
      'The permission-only microphone lease is released',
    );
    await page.waitForTimeout(2100);
    await page.screenshot({ path: path.join(artifacts, 'intro-light.png') });
    await page.locator('#start-first-thought').click();
    await page.waitForFunction(() => document.body.classList.contains('is-listening'));
    await page.waitForFunction(
      () => Number(document.getElementById('speech-waveform').dataset.energy) > 0.02,
    );
    await page.evaluate(() =>
      window.introFixture.speech.emit('Draw a sailboat with two red sails'),
    );
    await page.waitForFunction(() => document.documentElement.dataset.onboarding === 'words');
    const finish = await drawFirstMark(page);
    await page.waitForTimeout(750);
    await page.screenshot({ path: path.join(artifacts, 'first-words-light.png') });
    assert.equal(await page.locator('#first-transcript').isVisible(), true);
    assert.equal(
      await page
        .locator('.first-word')
        .first()
        .evaluate((element) => getComputedStyle(element).opacity),
      '1',
    );
    assert.equal(
      (await page.locator('[data-freeform-primitive]').count()) > 0,
      true,
      'The painter streams real primitives while the words stay centered',
    );
    await finish();
    await page.waitForFunction(() => document.documentElement.dataset.onboarding === 'off', null, {
      timeout: 12000,
    });
    const phases = await page.evaluate(() => window.introFixture.phases);
    const reading = phases.find((entry) => entry.phase === 'words');
    const moving = phases.find((entry) => entry.phase === 'moving');
    assert.ok(
      moving.time - reading.time >= 3950,
      'The words get the full four-second reading beat',
    );
    assert.ok(moving.time - reading.time < 6000, 'A ready canvas hands off without an extra delay');
    assert.equal(await page.locator('#transcript-panel').getAttribute('data-compact'), 'true');
    assert.equal(
      await page.locator('#toggle-theme').isVisible(),
      false,
      'Canvas controls stay behind one menu',
    );
    assert.equal(
      await page.locator('#painters-active').isVisible(),
      false,
      'No working-count badge is shown',
    );
    await page.screenshot({ path: path.join(artifacts, 'canvas-light.png') });
    await page.getByRole('button', { name: 'Expand transcript and painters', exact: true }).click();
    assert.equal(await page.locator('#transcript-panel').getAttribute('data-compact'), 'false');
    await page.getByRole('button', { name: 'Minimize transcript', exact: true }).click();
    assert.equal(await page.locator('#transcript-panel').getAttribute('data-compact'), 'true');
    const longTranscript =
      'Draw a sailboat with two red sails. ' +
      'The river flows through the valley beside our boat. '.repeat(55);
    await page.evaluate((text) => window.introFixture.speech.emit(text), longTranscript);
    await page.waitForFunction(() => {
      const text = document.getElementById('transcript');
      return text.scrollTop > 0 && text.scrollHeight - text.scrollTop - text.clientHeight < 5;
    });
    await page.locator('#mute').click();
    await page.waitForFunction(
      () => document.getElementById('speech-waveform').dataset.energy === '0',
    );
    assert.equal(
      await page.evaluate(() =>
        window.introFixture.microphones.every((stream) =>
          stream.getTracks().every((track) => track.readyState === 'ended'),
        ),
      ),
      true,
      'Muting releases the visualizer microphone',
    );
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.model === 'connected');
    assert.equal(
      await page.locator('.introduction').count(),
      0,
      'Returning visitors go directly to the canvas',
    );
    assert.equal(
      await page.evaluate(() => window.introFixture.microphones.length),
      0,
      'Returning visitors are not asked for microphone access automatically',
    );
    assert.deepEqual(desktop.errors, []);
    await desktop.context.close();

    const slow = await scenario({ reduced: true });
    await slow.page.waitForFunction(() => document.documentElement.dataset.onboarding === 'intro');
    await slow.page.locator('#start-first-thought').click();
    await slow.page.evaluate(() =>
      window.introFixture.speech.emit('Draw a sailboat with two red sails'),
    );
    await slow.page.waitForTimeout(4300);
    assert.equal(
      await slow.page.evaluate(() => document.documentElement.dataset.onboarding),
      'words',
      'A slow model never reveals an empty canvas',
    );
    await drawFirstMark(slow.page);
    await slow.page.waitForFunction(() => document.documentElement.dataset.onboarding === 'off');
    assert.deepEqual(slow.errors, []);
    await slow.context.close();

    const denied = await scenario({ denied: true });
    await denied.page.getByText('Microphone access wasn’t granted.', { exact: false }).waitFor();
    assert.equal(await denied.page.evaluate(() => window.introFixture.calls.length), 0);
    await denied.page.getByRole('button', { name: 'Start with text', exact: true }).click();
    await denied.page.waitForFunction(() => document.documentElement.dataset.onboarding === 'off');
    assert.equal(
      await denied.page
        .locator('#transcript')
        .evaluate((element) => element === document.activeElement),
      true,
    );
    assert.deepEqual(denied.errors, []);
    await denied.context.close();

    const mobile = await scenario({ mobile: true, dark: true });
    await mobile.page.waitForFunction(
      () => document.documentElement.dataset.onboarding === 'intro',
    );
    await mobile.page.waitForTimeout(2100);
    await mobile.page.screenshot({ path: path.join(artifacts, 'intro-mobile-dark.png') });
    await mobile.page.locator('#start-first-thought').click();
    await mobile.page.evaluate(() =>
      window.introFixture.speech.emit('Draw a sailboat with two red sails'),
    );
    await mobile.page.waitForFunction(
      () => document.documentElement.dataset.onboarding === 'words',
    );
    await mobile.page.waitForTimeout(750);
    await mobile.page.screenshot({ path: path.join(artifacts, 'first-words-mobile-dark.png') });
    await drawFirstMark(mobile.page);
    await mobile.page.waitForFunction(
      () => document.documentElement.dataset.onboarding === 'off',
      null,
      { timeout: 12000 },
    );
    const rail = await mobile.page.locator('#transcript-panel').boundingBox();
    assert.ok(
      rail.x > 390 / 3 && rail.x + rail.width <= 390 && rail.height < 844 / 2,
      'The mobile caption rail leaves the canvas visible',
    );
    await mobile.page.setViewportSize({ width: 1180, height: 844 });
    await mobile.page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await mobile.page.locator('#transcript-panel').isVisible(),
      true,
      'The compact rail stays open across viewport changes',
    );
    await mobile.page.screenshot({ path: path.join(artifacts, 'canvas-mobile-dark.png') });
    assert.deepEqual(mobile.errors, []);
    await mobile.context.close();
    fs.writeFileSync(
      path.join(artifacts, 'validation.json'),
      JSON.stringify(
        {
          passed: true,
          permissionOnlyCaptureReleased: true,
          requestsStartWithSpeech: true,
          timedHandoff: true,
          waitsForRealDrawing: true,
          actualAudioWaveform: true,
          muteReleasesCapture: true,
          autoScroll: true,
          deniedPermissionTextFallback: true,
          returningVisitorsSkip: true,
          reducedMotion: true,
          mobileDarkMode: true,
        },
        null,
        2,
      ),
    );
    console.log(
      'PASS first-use permission, brand reveal, live words, four-second handoff, early streamed drawing, real waveform, mute cleanup, auto-scroll, denial fallback, returning visitors, reduced motion, and mobile dark mode. Model streams and recognition are controlled test fixtures; waveform uses an actual Web Audio test signal.',
    );
    passed = true;
  } finally {
    if (!passed && lastPage && !lastPage.isClosed()) {
      await lastPage.screenshot({ path: path.join(artifacts, 'failure.png') }).catch(() => {});
      console.error(
        JSON.stringify(
          await lastPage
            .evaluate(() => ({
              phase: document.documentElement.dataset.onboarding,
              body: document.body.innerText.slice(0, 1400),
              microphones: window.introFixture?.microphones.length,
              audioContexts: window.introFixture?.contexts.map((context) => context.state),
            }))
            .catch(() => ({})),
          null,
          2,
        ),
      );
      console.error('Page errors:', lastErrors);
    }
    await browser.close();
  }
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
