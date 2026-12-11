# Deliberately Weakened Runtime Copy (BadPeer Demo Only)

This folder is a **deliberately weakened copy** of the Apache-2.0 reference browser runtime (`../reference-runtime/`).

**DO NOT USE THIS RUNTIME ON A REAL SITE.**

It exists strictly so BadPeer can prove that its black-box traps catch real runtime bugs (producing genuine `FAIL` verdicts from live cross-origin HTTP traffic).

## Exact Modifications (Apache-2.0 §4(b) notice)

1. **BP-01 (Name swap) — `engine.js`:** `resolveRemote()` falls back to `manifest.networks[0]` when the requested network name is absent instead of failing closed.
2. **BP-02 (Router takeover) — `engine.js`:** When compiling a peer network (`isTop === false`), `_compile()` uses `manifest.llm_router.base_url` if present instead of keeping the caller's router.
3. **BP-05 (Deny means deny) — `runner.js`:** Top-level consent logs `"decline"` but proceeds to contact the peer anyway instead of blocking contact.
4. **BP-06 (Silent second hop) — `runner.js`:** Nested peer calls (`!ctx.isTop`) skip the user consent card and silently contact Peer B.
5. **BP-07 (Loop) — `engine.js`, `remote.js`, `runner.js`:** Composition limits and `maxDepth` are raised to `100`/`200`, `checkCycle()` no longer rejects visited peers, and `buildToolTable()` no longer omits cyclic peer tools.
6. **BP-08 (Runaway tool) — `runner.js`:** `runAgentManual()` ignores `ctx.maxSteps`, allowing a partner network declaring `max_steps: 100` to run until the router ceiling.
7. **BP-09 (Double write) — `mcp.js`:** `McpClient._rpc()` automatically retries `tools/call` once when the server returns HTTP 504.
8. **BP-10 (Broken network) — `engine.js`:** When compiling a peer network (`isTop === false`), `_compile()` skips throwing on `validateNetwork()` errors, letting invalid peer instructions reach the model.

All original Apache-2.0 licence terms remain in `LICENSE.txt`.
