import type { Scene } from '../shared/scene.ts';
export interface StoryStage {
  chapter: string;
  next: string;
  text: string;
  scene: Scene;
}
export type PreparedExample =
  | { label: string; text: string; scene: Scene; stages?: never }
  | { label: string; stages: StoryStage[]; text?: never; scene?: never };
import { upgradeScene } from './rich-scene.ts';
import { pressureStory } from './behavior-demo.ts';
import { explanationExamples } from './explanation-examples.ts';
const examples: { label: string; text: string; scene: Scene }[] = [
  {
    label: 'System architecture',
    text: 'We have a frontend that calls an API. The API writes to Postgres and publishes events to a queue. A worker consumes the queue and sends emails.',
    scene: {
      title: 'An event-driven application',
      type: 'architecture',
      nodes: [
        {
          id: 'frontend',
          label: 'Frontend',
          kind: 'actor',
          detail: 'User-facing application',
        },
        {
          id: 'api',
          label: 'API',
          kind: 'process',
          detail: 'Handles application requests',
        },
        {
          id: 'postgres',
          label: 'Postgres',
          kind: 'database',
          detail: 'Application data',
        },
        {
          id: 'queue',
          label: 'Event queue',
          kind: 'queue',
          detail: 'Asynchronous events',
        },
        {
          id: 'worker',
          label: 'Worker',
          kind: 'process',
          detail: 'Background processing',
        },
        {
          id: 'email',
          label: 'Email',
          kind: 'process',
          detail: 'Outbound messages',
        },
      ],
      edges: [
        {
          from: 'frontend',
          to: 'api',
          label: 'Calls',
        },
        {
          from: 'api',
          to: 'postgres',
          label: 'Writes',
        },
        {
          from: 'api',
          to: 'queue',
          label: 'Publishes',
        },
        {
          from: 'queue',
          to: 'worker',
          label: 'Consumes',
        },
        {
          from: 'worker',
          to: 'email',
          label: 'Sends',
        },
      ],
    },
  },
  {
    label: 'A branching idea',
    text: 'Our product launch has four workstreams: Research, Design, Engineering, and Marketing.',
    scene: {
      title: 'A shared plan for launch',
      type: 'mindmap',
      nodes: [
        {
          id: 'launch',
          label: 'Product launch',
          kind: 'process',
          detail: '',
        },
        {
          id: 'research',
          label: 'Research',
          kind: 'note',
          detail: '',
        },
        {
          id: 'design',
          label: 'Design',
          kind: 'note',
          detail: '',
        },
        {
          id: 'engineering',
          label: 'Engineering',
          kind: 'code',
          detail: '',
        },
        {
          id: 'marketing',
          label: 'Marketing',
          kind: 'note',
          detail: '',
        },
      ],
      edges: ['research', 'design', 'engineering', 'marketing'].map((to) => ({
        from: 'launch',
        to,
        label: '',
      })),
    },
  },
  {
    label: 'A simple workflow',
    text: 'First capture an idea, then build a prototype. Test it with people. If it works, launch; otherwise go back and improve the prototype.',
    scene: {
      title: 'From an idea to a launch',
      type: 'flow',
      nodes: [
        {
          id: 'idea',
          label: 'Capture idea',
          kind: 'note',
          detail: '',
        },
        {
          id: 'prototype',
          label: 'Prototype',
          kind: 'code',
          detail: '',
        },
        {
          id: 'test',
          label: 'Test with people',
          kind: 'process',
          detail: '',
        },
        {
          id: 'decision',
          label: 'Does it work?',
          kind: 'decision',
          detail: '',
        },
        {
          id: 'launch',
          label: 'Launch',
          kind: 'process',
          detail: '',
        },
      ],
      edges: [
        {
          from: 'idea',
          to: 'prototype',
          label: 'Explore',
        },
        {
          from: 'prototype',
          to: 'test',
          label: 'Validate',
        },
        {
          from: 'test',
          to: 'decision',
          label: 'Feedback',
        },
        {
          from: 'decision',
          to: 'launch',
          label: 'Yes',
        },
        {
          from: 'decision',
          to: 'prototype',
          label: 'No · improve',
        },
      ],
    },
  },
];

// Prepared compositions use the same vocabulary and renderer as the live model.
examples[0].scene.type = 'layers';
examples[0].scene.groups = [
  {
    id: 'requests',
    label: 'The request path',
  },
  {
    id: 'background',
    label: 'Work in the background',
  },
];
examples[0].scene.nodes = examples[0].scene.nodes.map((node) => ({
  ...node,
  kind: node.id === 'frontend' ? 'process' : node.kind,
  group: ['frontend', 'api', 'postgres'].includes(node.id) ? 'requests' : 'background',
  icon: {
    frontend: 'app',
    api: 'shield',
    postgres: 'database',
    queue: 'queue',
    worker: 'code',
    email: 'cloud',
  }[node.id],
  tone: ['queue', 'worker', 'email'].includes(node.id) ? 'positive' : 'accent',
  emphasis: node.id === 'api' ? 'hero' : 'normal',
}));
examples[1].scene.nodes = examples[1].scene.nodes.map((node, index) => ({
  ...node,
  tone: index ? (index % 2 ? 'accent' : 'positive') : 'accent',
  emphasis: index ? 'normal' : 'hero',
}));
examples[2].scene.nodes = examples[2].scene.nodes.map((node) => ({
  ...node,
  tone: node.kind === 'decision' ? 'caution' : node.id === 'launch' ? 'positive' : 'accent',
  emphasis: node.kind === 'decision' ? 'hero' : 'normal',
}));
examples.forEach((example) => {
  example.scene = upgradeScene(example.scene);
});
examples.push({
  label: 'A launch in four chapters',
  text: 'In week one we research the problem. In week two we make a prototype. In week three we test it with people. In week four we launch.',
  scene: upgradeScene({
    title: 'From a question to a launch',
    type: 'timeline',
    groups: [],
    nodes: [
      {
        id: 'research',
        label: 'Understand the problem',
        kind: 'milestone',
        detail: 'Week 1 · Research',
        icon: 'idea',
        tone: 'accent',
      },
      {
        id: 'prototype',
        label: 'Make it tangible',
        kind: 'milestone',
        detail: 'Week 2 · Prototype',
        icon: 'code',
        tone: 'accent',
      },
      {
        id: 'test',
        label: 'Learn from people',
        kind: 'milestone',
        detail: 'Week 3 · User testing',
        icon: 'person',
        tone: 'caution',
      },
      {
        id: 'launch',
        label: 'Put it in the world',
        kind: 'milestone',
        detail: 'Week 4 · Launch',
        icon: 'target',
        tone: 'positive',
      },
    ],
    edges: [
      {
        from: 'research',
        to: 'prototype',
        label: 'Shape',
      },
      {
        from: 'prototype',
        to: 'test',
        label: 'Validate',
      },
      {
        from: 'test',
        to: 'launch',
        label: 'Release',
      },
    ],
  }),
});
examples.push({
  label: 'Two approaches, one decision',
  text: 'We are comparing synchronous and queued work. Synchronous work gives immediate feedback but a slow request blocks the user. The current latency is 80 milliseconds. A queue isolates failures and lets workers scale, but results arrive later. The team said: keep the simple path simple.',
  scene: upgradeScene({
    title: 'Immediate feedback, or room to grow?',
    type: 'comparison',
    groups: [
      {
        id: 'sync',
        label: 'Keep it synchronous',
      },
      {
        id: 'async',
        label: 'Put it on a queue',
      },
    ],
    nodes: [
      {
        id: 'feedback',
        label: 'Immediate feedback',
        kind: 'process',
        detail: 'Results in the same request',
        group: 'sync',
        icon: 'app',
        tone: 'positive',
        emphasis: 'hero',
      },
      {
        id: 'latency',
        label: 'Current latency',
        kind: 'metric',
        value: '80 ms',
        detail: 'Measured in the current path',
        group: 'sync',
        icon: 'clock',
        tone: 'accent',
      },
      {
        id: 'blocking',
        label: 'Slow work blocks people',
        kind: 'note',
        detail: 'The user waits for completion',
        group: 'sync',
        icon: 'person',
        tone: 'caution',
      },
      {
        id: 'isolation',
        label: 'Failures stay isolated',
        kind: 'process',
        detail: 'Workers can scale independently',
        group: 'async',
        icon: 'shield',
        tone: 'positive',
        emphasis: 'hero',
      },
      {
        id: 'eventual',
        label: 'Results arrive later',
        kind: 'note',
        detail: 'Delayed feedback is a tradeoff',
        group: 'async',
        icon: 'clock',
        tone: 'caution',
      },
      {
        id: 'principle',
        label: 'A principle to keep',
        kind: 'quote',
        detail: 'Keep the simple path simple.',
        group: 'async',
        icon: 'idea',
        tone: 'accent',
      },
    ],
    edges: [],
  }),
});
export const preparedExamples: PreparedExample[] = [
  ...examples,
  pressureStory,
  ...explanationExamples,
];
