import { createUiStore } from '../client/ui/store.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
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
    return this.onclick?.({
      preventDefault() {},
    });
  }
  focus() {
    document.activeElement = this;
  }
}
const frame = (data) => 'data: ' + JSON.stringify(data) + '\n\n';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let fixtureId = 0;
async function fixture(t, fetcher) {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id))
      elements.set(id, new Element(id === 'visual' || id === 'cursor-overlay' ? 'svg' : 'div'));
    return elements.get(id);
  };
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
  globalThis.window = {
    SpeechRecognition: Speech,
  };
  globalThis.fetch = async (url, options) =>
    url === '/api/config'
      ? Response.json({
          configured: false,
          model: 'gpt-4.1-mini',
        })
      : url.startsWith('/api/traffic')
        ? Response.json({
            tracked: true,
            is_owner: false,
          })
        : fetcher(url, options);
  const ui = createUiStore();
  const { createCanvasController } = await import(
    '../client/canvas-controller.mjs?unit=' + fixtureId++
  );
  const controller = createCanvasController(ui),
    actions = controller.actions;
  t.after(async () => {
    await controller.dispose();
    Object.assign(globalThis, original);
  });
  await wait(0);
  return {
    get,
    speech,
    ui,
    actions,
  };
}
test('controller opens model settings and validates required credentials', async (t) => {
  const { get, ui, actions } = await fixture(t, () => {
    throw Error('No API call expected');
  });
  assert.equal(ui.getSnapshot().isReady, true);
  actions.openModelDialog();
  assert.equal(ui.getSnapshot().isModelDialogOpen, true);
  actions.closeModelDialog();
  assert.equal(ui.getSnapshot().isModelDialogOpen, false);
  actions.openModelDialog();
  await actions.connectModel();
  assert.equal(ui.getSnapshot().showModelFeedback, true);
  assert.match(ui.getSnapshot().modelFeedback, /Paste your OpenAI API key/);
  assert.equal(document.activeElement, get('key'));
  assert.equal(ui.getSnapshot().isModelDialogOpen, true);
});

test('connect shows a pending state, verifies access, and displays success even with an empty transcript', async (t) => {
  let finish,
    calls = 0;
  const { get, ui, actions } = await fixture(t, (url, options) => {
    assert.equal(url, '/api/connection');
    assert.equal(JSON.parse(options.body).sessionKey, 'test-session-key');
    calls++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  actions.openModelDialog();
  actions.setModelKey('test-session-key');
  const connection = actions.connectModel();
  assert.equal(ui.getSnapshot().isCheckingConnection, true);
  assert.match(ui.getSnapshot().connectButtonLabel, /Checking/);
  assert.match(ui.getSnapshot().modelFeedback, /available credit/);
  actions.connectModel();
  assert.equal(calls, 1);
  finish(
    Response.json({
      connected: true,
      model: 'gpt-4.1-mini',
    }),
  );
  await connection;
  assert.equal(ui.getSnapshot().modelKey, '');
  assert.equal(!ui.getSnapshot().isModelDialogOpen, true);
  assert.equal(!ui.getSnapshot().showModelNotice, false);
  assert.match(ui.getSnapshot().modelMessage, /Connected to gpt-4.1-mini/);
  assert.match(ui.getSnapshot().renderStatus, /READY TO LISTEN/);
  assert.equal(ui.getSnapshot().isCheckingConnection, false);
});
test('connect reports API rejection and network errors beside the button without clearing the key', async (t) => {
  let attempts = 0;
  const { get, ui, actions } = await fixture(t, async () => {
    if (++attempts === 1)
      return Response.json(
        {
          error: 'The API key was rejected. Reconnect with a valid key.',
        },
        {
          status: 401,
        },
      );
    throw new TypeError('network failure');
  });
  actions.openModelDialog();
  actions.setModelKey('invalid-test-key');
  await actions.connectModel();
  assert.equal(!ui.getSnapshot().isModelDialogOpen, false);
  assert.match(ui.getSnapshot().modelFeedback, /API key was rejected/);
  assert.equal(ui.getSnapshot().modelKey, 'invalid-test-key');
  assert.equal(ui.getSnapshot().isCheckingConnection, false);
  await actions.connectModel();
  assert.match(ui.getSnapshot().modelFeedback, /Could not reach/);
  assert.equal(!ui.getSnapshot().isModelDialogOpen, false);
});
test('canceling a connection prevents a late success from hiding a newly opened panel', async (t) => {
  let finish;
  const { get, ui, actions } = await fixture(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  actions.openModelDialog();
  actions.setModelKey('test-session-key');
  const connection = actions.connectModel();
  actions.closeModelDialog();
  actions.openModelDialog();
  finish(
    Response.json({
      connected: true,
      model: 'gpt-4.1-mini',
    }),
  );
  await connection;
  assert.equal(!ui.getSnapshot().isModelDialogOpen, false);
  assert.doesNotMatch(ui.getSnapshot().modelStatusLabel, /AI connected/);
  assert.equal(ui.getSnapshot().isCheckingConnection, false);
});
test('app distinguishes samples from inference, streams a scene, and ignores late speech after clear', async (t) => {
  let providerCalls = 0;
  const { get, speech, ui, actions } = await fixture(t, async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.sessionKey, 'test-session-key');
    if (url === '/api/connection')
      return Response.json({
        connected: true,
        model: 'gpt-4.1-mini',
      });
    assert.equal(url, '/api/scene');
    providerCalls++;
    const scene = {
      title: 'Meaning extracted by model',
      type: 'architecture',
      nodes: [
        {
          id: 'api',
          label: '<script>alert(1)</script>',
          kind: 'process',
          detail: '',
        },
        {
          id: 'database',
          label: 'Postgres',
          kind: 'database',
          detail: 'Persistent data',
        },
      ],
      edges: [
        {
          from: 'api',
          to: 'database',
          label: 'Stores',
        },
      ],
    };
    return new Response(
      frame({
        type: 'response.output_text.delta',
        delta: JSON.stringify(scene),
      }) +
        frame({
          type: 'response.completed',
        }),
    );
  });
  assert.equal(ui.getSnapshot().modelStatusLabel, 'Model setup required');
  actions.updateTranscript('A normal discussion about APIs and databases');
  assert.equal(providerCalls, 0);
  assert.match(ui.getSnapshot().renderStatus, /CONNECT A MODEL/);
  actions.showExample(0);
  assert.equal(ui.getSnapshot().visualCount, '6 components · 5 connections');
  assert.match(ui.getSnapshot().renderStatus, /SAMPLE DIAGRAM/);
  actions.setModelKey('test-session-key');
  await actions.connectModel();
  assert.equal(ui.getSnapshot().modelKey, '');
  actions.updateTranscript('The API stores data in Postgres');
  await wait(410);
  assert.equal(providerCalls, 1);
  assert.equal(ui.getSnapshot().title, 'Meaning extracted by model');
  assert.equal(ui.getSnapshot().visualCount, '2 components · 1 connection');
  function collect(element) {
    return [element, ...element.children.flatMap(collect)];
  }
  const rendered = collect(get('visual'));
  assert.ok(rendered.some((e) => e.tag === 'text' && e.textContent.includes('<script>')));
  assert.ok(!rendered.some((e) => e.tag === 'script'));
  actions.toggleMicrophone();
  assert.equal(speech.starts, 1);
  const result = (text, final = false) => ({
    results: [
      Object.assign(
        [
          {
            transcript: text,
          },
        ],
        {
          isFinal: final,
        },
      ),
    ],
  });
  speech.onresult(result('hello'));
  speech.onresult(result('hello world'));
  assert.equal(ui.getSnapshot().transcript, 'The API stores data in Postgres  hello world');
  actions.clearCanvas();
  speech.onresult(result('a late final', true));
  assert.equal(ui.getSnapshot().transcript, '');
  assert.equal(ui.getSnapshot().visualCount, '0 components · 0 connections');
  await wait(400);
  assert.equal(speech.starts, 1);
  assert.equal(providerCalls, 1);
});
test('mute blocks late speech, survives a quick unmute, and resumes without duplicating or clearing the discussion', async (t) => {
  let sceneCalls = 0;
  const { get, speech, ui, actions } = await fixture(t, async (url) => {
    if (url === '/api/connection')
      return Response.json({
        connected: true,
        model: 'gpt-4.1-mini',
      });
    sceneCalls++;
    const scene = {
      title: 'A useful thought',
      type: 'flow',
      nodes: [
        {
          id: 'api',
          label: 'API',
          kind: 'process',
          detail: '',
        },
      ],
      edges: [],
    };
    return new Response(
      frame({
        type: 'response.output_text.delta',
        delta: JSON.stringify(scene),
      }) +
        frame({
          type: 'response.completed',
        }),
    );
  });
  actions.setModelKey('test-key');
  await actions.connectModel();
  const result = (text) => ({
    results: [
      Object.assign(
        [
          {
            transcript: text,
          },
        ],
        {
          isFinal: true,
        },
      ),
    ],
  });
  actions.toggleMicrophone();
  speech.onresult(result('The API processes a request.'));
  await wait(410);
  const transcript = ui.getSnapshot().transcript,
    visual = [...get('visual').children];
  assert.equal(sceneCalls, 1);
  assert.equal(ui.getSnapshot().isMuteDisabled, false);
  speech.deferEnd = true;
  actions.toggleMute();
  assert.equal(speech.stops, 1);
  assert.equal(String(ui.getSnapshot().isMicrophoneMuted), 'true');
  assert.equal(ui.getSnapshot().isMicrophoneMuted ? 'Unmute' : 'Mute', 'Unmute');
  assert.match(ui.getSnapshot().microphoneStatus, /Microphone muted/);
  speech.onresult(result('Private words while muted'));
  assert.equal(ui.getSnapshot().transcript, transcript);
  assert.deepEqual(get('visual').children, visual);
  actions.toggleMute();
  assert.equal(speech.starts, 1, 'Wait for the previous recognition session to end');
  speech.onresult(result('A late result from the old session'));
  assert.equal(
    ui.getSnapshot().transcript,
    transcript,
    'Rapid unmute cannot admit an old session result',
  );
  speech.end();
  await wait(330);
  assert.equal(speech.starts, 2);
  assert.equal(String(ui.getSnapshot().isMicrophoneMuted), 'false');
  assert.equal(sceneCalls, 1);
  speech.onresult(result('Then it sends an email.'));
  await wait(410);
  assert.equal(ui.getSnapshot().transcript, transcript + ' Then it sends an email.');
  assert.equal(sceneCalls, 2);
  actions.toggleMute();
  actions.clearCanvas();
  assert.equal(ui.getSnapshot().transcript, '');
  assert.equal(ui.getSnapshot().isMuteDisabled, true);
  assert.equal(String(ui.getSnapshot().isMicrophoneMuted), 'false');
});
