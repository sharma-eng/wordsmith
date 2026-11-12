# Spoken Canvas

Buildless voice-to-visual workspace. Serve `dist` over HTTPS (or localhost).

- Browser SpeechRecognition captures continuous interim and final speech. Requires a supported browser and microphone permission; browser vendors may process audio remotely.
- Local mode extracts explicit connections and branches, and renders SVG immediately.
- Model connection optionally sends the accumulated transcript directly to OpenAI Chat Completions using a key held only in tab memory. No key or transcript is persisted. Model errors retain local previews. Uses bounded structured JSON; model content never becomes executable markup.
- Four layouts, live text editing, examples, timed demo, visual undo, presentation mode, and SVG export.

Model mode is implemented but needs a user-provided API key and has not been exercised against a live account. Recognition was simulated in checks; real microphone behavior requires browser validation.

API reference: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
