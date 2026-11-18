import { positionScene } from './scene.mjs';

const canvasNS = 'http://www.w3.org/2000/svg';
function canvasElement(tag, attrs = {}, text) {
  const element = document.createElementNS(canvasNS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}
function canvasLines(text, width, max = 2) {
  const result = [''];
  for (let word of text.split(/\s+/)) {
    while (word.length > width) {
      if (result.at(-1)) result.push('');
      result[result.length - 1] = word.slice(0, width); word = word.slice(width); result.push('');
    }
    if ((result.at(-1) + ' ' + word).trim().length > width) result.push(word);
    else result[result.length - 1] += (result.at(-1) ? ' ' : '') + word;
  }
  if (result.length > max) result[max - 1] = result[max - 1].slice(0, width - 1) + '…';
  return result.slice(0, max);
}

function canvasLayout(scene, layout, compact) {
  let positions = positionScene(scene, layout);
  if (compact && ['flow', 'architecture'].includes(layout) && scene.edges.length) {
    const layers = new Map();
    for (const node of scene.nodes) {
      const rank = positions.points.get(node.id).x;
      if (!layers.has(rank)) layers.set(rank, []);
      layers.get(rank).push(node);
    }
    const ordered = [...layers.entries()].sort((a, b) => a[0] - b[0]);
    const width = Math.max(500, Math.max(...ordered.map(([, nodes]) => nodes.length)) * 245 + 65);
    const height = Math.max(620, ordered.length * 165 + 70), points = new Map();
    ordered.forEach(([, nodes], rank) => nodes.forEach((node, index) => points.set(node.id, {
      x: width / 2 + (index - (nodes.length - 1) / 2) * 245, y: 85 + rank * 165
    })));
    positions = { points, width, height };
  }
  return positions;
}

function canvasEdgeGeometry(a, b, compact) {
  let d, x, y;
  if (compact && Math.abs(b.y - a.y) > 80) {
    const direction = Math.sign(b.y - a.y), ay = a.y + direction * 56, by = b.y - direction * 63, mid = (ay + by) / 2;
    d = `M ${a.x} ${ay} C ${a.x} ${mid} ${b.x} ${mid} ${b.x} ${by}`;
    x = (a.x + b.x) / 2 + (Math.abs(a.x - b.x) < 40 ? 28 : 0); y = mid - 10;
  } else if (Math.abs(b.x - a.x) > 110) {
    const direction = Math.sign(b.x - a.x), ax = a.x + direction * 105, bx = b.x - direction * 112;
    if (direction > 0) {
      const mid = (ax + bx) / 2;
      d = `M ${ax} ${a.y} C ${mid} ${a.y} ${mid} ${b.y} ${bx} ${b.y}`; x = mid; y = (a.y + b.y) / 2 - 13;
    } else {
      const bottom = Math.max(a.y, b.y) + 110;
      d = `M ${a.x} ${a.y + 56} C ${a.x} ${bottom} ${b.x} ${bottom} ${b.x} ${b.y + 63}`;
      x = (a.x + b.x) / 2; y = bottom - 12;
    }
  } else {
    const direction = Math.sign(b.y - a.y) || 1, ay = a.y + direction * 56, by = b.y - direction * 63;
    d = `M ${a.x} ${ay} L ${b.x} ${by}`; x = (a.x + b.x) / 2 + 28; y = (ay + by) / 2;
  }
  return { d, x, y };
}

export class CanvasRenderer {
  constructor(svg, onSize) {
    this.svg = svg; this.onSize = onSize;
    this.nodes = new Map(); this.edges = new Map(); this.focusIds = [];
    this.size = { width: 1100, height: 660 }; this.frame = null;
    this.animations = new Set(); this.scene = null;
    this.motionPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.motionPreference?.addEventListener?.('change', () => {
      if (!this.motionPreference.matches) return;
      for (const animation of this.animations) animation.cancel();
      this.animations.clear(); this.finish();
    });
  }
  get moving() { return !!window.requestAnimationFrame && !this.motionPreference?.matches; }
  animate(element, frames, options) {
    if (!this.moving || !element.animate) return;
    const animation = element.animate(frames, options);
    this.animations.add(animation);
    animation.finished.then(() => this.animations.delete(animation), () => this.animations.delete(animation));
    return animation;
  }
  cancelFrame() {
    if (this.frame !== null) window.cancelAnimationFrame?.(this.frame);
    this.frame = null;
  }
  clear() {
    this.cancelFrame();
    for (const animation of this.animations) animation.cancel();
    this.animations.clear(); this.nodes.clear(); this.edges.clear(); this.focusIds = [];
    this.svg.replaceChildren(); this.scene = null;
    this.size = { width: 1100, height: 660 }; this.onSize(this.size);
  }
  initialize(title) {
    this.title = canvasElement('title', {}, title);
    const marker = canvasElement('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto' });
    marker.append(canvasElement('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#938d81' }));
    const defs = canvasElement('defs'); defs.append(marker);
    this.edgeLayer = canvasElement('g', { class: 'canvas-connections' });
    this.nodeLayer = canvasElement('g', { class: 'canvas-concepts' });
    this.svg.append(this.title, defs, this.edgeLayer, this.nodeLayer);
  }
  nodeContent(node, compact) {
    const group = canvasElement('g', { class: 'concept-content' }), color = '#fbfaf6';
    const proposed = /^Proposed\s*[·:—-]/i.test(node.detail);
    const outline = proposed ? { 'stroke-dasharray': '4 3' } : {};
    group.append(canvasElement('title', {}, node.label + (node.detail ? ': ' + node.detail : '')));
    if (node.kind === 'decision') group.append(canvasElement('path', { class: 'node-shell', d: 'M 0 -63 L 113 0 L 0 63 L -113 0 Z', fill: color, stroke: '#c9c3b6', 'stroke-width': 1, ...outline }));
    else {
      if (node.kind === 'queue') group.append(canvasElement('rect', { x: -99, y: -62, width: 198, height: 107, rx: 10, fill: '#eeebe3', stroke: '#d6d0c4' }));
      group.append(canvasElement('rect', { class: 'node-shell', x: -105, y: -55, width: 210, height: 110, rx: node.kind === 'database' ? 17 : 4, fill: color, stroke: '#cec8bd', 'stroke-width': 1, ...outline }));
      if (node.kind === 'database') group.append(canvasElement('ellipse', { cx: 0, cy: -43, rx: 105, ry: 12, fill: '#f3f0e9', stroke: '#cec8bd' }));
    }
    if (!compact || proposed) group.append(canvasElement('text', { x: 0, y: node.kind === 'database' ? -18 : -32, 'text-anchor': 'middle', fill: proposed ? '#cb4b31' : '#8d8679', 'font-size': compact ? 10 : 8, 'font-family': 'IBM Plex Mono, monospace', 'letter-spacing': 1.1 }, proposed ? 'PROPOSED' : node.kind.toUpperCase()));
    const labelLines = canvasLines(node.label, compact ? 18 : node.kind === 'decision' ? 17 : 23);
    const base = (node.kind === 'database' ? 7 : 0) - (labelLines.length - 1) * 7;
    labelLines.forEach((line, i) => group.append(canvasElement('text', { x: 0, y: base + i * 17, 'text-anchor': 'middle', fill: '#312e28', 'font-size': compact ? 20 : 16, 'font-family': node.kind === 'code' ? 'monospace' : 'DM Sans, sans-serif', 'font-weight': 500 }, line)));
    const detail = proposed ? node.detail.replace(/^Proposed\s*[·:—-]\s*/i, '') : node.detail;
    if (!compact && detail && node.kind !== 'decision') group.append(canvasElement('text', { x: 0, y: 34, 'text-anchor': 'middle', fill: '#8b8376', 'font-size': 10 }, canvasLines(detail, 31, 1)[0]));
    return group;
  }
  paint(next, { layout = next.type, compact = false, focusIds = [], partial = false } = {}) {
    if (!next.nodes.length) { this.clear(); return; }
    this.cancelFrame();
    if (!this.scene) this.initialize(next.title);
    const wasEmpty = !this.scene, previousSize = { ...this.size };
    const positions = canvasLayout(next, layout, compact), added = [], changed = [];
    this.title.textContent = next.title; this.compact = compact;
    const nextIds = new Set(next.nodes.map(node => node.id));
    for (const [id, record] of this.nodes) if (!nextIds.has(id)) {
      this.nodes.delete(id);
      const animation = this.animate(record.group, [{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: 'forwards' });
      if (animation) animation.finished.then(() => record.group.remove(), () => record.group.remove());
      else record.group.remove();
    }
    for (const node of next.nodes) {
      const target = positions.points.get(node.id), semanticSignature = JSON.stringify([node.label, node.kind, node.detail]);
      const signature = JSON.stringify([semanticSignature, compact]);
      let record = this.nodes.get(node.id);
      if (!record) {
        const group = canvasElement('g', { 'data-node': node.id, class: 'canvas-concept' });
        const halo = canvasElement('rect', { class: 'concept-halo', x: -115, y: -66, width: 230, height: 132, rx: 16, fill: '#cb4b31', 'fill-opacity': .045, stroke: '#cb4b31', 'stroke-width': .9, 'stroke-opacity': .28, opacity: 0, 'pointer-events': 'none' });
        const content = this.nodeContent(node, compact);
        group.append(halo, content); this.nodeLayer.append(group);
        // New thoughts unfold near their destination, keeping established ideas
        // anchored instead of flying across the canvas.
        record = { group, halo, content, point: { x: target.x, y: target.y + (this.moving ? 16 : 0) }, signature, semanticSignature, target };
        this.nodes.set(node.id, record); added.push(node.id);
        this.animate(content, [{ opacity: 0 }, { opacity: 1 }], { duration: 430, easing: 'ease-out' });
      } else if (record.signature !== signature) {
        const content = this.nodeContent(node, compact);
        record.content.replaceChildren(...Array.from(content.children)); record.signature = signature;
        if (record.semanticSignature !== semanticSignature) changed.push(node.id);
        record.semanticSignature = semanticSignature;
        this.animate(record.content, [{ opacity: .45 }, { opacity: 1 }], { duration: 280, easing: 'ease-out' });
      }
      record.origin = { ...record.point }; record.target = target;
    }
    const nextEdges = new Set();
    for (const edge of next.edges) {
      const key = JSON.stringify([edge.from, edge.to, edge.label]); nextEdges.add(key);
      let record = this.edges.get(key);
      if (!record) {
        const group = canvasElement('g', { 'data-edge': key, class: 'canvas-connection' });
        const path = canvasElement('path', { fill: 'none', stroke: '#aaa397', 'stroke-width': 1.2, 'marker-end': 'url(#arrow)', pathLength: 1 });
        const current = canvasElement('path', { class: 'connection-current', fill: 'none', stroke: '#cb4b31', 'stroke-width': 2, pathLength: 1, opacity: 0, 'pointer-events': 'none' });
        const label = canvasElement('g', { class: 'connection-label' });
        if (edge.label) {
          const width = Math.min(155, edge.label.length * 5.8 + 14);
          label.append(canvasElement('rect', { x: -width / 2, y: -11, width, height: 21, rx: 2, fill: '#f7f5f0', stroke: '#f7f5f0' }), canvasElement('text', { x: 0, y: 3, 'text-anchor': 'middle', fill: '#7c7569', 'font-size': 10 }, edge.label));
        }
        group.append(path, current, label); this.edgeLayer.append(group);
        record = { group, path, current, label, edge }; this.edges.set(key, record);
        this.animate(path, [{ strokeDasharray: '1 1', strokeDashoffset: 1, stroke: '#cb4b31', opacity: .3 }, { strokeDasharray: '1 1', strokeDashoffset: 0, stroke: '#aaa397', opacity: 1 }], { duration: 650, easing: 'cubic-bezier(.2,.65,.25,1)' });
        this.animate(label, [{ opacity: 0 }, { opacity: 1 }], { duration: 380, delay: 180, fill: 'backwards' });
      }
    }
    for (const [key, record] of this.edges) if (!nextEdges.has(key)) {
      this.edges.delete(key);
      const animation = this.animate(record.group, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' });
      if (animation) animation.finished.then(() => record.group.remove(), () => record.group.remove());
      else record.group.remove();
    }
    this.scene = next; this.targetSize = { width: positions.width, height: positions.height };
    const attention = focusIds.length ? focusIds : [...added, ...changed].slice(-3);
    if (attention.length) this.focus(attention);
    else if (!partial) this.focus(this.focusIds.filter(id => nextIds.has(id)), false);
    const duration = 580;
    if (!this.moving) { this.finish(); return; }
    const start = performance.now();
    const frame = now => {
      const progress = Math.min(1, Math.max(0, (now - start) / duration)), eased = 1 - Math.pow(1 - progress, 3);
      for (const record of this.nodes.values()) record.point = {
        x: record.origin.x + (record.target.x - record.origin.x) * eased,
        y: record.origin.y + (record.target.y - record.origin.y) * eased
      };
      this.size = wasEmpty ? this.targetSize : {
        width: previousSize.width + (this.targetSize.width - previousSize.width) * eased,
        height: previousSize.height + (this.targetSize.height - previousSize.height) * eased
      };
      this.draw();
      this.frame = progress < 1 ? window.requestAnimationFrame(frame) : null;
    };
    frame(start);
  }
  draw() {
    for (const record of this.nodes.values()) record.group.setAttribute('transform', `translate(${record.point.x} ${record.point.y})`);
    for (const record of this.edges.values()) {
      const a = this.nodes.get(record.edge.from)?.point, b = this.nodes.get(record.edge.to)?.point;
      if (!a || !b) continue;
      const geometry = canvasEdgeGeometry(a, b, this.compact);
      record.path.setAttribute('d', geometry.d); record.current.setAttribute('d', geometry.d);
      record.label.setAttribute('transform', `translate(${geometry.x} ${geometry.y})`);
    }
    this.onSize(this.size);
  }
  finish() {
    this.cancelFrame();
    if (!this.scene) return;
    for (const record of this.nodes.values()) record.point = { ...record.target };
    this.size = { ...this.targetSize }; this.draw();
  }
  focus(ids, pulse = true) {
    const next = [...new Set(ids)].filter(id => this.nodes.has(id)).slice(0, 3);
    const changed = JSON.stringify(next) !== JSON.stringify(this.focusIds);
    this.focusIds = next;
    for (const [id, record] of this.nodes) {
      const active = next.includes(id);
      record.group.setAttribute('data-focused', String(active));
      record.halo.setAttribute('opacity', active ? 1 : 0);
      if (active && changed && pulse) this.animate(record.halo, [{ opacity: .1 }, { opacity: 1, offset: .35 }, { opacity: .7 }, { opacity: 1 }], { duration: 1050, easing: 'ease-out' });
    }
    for (const record of this.edges.values()) record.group.setAttribute('data-focused', String(next.includes(record.edge.from) && next.includes(record.edge.to)));
  }
}
