# pi-nono-tools

Keep this a thin adapter between Pi tool calls and the **nono CLI**. Pi owns
its tools and UI. Nono owns configuration, profile selection, permissions and
enforcement. Keep Pi itself outside the sandbox.

- Run operations directly with `nono run`. No daemon, persistent worker, RPC,
  generated profiles, settings files, policy translation or permissions UI.
- Respect native nono profiles. Never grant extra paths or network access to
  make a tool succeed. Do not forward Pi credentials or arbitrary host secrets.
- Fail closed: report CLI failures and denials. Never retry outside nono.
  Keep file access, directory traversal and search subprocesses inside nono.
- Prefer Pi's built-in tool definitions and operations. Preserve tool selection,
  output, cancellation and streaming. Consult installed Pi docs and examples.
  `../pi-safetypin` is a tool-wrapping reference, not a configuration contract.
- Use Node.js 24+, pure ESM, erasable TypeScript, `.ts` local imports and
  `import type` for type-only imports. Keep changes focused.
- Update integration tests for behavior changes. Distinguish CLI invocation
  tests from real sandbox enforcement tests.
- Run `npm run lint -- --fix`, then `npm run check && npm run lint && npm test`.
