import { validateScene, partialScene, positionScene } from './scene.mjs';
import { LiveEngine, consumeResponses } from './live-engine.mjs';

const $ = id => document.getElementById(id), NS = 'http://www.w3.org/2000/svg';
const empty = () => ({ title: 'Untitled thought', type: 'flow', nodes: [], edges: [] });
let scene = empty(), committed = empty(), layout = 'auto', history = [], sessionKey = '', serverReady = false, connectionSource = 'none', model = 'gpt-4.1-mini';
let demoTimer = null, listening = false, recognition, speechBase = '', sessionFinal = '', speechActive = false, restarting = null, restartOnEnd = false;
let modelError = false, connectionBusy = false, connectionAttempt = 0, connectionController = null, connectionFocus = null;
let sampleMode = false, generationStart = 0, firstComponent = false, fitted = { width: 1100, height: 660 }, zoom = 1;
let panX = 0, panY = 0, drag = null;

const examples = [
  { label: 'System architecture', text: 'We have a frontend that calls an API. The API writes to Postgres and publishes events to a queue. A worker consumes the queue and sends emails.', scene: { title: 'An event-driven application', type: 'architecture', nodes: [
    { id: 'frontend', label: 'Frontend', kind: 'actor', detail: 'User-facing application' },
    { id: 'api', label: 'API', kind: 'process', detail: 'Handles application requests' },
    { id: 'postgres', label: 'Postgres', kind: 'database', detail: 'Application data' },
    { id: 'queue', label: 'Event queue', kind: 'queue', detail: 'Asynchronous events' },
    { id: 'worker', label: 'Worker', kind: 'process', detail: 'Background processing' },
    { id: 'email', label: 'Email', kind: 'process', detail: 'Outbound messages' }
  ], edges: [ { from: 'frontend', to: 'api', label: 'Calls' }, { from: 'api', to: 'postgres', label: 'Writes' }, { from: 'api', to: 'queue', label: 'Publishes' }, { from: 'queue', to: 'worker', label: 'Consumes' }, { from: 'worker', to: 'email', label: 'Sends' } ] } },
  { label: 'A branching idea', text: 'Our product launch has four workstreams: Research, Design, Engineering, and Marketing.', scene: { title: 'A shared plan for launch', type: 'mindmap', nodes: [
    { id: 'launch', label: 'Product launch', kind: 'process', detail: '' }, { id: 'research', label: 'Research', kind: 'note', detail: '' }, { id: 'design', label: 'Design', kind: 'note', detail: '' }, { id: 'engineering', label: 'Engineering', kind: 'code', detail: '' }, { id: 'marketing', label: 'Marketing', kind: 'note', detail: '' }
  ], edges: ['research', 'design', 'engineering', 'marketing'].map(to => ({ from: 'launch', to, label: '' })) } },
  { label: 'A simple workflow', text: 'First capture an idea, then build a prototype. Test it with people. If it works, launch; otherwise go back and improve the prototype.', scene: { title: 'From an idea to a launch', type: 'flow', nodes: [
    { id: 'idea', label: 'Capture idea', kind: 'note', detail: '' }, { id: 'prototype', label: 'Prototype', kind: 'code', detail: '' }, { id: 'test', label: 'Test with people', kind: 'process', detail: '' }, { id: 'decision', label: 'Does it work?', kind: 'decision', detail: '' }, { id: 'launch', label: 'Launch', kind: 'process', detail: '' }
  ], edges: [ { from: 'idea', to: 'prototype', label: 'Explore' }, { from: 'prototype', to: 'test', label: 'Validate' }, { from: 'test', to: 'decision', label: 'Feedback' }, { from: 'decision', to: 'launch', label: 'Yes' }, { from: 'decision', to: 'prototype', label: 'No · improve' } ] } }
];

function svgEl(tag, attrs = {}, text) {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}
function lines(text, width = 22, max = 3) {
  const result = [''];
  for (let word of text.split(/\s+/)) {
    while (word.length > width) { if (result.at(-1)) result.push(''); result[result.length - 1] = word.slice(0, width); word = word.slice(width); result.push(''); }
    if ((result.at(-1) + ' ' + word).trim().length > width) result.push(word); else result[result.length - 1] += (result.at(-1) ? ' ' : '') + word;
  }
  if (result.length > max) result[max - 1] = result[max - 1].slice(0, width - 1) + '…';
  return result.slice(0, max);
}
function view() {
  const width = fitted.width / zoom, height = fitted.height / zoom;
  $('visual').setAttribute('viewBox', `${(fitted.width - width) / 2 + panX} ${(fitted.height - height) / 2 + panY} ${width} ${height}`);
  $('zoom-level').textContent = Math.round(zoom * 100) + '%';
}
function render(next, { remember = false } = {}) {
  if (remember && JSON.stringify(next) !== JSON.stringify(committed)) { history.push(committed); history = history.slice(-30); committed = next; }
  scene = next;
  document.body.classList.toggle('has-scene', next.nodes.length > 0);
  $('empty-state').hidden = next.nodes.length > 0;
  const svg = $('visual'); svg.setAttribute('data-empty', String(!next.nodes.length)); svg.replaceChildren(); svg.append(svgEl('title', {}, next.title));
  const marker = svgEl('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto' });
  marker.append(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#938d81' }));
  const defs = svgEl('defs'); defs.append(marker); svg.append(defs);
  $('canvas-title').textContent = next.title;
  $('count').textContent = `${next.nodes.length} components · ${next.edges.length} ${next.edges.length === 1 ? 'connection' : 'connections'}`;
  $('undo').disabled = !history.length;
  if (!next.nodes.length) { fitted = { width: 1100, height: 660 }; panX = panY = 0; view(); return; }
  const effectiveLayout = layout === 'auto' ? next.type : layout;
  const compact = typeof window.innerWidth === 'number' && window.innerWidth < 600;
  let positions = positionScene(next, effectiveLayout);
  if (compact && ['flow', 'architecture'].includes(effectiveLayout) && next.edges.length) {
    const layers = new Map();
    for (const node of next.nodes) {
      const rank = positions.points.get(node.id).x;
      if (!layers.has(rank)) layers.set(rank, []);
      layers.get(rank).push(node);
    }
    const ordered = [...layers.entries()].sort((a, b) => a[0] - b[0]);
    const width = Math.max(500, Math.max(...ordered.map(([, nodes]) => nodes.length)) * 245 + 65);
    const height = Math.max(620, ordered.length * 165 + 70), points = new Map();
    ordered.forEach(([, nodes], rank) => nodes.forEach((node, index) => points.set(node.id, { x: width / 2 + (index - (nodes.length - 1) / 2) * 245, y: 85 + rank * 165 })));
    positions = { points, width, height };
  }
  fitted = positions; view();
  for (const edge of next.edges) {
    const a = positions.points.get(edge.from), b = positions.points.get(edge.to);
    if (!a || !b) continue;
    let d, lx, ly;
    if (compact && Math.abs(b.y - a.y) > 80) {
      const direction = Math.sign(b.y - a.y), ay = a.y + direction * 56, by = b.y - direction * 63, mid = (ay + by) / 2;
      d = `M ${a.x} ${ay} C ${a.x} ${mid} ${b.x} ${mid} ${b.x} ${by}`; lx = (a.x + b.x) / 2 + (Math.abs(a.x - b.x) < 40 ? 28 : 0); ly = mid - 10;
    } else if (Math.abs(b.x - a.x) > 110) {
      const direction = Math.sign(b.x - a.x), ax = a.x + direction * 105, bx = b.x - direction * 112;
      if (direction > 0) { const mid = (ax + bx) / 2; d = `M ${ax} ${a.y} C ${mid} ${a.y} ${mid} ${b.y} ${bx} ${b.y}`; lx = mid; ly = (a.y + b.y) / 2 - 13; }
      else { const bottom = Math.max(a.y, b.y) + 110; d = `M ${a.x} ${a.y + 56} C ${a.x} ${bottom} ${b.x} ${bottom} ${b.x} ${b.y + 63}`; lx = (a.x + b.x) / 2; ly = bottom - 12; }
    } else {
      const direction = Math.sign(b.y - a.y) || 1, ay = a.y + direction * 56, by = b.y - direction * 63;
      d = `M ${a.x} ${ay} L ${b.x} ${by}`; lx = (a.x + b.x) / 2 + 28; ly = (ay + by) / 2;
    }
    svg.append(svgEl('path', { d, fill: 'none', stroke: '#aaa397', 'stroke-width': 1.2, 'marker-end': 'url(#arrow)' }));
    if (edge.label) {
      const width = Math.min(155, edge.label.length * 5.8 + 14);
      svg.append(svgEl('rect', { x: lx - width / 2, y: ly - 11, width, height: 21, rx: 2, fill: '#f7f5f0', stroke: '#f7f5f0' }), svgEl('text', { x: lx, y: ly + 3, 'text-anchor': 'middle', fill: '#7c7569', 'font-size': 10 }, edge.label));
    }
  }
  next.nodes.forEach(node => {
    const { x, y } = positions.points.get(node.id), group = svgEl('g', { 'data-node': node.id });
    group.append(svgEl('title', {}, node.label + (node.detail ? ': ' + node.detail : '')));
    const color = '#fbfaf6';
    if (node.kind === 'decision') group.append(svgEl('path', { d: `M ${x} ${y - 63} L ${x + 113} ${y} L ${x} ${y + 63} L ${x - 113} ${y} Z`, fill: color, stroke: '#c9c3b6', 'stroke-width': 1.0 }));
    else {
      if (node.kind === 'queue') group.append(svgEl('rect', { x: x - 99, y: y - 62, width: 198, height: 107, rx: 10, fill: '#eeebe3', stroke: '#d6d0c4' }));
      group.append(svgEl('rect', { x: x - 105, y: y - 55, width: 210, height: 110, rx: node.kind === 'database' ? 17 : 4, fill: color, stroke: '#cec8bd', 'stroke-width': 1.0 }));
      if (node.kind === 'database') group.append(svgEl('ellipse', { cx: x, cy: y - 43, rx: 105, ry: 12, fill: '#f3f0e9', stroke: '#cec8bd' }));
    }
    const headerY = node.kind === 'database' ? y - 18 : y - 32;
    if (!compact) group.append(svgEl('text', { x, y: headerY, 'text-anchor': 'middle', fill: '#8d8679', 'font-size': 8, 'font-family': 'IBM Plex Mono, monospace', 'letter-spacing': 1.1 }, node.kind.toUpperCase()));
    const labelLines = lines(node.label, compact ? 18 : node.kind === 'decision' ? 17 : 23, 2);
    const base = y + (node.kind === 'database' ? 7 : 0) - (labelLines.length - 1) * 7;
    labelLines.forEach((line, i) => group.append(svgEl('text', { x, y: base + i * 17, 'text-anchor': 'middle', fill: '#312e28', 'font-size': compact ? 20 : 16, 'font-family': node.kind === 'code' ? 'monospace' : 'DM Sans, sans-serif', 'font-weight': 500 }, line)));
    if (!compact && node.detail && node.kind !== 'decision') group.append(svgEl('text', { x, y: y + 34, 'text-anchor': 'middle', fill: '#8b8376', 'font-size': 10 }, lines(node.detail, 31, 1)[0]));
    svg.append(group);
  });
}

const engine = new LiveEngine({
  generate: generateScene,
  onState(state, error) {
    if (state === 'queued') $('render-status').textContent = engine.active ? 'LISTENING · NEW WORDS QUEUED' : 'MODEL UPDATE QUEUED';
    if (state === 'generating') { generationStart = performance.now(); firstComponent = false; $('render-status').textContent = 'MODEL IS THINKING…'; }
    if (state === 'ready') { $('render-status').textContent = 'LIVE · ' + model; $('mode').textContent = 'AI connected · ' + model; }
    if (state === 'error') {
      modelError = true;
      render(committed);
      $('render-status').textContent = 'MODEL CONNECTION NEEDS ATTENTION';
      $('model-notice').hidden = false; $('model-notice').dataset.state = 'error'; $('model-message').textContent = error.message;
      $('retry').hidden = false; $('mode').textContent = 'Model error'; document.body.dataset.model = 'error';
    }
  },
  onScene(next, meta) {
    render(next, { remember: !meta.partial });
    if (!firstComponent && next.nodes.length) { firstComponent = true; $('latency').textContent = ((performance.now() - generationStart) / 1000).toFixed(1) + ' s to first component'; }
    if (!meta.partial) $('latency').textContent += ' · updated';
  }
});

async function generateScene(transcript, signal, onPartial) {
  const prior = committed;
  const response = await fetch('/api/scene', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transcript, previous: prior, layout, sessionKey, model }) });
  if (!response.ok) { const body = await response.json().catch(() => ({})); throw Error(body.error || 'Could not connect to the model. Try again.'); }
  let previousLength = -1;
  const output = await consumeResponses(response.body, text => {
    // A complete component can render before the complete JSON document arrives.
    try {
      const next = partialScene(text, prior);
      const signature = next && JSON.stringify(next);
      if (signature && signature !== previousLength) { previousLength = signature; onPartial(next); }
    } catch { /* Wait for the next complete, valid component. */ }
  });
  return validateScene(JSON.parse(output));
}
function updateTranscript() {
  sampleMode = false;
  if (!$('transcript').value.trim()) { engine.reset(); committed = empty(); render(committed); return; }
  if (modelError) return;
  if (!serverReady && !sessionKey) {
    $('render-status').textContent = 'TRANSCRIPT READY · CONNECT A MODEL';
    $('model-notice').hidden = false; $('model-message').textContent = 'Connect a model to interpret your words. Sample diagrams are available below.';
    return;
  }
  $('model-notice').hidden = true;
  engine.submit($('transcript').value);
}
function resetCanvas() {
  stopDemo(); pauseSpeech(); engine.reset(); sampleMode = false; speechBase = ''; sessionFinal = '';
  $('transcript').value = ''; history = []; committed = empty(); zoom = 1; render(committed);
  $('latency').textContent = 'Waiting for an idea'; $('render-status').textContent = serverReady || sessionKey ? 'MODEL READY' : 'MODEL SETUP REQUIRED';
  $('model-notice').hidden = Boolean(serverReady || sessionKey); $('model-notice').dataset.state = '';
  $('model-message').textContent = 'No API key is saved for this app yet.';
  $('setup-model').textContent = serverReady || sessionKey ? 'Model settings' : 'Connect model';
}
function stopDemo() { clearInterval(demoTimer); demoTimer = null; $('demo').textContent = 'Watch a thought unfold'; }
function showExample(example, animate = false) {
  setExamplesOpen(false); panX = panY = 0;
  stopDemo(); pauseSpeech(); engine.reset(); sampleMode = true; zoom = 1;
  $('transcript').value = example.text; speechBase = example.text;
  $('render-status').textContent = 'SAMPLE DIAGRAM · NOT LIVE AI'; $('latency').textContent = 'Sample component library';
  $('model-notice').hidden = false; $('model-message').textContent = serverReady || sessionKey ? 'Prepared example. Start speaking to make it your own.' : 'Prepared example. Connect a model to explore your own idea.';
  $('retry').hidden = true;
  if (!animate) { render(validateScene(example.scene), { remember: true }); return; }
  let count = 1;
  function tick() {
    const nodes = example.scene.nodes.slice(0, count), ids = new Set(nodes.map(n => n.id));
    render(validateScene({ ...example.scene, nodes, edges: example.scene.edges.filter(e => ids.has(e.from) && ids.has(e.to)) }));
    if (count++ >= example.scene.nodes.length) { stopDemo(); render(validateScene(example.scene), { remember: true }); }
  }
  $('demo').textContent = 'Stop sample —'; tick(); demoTimer = setInterval(tick, 550);
}
$('transcript').addEventListener('input', () => {
  stopDemo(); if (speechActive) pauseSpeech(); speechBase = $('transcript').value;
  // A manual rewrite invalidates any response for the replaced discussion.
  if (engine.active && !$('transcript').value.startsWith(engine.active.text)) engine.reset();
  updateTranscript();
});
$('clear').onclick = resetCanvas;
$('undo').onclick = () => { if (history.length) { engine.reset(); committed = history.pop(); render(committed); $('render-status').textContent = 'PREVIOUS VISUAL · AWAITING NEW WORDS'; } };
$('tabs').onclick = event => {
  const button = event.target.closest('[data-type]'); if (!button) return;
  panX = panY = 0; zoom = 1;
  layout = button.dataset.type;
  document.querySelectorAll('[data-type]').forEach(item => item.classList.toggle('active', item === button));
  render(scene);
  if (!sampleMode && (serverReady || sessionKey) && $('transcript').value.trim()) { engine.reset(); engine.submit($('transcript').value); }
};
function connectionFeedback(message, state = 'error') {
  $('connection-feedback').hidden = false;
  $('connection-feedback').textContent = message;
  $('connection-feedback').dataset.state = state;
}
function setConnectionBusy(busy) {
  connectionBusy = busy;
  $('connect').disabled = busy;
  $('connect').textContent = busy ? 'Checking connection…' : serverReady ? 'Test saved connection' : 'Save app connection';
  $('disconnect').disabled = busy;
  $('key').disabled = busy || serverReady;
  $('model').disabled = busy || serverReady;
  $('connection-form').setAttribute('aria-busy', busy ? 'true' : 'false');
}
function openConnection() {
  connectionFocus = document.activeElement;
  setExamplesOpen(false); $('view-menu').open = false;
  $('config').hidden = false;
  document.body.classList.add('connection-open');
  $('connection-feedback').hidden = true;
  if (sessionKey && !serverReady) $('key').value = sessionKey;
  $('disconnect').textContent = connectionSource === 'app' ? 'Disconnect app' : connectionSource === 'browser' ? 'Forget this browser' : 'Clear session key';
  $('key').placeholder = serverReady ? 'Saved connection' : 'Your API key';
  $('connect').textContent = serverReady ? 'Test saved connection' : 'Save app connection';
  (serverReady ? $('connect') : $('key')).focus();
}
function closeConnection() {
  connectionAttempt++;
  connectionController?.abort();
  setConnectionBusy(false);
  $('config').hidden = true;
  document.body.classList.remove('connection-open');
  connectionFocus?.focus?.();
}
async function connectModel(event) {
  event?.preventDefault();
  if (connectionBusy) return;
  const key = $('key').value.trim(), selectedModel = $('model').value.trim() || 'gpt-4.1-mini';
  if (!key && !serverReady) {
    connectionFeedback('Paste your OpenAI API key above, then press Connect model.');
    $('key').setAttribute('aria-invalid', 'true'); $('key').focus(); return;
  }
  $('key').setAttribute('aria-invalid', 'false');
  const attempt = ++connectionAttempt;
  const checkController = new AbortController();
  connectionController = checkController;
  const timeout = setTimeout(() => checkController.abort(), 40000);
  setConnectionBusy(true);
  connectionFeedback('Checking your API key, model access, and available credit…', 'checking');
  let connectionVerified = false;
  try {
    const response = await fetch('/api/connection', { method: 'POST', credentials: 'same-origin', signal: checkController.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionKey: key, model: selectedModel }) });
    const result = await response.json().catch(() => { throw Error('The connection service returned an unreadable response. Reload the page and try again.'); });
    if (attempt !== connectionAttempt) return;
    if (!response.ok || result.connected !== true) throw Error(result.error || 'The model connection could not be verified. Try again.');
    connectionVerified = true;
    connectionController = null;
    engine.reset(); modelError = false; serverReady = result.remembered === true || serverReady; connectionSource = result.connectionSource || connectionSource; sessionKey = result.remembered ? '' : key; $('key').value = ''; model = result.model || selectedModel;
    $('mode').textContent = 'AI connected · ' + model; document.body.dataset.model = 'connected';
    setConnectionBusy(false); closeConnection();
    $('model-notice').hidden = false; $('model-notice').dataset.state = 'success';
    $('model-message').textContent = result.connectionSource === 'app' ? 'Connected. Saved for this private app on all your devices.' : result.remembered ? 'Connected. This browser will remember your model.' : 'Connected to ' + model + '. Start listening or type an idea to generate a diagram.';
    $('setup-model').textContent = 'Model settings'; $('retry').hidden = true;
    $('render-status').textContent = sampleMode ? 'MODEL CONNECTED · SAMPLE DIAGRAM DISPLAYED' : 'MODEL CONNECTED · READY TO LISTEN';
    if (!sampleMode && $('transcript').value.trim()) updateTranscript(); else if (!scene.nodes.length) render(empty());
  } catch (error) {
    if (attempt !== connectionAttempt) return;
    connectionFeedback(connectionVerified ? 'The model accepted the connection, but the page could not finish updating. Reload the app and try again.' : error.name === 'AbortError' ? 'The connection check timed out. Check your network and try again.' : error instanceof TypeError ? 'Could not reach the connection service. Check your network and try again.' : error.message);
    $('connect').textContent = 'Try connection again';
  } finally {
    clearTimeout(timeout);
    if (attempt === connectionAttempt) { setConnectionBusy(false); }
  }
}
$('settings').onclick = openConnection;
$('setup-model').onclick = openConnection;
$('close-connection').onclick = closeConnection;
$('config').addEventListener('click', event => { if (event.target === $('config')) closeConnection(); });
$('config').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); closeConnection(); }
  if (event.key === 'Tab') {
    const available = ['close-connection', 'key', 'model', 'disconnect', 'connect'].map($).filter(element => !element.disabled);
    const first = available[0], last = available.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
$('connect').onclick = connectModel;
$('connection-form').addEventListener('submit', connectModel);
$('disconnect').onclick = async () => {
  engine.reset();
  try {
    const response = await fetch('/api/connection', { method: 'DELETE', credentials: 'same-origin' });
    if (!response.ok) throw Error();
    const result = await response.json();
    serverReady = result.configured; connectionSource = result.connectionSource || 'none'; model = result.model || 'gpt-4.1-mini';
  } catch { connectionFeedback('The saved connection could not be removed. Try again.'); return; }
  modelError = false; sessionKey = ''; $('key').value = ''; closeConnection();
  $('mode').textContent = serverReady ? 'Model remembered · ' + model : 'Model setup required';
  $('model-notice').hidden = serverReady; $('model-notice').dataset.state = '';
  $('model-message').textContent = 'No API key is saved for this app yet.';
  $('setup-model').textContent = 'Connect model'; document.body.dataset.model = serverReady ? 'connected' : 'missing';
};
$('retry').onclick = () => { modelError = false; engine.reset(); updateTranscript(); };
function setTranscriptOpen(open) {
  $('transcript-panel').hidden = !open;
  document.body.classList.toggle('transcript-open', open);
  $('toggle-transcript').setAttribute('aria-expanded', String(open));
  $('toggle-transcript').setAttribute('aria-label', open ? 'Close transcript' : 'Open transcript');
  if (open) { setExamplesOpen(false); $('view-menu').open = false; $('transcript').focus(); }
}
function setExamplesOpen(open) {
  $('examples-panel').hidden = !open;
  $('toggle-examples').setAttribute('aria-expanded', String(open));
  if (open) { setTranscriptOpen(false); $('view-menu').open = false; }
}
$('toggle-transcript').onclick = () => setTranscriptOpen($('transcript-panel').hidden);
$('close-transcript').onclick = () => { setTranscriptOpen(false); $('toggle-transcript').focus(); };
$('type-instead').onclick = () => setTranscriptOpen(true);
$('toggle-examples').onclick = () => setExamplesOpen($('examples-panel').hidden);
$('close-examples').onclick = () => setExamplesOpen(false);
$('present').onclick = () => {
  document.body.classList.toggle('present');
  $('present').textContent = document.body.classList.contains('present') ? 'Exit focus mode' : 'Focus mode';
  setTranscriptOpen(false); setExamplesOpen(false); $('view-menu').open = false;
};
$('exit-presentation').onclick = () => $('present').click();
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    document.body.classList.remove('present'); $('present').textContent = 'Focus mode';
    setTranscriptOpen(false); setExamplesOpen(false); $('view-menu').open = false;
  }
  const editing = ['INPUT', 'TEXTAREA', 'BUTTON', 'SUMMARY'].includes(event.target.tagName) || event.target.isContentEditable;
  if (editing || !$('config').hidden || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
  if (event.code === 'Space') { event.preventDefault(); if (!$('mic').disabled) $('mic').click(); }
  if (event.key.toLowerCase() === 't') { event.preventDefault(); setTranscriptOpen($('transcript-panel').hidden); }
});
$('zoom-in').onclick = () => { zoom = Math.min(3, zoom * 1.2); view(); };
$('zoom-out').onclick = () => { zoom = Math.max(.45, zoom / 1.2); view(); };
$('fit').onclick = () => { zoom = 1; panX = panY = 0; view(); };
$('visual').addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  const rect = $('visual').getBoundingClientRect();
  drag = { x: event.clientX, y: event.clientY, panX, panY, scale: Math.min(rect.width / (fitted.width / zoom), rect.height / (fitted.height / zoom)) };
  $('visual').setPointerCapture(event.pointerId); $('visual').dataset.dragging = 'true';
});
$('visual').addEventListener('pointermove', event => {
  if (!drag) return;
  panX = drag.panX - (event.clientX - drag.x) / drag.scale; panY = drag.panY - (event.clientY - drag.y) / drag.scale; view();
});
function stopPanning() { drag = null; $('visual').dataset.dragging = 'false'; }
$('visual').addEventListener('pointerup', stopPanning);
$('visual').addEventListener('pointercancel', stopPanning);
$('export').onclick = () => {
  const svg = $('visual').cloneNode(true); svg.setAttribute('xmlns', NS);
  svg.setAttribute('viewBox', `0 0 ${fitted.width} ${fitted.height}`); svg.setAttribute('width', fitted.width); svg.setAttribute('height', fitted.height);
  const data = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }), url = URL.createObjectURL(data), anchor = document.createElement('a');
  anchor.href = url; anchor.download = 'spoken-canvas.svg'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
examples.forEach((example, index) => {
  const button = document.createElement('button');
  const number = document.createElement('span'); number.className = 'example-index'; number.textContent = '0' + (index + 1);
  const label = document.createElement('span'); label.textContent = example.label;
  const arrow = svgEl('svg', { class: 'example-arrow arrow-icon', 'aria-hidden': 'true' }); arrow.append(svgEl('use', { href: '#i-arrow' }));
  button.append(number, label, arrow); button.onclick = () => showExample(example); $('examples').append(button);
});
$('demo').onclick = () => { if (demoTimer) stopDemo(); else showExample(examples[0], true); };

function setMic() { $('mic').classList.toggle('listening', listening); $('mic-label').textContent = listening ? 'Pause listening' : 'Start speaking'; $('mic').setAttribute('aria-pressed', String(listening)); }
function startRecognition() {
  if (!listening || speechActive) return;
  try { recognition.start(); speechActive = true; }
  catch { listening = false; speechActive = false; setMic(); $('status').textContent = 'Recognition stopped. Press Start to resume.'; }
}
function pauseSpeech() {
  listening = false; restartOnEnd = false; clearTimeout(restarting); setMic();
  if (speechActive) recognition.stop();
  $('status').textContent = 'Paused. Pick up where you left off.';
}
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Speech) {
  recognition = new Speech(); recognition.continuous = true; recognition.interimResults = true; recognition.lang = 'en-US';
  recognition.onstart = () => { speechActive = true; sessionFinal = ''; $('status').textContent = 'Listening. Keep thinking out loud.'; };
  recognition.onresult = event => {
    if (!listening) return;
    let complete = '', interim = '';
    for (let i = 0; i < event.results.length; i++) {
      if (event.results[i].isFinal) complete += event.results[i][0].transcript + ' ';
      else interim += event.results[i][0].transcript;
    }
    sessionFinal = complete;
    $('transcript').value = (speechBase + ' ' + complete + ' ' + interim).trim();
    updateTranscript();
  };
  recognition.onerror = event => {
    if (['not-allowed', 'service-not-allowed', 'audio-capture', 'network'].includes(event.error)) { listening = false; restartOnEnd = false; setMic(); }
    $('status').textContent = event.error === 'not-allowed' ? 'Microphone access was denied. Allow it in browser settings, or type below.' : 'Speech recognition: ' + event.error + '. You can type below.';
  };
  recognition.onend = () => {
    speechActive = false;
    speechBase = (speechBase + ' ' + sessionFinal).trim(); sessionFinal = '';
    if (listening || restartOnEnd) { restartOnEnd = false; restarting = setTimeout(startRecognition, 300); }
  };
  $('mic').onclick = () => {
    stopDemo();
    if (listening) { pauseSpeech(); return; }
    if (sampleMode) { engine.reset(); sampleMode = false; $('transcript').value = ''; committed = empty(); render(committed); }
    speechBase = $('transcript').value; listening = true; setMic();
    if (speechActive) restartOnEnd = true; else startRecognition();
  };
} else {
  $('mic').disabled = true; $('mic-label').textContent = 'Type your thought';
  $('status').textContent = 'Try Chrome or Edge for microphone input, or type below.';
}
render(scene);
fetch('/api/config', { credentials: 'same-origin' }).then(response => { if (!response.ok) throw Error(); return response.json(); }).then(config => {
  serverReady = config.configured; connectionSource = config.connectionSource || (serverReady ? 'server' : 'none'); document.body.dataset.model = sessionKey || serverReady ? 'connected' : 'missing'; model = config.model; $('model').value = model;
  $('model').disabled = serverReady || connectionBusy; $('key').disabled = serverReady || connectionBusy;
  if (!sessionKey) $('mode').textContent = serverReady ? 'Model remembered · ' + model : 'Model setup required';
  if (!sampleMode && !sessionKey) {
    $('render-status').textContent = serverReady ? 'MODEL READY' : 'MODEL SETUP REQUIRED';
    $('model-notice').hidden = serverReady;
  }
  $('connection-help').textContent = serverReady ? (connectionSource === 'app' ? 'Your model is saved for this private app on all your devices.' : connectionSource === 'browser' ? 'Your model is remembered on this browser. No key entry needed.' : 'A server model is configured. No key entry needed.') : 'No API key is saved for this app yet. Save it once below to enable all your devices.';
  if (!scene.nodes.length) render(scene);
  if (!sampleMode && $('transcript').value.trim()) updateTranscript();
}).catch(() => { $('mode').textContent = 'Model service unavailable'; document.body.dataset.model = 'error'; $('model-notice').hidden = false; $('model-message').textContent = 'The model service could not be reached. Reload or try again shortly.'; });

let compactViewport = window.innerWidth < 600;
window.addEventListener?.('resize', () => {
  const compact = window.innerWidth < 600;
  if (compact === compactViewport) return;
  compactViewport = compact; zoom = 1; panX = panY = 0; render(scene);
});
$('app-starting').hidden = true;
