import type { SceneNode, SceneEdge, Behavior } from '../shared/scene.ts';
import { upgradeScene } from './rich-scene.ts';
import { validateBehaviorScene } from './behaviors.ts';
const storyNode = (
  id: string,
  label: string,
  kind: string,
  icon: string,
  tone = 'accent',
  emphasis = 'normal',
) => ({
  id,
  label,
  kind,
  detail: '',
  group: '',
  icon,
  tone,
  emphasis,
  state: 'normal',
  value: '',
});
const storyBehavior = (
  id: string,
  kind: string,
  sources: string[],
  targets: string[],
  via = '',
  state = 'running',
  quantity: number | null = null,
  label = '',
) => ({
  id,
  kind,
  sources,
  targets,
  via,
  state,
  quantity,
  label,
});
const clients = storyNode('requests', 'Incoming requests', 'actor', 'app');
const api = storyNode('api', 'API service', 'process', 'server', 'caution', 'hero');
const queue = storyNode('queue', 'Request queue', 'queue', 'queue', 'accent');
const workers = storyNode('workers', 'Workers', 'process', 'code', 'positive', 'hero');
const makeStory = (nodes: SceneNode[], edges: SceneEdge[], behaviors: Behavior[]) =>
  validateBehaviorScene({
    ...upgradeScene({
      title: 'Give the system room to breathe',
      type: 'architecture',
      groups: [],
      nodes,
      edges,
    }),
    behaviors,
  });
const firstText = 'Incoming requests overwhelm our API service. Work is piling up.';
const secondText = firstText + ' Put a request queue in front of the API to buffer the work.';
const thirdText =
  secondText + ' Add three workers to consume the queue, call the API, and drain the backlog.';
export const pressureStory = {
  label: 'A system under pressure',
  stages: [
    {
      chapter: 'Pressure builds',
      next: 'Insert a queue',
      text: firstText,
      scene: makeStory(
        [clients, api],
        [
          {
            from: 'requests',
            to: 'api',
            label: 'Arrives',
          },
        ],
        [
          storyBehavior('request-stream', 'flow', ['requests'], ['api'], '', 'congested'),
          storyBehavior(
            'waiting-work',
            'accumulate',
            [],
            ['api'],
            '',
            'congested',
            null,
            'Work is piling up',
          ),
        ],
      ),
    },
    {
      chapter: 'Make room for waiting work',
      next: 'Add three workers',
      text: secondText,
      scene: makeStory(
        [clients, api, queue],
        [
          {
            from: 'requests',
            to: 'queue',
            label: 'Buffers',
          },
          {
            from: 'queue',
            to: 'api',
            label: 'Processes',
          },
        ],
        [
          storyBehavior('request-stream', 'flow', ['requests'], ['api'], 'queue', 'congested'),
          storyBehavior(
            'waiting-work',
            'accumulate',
            [],
            ['queue'],
            '',
            'congested',
            null,
            'Buffered work',
          ),
        ],
      ),
    },
    {
      chapter: 'Process in parallel',
      next: '',
      text: thirdText,
      scene: makeStory(
        [clients, api, queue, workers],
        [
          {
            from: 'requests',
            to: 'queue',
            label: 'Buffers',
          },
          {
            from: 'queue',
            to: 'workers',
            label: 'Distributes',
          },
          {
            from: 'workers',
            to: 'api',
            label: 'Calls',
          },
        ],
        [
          storyBehavior('request-stream', 'flow', ['requests'], ['workers'], 'queue'),
          storyBehavior(
            'waiting-work',
            'accumulate',
            [],
            ['queue'],
            '',
            'running',
            null,
            'Drain the backlog',
          ),
          storyBehavior(
            'worker-pool',
            'parallel',
            ['queue'],
            ['workers'],
            '',
            'running',
            3,
            'Process in parallel',
          ),
          storyBehavior('service-calls', 'flow', ['workers'], ['api']),
        ],
      ),
    },
  ],
};
