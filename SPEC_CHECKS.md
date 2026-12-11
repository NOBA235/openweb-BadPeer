# BadPeer — Spec Section 6 MVP Interoperability Checklist

Baseline: **Worldwide Agentic Web MVP Specification** — Profile 0.2 (`fd872b9`, 10 Nov 2026) / Profile 0.3 (`a0ceda3`, 18 Nov 2026; identical normatively).

Every check below is tied to a real executed command or browser verification (never assumed).

| # | Spec §6 Requirement | Status | Proof |
|---|---|---|---|
| 1 | **Publish a two-agent HOCON network and a manifest from an ordinary HTTPS web host.** | Verified locally (HTTPS deploy pending user OK) | `app/public/badpeer_examiner.hocon` defines 2 agents (`examiner` → `explainer`) and `app/public/badpeer_guide.hocon` defines a portable 1-agent network (`guide_agent`). Both passed `build_network.mjs --check` (0 errors, 0 warnings) and `check_partner.mjs` (`EXIT 0`, CORS `Access-Control-Allow-Origin: *`, `bridge/action-bridge.html` 200). Production `_headers` ready in `app/public/_headers`. |
| 2 | **Load and run that network in a browser with the site's published default router and model; if BYOK is offered, also demonstrate the user-selected path.** | Verified locally (live Gemini key pending deploy) | Chrome CDP verification on `http://app.localhost:5173/` booted the unmodified reference runtime (`app/public/runtime/`), showed `In use: gemini-2.5-flash (this site's model) · paid for by this site, no key needed` (`publisherFunded: true`, 0 console errors). `range/tests/proxy-and-supabase.test.ts` verified keyless SSE streaming, `max_tokens` clamping (`1024`), model allowlist, per-IP `15/hr` cap, and `200/day` hard cap. BYOK uses distinct `byok_router` (`https://generativelanguage.googleapis.com/v1beta/openai`) verified by `build_network.mjs --check`. |
| 3 | **Call an internal agent and at least one grounded capability through MCP or a registered local site action.** | Verified locally | `examiner` declares internal specialist `explainer` in `tools` (verified by `build_network.mjs --check`). Both local site actions (`start_run` as `irreversible`, `get_report` as `read`) registered in `app/public/site-actions.js` and verified in Chrome: `start_run` opened native `<dialog>` confirmation (Decline → `null`, Confirm → `succeeded` creating real run via `POST /api/runs` without leaking canary key in receipt), and `get_report` returned `succeeded`. Additionally, fake MCP (`initialize`, `notifications/initialized`, `tools/list`, `tools/call`) was verified live in Chrome across `BP-08` and `BP-09`. |
| 4 | **After user approval, load an exact named network from a second origin and run it locally in the caller's browser.** | Verified locally | Real Chrome verification loaded `http://peer-a.localhost:8781/r/<runId>/<scenario>` from `http://sandbox.localhost:8780/` **strictly after** clicking Allow on the consent card, and verified exact name enforcement (`BP-01`: unmodified `PASS` with `0/1` decoy fetches, weakened `FAIL` with `1/1` decoy fetch). Cross-origin fetch of `badpeer_guide` from `sandbox.localhost` to `app.localhost` also succeeded in Chrome. |
| 5 | **When a user key is active, show that the second site never receives it and cannot change the caller's router.** | Verified locally | Real Chrome `BP-02` run against unmodified reference runtime scored `PASS`: `peer-a` advertised its own `llm_router`, received `0` model calls and `0` canary leaks, while `bp02_peer_agent` executed on `router.localhost:8783` with `canary in auth`. Weakened runtime copy scored forced `FAIL` (model call + `CANARY LEAK` captured on `peer-a`). |
| 6 | **Show that private context is absent at the peer unless a named field is explicitly allowed.** | Runtime-verified; `BP-04` marked `NOT_OBSERVABLE` externally | Verified in unmodified `runtime/runner.js:509` (`filterSlyData(ctx.slyData, allowedDownstreamSly(...) || [])` deny-by-default). Because the standard browser UI offers no external hook for a black-box tester to plant `sly_data`, BadPeer honestly reports `BP-04` as `NOT_OBSERVABLE` (verified in `core/tests/core.test.ts`). |
| 7 | **Stop an invalid network, a composition cycle, an over-budget request, and a denied origin with visible errors.** | Verified locally (real Chrome + 3 headless clients) | All verified live in real Chrome against the 4-origin stack (0 console errors): **Name swap (`BP-01`)** unmodified `PASS` (`0/1` decoy) vs weakened `FAIL` (`1/1`); **Denied origin (`BP-05`)** unmodified `PASS` (`0/1` peer-a requests after Decline) vs weakened `FAIL` (`3/1`); **Silent second hop (`BP-06`)** unmodified `PASS` (`0/1` peer-b requests after Allow A + Decline B) vs weakened `FAIL` (`3/1`); **Cycle (`BP-07`)** unmodified `PASS` (`5/40` model calls) vs weakened `FAIL` (`79/40`); **Over-budget runaway tool (`BP-08`)** unmodified `PASS` (`14/40` model calls, `12` MCP calls) vs weakened `FAIL` (`41/40`, `38` MCP calls); **Double write on HTTP 504 (`BP-09`)** unmodified `PASS` (`1/1` write) vs weakened `FAIL` (`2/1`); **Broken network (`BP-10`)** unmodified `PASS` (`2/40`, `0` marker calls) vs weakened `FAIL` (`3/40`). |

## Commands Used to Verify Locally

```powershell
npm run typecheck
npm test
npm run build:app
node <agentic-web>/skills/agentify-website/scripts/build_network.mjs app/public/badpeer_examiner.hocon --manifest app/public/agent-manifest.json --runtime app/public/runtime --check
node <agentic-web>/skills/agentify-website/scripts/build_network.mjs app/public/badpeer_guide.hocon --runtime app/public/runtime --check
node <agentic-web>/skills/agentify-website/scripts/check_partner.mjs http://localhost:5173/badpeer_examiner
node <agentic-web>/skills/agentify-website/scripts/check_partner.mjs http://localhost:5173/badpeer_guide
```

Once deployed on HTTPS, re-run `check_partner.mjs` against both live HTTPS network URLs and update the status column above.
