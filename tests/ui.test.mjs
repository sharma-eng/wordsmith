import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

class Element {
  constructor(tag = 'div') {
    this.tag = tag;
    this.attributes = {};
    this.children = [];
    this.value = '';
    this.textContent = '';
    this.hidden = false;
    this.dataset = {};
    this.listeners = {};
    this.classes = new Set();
    this.classList = {
      add: (name) => this.classes.add(name),
      toggle: (name, force) => {
        const next = force ?? !this.classes.has(name);
        if (next) this.classes.add(name);
        else this.classes.delete(name);
        return next;
      },
      remove: (name) => this.classes.delete(name),
      contains: (name) => this.classes.has(name),
    };
  }
  setAttribute(key, value) {
    this.attributes[key] = String(value);
  }
  getAttribute(key) {
    return this.attributes[key] ?? null;
  }
  hasAttribute(key) {
    return Object.hasOwn(this.attributes, key);
  }
  append(...children) {
    for (const child of children) {
      child.remove();
      child.parentElement = this;
      this.children.push(child);
    }
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }
  replaceChildren(...children) {
    for (const child of [...this.children]) child.remove();
    this.append(...children);
  }
  addEventListener(type, handler) {
    this.listeners[type] = handler;
  }
  cloneNode() {
    return this;
  }
  click() {
    return this.onclick?.({ preventDefault() {} });
  }
  focus() {
    document.activeElement = this;
  }
}
const frame = (data) => 'data: ' + JSON.stringify(data) + '\n\n';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let fixtureId = 0;
async function fixture(t, fetcher, { bundled = false } = {}) {
  const html = fs.readFileSync(new URL('../client/index.html', import.meta.url), 'utf8'),
    elements = new Map();
  for (const match of html.matchAll(/<([a-z]+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const element = new Element(match[1]);
    element.hidden = /\shidden(?:\s|>)/.test(match[0]);
    const value = /\bvalue="([^"]*)"/.exec(match[0]);
    if (value) element.value = value[1];
    elements.set(match[2], element);
  }
  const get = (id) => elements.get(id) || null;
  let speech;
  class Speech {
    constructor() {
      speech = this;
      this.starts = 0;
      this.stops = 0;
    }
    start() {
      this.starts++;
      this.onstart?.();
    }
    stop() {
      this.stops++;
      if (!this.deferEnd) this.end();
    }
    end() {
      this.onend?.();
    }
  }
  const original = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch,
  };
  globalThis.document = {
    getElementById: get,
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelectorAll: () => [],
    addEventListener() {},
    body: new Element('body'),
    activeElement: null,
  };
  globalThis.window = { SpeechRecognition: Speech };
  globalThis.fetch = async (url, options) =>
    url === '/api/config'
      ? Response.json({ configured: false, model: 'gpt-4.1-mini' })
      : url.startsWith('/api/traffic')
        ? Response.json({ tracked: true, is_owner: false })
        : fetcher(url, options);
  t.after(() => {
    get('clear')?.click();
    Object.assign(globalThis, original);
  });
  if (bundled) {
    const worker = await import('../dist/server/index.js?ui=' + fixtureId++);
    const response = await worker.default.fetch(new Request('https://canvas.example/app.js'), {});
    const bundle = await response.text();
    assert.doesNotMatch(bundle, /^import /m);
    vm.runInThisContext(bundle, { filename: 'served-app.js' });
  } else await import('../client/app.js?ui=' + fixtureId++);
  await wait(0);
  return { get, speech };
}

test('served non-module bundle opens model settings without native dialog support', async (t) => {
  const { get } = await fixture(
    t,
    () => {
      throw Error('No API call expected');
    },
    { bundled: true },
  );
  assert.equal(get('app-starting').hidden, true);
  get('setup-model').click();
  assert.equal(get('config').hidden, false);
  assert.equal(document.activeElement, get('key'));
  get('close-connection').click();
  assert.equal(get('config').hidden, true);
  get('settings').click();
  assert.equal(get('config').hidden, false);
  await get('connect').click();
  assert.equal(get('connection-feedback').hidden, false);
  assert.match(get('connection-feedback').textContent, /Paste your OpenAI API key/);
  assert.equal(document.activeElement, get('key'));
  assert.equal(get('config').hidden, false);
});

test('connect shows a pending state, verifies access, and displays success even with an empty transcript', async (t) => {
  let finish,
    calls = 0;
  const { get } = await fixture(t, (url, options) => {
    assert.equal(url, '/api/connection');
    assert.equal(JSON.parse(options.body).sessionKey, 'test-session-key');
    calls++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  get('settings').click();
  get('key').value = 'test-session-key';
  const connection = get('connect').click();
  assert.equal(get('connect').disabled, true);
  assert.match(get('connect').textContent, /Checking/);
  assert.match(get('connection-feedback').textContent, /available credit/);
  get('connection-form').listeners.submit({ preventDefault() {} });
  assert.equal(calls, 1);
  finish(Response.json({ connected: true, model: 'gpt-4.1-mini' }));
  await connection;
  assert.equal(get('key').value, '');
  assert.equal(get('config').hidden, true);
  assert.equal(get('model-notice').hidden, false);
  assert.match(get('model-message').textContent, /Connected to gpt-4.1-mini/);
  assert.match(get('render-status').textContent, /READY TO LISTEN/);
  assert.equal(get('connect').disabled, false);
});

test('connect reports API rejection and network errors beside the button without clearing the key', async (t) => {
  let attempts = 0;
  const { get } = await fixture(t, async () => {
    if (++attempts === 1)
      return Response.json(
        { error: 'The API key was rejected. Reconnect with a valid key.' },
        { status: 401 },
      );
    throw new TypeError('network failure');
  });
  get('settings').click();
  get('key').value = 'invalid-test-key';
  await get('connect').click();
  assert.equal(get('config').hidden, false);
  assert.match(get('connection-feedback').textContent, /API key was rejected/);
  assert.equal(get('key').value, 'invalid-test-key');
  assert.equal(get('connect').disabled, false);
  await get('connection-form').listeners.submit({ preventDefault() {} });
  assert.match(get('connection-feedback').textContent, /Could not reach/);
  assert.equal(get('config').hidden, false);
});

test('canceling a connection prevents a late success from hiding a newly opened panel', async (t) => {
  let finish;
  const { get } = await fixture(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  get('settings').click();
  get('key').value = 'test-session-key';
  const connection = get('connect').click();
  get('close-connection').click();
  get('settings').click();
  finish(Response.json({ connected: true, model: 'gpt-4.1-mini' }));
  await connection;
  assert.equal(get('config').hidden, false);
  assert.doesNotMatch(get('mode').textContent, /AI connected/);
  assert.equal(get('connect').disabled, false);
});

test('app distinguishes samples from inference, streams a scene, and ignores late speech after clear', async (t) => {
  let providerCalls = 0;
  const { get, speech } = await fixture(t, async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.sessionKey, 'test-session-key');
    if (url === '/api/connection') return Response.json({ connected: true, model: 'gpt-4.1-mini' });
    assert.equal(url, '/api/scene');
    providerCalls++;
    const scene = {
      title: 'Meaning extracted by model',
      type: 'architecture',
      nodes: [
        { id: 'api', label: '<script>alert(1)</script>', kind: 'process', detail: '' },
        { id: 'database', label: 'Postgres', kind: 'database', detail: 'Persistent data' },
      ],
      edges: [{ from: 'api', to: 'database', label: 'Stores' }],
    };
    return new Response(
      frame({ type: 'response.output_text.delta', delta: JSON.stringify(scene) }) +
        frame({ type: 'response.completed' }),
    );
  });
  assert.equal(get('mode').textContent, 'Model setup required');
  get('transcript').value = 'A normal discussion about APIs and databases';
  get('transcript').listeners.input();
  assert.equal(providerCalls, 0);
  assert.match(get('render-status').textContent, /CONNECT A MODEL/);
  get('examples').children[0].click();
  assert.equal(get('count').textContent, '6 components · 5 connections');
  assert.match(get('render-status').textContent, /SAMPLE DIAGRAM/);
  get('key').value = 'test-session-key';
  await get('connect').click();
  assert.equal(get('key').value, '');
  get('transcript').value = 'The API stores data in Postgres';
  get('transcript').listeners.input();
  await wait(410);
  assert.equal(providerCalls, 1);
  assert.equal(get('canvas-title').textContent, 'Meaning extracted by model');
  assert.equal(get('count').textContent, '2 components · 1 connection');
  function collect(element) {
    return [element, ...element.children.flatMap(collect)];
  }
  const rendered = collect(get('visual'));
  assert.ok(rendered.some((e) => e.tag === 'text' && e.textContent.includes('<script>')));
  assert.ok(!rendered.some((e) => e.tag === 'script'));
  get('mic').click();
  assert.equal(speech.starts, 1);
  const result = (text, final = false) => ({
    results: [Object.assign([{ transcript: text }], { isFinal: final })],
  });
  speech.onresult(result('hello'));
  speech.onresult(result('hello world'));
  assert.equal(get('transcript').value, 'The API stores data in Postgres  hello world');
  get('clear').click();
  speech.onresult(result('a late final', true));
  assert.equal(get('transcript').value, '');
  assert.equal(get('count').textContent, '0 components · 0 connections');
  await wait(400);
  assert.equal(speech.starts, 1);
  assert.equal(providerCalls, 1);
});

test('mute blocks late speech, survives a quick unmute, and resumes without duplicating or clearing the discussion', async (t) => {
  let sceneCalls = 0;
  const { get, speech } = await fixture(t, async (url) => {
    if (url === '/api/connection') return Response.json({ connected: true, model: 'gpt-4.1-mini' });
    sceneCalls++;
    const scene = {
      title: 'A useful thought',
      type: 'flow',
      nodes: [{ id: 'api', label: 'API', kind: 'process', detail: '' }],
      edges: [],
    };
    return new Response(
      frame({ type: 'response.output_text.delta', delta: JSON.stringify(scene) }) +
        frame({ type: 'response.completed' }),
    );
  });
  get('key').value = 'test-key';
  await get('connect').click();
  const result = (text) => ({
    results: [Object.assign([{ transcript: text }], { isFinal: true })],
  });
  get('mic').click();
  speech.onresult(result('The API processes a request.'));
  await wait(410);
  const transcript = get('transcript').value,
    visual = [...get('visual').children];
  assert.equal(sceneCalls, 1);
  assert.equal(get('mute').disabled, false);
  speech.deferEnd = true;
  get('mute').click();
  assert.equal(speech.stops, 1);
  assert.equal(get('mute').attributes['aria-pressed'], 'true');
  assert.equal(get('mute-label').textContent, 'Unmute');
  assert.match(get('status').textContent, /Microphone muted/);
  speech.onresult(result('Private words while muted'));
  assert.equal(get('transcript').value, transcript);
  assert.deepEqual(get('visual').children, visual);
  get('mute').click();
  assert.equal(speech.starts, 1, 'Wait for the previous recognition session to end');
  speech.onresult(result('A late result from the old session'));
  assert.equal(
    get('transcript').value,
    transcript,
    'Rapid unmute cannot admit an old session result',
  );
  speech.end();
  await wait(330);
  assert.equal(speech.starts, 2);
  assert.equal(get('mute').attributes['aria-pressed'], 'false');
  assert.equal(sceneCalls, 1);
  speech.onresult(result('Then it sends an email.'));
  await wait(410);
  assert.equal(get('transcript').value, transcript + ' Then it sends an email.');
  assert.equal(sceneCalls, 2);
  get('mute').click();
  get('clear').click();
  assert.equal(get('transcript').value, '');
  assert.equal(get('mute').disabled, true);
  assert.equal(get('mute').attributes['aria-pressed'], 'false');
});
