# Spoken Canvas

A private voice-to-visual meeting workspace powered by a streaming OpenAI model. The interface uses a full-window paper canvas, ink diagrams, editorial typography, and a compact voice dock. Transcript, examples, and layout/export tools open on demand. All fonts are bundled locally with their licenses.

Use Space to start or pause listening and T to open the transcript when not editing a field. Flow and architecture diagrams arrange vertically on phones; drag to pan, use the zoom controls, or choose Fit to reset the view. Focus mode keeps the voice control available.

## Architecture

Browser speech recognition produces interim and final transcript updates. The single-request queue coalesces new speech with a maximum wait, allows the current model response to finish, and then processes the latest transcript. A server-side Cloudflare Worker calls the OpenAI Responses API with a strict component schema and `store: false`. Complete components render as the JSON streams. A final validated scene replaces the partial scene. Epochs prevent late responses from restoring cleared content.

The live path has no regex parser or automatic fake visual fallback. Sample diagrams are explicitly labeled prepared examples. No configured model returns an actionable setup state.

Components: actor, process, database, queue, decision, note, code. Layouts: flow, architecture, mind map, cards. Includes labeled graph edges, presentation mode, zoom, undo, and SVG export.

## Model access

Configure `OPENAI_API_KEY` as a Sites runtime secret using the OpenAI Developers plugin's `openai-platform-api-key` skill and its approval flow. `OPENAI_MODEL` defaults to `gpt-4.1-mini` and can be set as a runtime variable. Do not put keys in source, the hosting manifest, or chat.

The Model connection panel runs a small non-streaming model request when Connect is pressed. It shows a checking state, validates model access, and reports rejected keys, quota/billing errors, and network failures beside the button. The panel is rendered in the page and does not require native dialog support.

Alternatively, the app accepts a session key held only in browser memory. It is forwarded through the private server to OpenAI and never saved by the app. A server-configured key takes precedence and is never returned to the browser. Usage is billed to the key's account.

Sites dispatch enforces the existing owner-only audience. The app must stay private; changing access would require revisiting API authorization and usage limits. There are no app storage bindings or transcript persistence.

## Build and checks

No runtime dependencies. Node 22 or later:

```sh
node --test tests/*.test.mjs
node scripts/build.mjs
```

Source assets live in `client/`, shared scene validation in `client/scene.mjs`, and the backend in `worker/index.mjs`. The build combines the browser modules into one deferred script, so the controls do not rely on module imports in embedded browsers. The deterministic build embeds the assets into a Worker module at `dist/server/index.js`. Package `.openai/hosting.json` and `dist/` for Sites.

The browser regression uses installed Playwright and Chromium (`CANVAS_CHROMIUM` can override the executable). Run `npm run test:browser` after building. It checks native browser timer behavior, successful connection confirmation, typed and simulated spoken diagram generation, clear, samples, and rejected keys.

Tests cover the request queue under continuous speech, stale-response isolation, fragmented SSE, partial JSON components, model errors, secret handling, graph cycles, scene validation, simulated recognition, and the client-to-model-stream integration. Provider responses are mocked: live model quality and latency require an active API key. Real microphone capture and direct control of the user’s signed-in app tab remain unverified. The Chromium browser regression uses synthetic provider responses; production logs independently confirmed successful real connection checks.

API documentation: https://developers.openai.com/api/docs/guides/structured-outputs and https://developers.openai.com/api/docs/guides/streaming-responses
