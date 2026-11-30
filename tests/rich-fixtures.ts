export const visualNode = (id, label, extras = {}) => ({
  id,
  label,
  kind: 'process',
  detail: '',
  group: '',
  icon: 'server',
  tone: 'neutral',
  emphasis: 'normal',
  state: 'normal',
  value: '',
  ...extras,
});
export const comparisonFixture = {
  title: 'Immediate feedback, or room to grow?',
  type: 'comparison',
  groups: [
    { id: 'sync', label: 'Synchronous' },
    { id: 'async', label: 'Queued work' },
  ],
  nodes: [
    visualNode('immediate', 'Immediate feedback', {
      group: 'sync',
      icon: 'app',
      tone: 'positive',
      emphasis: 'hero',
    }),
    visualNode('latency', 'Current latency', {
      group: 'sync',
      kind: 'metric',
      icon: 'clock',
      tone: 'accent',
      value: '80 ms',
    }),
    visualNode('isolation', 'Failures stay isolated', {
      group: 'async',
      icon: 'shield',
      tone: 'positive',
      emphasis: 'hero',
    }),
    visualNode('later', 'Results arrive later', {
      group: 'async',
      kind: 'quote',
      icon: 'clock',
      tone: 'caution',
      detail: 'Keep the simple path simple.',
    }),
    visualNode('adoption', 'Queue adoption', {
      group: 'async',
      kind: 'metric',
      icon: 'chart',
      tone: 'positive',
      value: '80%',
    }),
  ],
  edges: [],
};
export const timelineFixture = {
  title: 'From a question to a launch',
  type: 'timeline',
  groups: [],
  nodes: [
    visualNode('research', 'Research', {
      kind: 'milestone',
      detail: 'Week 1',
      icon: 'idea',
      tone: 'accent',
    }),
    visualNode('prototype', 'Prototype', {
      kind: 'milestone',
      detail: 'Week 2',
      icon: 'code',
      tone: 'accent',
    }),
    visualNode('test', 'Test with people', {
      kind: 'milestone',
      detail: 'Week 3',
      icon: 'person',
      tone: 'caution',
    }),
    visualNode('launch', 'Launch', {
      kind: 'milestone',
      detail: 'Week 4',
      icon: 'target',
      tone: 'positive',
      state: 'proposed',
    }),
  ],
  edges: [
    { from: 'research', to: 'prototype', label: 'Shape' },
    { from: 'prototype', to: 'test', label: 'Validate' },
    { from: 'test', to: 'launch', label: 'Release' },
  ],
};
export const layersFixture = {
  title: 'How the system fits together',
  type: 'layers',
  groups: [
    { id: 'ui', label: 'Experience' },
    { id: 'app', label: 'Application' },
    { id: 'data', label: 'Data' },
  ],
  nodes: [
    visualNode('person', 'The customer', {
      group: 'ui',
      kind: 'actor',
      icon: 'person',
      tone: 'accent',
    }),
    visualNode('frontend', 'Web application', { group: 'ui', icon: 'app', tone: 'accent' }),
    visualNode('api', 'API', { group: 'app', icon: 'shield', tone: 'positive', emphasis: 'hero' }),
    visualNode('worker', 'Retry with backoff', {
      group: 'app',
      kind: 'code',
      icon: 'code',
      tone: 'positive',
    }),
    visualNode('database', 'Postgres', {
      group: 'data',
      kind: 'database',
      icon: 'database',
      tone: 'caution',
    }),
  ],
  edges: [
    { from: 'person', to: 'frontend', label: 'Uses' },
    { from: 'frontend', to: 'api', label: 'Calls' },
    { from: 'api', to: 'database', label: 'Writes' },
  ],
};
