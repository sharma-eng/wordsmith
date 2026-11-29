export const themeStorageKey = 'spoken-canvas:theme';
export const canvasThemes = {
  light: {
    background: '#f7f5f0',
    surface: '#fbfaf6',
    ink: '#303b40',
    accent: '#cb6545',
  },
  dark: {
    background: '#151b1e',
    surface: '#222c31',
    ink: '#e1e8e5',
    accent: '#ed987c',
  },
};
export const canvasTheme = (mode) => canvasThemes[mode === 'dark' ? 'dark' : 'light'];
export function currentCanvasTheme() {
  return globalThis.document?.documentElement?.dataset?.theme === 'dark' ? 'dark' : 'light';
}
function themeRGB(value) {
  if (typeof value !== 'string') return null;
  let c = value.toLowerCase();
  if (c === 'white') c = '#ffffff';
  if (c === 'black') c = '#000000';
  if (/^#[a-f0-9]{3}$/.test(c)) c = '#' + [...c.slice(1)].map((n) => n + n).join('');
  return /^#[a-f0-9]{6}$/.test(c) ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : null;
}
const themeHex = (rgb) =>
  '#' +
  rgb
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
const themeMix = (a, b, n) => a.map((v, i) => v + (b[i] - v) * n);
function themeLuminance(rgb) {
  return rgb
    .map((v) => {
      const n = v / 255;
      return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    })
    .reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
}
export function canvasContrast(a, b) {
  const x = themeRGB(a);
  const y = themeRGB(b);
  if (!x || !y) return 1;
  const l = [themeLuminance(x), themeLuminance(y)].sort((a, b) => b - a);
  return (l[0] + 0.05) / (l[1] + 0.05);
}
function themeContrastColor(color, background, ratio) {
  if (canvasContrast(color, background) >= ratio) return color;
  const rgb = themeRGB(color);
  const bg = themeRGB(background);
  if (!rgb || !bg) return color;
  const toward = themeLuminance(bg) < 0.18 ? [255, 255, 255] : [0, 0, 0];
  let low = 0;
  let high = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (low + high) / 2;
    if (canvasContrast(themeHex(themeMix(rgb, toward, mid)), background) >= ratio) high = mid;
    else low = mid;
  }
  return themeHex(themeMix(rgb, toward, high));
}
// Paint changes only: geometry, factual labels, canonical colors and semantic
// scene versions remain untouched. Colored marks keep their hue; no CSS invert.
const canvasColorCache = new Map();
export function adaptCanvasColor(
  color,
  role = 'stroke',
  mode = currentCanvasTheme(),
  background = canvasTheme(mode).background,
) {
  const key = `${mode}|${role}|${background}|${color}`;
  if (canvasColorCache.has(key)) return canvasColorCache.get(key);
  const output = computeCanvasColor(color, role, mode, background);
  if (canvasColorCache.size >= 4096) canvasColorCache.clear();
  canvasColorCache.set(key, output);
  return output;
}
function computeCanvasColor(color, role, mode, background) {
  if (mode !== 'dark' || !themeRGB(color)) return color;
  const rgb = themeRGB(color);
  const normalized = themeHex(rgb);
  const palette = canvasTheme(mode);
  if (['#f7f5f0', '#151b1e'].includes(normalized) && role !== 'text') return palette.background;
  if (role === 'surface') {
    if (themeLuminance(rgb) < 0.18) return color;
    const spread = Math.max(...rgb) - Math.min(...rgb);
    return spread < 24
      ? palette.surface
      : themeHex(themeMix(themeRGB(palette.background), rgb, 0.14));
  }
  if (role === 'text') {
    if (canvasContrast(color, background) >= 4.5) return color;
    if (Math.max(...rgb) - Math.min(...rgb) < 30 && themeLuminance(themeRGB(background)) < 0.18)
      return palette.ink;
    return themeContrastColor(color, background, 4.5);
  }
  return themeContrastColor(color, background, 3);
}
export function canvasPaintContext(mode = currentCanvasTheme()) {
  return {
    mode,
    freeform: false,
    background: canvasTheme(mode).background,
  };
}
export function canvasElementContext(element, context) {
  return element.hasAttribute?.('data-freeform-drawing')
    ? {
        ...context,
        freeform: true,
      }
    : context;
}
const themeAttributeNumber = (el, key) => Number(el?.getAttribute?.(key) || 0);
function themeFirstText(el) {
  if (el.localName === 'text') return el;
  for (const child of el.children || []) {
    const text = themeFirstText(child);
    if (text) return text;
  }
  return null;
}
export function canvasChildContext(parent, child, context) {
  const children = [...(parent.children || [])];
  const text = themeFirstText(child);
  let shell = children.find((e) =>
    (e.getAttribute?.('class') || '').split(' ').includes('node-shell'),
  );
  if (!shell && !context.freeform)
    shell = children.find(
      (e) =>
        e.localName === 'rect' &&
        themeRGB(e.getAttribute('fill')) &&
        Number(e.getAttribute('width')) > 80,
    );
  if (!shell && context.freeform && text) {
    const x = themeAttributeNumber(text, 'x');
    const y = themeAttributeNumber(text, 'y') - themeAttributeNumber(text, 'font-size') / 2;
    shell = children
      .slice(0, children.indexOf(child))
      .reverse()
      .find(
        (e) =>
          e.localName === 'rect' &&
          themeRGB(e.getAttribute('fill')) &&
          x >= themeAttributeNumber(e, 'x') &&
          x <= themeAttributeNumber(e, 'x') + themeAttributeNumber(e, 'width') &&
          y >= themeAttributeNumber(e, 'y') &&
          y <= themeAttributeNumber(e, 'y') + themeAttributeNumber(e, 'height'),
      );
  }
  if (!shell) return context;
  const fill = shell.getAttribute('fill');
  const rgb = themeRGB(fill);
  return rgb
    ? {
        ...context,
        background: adaptCanvasColor(
          fill,
          !context.freeform || (themeLuminance(rgb) > 0.75 && themeHex(rgb) !== '#ffffff')
            ? 'surface'
            : 'fill',
          context.mode,
        ),
      }
    : context;
}
export function canvasElementPaint(element, inherited = {}, context = canvasPaintContext()) {
  const style = {
    ...inherited,
  };
  for (const key of ['fill', 'stroke'])
    if (element.hasAttribute(key)) style[key] = element.getAttribute(key);
  const mode = context.mode;
  const rgb = themeRGB(style.fill);
  const surface =
    element.localName === 'rect' &&
    rgb &&
    (!context.freeform || (themeLuminance(rgb) > 0.75 && themeHex(rgb) !== '#ffffff'));
  const fill = adaptCanvasColor(
    style.fill,
    element.localName === 'text' ? 'text' : surface ? 'surface' : 'fill',
    mode,
    context.background,
  );
  let strokeBackground = context.background;
  // Dark outlines still belong on bright objects (snow, white shapes, faces).
  if (rgb && themeRGB(fill) && themeLuminance(themeRGB(fill)) > 0.35) strokeBackground = fill;
  const stroke = adaptCanvasColor(style.stroke, 'stroke', mode, strokeBackground);
  return {
    fill,
    stroke,
  };
}
export function themeCanvasSVG(root, mode = currentCanvasTheme()) {
  function visit(element, inherited, context) {
    context = canvasElementContext(element, context);
    const raw = {
      ...inherited,
    };
    for (const key of ['fill', 'stroke'])
      if (element.hasAttribute?.(key)) raw[key] = element.getAttribute(key);
    const paint = canvasElementPaint(element, raw, context);
    if (element.style && ['rect', 'circle', 'ellipse', 'path', 'text'].includes(element.localName))
      for (const key of ['fill', 'stroke'])
        if (paint[key] !== undefined) element.style[key] = paint[key];
    for (const child of element.children || [])
      visit(child, raw, canvasChildContext(element, child, context));
  }
  visit(root, {}, canvasPaintContext(mode));
  return root;
}
export function installCanvasTheme({ onChange = () => {} } = {}) {
  const root = document.documentElement;
  const preference = window.matchMedia?.('(prefers-color-scheme: dark)');
  let saved = null;
  try {
    saved = localStorage.getItem(themeStorageKey);
  } catch {}
  if (!['dark', 'light'].includes(saved)) saved = null;
  let active;
  function apply() {
    active = saved || (preference?.matches ? 'dark' : 'light');
    if (root) root.dataset.theme = active;
    const toggle = document.getElementById('toggle-theme');
    const icon = document.getElementById('theme-icon');
    const system = document.getElementById('system-theme');
    const label = active === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
    toggle?.setAttribute('aria-label', label);
    toggle?.setAttribute('title', label);
    toggle?.setAttribute('aria-pressed', String(active === 'dark'));
    icon?.setAttribute('href', active === 'dark' ? '#i-sun' : '#i-moon');
    system?.setAttribute('aria-pressed', String(!saved));
    document
      .querySelector?.('meta[name="theme-color"]')
      ?.setAttribute('content', canvasTheme(active).background);
    onChange(active);
    return active;
  }
  function set(value) {
    saved = ['dark', 'light'].includes(value) ? value : null;
    try {
      if (saved) localStorage.setItem(themeStorageKey, saved);
      else localStorage.removeItem(themeStorageKey);
    } catch {}
    return apply();
  }
  const toggle = document.getElementById('toggle-theme');
  const system = document.getElementById('system-theme');
  if (toggle) toggle.onclick = () => set(active === 'dark' ? 'light' : 'dark');
  if (system) system.onclick = () => set(null);
  preference?.addEventListener?.('change', () => {
    if (!saved) apply();
  });
  window.addEventListener?.('storage', (event) => {
    if (event.key === themeStorageKey || event.key === null) {
      saved = ['dark', 'light'].includes(event.newValue) ? event.newValue : null;
      apply();
    }
  });
  apply();
  return {
    get mode() {
      return active;
    },
    set,
  };
}
