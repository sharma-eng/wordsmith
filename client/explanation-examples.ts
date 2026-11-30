import type { SceneNode, SceneGroup, SceneEdge, Illustration } from '../shared/scene.ts';
import { upgradeScene } from './rich-scene.ts';
import { validateExplanationScene } from './explanations.ts';
const exNode = (id: string, label: string, extras: Partial<SceneNode> = {}) => ({
  id,
  label,
  kind: 'note',
  detail: '',
  icon: 'idea',
  tone: 'accent',
  ...extras,
});
const exPlan = (
  id: string,
  kind: string,
  node_ids: string[],
  extras: Partial<Illustration> = {},
) => ({
  id,
  kind,
  node_ids,
  label: '',
  state: 'running',
  variant: 'default',
  steps: [],
  ...extras,
});
const exExample = (
  label: string,
  text: string,
  type: string,
  nodes: SceneNode[],
  illustration: Illustration,
  groups: SceneGroup[] = [],
  edges: SceneEdge[] = [],
) => ({
  label,
  text,
  scene: validateExplanationScene({
    ...upgradeScene({
      title: label,
      type,
      nodes,
      groups,
      edges,
    }),
    behaviors: [],
    illustrations: [illustration],
  }),
});
export const explanationExamples = [
  exExample(
    'Through a customer’s eyes',
    'A customer discovers our product, signs up, checks out, and then contacts support. Checkout is frustrating because the payment form is confusing.',
    'journey',
    [
      exNode('discover', 'Discover', {
        icon: 'idea',
        detail: 'Find the product',
      }),
      exNode('signup', 'Sign up', {
        icon: 'person',
        detail: 'Create an account',
      }),
      exNode('checkout', 'Check out', {
        icon: 'app',
        detail: 'The payment form is confusing',
        tone: 'caution',
        state: 'blocked',
      }),
      exNode('support', 'Get support', {
        icon: 'person',
        tone: 'positive',
      }),
    ],
    exPlan('customer-journey', 'journey', ['discover', 'signup', 'checkout', 'support']),
    [],
    [
      {
        from: 'discover',
        to: 'signup',
        label: 'Then',
      },
      {
        from: 'signup',
        to: 'checkout',
        label: 'Then',
      },
      {
        from: 'checkout',
        to: 'support',
        label: 'Needs help',
      },
    ],
  ),
  exExample(
    'A delay ripples outward',
    'Slow responses cause customer frustration. That frustration leads to more cancellations.',
    'causal',
    [
      exNode('delay', 'Slow responses', {
        icon: 'clock',
        tone: 'caution',
      }),
      exNode('frustration', 'Customer frustration', {
        icon: 'person',
        tone: 'caution',
      }),
      exNode('cancellations', 'More cancellations', {
        icon: 'chart',
        tone: 'caution',
      }),
    ],
    exPlan('causal-ripple', 'cause', ['delay', 'frustration', 'cancellations']),
    [],
    [
      {
        from: 'delay',
        to: 'frustration',
        label: 'Causes',
      },
      {
        from: 'frustration',
        to: 'cancellations',
        label: 'Leads to',
      },
    ],
  ),
  exExample(
    'The same API, a different path',
    'Before the change, our API read Postgres for every request. After the change, that same API reads from a cache first.',
    'transformation',
    [
      exNode('api-before', 'API', {
        kind: 'process',
        icon: 'server',
        detail: 'Reads Postgres for every request',
        group: 'before',
      }),
      exNode('api-after', 'API', {
        kind: 'process',
        icon: 'server',
        detail: 'Reads the cache first',
        group: 'after',
        tone: 'positive',
      }),
    ],
    exPlan('api-change', 'transform', ['api-before', 'api-after']),
    [
      {
        id: 'before',
        label: 'Before',
      },
      {
        id: 'after',
        label: 'After',
      },
    ],
    [
      {
        from: 'api-before',
        to: 'api-after',
        label: 'The same API changes',
      },
    ],
  ),
  exExample(
    'Watch a small array sort itself',
    'Show bubble sort on the array 3, 1, 2. Compare adjacent values and swap them when they are out of order.',
    'algorithm',
    [
      exNode('array', 'Bubble sort · [3, 1, 2]', {
        kind: 'code',
        icon: 'code',
        emphasis: 'hero',
      }),
    ],
    exPlan('sort-trace', 'algorithm', ['array'], {
      variant: 'array',
      steps: [
        {
          label: 'Compare the first pair: 3 and 1.',
          values: ['3', '1', '2'],
          active_indices: [0, 1],
          pointer: 0,
        },
        {
          label: 'Swap them. Compare the next pair: 3 and 2.',
          values: ['1', '3', '2'],
          active_indices: [1, 2],
          pointer: 1,
        },
        {
          label: 'Swap again. Check that the first pair is ordered.',
          values: ['1', '2', '3'],
          active_indices: [0, 1],
          pointer: 0,
        },
        {
          label: 'No swaps remain. The array is sorted.',
          values: ['1', '2', '3'],
          active_indices: [],
          pointer: null,
        },
      ],
    }),
  ),
  exExample(
    'The numbers, in proportion',
    'The measured response times are 80 milliseconds for search, 120 milliseconds for checkout, and 60 milliseconds for the profile page. Show a bar chart.',
    'chart',
    [
      exNode('search', 'Search', {
        kind: 'metric',
        value: '80 ms',
      }),
      exNode('checkout-time', 'Checkout', {
        kind: 'metric',
        value: '120 ms',
        tone: 'caution',
      }),
      exNode('profile', 'Profile', {
        kind: 'metric',
        value: '60 ms',
        tone: 'positive',
      }),
    ],
    exPlan('response-times', 'chart', ['search', 'checkout-time', 'profile'], {
      variant: 'bars',
    }),
  ),
  exExample(
    'A roadmap finding its rhythm',
    'Research in week one, prototype in week two, customer testing in week three, and launch in week four.',
    'timeline',
    [
      exNode('research', 'Research', {
        kind: 'milestone',
        icon: 'idea',
        detail: 'Week 1',
      }),
      exNode('prototype', 'Prototype', {
        kind: 'milestone',
        icon: 'code',
        detail: 'Week 2',
      }),
      exNode('test', 'Test with people', {
        kind: 'milestone',
        icon: 'person',
        detail: 'Week 3',
      }),
      exNode('launch', 'Launch', {
        kind: 'milestone',
        icon: 'target',
        detail: 'Week 4',
        tone: 'positive',
      }),
    ],
    exPlan('launch-roadmap', 'timeline', ['research', 'prototype', 'test', 'launch']),
  ),
  exExample(
    'A thought finding its shape',
    'Our product launch brings together research, design, engineering, and marketing.',
    'mindmap',
    [
      exNode('launch-theme', 'Product launch', {
        emphasis: 'hero',
        icon: 'target',
      }),
      exNode('research-branch', 'Research', {
        icon: 'idea',
      }),
      exNode('design-branch', 'Design', {
        icon: 'app',
        tone: 'positive',
      }),
      exNode('engineering-branch', 'Engineering', {
        icon: 'code',
      }),
      exNode('marketing-branch', 'Marketing', {
        icon: 'person',
        tone: 'positive',
      }),
    ],
    exPlan('launch-concepts', 'concept', [
      'launch-theme',
      'research-branch',
      'design-branch',
      'engineering-branch',
      'marketing-branch',
    ]),
    [],
    ['research-branch', 'design-branch', 'engineering-branch', 'marketing-branch'].map((to) => ({
      from: 'launch-theme',
      to,
      label: 'Includes',
    })),
  ),
  exExample(
    'From possibilities to a choice',
    'Think of choosing a product idea as a funnel: start with many ideas, narrow them to promising prototypes, then choose a validated direction. We do not have counts yet.',
    'funnel',
    [
      exNode('ideas', 'Many ideas', {
        detail: 'Explore possibilities',
      }),
      exNode('prototypes', 'Promising prototypes', {
        detail: 'Try the strongest ideas',
        tone: 'positive',
      }),
      exNode('direction', 'Validated direction', {
        detail: 'Choose what works',
        tone: 'positive',
      }),
    ],
    exPlan('idea-funnel', 'funnel', ['ideas', 'prototypes', 'direction']),
  ),
  exExample(
    'Speed and confidence',
    'Put our release trade-off on a balance: shipping sooner gives us speed, while testing more gives us confidence. We have not chosen a winner.',
    'balance',
    [
      exNode('speed', 'Ship sooner', {
        detail: 'Learn from real use',
        icon: 'clock',
        group: 'speed',
      }),
      exNode('confidence', 'Test more', {
        detail: 'Find issues before release',
        icon: 'shield',
        group: 'confidence',
        tone: 'positive',
      }),
    ],
    exPlan('release-balance', 'balance', ['speed', 'confidence']),
    [
      {
        id: 'speed',
        label: 'Speed',
      },
      {
        id: 'confidence',
        label: 'Confidence',
      },
    ],
  ),
];
