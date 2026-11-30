// A small SVG DOM for deterministic geometry checks and standalone vector
// snapshots. It does not emulate a browser, layout engine or GPU.
export class VectorElement {
  constructor(tag) {
    this.localName = tag;
    this.tagName = tag;
    this.attributes = new Map();
    this.children = [];
    this.parentElement = null;
    this._text = '';
  }
  setAttribute(key, value) {
    this.attributes.set(key, String(value));
  }
  getAttribute(key) {
    return this.attributes.get(key) ?? null;
  }
  hasAttribute(key) {
    return this.attributes.has(key);
  }
  append(...children) {
    for (const child of children) {
      child.remove();
      this.children.push(child);
      child.parentElement = this;
    }
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }
  replaceChildren(...children) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this._text = '';
    this.append(...children);
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  querySelectorAll(selector) {
    const found = [],
      match = (el) =>
        selector.startsWith('.')
          ? (el.getAttribute('class') || '').split(' ').includes(selector.slice(1))
          : selector.startsWith('[')
            ? (() => {
                const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
                return (
                  m &&
                  el.hasAttribute(m[1]) &&
                  (m[2] === undefined || el.getAttribute(m[1]) === m[2])
                );
              })()
            : el.localName === selector;
    for (const child of this.children) {
      if (match(child)) found.push(child);
      found.push(...child.querySelectorAll(selector));
    }
    return found;
  }
}
export function installVectorDOM() {
  globalThis.document = { createElementNS: (_, tag) => new VectorElement(tag) };
  globalThis.window = { matchMedia: () => ({ matches: true, addEventListener() {} }) };
}
const xmlText = (text) =>
  String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
export function serializeVector(el) {
  return (
    '<' +
    el.localName +
    [...el.attributes].map(([k, v]) => ' ' + k + '="' + xmlText(v) + '"').join('') +
    '>' +
    xmlText(el._text) +
    el.children.map(serializeVector).join('') +
    '</' +
    el.localName +
    '>'
  );
}
