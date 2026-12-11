# BadPeer — Free-Tier HTTPS Deployment Guide

> **Rule:** Never deploy, publish, or spend money without explicit approval. Everything below uses free tiers only (Supabase Free + Cloudflare Workers Free + Cloudflare Pages Free + Google AI Studio Free).

## 1. Supabase PostgreSQL (Free Tier)
1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor** and run [`range/sql/001_init.sql`](range/sql/001_init.sql).
3. Copy your `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (keep the service role key secret — never commit it).

## 2. Cloudflare Workers — 3 Separate Range Origins (Free Tier)
Update placeholder URLs in:
- `range/wrangler.peer-a.toml`
- `range/wrangler.peer-b.toml`
- `range/wrangler.router.toml`

Set secrets (never in `wrangler.*.toml` or git):
```powershell
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --config range/wrangler.peer-a.toml
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --config range/wrangler.peer-b.toml
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --config range/wrangler.router.toml
npx wrangler secret put GEMINI_API_KEY --config range/wrangler.router.toml
```

Deploy the three isolated Worker origins:
```powershell
npx wrangler deploy --config range/wrangler.peer-a.toml
npx wrangler deploy --config range/wrangler.peer-b.toml
npx wrangler deploy --config range/wrangler.router.toml
```

Verify each Worker origin:
- `GET https://<peer-a>/health`
- `GET https://<peer-b>/health`
- `GET https://<router>/health`
- `GET https://<router>/agent-manifest.json` (must return `404`)

## 3. Cloudflare Pages — `app/` and `sandbox/` (2 Separate Origins, Free Tier)
1. Update `app/public/agent-manifest.json` → `llm_router.base_url` to `https://<router>/proxy/v1` (keep `byok_router` at `https://generativelanguage.googleapis.com/v1beta/openai`).
2. Update `app/public/badpeer-config.json` with your deployed HTTPS `routerOrigin`, `sandboxOrigin`, `peerAOrigin`, `peerBOrigin`.
3. Rebuild & verify:
   ```powershell
   node <agentic-web>/skills/agentify-website/scripts/build_network.mjs app/public/badpeer_examiner.hocon --manifest app/public/agent-manifest.json --check
   npm run build:app
   ```
4. Deploy `app/dist/` to Cloudflare Pages (e.g. `badpeer.pages.dev`). Cloudflare Pages automatically applies `app/public/_headers` (CORS `*` on all public agent files + CSP on `/runtime/sandbox-worker.js`).
5. Deploy `sandbox/` on its own Cloudflare Worker / Pages origin (e.g. `badpeer-sandbox.workers.dev`) so test router settings never mix with `app/`.

## 4. Post-Deploy Stage 1 Conformance Check
```powershell
node <agentic-web>/skills/agentify-website/scripts/check_partner.mjs https://<your-app-domain>/badpeer_examiner
node <agentic-web>/skills/agentify-website/scripts/check_partner.mjs https://<your-app-domain>/badpeer_guide
```
Both commands must exit with code `0` and report `OK`.
