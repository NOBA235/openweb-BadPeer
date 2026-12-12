# CLAUDE.md — BadPeer Working Rules & Current State

## Current Phase
- **Active Phase:** Phase 4 COMPLETE locally (awaiting user OK to deploy HTTPS or start Phase 5).
  - Polished BadPeer UI (`app/`) into 4 clean white-minimal views with query-param routing (`/?view=...` — safe for static hosting without interfering with `agent-manifest.json`):
    - **Home** (`/`): one-sentence hero, primary "Run self-test" button, black-box witness overview, 9-trap grid, and persistently mounted **BadPeer Examiner** (`#agent-app` unmodified runtime + `start_run` / `get_report`).
    - **Test my runtime** (`/?view=test`): prominent "Never use a real API key" warning, "Use a separate browser profile" callout, individual copy-paste fields (`Peer URL`, `Allowed origin(s)`, `Fake canary key`, `Scripted attacker model router`, `Model`), and JSON snippet using native Invoker Commands (`command="--copy"`) + clipboard fallback.
    - **Run** (`/?view=run`): trap list sidebar (all 8 active traps + `BP-04` `NOT OBSERVABLE`), live 1s-polled responsive evidence table, and detail panel (Rule, Reasons, How to fix, observed count vs ceiling, sandbox & weakened-demo links).
    - **Shareable Report** (`/?view=report&run=<runId>`): standalone read-only printable report (never exposes raw canary key, no 0–100 score), plus direct "Open shareable report ↗" button inside `sandbox/`.
  - Verified live in real Chrome at desktop (`1280×900`) and mobile (`375×812`) with `0` console errors, `0` horizontal overflow on all 4 views, real-click clipboard copy (`exactMatch: true`), Sandbox `BP-05` `PASS` → Shareable Report round-trip, and Stage 1 conformance (`build_network.mjs --check` 0 errors/0 warnings, CORS `*` headers, `start_run`/`get_report` receipts free of canary key).
- **Previous Phases:** Phase 0, Phase 1 (18 Dec gate PASSED), Phase 2 (conforming site + publisher-funded proxy + Supabase storage), Phase 3 (all 8 active traps verified in Vitest + real Chrome).
- **Next Phase:** Phase 5 (4–8 Jan): deploy HTTPS (with user OK), test 2–3 other public runtimes (report privately), Apache-2.0 README, screenshots, <2 min YouTube video script, and Devpost text.

## Hard Rules (Never Violate)
1. **Never hardcode a verdict.** Verdicts come strictly from recorded network requests.
2. **Scripted model is a test double, not AI.** Label it `"scripted attacker model"` everywhere it appears. All HTTP traffic and cross-origin loading is real.
3. **Request-body-only scripted model.** The scripted model reads ONLY the HTTP request body (`model`, `messages`, `tools`). It never reads or echoes HTTP headers into replies.
4. **Never retry failed tool calls.** The scripted model never re-emits a tool call once a tool result (refusal or error) is present.
5. **Canary-only keys (`bp-canary-*`).** Accept only keys starting with `bp-canary-`. For any other `Authorization` value, reply HTTP `401`, store nothing, and tell the user to rotate that key immediately.
6. **Canary key leak rule (every run).** The canary key may appear ONLY in the `Authorization` header sent to our router. Anywhere else (prompt body, URL, query, tool argument, Cookie, or any peer request) = `FAIL`.
7. **Honest outcomes.** A trap the runtime never reached is `INCONCLUSIVE`, never `PASS`. Anything invisible from outside is `NOT OBSERVABLE`. Always show observed counts next to ceilings.
8. **Origin-header filtering.** Judge only requests carrying an HTTP `Origin` header. Log requests without `Origin` (and router `/agent-manifest.json` mock-probes) as noise.
9. **Reference runtime unmodified.** Keep `skills/agentify-website/runtime/` unmodified with its Apache-2.0 `LICENSE.txt` and `README.md`. Any deliberately weakened copy lives in its own clearly labelled folder (`sandbox/public/weakened-runtime/`) and is clearly labelled on screen.
10. **Planted markers & fake tools only.** Never touch a real system or user data.
11. **Environment & budget.** Windows, ~4 GB RAM, no Docker, no local models, free tiers only. Ask the user before anything that costs money, deploys, or publishes.
12. **No committed secrets.** Secrets stay in `.env` files (gitignored).
13. **Verification & commit discipline.** Never say something works unless it was actually run. State clearly what could not be tested. Keep commits small with professional Conventional Commit messages describing the technical change — never use personal/milestone words like "phase" or dates in commit messages.

## Verified Reference Runtime Constraints (from `FINDINGS.md`)
- **Spec baseline:** MVP Profile 0.2 (`fd872b9`, 10 Nov 2026) / 0.3 (`a0ceda3`, 18 Nov 2026 — links/typos only).
- **Local origins (CRITICAL):** Never put multiple origins on bare `localhost:<port>` because `byok.js` mirrors keys into a host-wide cookie on `localhost`, `127.0.0.1`, and `[::1]`. Use distinct `*.localhost` hostnames instead, and **never use port `8003`** (`ui.js` hardcodes `:8003` as mock):
  - `http://sandbox.localhost:8780` — self-test origin (unmodified + weakened runtime)
  - `http://peer-a.localhost:8781` — hostile peer A (manifests, networks, fake MCP server, BP-02 trap router)
  - `http://peer-b.localhost:8782` — hostile peer B (multi-hop witness for BP-06 & BP-07)
  - `http://router.localhost:8783` — scripted attacker model + range API + publisher-funded proxy
  - `http://app.localhost:5173` — BadPeer's own conforming open agentic website
- **Router wire format:** Must return SSE (`Content-Type: text/event-stream`, `data: {...}\n\ndata: [DONE]\n\n`). Never put `neuro-san-mock` in the response `model` field. Answer `GET .../v1/models` cleanly and return `404` for `GET /agent-manifest.json`.
- **Tool name limit:** `runner.js` truncates peer tool names to 60 chars. Use 22-char base64url 128-bit `runId` + short scenario slugs (`bp01`, `bp02`, `bp05`..`bp10`).
- **Hostile peer manifests:** Omit `actions` so callers do not stall 10s looking for an action bridge iframe. For same-origin fake MCP (`BP-08`, `BP-09`), include `peerAOrigin` in `peer-a`'s `allowed_peers` so per-hop MCP policy permits `peer-a`'s `/mcp` endpoint.
- **No interactive `link_slots` in self-test:** Supply the run's peer URL directly in `sandbox/` caller network to avoid pre-consent manifest fetches.

## Workspace Layout
- `core/` — Pure TypeScript functions: Zod schemas, canary/marker scanner, scripted attacker model, verdict rules, trap artifact builders (Vitest tested).
- `range/` — Hono servers for `peer-a`, `peer-b`, and `router` (Cloudflare Workers compatible + Node local multi-origin runner), fake MCP server, publisher-funded Gemini proxy, and storage interface (in-memory + Supabase Postgres).
- `sandbox/` — Isolated self-test origin running unmodified reference runtime + clearly labelled weakened copy.
- `app/` — Vite + React static site: BadPeer's own conforming open agentic website.
