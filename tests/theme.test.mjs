import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canvasTheme,
  canvasContrast,
  adaptCanvasColor,
  canvasElementPaint,
  canvasChildContext,
  canvasPaintContext,
} from '../client/theme.mjs';
import { installVectorDOM } from './vector-dom.mjs';

test('dark ink, labels and semantic accents stay readable without a color inversion', () => {
  const paper = canvasTheme('dark').background;
  assert.equal(canvasContrast('#000000', '#ffffff'), 21);
  for (const color of ['#303b40', '#718476', '#cb6545', '#6385a6', '#679580']) {
    assert.ok(canvasContrast(adaptCanvasColor(color, 'text', 'dark'), paper) >= 4.5);
    assert.ok(canvasContrast(adaptCanvasColor(color, 'stroke', 'dark'), paper) >= 3);
  }
  const red = adaptCanvasColor('#b72d3c', 'fill', 'dark'),
    blue = adaptCanvasColor('#315d9b', 'fill', 'dark');
  const channel = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  assert.ok(channel(red)[0] > channel(red)[2], 'A red sail remains red');
  assert.ok(channel(blue)[2] > channel(blue)[0], 'A blue umbrella remains blue');
  assert.equal(
    adaptCanvasColor('#ffffff', 'fill', 'dark'),
    '#ffffff',
    'An explicitly white object remains white',
  );
  assert.equal(adaptCanvasColor('none', 'fill', 'dark'), 'none');
});

test('light paint returns exactly to its original colors and theme mapping never mutates drawings', () => {
  const drawing = Object.freeze({
    fill: '#cb6545',
    stroke: '#303b40',
    text: 'Launch Team · 2 red sails',
  });
  for (const mode of ['dark', 'light', 'dark', 'light'])
    for (const role of ['fill', 'stroke', 'text']) {
      const output = adaptCanvasColor(drawing.fill, role, mode);
      if (mode === 'light') assert.equal(output, drawing.fill);
    }
  assert.equal(drawing.text, 'Launch Team · 2 red sails');
});

test('text on pale and white panels chooses its actual backdrop in both modes', () => {
  installVectorDOM();
  const el = (tag, attrs) => {
    const e = document.createElementNS('', tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  for (const freeform of [false, true])
    for (const fill of ['#edf0ef', '#ffffff']) {
      const parent = el('g', {}),
        rect = el('rect', { x: 0, y: 0, width: 300, height: 180, fill }),
        text = el('text', { x: 25, y: 80, 'font-size': 24, fill: '#303b40' });
      parent.append(rect, text);
      const context = { ...canvasPaintContext('dark'), freeform },
        child = canvasChildContext(parent, text, context),
        paint = canvasElementPaint(text, {}, child);
      assert.ok(
        canvasContrast(paint.fill, child.background) >= 4.5,
        fill + ' should not hide its label',
      );
    }
});

test('dark mode preserves dark outlines on bright illustrated objects', () => {
  installVectorDOM();
  const shape = document.createElementNS('', 'path');
  shape.setAttribute('fill', '#ffffff');
  shape.setAttribute('stroke', '#303b40');
  const paint = canvasElementPaint(shape, {}, { ...canvasPaintContext('dark'), freeform: true });
  assert.equal(paint.fill, '#ffffff');
  assert.ok(canvasContrast(paint.stroke, paint.fill) >= 3);
});
