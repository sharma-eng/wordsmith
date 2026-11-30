import { createSvgElement as visualElement } from './svg.ts';
import type { SceneNode } from '../shared/scene.ts';
import { richNodeSize } from './rich-scene.ts';
export const visualPalette: Record<string, { ink: string; wash: string; line: string }> = {
  neutral: {
    ink: '#515b62',
    wash: '#edf0ef',
    line: '#c9d0ce',
  },
  accent: {
    ink: '#466c9b',
    wash: '#eaf0f8',
    line: '#bbccdf',
  },
  positive: {
    ink: '#397967',
    wash: '#e8f1eb',
    line: '#b6d1c4',
  },
  caution: {
    ink: '#a57330',
    wash: '#f6eedc',
    line: '#ddc99e',
  },
};

export function visualTextLines(text: string, width: number, limit = 2) {
  const result = [''];
  for (let word of String(text).split(/\s+/)) {
    while (word.length > width) {
      if (result.at(-1)) result.push('');
      result[result.length - 1] = word.slice(0, width);
      word = word.slice(width);
      result.push('');
    }
    if ((result.at(-1) + ' ' + word).trim().length > width) result.push(word);
    else result[result.length - 1] += (result.at(-1) ? ' ' : '') + word;
  }
  if (result.length > limit) result[limit - 1] = result[limit - 1].slice(0, width - 1) + '…';
  return result.slice(0, limit);
}
const visualIconPaths: Record<string, string> = {
  person: 'M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4 21v-2a8 8 0 0 1 16 0v2',
  app: 'M3 4h18v16H3zM3 9h18M6 6.5h.1M9 6.5h.1',
  server: 'M3 3h18v7H3zM3 14h18v7H3zM7 6.5h.1M7 17.5h.1M12 6.5h5M12 17.5h5',
  database: 'M3 6c0-5 18-5 18 0s-18 5-18 0v12c0 5 18 5 18 0V6M3 12c0 5 18 5 18 0',
  queue: 'M5 3h16v14M2 7h15v14H2zM6 11h7M6 15h7M6 18h4',
  cloud: 'M6 18a5 5 0 1 1 1-10 6 6 0 0 1 12-1 5.5 5.5 0 0 1 0 11H6',
  shield: 'M12 2 3 6v6c0 5 9 10 9 10s9-5 9-10V6zM8 12l3 3 5-6',
  code: 'm8 6-6 6 6 6M16 6l6 6-6 6M14 3l-4 18',
  idea: 'M8 17c0-3-3-4-3-8a7 7 0 0 1 14 0c0 4-3 5-3 8zM9 20h6M10 23h4',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 6v6l4 3',
  target: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 11v2',
  chart: 'M3 3v18h19M7 17v-4M12 17V8M17 17V4',
};
export function visualIcon(name: string, x: number, y: number, size: number, color: string) {
  const group = visualElement('g', {
    transform: `translate(${x} ${y}) scale(${size / 24})`,
    fill: 'none',
    stroke: color,
    'stroke-width': 1.45,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  });
  if (visualIconPaths[name])
    group.append(
      visualElement('path', {
        d: visualIconPaths[name],
      }),
    );
  return group;
}
export function renderRichNode(node: SceneNode, compact: boolean) {
  const group = visualElement('g', {
    class: 'concept-content',
    'data-kind': node.kind,
  });
  const size = richNodeSize(node);
  const w = size.width;
  const h = size.height;
  const left = -w / 2;
  const top = -h / 2;
  const palette = visualPalette[node.tone || 'neutral'] || visualPalette.neutral;
  const state =
    node.state === 'normal' && /^Proposed\b/i.test(node.detail) ? 'proposed' : node.state;
  const stateLabel = (
    {
      proposed: 'PROPOSED',
      blocked: 'BLOCKED',
      open: 'OPEN QUESTION',
    } as Record<string, string>
  )[state || 'normal'];
  const outline =
    state === 'proposed' || state === 'open'
      ? {
          'stroke-dasharray': '5 4',
        }
      : {};
  const text = (
    content: string,
    x: number,
    y: number,
    attrs: import('./svg.ts').SvgAttributes = {},
  ) =>
    group.append(
      visualElement(
        'text',
        {
          x,
          y,
          fill: '#302f2a',
          'font-family': 'DM Sans, sans-serif',
          'font-size': 16,
          ...attrs,
        },
        content,
      ),
    );
  const labelLines = visualTextLines(node.label, node.emphasis === 'hero' ? 24 : 23, 2);
  const detail = node.detail.replace(/^Proposed\b[\s·:—-]*/i, '');
  group.append(visualElement('title', {}, node.label + (node.detail ? ': ' + node.detail : '')));
  if (node.kind === 'actor') {
    group.append(
      visualElement('circle', {
        cx: 0,
        cy: -24,
        r: 36,
        fill: palette.wash,
        stroke: palette.line,
        ...outline,
      }),
    );
    group.append(
      visualIcon(node.icon === 'none' ? 'person' : node.icon || 'none', -17, -42, 34, palette.ink),
    );
    labelLines.forEach((line, index) =>
      text(line, 0, 34 + index * 20, {
        'text-anchor': 'middle',
        'font-size': 18,
        'font-weight': 500,
      }),
    );
    if (detail && labelLines.length === 1)
      text(visualTextLines(detail, 30, 1)[0], 0, 63, {
        'text-anchor': 'middle',
        'font-size': 10,
        fill: '#777b72',
      });
    if (stateLabel)
      text(stateLabel, 0, -68, {
        'text-anchor': 'middle',
        'font-size': 9,
        fill: '#cb4b31',
        'font-family': 'IBM Plex Mono, monospace',
      });
    return group;
  }
  if (node.kind === 'quote') {
    group.append(
      visualElement('path', {
        d: `M ${left + 4} ${top + 15} V ${h / 2 - 10}`,
        stroke: palette.ink,
        'stroke-width': 2,
        ...outline,
      }),
    );
    text('“', left + 18, top + 50, {
      'font-family': 'Instrument Serif, Georgia, serif',
      'font-size': 65,
      fill: palette.ink,
    });
    const quoteLines = visualTextLines(detail || node.label, node.emphasis === 'hero' ? 30 : 25, 3);
    quoteLines.forEach((line, index) =>
      text(line, left + 46, top + 42 + index * 28, {
        'font-family': 'Instrument Serif, Georgia, serif',
        'font-size': 24,
      }),
    );
    text(stateLabel || node.label.toUpperCase(), left + 46, h / 2 - 8, {
      'font-size': 8,
      'font-family': 'IBM Plex Mono, monospace',
      fill: palette.ink,
      'letter-spacing': 1,
    });
    return group;
  }
  if (node.kind === 'metric') {
    group.append(
      visualElement('rect', {
        class: 'node-shell',
        x: left,
        y: top,
        width: w,
        height: h,
        rx: 12,
        fill: palette.wash,
        stroke: palette.line,
        ...outline,
      }),
    );
    group.append(
      visualIcon(
        node.icon === 'none' ? 'chart' : node.icon || 'none',
        w / 2 - 39,
        top + 16,
        19,
        palette.ink,
      ),
    );
    if (stateLabel)
      text(stateLabel, left + 23, top + 25, {
        'font-size': 8,
        'font-family': 'IBM Plex Mono, monospace',
        fill: palette.ink,
        'letter-spacing': 1,
      });
    const metricFont = Math.min(55, (w - 46) / Math.max(3, (node.value || '').length * 0.55));
    text(node.value || '', left + 23, top + 91, {
      'font-family': 'Instrument Serif, Georgia, serif',
      'font-size': metricFont,
      fill: palette.ink,
    });
    const percentMatch = /^(\d+(?:\.\d+)?)\s*%$/.exec(node.value || '');
    if (percentMatch && Number(percentMatch[1]) <= 100) {
      const cx = w / 2 - 54;
      const cy = top + 77;
      const percent = Number(percentMatch[1]);
      group.append(
        visualElement('circle', {
          cx,
          cy,
          r: 29,
          fill: 'none',
          stroke: palette.line,
          'stroke-width': 4,
        }),
      );
      group.append(
        visualElement('circle', {
          'data-meter': String(percent),
          cx,
          cy,
          r: 29,
          fill: 'none',
          stroke: palette.ink,
          'stroke-width': 4,
          'stroke-linecap': 'round',
          pathLength: 100,
          'stroke-dasharray': `${percent} 100`,
          transform: `rotate(-90 ${cx} ${cy})`,
        }),
      );
    }
    text(visualTextLines(node.label, 28, 1)[0], left + 23, top + 123, {
      'font-size': 14,
      'font-weight': 500,
    });
    if (detail)
      text(visualTextLines(detail, 35, 1)[0], left + 23, top + 143, {
        'font-size': 9,
        fill: '#77766c',
      });
    return group;
  }
  if (node.kind === 'decision') {
    group.append(
      visualElement('path', {
        class: 'node-shell',
        d: `M 0 ${top} L ${w / 2} 0 L 0 ${h / 2} L ${left} 0 Z`,
        fill: palette.wash,
        stroke: palette.line,
        'stroke-width': 1.2,
        ...outline,
      }),
    );
    text(stateLabel || 'DECISION', 0, -30, {
      'text-anchor': 'middle',
      fill: palette.ink,
      'font-family': 'IBM Plex Mono, monospace',
      'font-size': 8,
      'letter-spacing': 1,
    });
    visualTextLines(node.label, 20, 2).forEach((line, index, all) =>
      text(line, 0, 5 - (all.length - 1) * 10 + index * 20, {
        'text-anchor': 'middle',
        'font-size': 18,
        'font-weight': 500,
      }),
    );
    return group;
  }
  const dark = node.kind === 'code';
  const fill = dark ? '#303b40' : node.kind === 'note' ? palette.wash : '#fffcf7';
  if (node.kind === 'queue')
    group.append(
      visualElement('rect', {
        x: left + 8,
        y: top - 9,
        width: w - 16,
        height: h,
        rx: 10,
        fill: palette.wash,
        stroke: palette.line,
      }),
    );
  group.append(
    visualElement('rect', {
      class: 'node-shell',
      x: left,
      y: top,
      width: w,
      height: h,
      rx: node.kind === 'database' ? 18 : 9,
      fill,
      stroke: dark ? '#303b40' : palette.line,
      'stroke-width': 1,
      ...outline,
    }),
  );
  if (node.kind === 'database')
    group.append(
      visualElement('ellipse', {
        cx: 0,
        cy: top + 9,
        rx: w / 2,
        ry: 11,
        fill: palette.wash,
        stroke: palette.line,
      }),
    );
  if (state === 'blocked')
    group.append(
      visualElement('path', {
        d: `M ${left} ${top + 10} v ${h - 20}`,
        stroke: '#bd624f',
        'stroke-width': 3,
      }),
    );
  const iconY = top + (node.kind === 'database' ? 27 : 17);
  const iconColor = dark ? '#aec9cf' : palette.ink;
  group.append(visualIcon(node.icon || 'none', left + 19, iconY, 19, iconColor));
  text(
    stateLabel ||
      {
        milestone: 'MILESTONE',
        note: 'THOUGHT',
        code: 'PATTERN',
        database: 'DATA',
        queue: 'ASYNC',
      }[node.kind] ||
      '',
    left + 49,
    iconY + 13,
    {
      'font-size': 8,
      'font-family': 'IBM Plex Mono, monospace',
      fill: iconColor,
      'letter-spacing': 1.1,
    },
  );
  const serif = node.emphasis === 'hero' || ['milestone', 'note'].includes(node.kind);
  const font = serif ? 25 : 18;
  const baseline = iconY + 43;
  labelLines.forEach((line, index) =>
    text(line, left + 20, baseline + index * (serif ? 25 : 21), {
      'font-size': font,
      'font-family': serif
        ? 'Instrument Serif, Georgia, serif'
        : dark
          ? 'IBM Plex Mono, monospace'
          : 'DM Sans, sans-serif',
      fill: dark ? '#f6f4ec' : '#30332e',
      'font-weight': serif ? 400 : 500,
    }),
  );
  if (detail && labelLines.length === 1) {
    const detailLines = visualTextLines(detail, Math.floor((w - 40) / (compact ? 5.8 : 5.3)), 2);
    detailLines.forEach((line, index) =>
      text(line, left + 20, h / 2 - (detailLines.length === 2 ? 30 : 17) + index * 14, {
        'font-size': compact ? 11 : 10,
        fill: dark ? '#b5c5c4' : '#777b72',
      }),
    );
  }
  return group;
}

export { visualElement };
