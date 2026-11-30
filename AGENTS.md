# Readable code

This project values code that reads like a clear explanation of the work.

Application, server and build code use strict TypeScript; the interface uses small React components. Reuse the scene, speech, capture and coordination engines. Keep animation and retained drawing objects outside React's render cycle. Use the built-in React subscription hook and the small view store; add dependencies only for a concrete need. Put shared scene and painter contracts in `shared/` and use type-only imports for them. Keep browser and server APIs typed, and preserve validation at untrusted inputs. Do not disable type checking to silence errors.

- Use natural names that describe purpose: `currentScene`, `backgroundPainters`, `microphoneStream` and `getElement`.
- Use `is`, `has`, `can` or `should` for boolean names, and include units where they matter.
- Keep one statement per line. Use ordinary control flow and early returns instead of nested ternaries.
- Give each function one clear job. Extract named steps when a workflow becomes difficult to follow; avoid unnecessary layers of wrappers.
- Use short names for conventional coordinates such as `x` and `y`, but name objects `point`, `bounds`, `drawing` and `graphics`.
- Comment on reasons, ownership and concurrency rules. Avoid comments that repeat the next line.
- Preserve model request fields, scene schemas, stored recording fields and DOM IDs when renaming internal variables.
- Keep credential handling on the server and preserve existing audience and owner permissions.

Use `npm run format` to format maintained code, and `npm run format:check` to verify it. `dist/` and lockfiles are generated; do not edit them by hand. Build with `npm run build` and run checks appropriate to the changed behavior. The user has asked to skip the recording end-to-end test.
