import test from 'node:test';
import assert from 'node:assert/strict';

class Element {
  constructor(tag = 'div') { this.tag = tag; this.attributes = {}; this.children = []; this.value = ''; this.textContent = ''; this.hidden = false; this.dataset = {}; this.listeners = {}; this.classes = new Set(); this.classList = { toggle: (name, force) => { const next = force ?? !this.classes.has(name); if (next) this.classes.add(name); else this.classes.delete(name); return next; }, remove: name => this.classes.delete(name), contains: name => this.classes.has(name) }; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(type, handler) { this.listeners[type] = handler; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  cloneNode() { return this; }
  click() { this.onclick?.(); }
}
const frame = data => 'data: ' + JSON.stringify(data) + '\n\n';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('app distinguishes samples from inference, streams a scene, and ignores late speech after clear', async () => {
  const elements = new Map(), get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  let speech, providerCalls = 0;
  class Speech { constructor() { speech = this; this.starts = 0; } start() { this.starts++; this.onstart?.(); } stop() { this.onend?.(); } }
  globalThis.document = { getElementById: get, createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), querySelectorAll: () => [], addEventListener() {}, body: new Element('body') };
  globalThis.window = { SpeechRecognition: Speech };
  globalThis.fetch = async (url, options) => {
    if (url === '/api/config') return Response.json({ configured: false, model: 'gpt-4.1-mini' });
    assert.equal(url, '/api/scene');
    const body = JSON.parse(options.body); assert.equal(body.sessionKey, 'test-session-key'); providerCalls++;
    const scene = { title: 'Meaning extracted by model', type: 'architecture', nodes: [{ id: 'api', label: '<script>alert(1)</script>', kind: 'process', detail: '' }, { id: 'database', label: 'Postgres', kind: 'database', detail: 'Persistent data' }], edges: [{ from: 'api', to: 'database', label: 'Stores' }] };
    return new Response(frame({ type: 'response.output_text.delta', delta: JSON.stringify(scene) }) + frame({ type: 'response.completed' }));
  };
  await import('../client/app.js'); await wait(0);
  assert.equal(get('mode').textContent, 'Model setup required');
  get('transcript').value = 'A normal discussion about APIs and databases'; get('transcript').listeners.input();
  assert.equal(providerCalls, 0); assert.match(get('render-status').textContent, /CONNECT A MODEL/);
  get('examples').children[0].click();
  assert.equal(get('count').textContent, '6 components · 5 connections'); assert.match(get('render-status').textContent, /SAMPLE DIAGRAM/);
  get('key').value = 'test-session-key'; get('model').value = 'gpt-4.1-mini'; get('connect').click(); assert.equal(get('key').value, '');
  get('transcript').value = 'The API stores data in Postgres'; get('transcript').listeners.input(); await wait(410);
  assert.equal(providerCalls, 1); assert.equal(get('canvas-title').textContent, 'Meaning extracted by model'); assert.equal(get('count').textContent, '2 components · 1 connection');
  function collect(element) { return [element, ...element.children.flatMap(collect)]; }
  const rendered = collect(get('visual')); assert.ok(rendered.some(e => e.tag === 'text' && e.textContent.includes('<script>'))); assert.ok(!rendered.some(e => e.tag === 'script'));
  get('mic').click(); assert.equal(speech.starts, 1);
  const result = (text, final = false) => ({ results: [Object.assign([{ transcript: text }], { isFinal: final })] });
  speech.onresult(result('hello')); speech.onresult(result('hello world')); assert.equal(get('transcript').value, 'The API stores data in Postgres  hello world');
  get('clear').click(); speech.onresult(result('a late final', true));
  assert.equal(get('transcript').value, ''); assert.equal(get('count').textContent, '0 components · 0 connections'); await wait(400); assert.equal(speech.starts, 1); assert.equal(providerCalls, 1);
  delete globalThis.window; delete globalThis.document;
});
