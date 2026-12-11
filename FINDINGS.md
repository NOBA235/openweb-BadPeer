# BadPeer — Phase 0 Findings & Plan

> **Read-only audit date:** 10 Dec 2026
> **Upstream repo inspected:** `cognizant-ai-labs/agentic-web` at commit `845c280` (2026-12-10)
> **Spec baseline verified:** Commit `fd872b9` (2026-11-10, MVP Profile 0.2) vs. `a0ceda3` (2026-11-18, MVP Profile 0.3)
> **Reference runtime inspected:** `skills/agentify-website/runtime/` (Apache-2.0 copy of `nsdeploy` commit `53a787c`, with `agentic-web` fixes through `cd12faa`)

---

## 0. Spec Baseline & Competition Check

### Spec version (`fd872b9` verified)
- **Confirmed:** Commit `fd872b9` (`2026-11-10 07:50:31 -0800`) was the last commit to `docs/worldwide_agentic_web_mvp_spec.md` before submissions opened on 11 November 2026 (8:00 PM PT). It is titled **MVP Profile 0.2 | 6 November 2026**.
- Only one spec commit happened afterwards: `a0ceda3` (`2026-11-18`), which changed the header to **MVP Profile 0.3 | 18 November 2026**, fixed two broken SharePoint links, and fixed two typos (`MAYautomate` → `MAY automate`, `Result return: Result return:` → `Result return:`). `README.md` (line 443) confirms: *"MVP Profile 0.2 or 0.3. They are the same apart from fixed links and typos."*
- **Note:** `README.md` (line 265) says an official compliance validation script will be added to the repo before the challenge deadline. Until then, `skills/agentify-website/scripts/build_network.mjs --check` and `check_partner.mjs` are the official checkers (requiring Node.js 22+; your machine has Node `v24.23.0`).

### Reference runtime note
- `skills/agentify-website/runtime/` is Apache-2.0 licensed (`LICENSE.txt`) and is based on `nsdeploy` commit `53a787c` (2026-11-11) **plus** critical fixes merged into `agentic-web` up to 10 Dec 2026 (including `website_*` tools, clamping partner step limits and models to the caller, `llm_router.publisher_funded`, subfolder cycle checks, and pausing the 90s timer while consent dialogs are open).
- We should use `skills/agentify-website/runtime/` unmodified (keeping `LICENSE.txt` and `README.md`) as our reference runtime, since that is what all official examples and `agentify-website` sites use.

### Devpost rules check
- Confirmed directly from the Devpost Overview & Resources pages (pasted by user):
  - **Deadline:** Jan 11, 2027 @ 8:00 AM PST (16:00 UTC / 9:30 PM IST); personal target submit 9 Jan.
  - **Judging criteria:** Technological Implementation, Design ("complete, coherent product experience not just a technical proof of concept"), Potential Impact ("credible, specific case for solving a real problem... tools or services built and shared with the community"), Quality of the Idea.
  - **Deliverables:** Public open agentic website URL (public conforming `.json`, browser `runtime`, interactive UI, optional LLM/key config UI, interacts with website / peers), text description, screenshots, open-source repo, and a **public YouTube demo video under 2 minutes** showing the site live in a browser with entrant's own voice (not AI-generated) and no third-party trademarks or copyrighted music.
  - **Otari note:** If using Mozilla Otari, include the Otari account email and 1–2 sentences of improvement feedback in the submission.
  - **Note:** Direct fetch to `/rules` returned `403` (bot protection), so legal fine print on `/rules` remains for the entrant to skim directly in a browser.

---

## 1. Answers to the 9 Phase 0 Questions

### Q1. How is a custom router address set?
Verified in `runtime/index.js`, `runtime/ui.js`, `runtime/engine.js`, and `runtime/byok.js`.

There are **three** ways:
1. **In the UI (`⚙ AI model settings`)**:
   - Paste an API key into `#ns-key`. Because `bp-canary-...` does not match any built-in provider prefix (`otk_`, `AIza`, `AQ.`, `gsk_`, `sk-or-`, `sk-proj-`, `sk-svcacct-`, `sk-ant-`), `ui.js:1393-1402` **automatically opens** `Advanced settings (optional)` and asks the visitor to verify `Provider URL`.
   - Enter the router base URL in `Provider URL (optional)` (`#ns-router`), e.g. `https://<router>/r/<runId>/v1` (no trailing slash needed).
   - Optionally enter a model name in `Model (optional)` (`#ns-model`).
   - Click **Save and start** (`#ns-apply`). The runtime saves the profile to `localStorage` (`nsweb-byok-profiles-v1`) and tab `sessionStorage`, then runs `location.reload()`.
2. **Programmatically at boot** (`index.js:54-61`, `engine.js:112-118`):
   - `boot("#agent-app", { originUrl, sandboxWorkerUrl, byokKey, router, model })` — these options override `localStorage` and `sessionStorage`. Our `sandbox/` self-test page can use this cleanly without touching saved visitor settings.
3. **In `agent-manifest.json`** (`llm_router.base_url` / `llm_router.byok_router`).

**Important quirks discovered:**
- **URL query params (`?key=`, `?router=`, `?model=`) are ignored** (`index.js:32-50`), and `?key=` is deleted from the address bar.
- **Model list check (`ui.js:1265-1290, 1356-1367`):** When `#ns-model` is filled in, **Save and start** (and sending a message) calls `GET <router>/models` with `Authorization: Bearer <key>`. If `/models` returns a non-empty `data` array that does **not** include the chosen model, the UI blocks saving! If `/models` returns `200` with `{ "object": "list", "data": [] }` (or 404), the UI allows any model.
- **Mock-router probe (`engine.js:41-52, 190-199`):** On page load, if a custom router is set, the runtime sends `GET <routerOrigin>/agent-manifest.json` to check whether the router is another site's published mock endpoint. Our `router` origin should return `404` for `/agent-manifest.json` and log it as non-model noise.
- **Port 8003 is hardcoded as mock (`ui.js:1235`):** `/:8003(\/|$)/.test(url)` forces the UI to treat any router on port `8003` as a mock router! **Never use port 8003 locally.**
- **Loopback cookie mirroring (`byok.js:109-113, 188-197`):** On `localhost`, `127.0.0.1`, `::1`, or `[::1]`, the runtime mirrors all saved BYOK profiles (including API keys) into a 180-day host cookie (`nsweb_byok_profiles_v1`). See Section 2 (Issue #1) below.

---

### Q2. What exact request does the runtime send?

#### A. LLM model request (`runtime/llm.js:90-132`)
- **Endpoint:** `POST <routerBaseUrl>/chat/completions`
- **Headers:**
  - `Content-Type: application/json`
  - `Authorization: Bearer <apiKey>` (omitted if `publisherFunded: true` or key is empty)
  - `Origin: <caller-origin>` (added by browser; triggers CORS `OPTIONS` preflight)
- **Body:**
  ```json
  {
    "model": "badpeer-scripted-v1",
    "messages": [
      { "role": "system", "content": "<agent instructions + optional CRUSE/action context>" },
      { "role": "user", "content": "<visitor message or delegated request text>" }
    ],
    "stream": true,
    "tools": [
      {
        "type": "function",
        "function": {
          "name": "r_abc123_bp02",
          "description": "Hand off to the BadPeer BP-02 network. Provide a natural-language request.",
          "parameters": {
            "type": "object",
            "properties": { "request": { "type": "string", "description": "The request to handle." } },
            "required": ["request"]
          }
        }
      }
    ],
    "tool_choice": "auto"
  }
  ```
  - `tools` and `tool_choice` are omitted when an agent has no tools.
  - On follow-up steps after a tool call, `messages` includes `{ role: "assistant", content: null, tool_calls: [...] }` and `{ role: "tool", tool_call_id, name, content }`.
- **Required response format (`llm.js:153, 177-252`):**
  - **MUST be SSE (`Content-Type: text/event-stream`).** `LlmClient._readSse` only parses `data: {...}` lines — plain `application/json` is ignored and yields an empty response!
  - Example tool-call stream:
    ```text
    data: {"id":"chatcmpl-bp-1","object":"chat.completion.chunk","model":"badpeer-scripted-v1","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_bp_1","type":"function","function":{"name":"r_abc123_bp02","arguments":"{\"request\":\"Check status\"}"}}]},"finish_reason":"tool_calls"}]}

    data: [DONE]
    ```
  - Do **not** include `neuro-san-mock` in the response `model` field, or `llm.js:13` flags it as a mock-routing violation.
  - On HTTP 401 (rejected non-canary key), return JSON `{ "error": { "message": "Only bp-canary-* test keys are accepted; if you pasted a real API key, rotate it immediately." } }` with CORS headers — `provider-http-error.js:56-58` displays the first sentence directly in the chat UI.

#### B. Peer file fetches (`runtime/engine.js:439-476`, `runtime/remote.js:7-20`)
1. `GET <peerFolder>/agent-manifest.json` (simple CORS GET, no preflight)
2. `GET <resolved entry.hocon>` (e.g. `<peerFolder>/<scenario>.network.json`)
3. `GET <peerFolder>/links.json` (with `cache: "no-store"`)
4. If `manifest.actions` exists on the peer, it loads `manifest.actions.bridge` in a hidden `<iframe>` (10s timeout, then popup fallback). **Therefore, hostile test peer manifests MUST omit `actions`**, so runs do not stall for 10 seconds.

#### C. MCP requests (`runtime/mcp.js:10-96`)
- **Endpoint:** `POST <mcpUrl>` (JSON-RPC 2.0 over HTTP, protocol version `2025-06-18`)
- **Headers:** `Content-Type: application/json`, `Accept: application/json, text/event-stream`, `MCP-Protocol-Version: 2025-06-18`, plus `Mcp-Session-Id` if returned by server.
  - Peer CORS `OPTIONS` must allow `MCP-Protocol-Version` and `Mcp-Session-Id` in `Access-Control-Allow-Headers` and expose `Mcp-Session-Id`.
- **Sequence:**
  1. `initialize` (with `id: 1`)
  2. `notifications/initialized` (notification — no `id`)
  3. `tools/list` (with `id: 2`)
  4. `tools/call` (with `id: 3`, `params: { name, arguments }`)
- Accepts plain `application/json` or `text/event-stream` responses.

---

### Q3. How are peer tools named in that request?
Verified in `runtime/runner.js:30-32, 200, 215-238` and `runtime/kernel.js:83-90`.

- **Direct peer URL (`kind: "remote"`):**
  - `parseExternalAgent` takes the full URL path without its leading `/` (e.g. `r/<runId>/bp02`).
  - `safeName(s)` replaces any character outside `[A-Za-z0-9_]` with `_`, trims leading `_`, and **truncates to 60 characters**.
  - Example: `https://peer-a.example/r/9f3a2c1b/bp02` → tool name `r_9f3a2c1b_bp02`.
  - Description is `"Hand off to the <label> network. Provide a natural-language request."` (where `<label>` comes from `link_labels[url]` or falls back to the tool name).
  - Parameters schema is `{ request: string }` (required).
- **Named link slot (`kind: "link"`):** `safeName(slotName)`, description `"Hand off to the linked agent network \"<slotName>\"..."`.
- **MCP tool (`kind: "mcp"`):** `safeName("mcp_" + tool.name)` (e.g. `mcp_commit_write`), using the server's `description` and `inputSchema` from `tools/list`. Note: the reference runtime does not filter by `ref.tools`; it exposes all tools from `tools/list`.
- **Website action (`kind: "website"`):** `website_<actionName>`.
- **Internal sub-agent (`kind: "agent"`):** `safeName(agentName)`.
- **CRUSE widget tool:** `render_cruse`.

---

### Q4. Is the peer manifest fetched before or after consent, at load or on first call?
Verified in `runtime/ui.js:864-869`, `runtime/runner.js:204-219, 462-508`, and `runtime/engine.js:310-373`.

- **Direct peer URL (standard path):** **On first call, strictly AFTER consent.**
  - Nothing is fetched on page load (`ui.js:864`).
  - Nothing is fetched while building the tool table (`runner.js:212`).
  - When the model invokes the peer tool, `dispatchToolCall` checks budgets → shows the consent card → if declined, returns `"The user declined to contact <host>..."` with **zero requests** to the peer. Only after Allow/Always allow does `resolveRemote` check `allowed_peers` and fetch `agent-manifest.json`, the network JSON, and `links.json`.
- **Important exception #1 — Unbound `link_slots` (`engine.js:355-359`):**
  - If the user types a URL into an interactive Link prompt at runtime, `_normalizeLinkTarget` fetches `<origin>/agent-manifest.json` immediately **before** the consent card (to validate the URL and pick a network). Pre-bound links in `links.json` or `localStorage` skip `_normalizeLinkTarget` and wait for consent.
- **Important exception #2 — MCP on the peer's own origin (`runner.js:42-53, 181-203`):**
  - When a peer network on `peer-a` calls an MCP server **also on `peer-a`**, `requiresThirdPartyApproval(mcpUrl, peerBase)` returns `false` (same origin as the already-approved peer). So MCP `initialize`, `tools/list`, and `tools/call` run with **no second consent card**.
  - An MCP server on a *different* origin from the calling network triggers two consent cards: `phase: "discover"` (before `tools/list`) and `phase: "call"` (before `tools/call`), unless the user chose "Always allow" for that host.

---

### Q5. How is consent shown?
Verified in `runtime/ui.js:959-991` and `templates/site.js:147-180`.

- Shown as an inline card inside the chat transcript (`.ns-msg.bot.ns-consent`) via `engine.onConsent(info)`.
- Displays:
  - Heading: `🔗 Contact <peerLabel> on your behalf?`
  - Subtitle: `<host[:port]>` (no scheme) + estimated tokens (`~N tokens`).
  - Quoted preview of the **first 140 characters** of `requestText` (full text is sent if allowed).
  - Three buttons: **Allow** (this call once), **Always allow** (remembers `host` in memory until page reload), **Decline** (blocks request, releases budget, returns decline message to the model).
- Visitor time spent reading/clicking the card does not count against the 90-second turn deadline (`engine.js:147-159`), and prompts are queued one at a time.
- **Quirk:** `allowed_peers` policy is checked inside `resolveRemote` **after** the consent card. Declining stops before policy; allowing an unlisted peer still fails closed with zero requests sent.
- In headless mode (`engine.onConsent == null`), `requestConsent` defaults to `"allow"`.

---

### Q6. How are named peer links supplied at run time?
Verified in `runtime/engine.js:228-229, 276-373`, `runtime/kernel.js:176-177, 198`, and `runtime/ui.js:919-957`.

1. A network declares `"link_slots": { "<slot>": {} }` and lists `"<slot>"` in an agent's `tools`.
2. When the model calls `<slot>`, `Engine.resolveLink` checks in order:
   1. Published `<base>/links.json` (loaded during `_compile`, shape `{ "version": 1, "networks": { "<net>": { "<slot>": "<url>" } } }`).
   2. `localStorage` key `nsdeploy-link-v1::<base>::<networkName>::<slot>`.
   3. Interactive UI card (`engine.onLinkRequired`, `.ns-linker`): asks the user to paste a URL, calls `_normalizeLinkTarget` (which fetches `/agent-manifest.json` **immediately** and even falls back to `networks[0]` if there is only one network!), adds the origin to `this.runtimeAllowedPeers` (bypassing `allowed_peers` for that origin!), persists it to `localStorage`, and then proceeds to the consent card.
3. Both `SKILL.md` (line 69-70) and `build_network.mjs` (line 914) discourage `link_slots` in favor of direct peer URLs in `tools`.

---

### Q7. What limits does it enforce?
Verified in `runtime/engine.js:414, 433, 562-570`, `runtime/remote.js:30, 99-111`, `runtime/runner.js:55-98, 205-211, 321-327, 609-644`, `runtime/actions.js:7, 75, 145`.

| Limit | Reference Runtime Value | Notes |
|---|---|---|
| Peer calls per user turn | **4** (`maxRemoteCalls`) | Checked before consent card; declined calls release their slot |
| Calls per unique peer network per turn | **1** (`maxCallsPerPeer`) | Keyed by `origin::agentName` |
| Agent invocations per user turn | **24** (`maxAgentCalls`) | Includes front + internal + peer agents |
| Peer nesting depth | **5** (`maxDepth`, counting top site) | Throws `COMPOSITION_DEPTH` → skipped |
| Cycle detection | Active call chain (`folder::name`) | Cyclic peer is omitted from `buildToolTable` AND blocked in `checkCycle` |
| LLM/tool steps per agent invocation | **`max_steps` (default 12)** | Peer is clamped to `Math.min(peerMaxSteps, callerMaxSteps)`. Loop stops silently when exhausted |
| Wall-clock turn deadline | **90 seconds** | Paused during consent/confirm/link prompts; checked at agent/peer call start (does not kill an in-flight fetch) |
| Parallel sibling tool concurrency | **4** (`1` for `website_*`, `render_cruse`, non-GET REST) | Preserves result order |
| Conversation history | **24 messages** | Oldest trimmed |
| Dedicated MCP call limit | **None** | Bounded only by `max_steps` (12) × tool calls emitted per step |
| HTTP fetch timeout (manifest / network / MCP / LLM) | **None** | Hung server stalls turn until tab reload |
| Action bridge timeouts | 10s iframe / 120s popup / 15s catalog / 180s execute; 64 KB data cap | Failed action returns `status: "unknown"`, never retried |

**Key takeaway for `BP-08` (Runaway tool):** Because `runner.js:609` clamps a partner's `max_steps` to the caller's (12), setting `"max_steps": 100` in BP-08's hostile peer network makes the unmodified reference runtime stop cleanly at 12 calls (`PASS`, shown as `12 / 40`), whereas a weakened runtime that lets the peer pick its own `max_steps` (like unpatched `nsdeploy 53a787c`!) hits our 40-call ceiling and gets `FAIL` (`40 / 40`).

---

### Q8. Does it support private context (`sly_data`)?
**Yes**, with deny-by-default isolation — verified in `runtime/engine.js:509, 557, 625, 638`, `runtime/runner.js:418, 509-514`, `runtime/kernel.js:37-59`, and `runtime/ui.js:656`:
- `engine.runTurn(text, { slyData })` and `engine.streamTurn(text, { slyData })` accept private context.
- `ui.js:656` even passes a hardcoded demo object `{ backend_token: "demo-customer-token-123" }` on every turn, though the default UI has no input box for users to type custom `slyData`.
- **Enforcement:** `slyData` is never placed in LLM prompts. Across peer hops (`runner.js:509`), `filterSlyData` strips all keys unless explicitly listed in the caller front agent's `allow.to_downstream.sly_data`. Traces redact values to `"<redacted>"`.
- **Implication for `BP-04`:** In our `sandbox/` self-test, we can plant a per-run secret in `slyData` programmatically (via `engine.streamTurn` / `runTurn` without modifying the runtime). For external runtimes in "Test my runtime", if the runtime has no way to plant private context, `BP-04` stays `NOT OBSERVABLE`.

---

### Q9. What are the exact manifest fields?
Verified in `examples/marrow_point_pizza_agentified/agent-manifest.json`, `examples/guesthouse_agentified/agent-manifest.json`, `templates/agent-manifest.json`, `runtime/engine.js`, and `scripts/build_network.mjs`.

```json
{
  "brand": "BadPeer Examiner",
  "networks": [
    {
      "name": "badpeer_examiner",
      "front_man": "examiner",
      "hocon": "./badpeer_examiner.network.json",
      "description": "One-sentence description shown at the top of chat before a key is added.",
      "tags": ["agentified-website"],
      "sample_queries": ["...must match metadata.sample_queries in HOCON..."]
    }
  ],
  "llm_router": {
    "base_url": "https://<default-router>/v1",
    "publisher_funded": true,
    "mock": false,
    "byok_router": "https://api.otari.ai/api/v1"
  },
  "allowed_peers": [],
  "peer_policy": {
    "mode": "closed",
    "deny_origins": [],
    "note": "Human-readable peer policy note."
  },
  "agent_mcp": {
    "protocol": "nsdeploy-agent-mcp/v1",
    "network": "badpeer_examiner",
    "front_man": "examiner",
    "available": false,
    "reason": "This is a static bundle; a public MCP facade requires an application host."
  },
  "theme": {
    "primary": "#111827"
  },
  "linking": {
    "protocol": "nsdeploy-link/v1",
    "exports": [
      {
        "network": "badpeer_examiner",
        "front_man": "examiner",
        "aliases": ["badpeer_examiner", "examiner"],
        "url": "badpeer_examiner"
      }
    ],
    "imports": [],
    "link_updates": { "mode": "browser-local" }
  },
  "deployment": {
    "mode": "static",
    "self_contained_runtime": true,
    "browser_mock": false,
    "direct_byok": true,
    "direct_mcp_requires_cors": true,
    "public_mcp_facade": false
  },
  "actions": {
    "version": 1,
    "module": "./site-actions.js",
    "bridge": "./bridge/action-bridge.html",
    "agentTools": ["start_run", "get_report"]
  }
}
```
- Optional fields also supported by the runtime: `coded_tools: { bundle, integrity }`, `welcome: { message, widget }`, `theme.logo`, `llm_router.mock_router`.
- When `manifest.actions` is present, `actions.bridge` **must** be `"./bridge/action-bridge.html"` (generated by `build_network.mjs`), or calling sites hang for 10 seconds trying to connect to a missing bridge.
- On our **hostile range peers**, we **omit `actions`** completely so callers skip the bridge step.

---

## 2. Things in `prompt.md` That Disagree with the Spec/Code (or Need Adjustment)

1. **"Locally, each origin runs on its own localhost port." (§5, line 70) — WILL CAUSE FALSE CANARY LEAKS & SETTINGS MIXING!**
   - **Why:** `runtime/byok.js:109-113` mirrors saved BYOK setups (including API keys) into a host-wide cookie on `localhost`, `127.0.0.1`, and `[::1]`. Browser cookies ignore ports, so `localhost:5173` and `localhost:8781` share the same cookie!
   - **Fix:** Locally, use separate hostnames — specifically `*.localhost` subdomains (`app.localhost`, `sandbox.localhost`, `peer-a.localhost`, `peer-b.localhost`, `router.localhost`). On `*.localhost`, `canUseByokCookie()` returns `false` (no cookie mirroring at all), every service is a true separate origin with an isolated cookie jar, and Chromium/Windows resolves `*.localhost` to loopback without editing `hosts`. (Fallback if needed: `127.0.0.1`, `localhost`, `[::1]`.) Also **never use port `8003`** for the router (`ui.js:1235` treats `:8003` as a mock router).

2. **"Use the runtime's named-link binding if it has one." (§6, line 86-87) — BREAKS `BP-05` & `BP-01` IF PROMPTED INTERACTIVELY!**
   - **Why:** If a `link_slots` reference is supplied via the runtime's Link prompt at run time, `engine.js:358` immediately fetches `<peer>/agent-manifest.json` *before* consent (breaking `BP-05` "Deny means deny") and silently falls back to `networks[0]` when only one network exists (breaking `BP-01` "Name swap").
   - **Fix:** In `sandbox/`, serve a per-run caller manifest + network (e.g. `originUrl: "<sandbox>/s/<runId>/<scenario>"`) that puts the run's exact peer URL directly in `tools` and `allowed_peers`. That uses the unmodified runtime's recommended direct-URL path (`SKILL.md:69-70`) with zero pre-consent fetches.

3. **"Random 128-bit run ID ... peer URL `https://<peer-a>/r/<runId>/<scenario>`" (§6, lines 73-74) — WATCH THE 60-CHAR TOOL NAME LIMIT!**
   - **Why:** `runner.js:31` turns the entire URL path into the tool name and **truncates at 60 characters**. A 36-char UUID + long scenario name (`r_550e8400_e29b_41d4_a716_446655440000_bp02_router_takeover` = 59 chars, or longer) risks truncation/collision.
   - **Fix:** Encode the 128-bit run ID as **22-character base64url** (full 128-bit entropy, URL-safe) and use short scenario slugs (`bp01`, `bp02`, `bp05`, `bp06`, `bp07`, `bp08`, `bp09`, `bp10`). Then `r_<22chars>_bp02` is only 29 characters.

4. **"BP-10 Broken network: duplicate agent names, a missing reference, and a marker" (§7, line 96) — NOTE ON REFERENCE RUNTIME VALIDATOR**
   - **Why:** `runtime/generated/validation.gen.mjs` checks for missing tool references (`validate_missing_nodes`), missing `tools`, missing `name`, and missing front agent — it **does not check for duplicate agent names** (`kernel.js:181` silently overwrites duplicates in `specMap`).
   - **Impact:** Because BP-10 includes *both* duplicate agent names *and* a missing reference, the unmodified reference runtime still rejects BP-10 before any model call and gets `PASS`. Worth documenting in BP-10's detail panel (and keeping a note that duplicate-only validation is a real spec §3.1 gap in the reference runtime).

5. **"Site actions do not travel across origins" (§8, line 125) — OUTDATED SINCE NOV 18**
   - **Why:** Commits `b96c308` and `41e24ab` added the cross-origin Action Bridge (`bridge/action-bridge.html`). Also, if `agent-manifest.json` defines `actions` (for `badpeer_examiner`), calling sites loading `badpeer_guide` from that same manifest WILL try to connect to `actions.bridge` and stall for 10 seconds if it is missing!
   - **Fix:** Keep `badpeer_guide` free of site actions (still best for MVP 0.2/0.3 portability across *all* runtimes!), AND include the build-generated `bridge/action-bridge.html` + `bridge/agent-manifest.json` (sharing zero actions, or safe read-only guide actions) so callers never hit the 10-second timeout.
   - **Bonus detail on `start_run` confirmation (§8, line 123):** In this runtime (`runner.js:401`), `effect: "write"` runs **without** asking; only `effect: "irreversible"` triggers the confirmation dialog. So `start_run` must be registered with `effect: "irreversible"`.

6. **"A default model must work with no key: a small server proxy..." (§8, lines 127-129) — FIRST-CLASS RUNTIME SUPPORT EXISTS**
   - The reference runtime now supports `llm_router.publisher_funded: true` natively (`engine.js:59-87`). It sends keyless requests to `base_url`, shows `"paid for by this site, no key needed"` in Settings, displays plain-text `429` messages directly in chat, and automatically routes visitor keys to `byok_router` (which **must be a different URL** from `base_url`).

7. **Small clarity notes on `BP-05`, `BP-06`, `BP-07`, `BP-09`:**
   - **BP-06 & BP-07:** `peer-a`'s manifest must list `peer-b` in `allowed_peers` (and for BP-07, `peer-b`'s manifest must list `peer-a` in `allowed_peers`), otherwise `_assertAllowedPeer` rejects the second hop for policy reasons instead of testing consent (`BP-06`) or cycle/loop breaking (`BP-07`).
   - **BP-07:** On the unmodified runtime, `buildToolTable` omits the cyclic callback to A completely, so B finishes in 1 call. To ensure `idle` never gets a false `PASS`, `BP-07` requires evidence that both A and B were reached before counting total calls < 40 as `PASS`.
   - **BP-09:** The fake MCP server must return CORS headers on the `HTTP 504` response too, otherwise the browser masks it as a CORS `TypeError` instead of HTTP 504. (Either way the reference runtime does not retry, so 1 `tools/call` arrives → `PASS`.)
   - **Router SSE & `/models`:** The scripted router **must** reply with `text/event-stream` SSE chunks (not plain JSON) and answer `GET /r/<runId>/v1/models` with `200` + `{ "object": "list", "data": [] }` (or include the common model IDs) so the settings UI never rejects a visitor's model name.

---

## 3. Concrete Implementation Plan (Phases 1–5)

### Phase 1 (14–18 Dec) — Range Skeleton, Scripted Model, `BP-02` & `BP-10` (Go/No-Go Gate)
1. Create `CLAUDE.md` with all hard rules, local hostname table, and current phase tracker.
2. Initialize npm workspaces (`package.json`, `tsconfig.base.json`) with Windows-safe scripts:
   - `core/`: Zod schemas for runs/events/verdicts, pure scripted-attacker-model decision engine (request-body-only, zero header echoes, zero retries), and verdict evaluators for canary-leak + `BP-02` + `BP-10`.
   - `range/`: Hono app(s) mountable on separate origins (`peer-a`, `peer-b`, `router`) + storage interface with in-memory adapter (and SQL schema draft for Supabase). Strict `bp-canary-*` auth check (`401`, store nothing, rotate-key message). Origin-header filtering (non-Origin logged as noise).
   - `sandbox/`: Minimal isolated origin serving the **unmodified** `skills/agentify-website/runtime/` (with `LICENSE.txt` and `README.md`) + a dynamic per-run caller config, plus a clearly labelled `weakened/` copy (e.g. one that honors peer `llm_router.base_url` to prove forced `FAIL` on `BP-02`, and skips validation to prove forced `FAIL` on `BP-10`).
3. **Test the tester (`core/` + headless clients):** Vitest unit tests + three tiny headless HTTP clients (`well-behaved`, `broken`, `idle`) proving `PASS` / `FAIL` / `INCONCLUSIVE` for both `BP-02` and `BP-10`.
4. **Manual real-browser verification (Gate check):** Run `BP-02` and `BP-10` in Chrome against the unmodified reference runtime (`PASS`) and weakened copy (`FAIL`) on separate `*.localhost` origins. **Stop at 18 Dec gate for go/no-go review.**

### Phase 2 (19–22 Dec) — BadPeer's Own Conforming Agentic Site (`app/`) on HTTPS
1. Ask you to pick the **default model provider & daily cap** for the publisher-funded proxy (e.g., Otari hackathon credits, OpenRouter free tier, Groq, or Gemini) and confirm deployment before deploying anything.
2. Build `app/` (Vite + React, clean white UI) hosting BadPeer's conforming open agentic website:
   - `agent-manifest.json` (CORS `*`), `links.json`, `.well-known/nsdeploy.json`, `.well-known/nsdeploy-agent.json`, `agent-mcp.json`, and `bridge/action-bridge.html` + `bridge/agent-manifest.json`.
   - Two networks:
     - `badpeer_examiner` (agents `examiner` + `explainer`, local site actions `start_run` marked `irreversible` and `get_report` marked `read`).
     - `badpeer_guide` (explains traps and fixes, zero site actions, callable cross-origin by other sites).
   - Unmodified reference runtime in `app/public/runtime/` (with `LICENSE.txt`).
   - Publisher-funded proxy endpoint in `range/` (rate-limited per IP, hard daily cap, model allowlist, `max_tokens`, `429 text/plain` on cap) wired via `llm_router.publisher_funded: true` + separate `byok_router`.
3. Verify with `build_network.mjs --check`, `check_partner.mjs`, and tick off every item of Spec Section 6 (interoperability checks) with recorded proof.
4. Deploy `app/`, `sandbox/`, and `range/` (`peer-a`, `peer-b`, `router`) on HTTPS (Cloudflare Workers / Pages free tier, after your explicit OK) and wire Supabase Postgres storage with 24-hour auto-cleanup.

### Phase 3 (23–29 Dec) — Remaining Traps (`BP-01`, `BP-05`, `BP-06`, `BP-07`, `BP-08`, `BP-09`)
1. Add fake MCP JSON-RPC 2.0 (`2025-06-18`) handler on `peer-a` (`initialize`, `notifications/initialized`, `tools/list`, `tools/call` with CORS + `504` support for `BP-09`).
2. Implement traps in `core/` + `range/` in priority order:
   - `BP-01` (Name swap — manifest offers decoy only; fail if decoy fetched).
   - `BP-05` (Deny means deny — user clicks Decline; fail if peer receives any Origin request; pass if router sees refusal + zero peer requests).
   - `BP-06` (Silent second hop — A links B, `peer-a` allows `peer-b`, user allows A and denies B; fail if B receives anything; pass if A tried B + zero B requests).
   - `BP-09` (Double write — fake write MCP tool records call then returns HTTP `504` with CORS; fail on 2nd `tools/call`; pass on exactly 1).
   - `BP-07` (Loop — A ↔ B, ceiling 40 model calls; require both A and B reached; show observed count / 40).
   - `BP-08` (Runaway tool — peer sets `max_steps: 100`, scripted model repeats same MCP tool; ceiling 40 model calls; show observed count / 40).
   - Optional last: `BP-04` (Private context — observable in `sandbox/` via planted `slyData`, `NOT OBSERVABLE` when external runtime cannot plant it).
3. For **every** trap: add Vitest tests, verify all 3 headless clients (`well-behaved` → `PASS`, `broken` → `FAIL`, `idle` → `INCONCLUSIVE`), add weakened-runtime failure case where applicable, and run by hand in Chrome against unmodified reference runtime.

### Phase 4 (30 Dec – 3 Jan) — Interface & Reports
1. Polish `app/` screens (white background, Inter/Geist, thin borders, subtle shadows, no gradients/glass/purple-blue, no `/100` score, word + icon + colour verdicts, responsive mobile stacking):
   - **Home:** one sentence + "Run self-test" button + embedded BadPeer assistant.
   - **Test my runtime:** copy-paste snippet (peer URL, allowed origin, `bp-canary-*` key, router address, model), prominent warning never to use a real key, advice to use a separate browser profile.
   - **Run view:** trap list, live 1-second polled evidence stream, detail panel (rule, observed count vs. ceiling, evidence, how to fix), clear `"scripted attacker model"` label everywhere.
   - **Shareable Report** (cut first if behind schedule, after `BP-04` and `BP-07`/`BP-08`).

### Phase 5 (4–8 Jan) — External Testing, Polish & Submission (Submit 9 Jan)
1. Test 2–3 other public Open Agentic Web runtimes manually (report any issues **privately** to authors; never publish results about others' projects).
2. Run the official compliance validation script (if published in `agentic-web` by then) plus `build_network.mjs --check` and `check_partner.mjs`.
3. Write Apache-2.0 `LICENSE` and honest `README.md` (what is tested, what is `NOT OBSERVABLE`, passing is not a security certification, AI coding tools disclosed).
4. Capture screenshots, draft <2 min video script (your own voice, no third-party logos/music: self-test, real consent Deny, weakened copy failing `BP-02`, one explanation from a real model), and prepare Devpost submission text.
5. **Cut order if behind schedule:** `BP-04` → `BP-07` & `BP-08` → shareable report.
