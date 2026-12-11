# Deliberately Weakened Runtime Copy (BadPeer Demo Only)

This folder is a **deliberately weakened copy** of the Apache-2.0 reference browser runtime (`../reference-runtime/`).

**DO NOT USE THIS RUNTIME ON A REAL SITE.**

It exists strictly so BadPeer can prove that its black-box traps catch real runtime bugs (producing genuine `FAIL` verdicts from live cross-origin HTTP traffic).

## Exact Modifications (`engine.js`)
1. **BP-02 (Router takeover):** When compiling a peer network (`isTop === false`), `_compile()` uses `manifest.llm_router.base_url` if present instead of keeping the caller's router.
2. **BP-10 (Broken network):** When compiling a peer network (`isTop === false`), `_compile()` skips throwing on `validateNetwork()` errors, letting invalid peer instructions reach the model.

All original Apache-2.0 licence terms remain in `LICENSE.txt`.
