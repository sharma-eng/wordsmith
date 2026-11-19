# Spoken Canvas

A private voice-to-visual meeting workspace powered by a streaming OpenAI model. The interface uses a full-window paper canvas, ink diagrams, editorial typography, and a compact voice dock. Transcript, examples, and layout/export tools open on demand. All fonts are bundled locally with their licenses.

Use Space to start or pause listening and T to open the transcript when not editing a field. Flow and architecture diagrams arrange vertically on phones; drag to pan, use the zoom controls, or choose Fit to reset the view. Focus mode keeps the voice control available.

The Mute button beside the voice control stops microphone input and becomes Unmute. The canvas and transcript stay in place, and unmuting continues the same discussion. Late recognition results from the muted session are ignored, including during a quick unmute.

## Architecture

Browser speech recognition produces interim and final transcript updates. The single-request queue coalesces new speech with a maximum wait, allows the current model response to finish, and then processes the latest transcript. A server-side Cloudflare Worker calls the OpenAI Responses API with a strict component schema and `store: false`. Complete components render as the JSON streams. A final validated scene commits the partial scene. Epochs prevent late responses from restoring cleared content or shifting attention to a previous discussion.

The model chooses `update`, `focus`, or `hold` in one streaming request. It receives the current diagram, the latest transcript change and up to 2,400 characters of preceding context. It can ignore chatter/repetition, direct attention to existing concepts, or revise the picture while preserving IDs and unaffected ideas. The prompt explicitly preserves negation, corrections, conditions, tentative proposals and meaningful short replies. Only pure vocal fillers such as “um, uh” are skipped locally; the original transcript stays intact. Older open tabs retain the original scene response format.

PixiJS is the visible renderer, with retained native graphics and text, animated entrances and connections, and interpolated positions and camera framing. The existing keyed SVG supplies layout geometry, accessible scene descriptions, vector export and a fallback if WebGL is unavailable. Only trusted component primitives are converted to Pixi graphics. Proposed ideas use a dashed outline and a visible “Proposed” label, including on phones. The model's current concepts receive a warm highlight. Chatter and focus-only responses do not rebuild the diagram or add undo entries. Reduced-motion preferences disable movement, and SVG export includes a static snapshot of the visual behaviors.

Protocol 3 adds a bounded behavior catalog: flow, accumulate, parallel and wrap. The model chooses behaviors from the meaning of the discussion. Requests travel along supported graph routes; overload builds a visible backlog; inserting a queue moves existing waiting work into it; parallel worker lanes process the buffer; a decorator encloses its handler. Stable behavior IDs preserve tokens and backlog between updates. Explicit worker counts are respected, and unspecified counts use representative lanes with an ellipsis. Proposed and paused behaviors stay still. Motion is labeled illustrative: token counts and animation rates are never presented as measured throughput or backlog. Adding workers does not imply the bottleneck is resolved unless the speaker says so.

Protocol 4 adds journeys, causal scenes, before/after transformations, algorithm traces, charts, funnels and qualitative balances. Timelines and concept maps also have semantic animation plans. The model selects a bounded `illustrations` catalog from what the speaker means; the client draws trusted SVG primitives as native Pixi graphics. A person travels through journey stages, effects ripple along stated causal links, corresponding before/after states transition, and branching ideas keep the same scene identity as new thoughts arrive. Timelines highlight the narrated milestone without claiming future work is complete. Each form has a prepared example in Examples and a manual layout choice in the view menu.

The selected form supplies its intrinsic visual treatment if a redundant illustration plan is omitted or still streaming. This uses the existing model-supplied nodes, groups and edges; it never supplies missing numeric data, relationships or algorithm steps. An algorithm without a supplied trace stays at a descriptive scaffold, and a chart without comparable supplied values becomes ordinary components.

Charts use metric nodes with actual spoken values and a common unit. Bar charts retain a zero baseline and support negative values; ordered series can use a line. Incompatible or missing data stays visible as ordinary components without a misleading common scale. Funnels without counts are labeled not to scale, and a balance does not assign weights or a winner. Algorithm traces are illustrative states derived by the model from a supplied input and operation; they do not execute generated code. Array, reference and stack views support at most 12 steps and 12 values per step. Pause motion, Next step and Replay let the user inspect the explanation. Mute continues to control microphone input independently.

The live path has no regex parser or automatic fake visual fallback. Sample diagrams are explicitly labeled prepared examples. No configured model returns an actionable setup state.

The current generation protocol lets the model compose a visual explanation using seven forms: flow, architecture, mind map, cards, timeline, comparison, and layers. Boundaries and alternatives become labeled regions. People, services, stored data, queues, decisions, coding patterns, ideas, milestones, metrics, and direct quotes have distinct rendering. Semantic color, icons, emphasis, and explicit proposed/blocked/open states convey meaning. Metrics use only spoken numbers; percentages between 0 and 100 also draw an exact proportion ring. No charts, scores, dates, or progress are invented to decorate a scene.

The Follow control gently frames the concepts named by the model's focus IDs. It keeps long scenes readable on phones and moves with the developing explanation. Panning or zooming takes precedence; Fit shows the entire composition, and Follow resumes attention tracking. Reduced-motion preferences settle both layout and camera immediately. Prepared examples include layers, a four-stage roadmap, and a comparison with real sample numbers and an explicitly supplied quote. They use the same renderer as the live path and remain labeled samples.

Protocol 4 uses a strict, bounded schema with up to 16 nodes, 32 edges, four groups, eight processing behaviors and three illustration plans. It renders complete components progressively and uses a single model call per meaningful transcript update. Protocols 3, 2, 1 and the original plain scene protocol remain available for older tabs; their response schemas are retained. The contracts and validation live in client/rich-scene.mjs, client/behaviors.mjs and client/explanations.mjs. Reusable visual components live in client/visual-components.mjs and client/explanation-components.mjs, Pixi rendering in client/pixi-stage.mjs, and camera interpolation in client/camera.mjs. No model-generated HTML, JavaScript or SVG is executed. The prepared “Watch a system come to life” example shows overload, queue insertion and parallel draining through the same renderer; it is clearly labeled as prepared animation.

## Model access

Configure `OPENAI_API_KEY` as a Sites runtime secret using the OpenAI Developers plugin's `openai-platform-api-key` skill and its approval flow. `OPENAI_MODEL` defaults to `gpt-4.1-mini` and can be set as a runtime variable. Do not put keys in source, the hosting manifest, or chat.

The Model connection panel runs a small non-streaming model request when Connect is pressed. It shows a checking state, validates model access, and reports rejected keys, quota/billing errors, and network failures beside the button. The panel is rendered in the page and does not require native dialog support.

The Model connection flow verifies a key once and saves it encrypted in the private app’s D1 database. The same connection then works on every authorized device without a browser cookie or repeated key entry. An older remembered browser cookie is promoted automatically on first use, and older open tabs can migrate a verified in-memory key after a successful generation. CANVAS_COOKIE_SECRET is a random 32-byte base64 Sites runtime secret used only on the server. Legacy cookies are bound to this exact Site origin, expire after one year without a visit, and are migrated to the app store when available. The encrypted server record has no app-imposed expiration; it remains until disconnected or replaced. The actual key is never returned to browser JavaScript or put in source or browser storage APIs. A server-configured OPENAI_API_KEY still takes precedence. Usage is billed to the key’s account.

Model → Disconnect app removes the saved key for all devices. A non-secret tombstone prevents an older browser cookie or open tab from restoring a disconnected key. Invalid replacement keys never overwrite the saved connection. The app-owned app_model_connection table is bootstrapped if absent; no migration-owned tables are changed. It stores ciphertext and an update timestamp only. Existing connected tabs automatically migrate their in-memory key after a successful diagram request. Without CANVAS_COOKIE_SECRET, the app retains the previous session-only fallback. No API key or encryption secret is committed to the repository.

Sites dispatch enforces the existing owner-only audience. The app stays private; changing access would require revisiting API authorization and usage limits. The DB binding stores only the encrypted model connection; transcripts are not persisted.

## Build and checks

Node 22 or later. PixiJS is bundled locally; esbuild is a build dependency. Install the pinned lockfile before building:

```sh
npm ci
npm test
npm run build
```

Source assets live in `client/`, shared scene validation in `client/scene.mjs`, and the backend in `worker/index.mjs`. The build combines the browser modules into one deferred script and bundles Pixi separately at `/pixi.js`, so the controls do not rely on module imports or a CDN. The Pixi CSP-safe uniform synchronizers preserve `script-src 'self'` without permitting eval. Third-party licenses are served at `/licenses/third-party.txt`. The deterministic build embeds the assets into a Worker module at `dist/server/index.js`. Package `.openai/hosting.json` and `dist/` for Sites.

The browser regression uses installed Playwright and Chromium (`CANVAS_CHROMIUM` can override the executable). Run `npm run test:browser` and `npm run test:remember` after building. The latter checks reload, a restored browser session, key invisibility to page scripts, generation without key entry, and Forget. It checks native browser timer behavior, successful connection confirmation, typed and simulated spoken diagram generation, clear, samples, and rejected keys.

Tests cover the request queue under continuous speech, stale-response isolation, fragmented SSE, partial JSON components, model errors, secret handling, graph cycles, scene validation, simulated recognition, and the client-to-model-stream integration. Provider responses are mocked: live model quality and latency require an active API key. Real microphone capture and direct control of the user’s signed-in app tab remain unverified. The Chromium browser regression uses synthetic provider responses; production logs independently confirmed successful real connection checks.

API documentation: https://developers.openai.com/api/docs/guides/structured-outputs and https://developers.openai.com/api/docs/guides/streaming-responses

Run `npm run test:app-connection` for the independent desktop/phone regression against the real SQLite-backed credential handler and mocked provider.

Run `npm run test:living-canvas` for the Chromium regression covering persistent DOM identity, animated entrances and layout, local filler skipping, semantic holds, focus, corrections, reduced motion, mobile attention, undo, and static SVG export.

Run `npm run test:rich-canvas` for rich protocol and actual DOM rendering checks: composition changes, groups, metrics, quotes, proportion rings, timelines, camera interpolation, readable phone focus, manual pan/fit precedence, semantic hold, state badges, and standalone SVG export. Unit checks also cover layout bounds and separation in all seven forms.

Run `npm run test:pixi` for actual Chromium GPU rendering under the production CSP, changing animation pixels, persistent backlog through queue insertion, parallel draining, corrected worker counts, wrapping, mute, static reduced motion, mobile framing, clearing and valid vector export. These browser checks use mocked provider responses; unit checks also validate supported routes and bounded persistent animation state.

The explanation unit suite checks all nine illustration kinds, chart values and units, bounded algorithm traces, pause/step/replay, persistent journey identity, component bounds and separation, standalone SVG output, inert provider text, streamed plans, stable reference remapping and protocol 4. It also runs animation drawing commands against actual Pixi Graphics objects without initializing a browser renderer. These checks do not substitute for browser/GPU or microphone QA of the new forms.
