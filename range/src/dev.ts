import { DEFAULT_ALLOWED_MODELS, startLocalRange } from "./index.js";

const peerAPort = Number(process.env.BADPEER_PEER_A_PORT ?? 8781);
const peerBPort = Number(process.env.BADPEER_PEER_B_PORT ?? 8782);
const routerPort = Number(process.env.BADPEER_ROUTER_PORT ?? 8783);

const allowedModels = process.env.PROXY_ALLOWED_MODELS
  ? process.env.PROXY_ALLOWED_MODELS.split(",").map((s) => s.trim()).filter(Boolean)
  : DEFAULT_ALLOWED_MODELS;

const range = await startLocalRange({
  peerAPort,
  peerBPort,
  routerPort,
  proxyConfig: {
    upstreamApiKey: process.env.GEMINI_API_KEY ?? "",
    upstreamBaseUrl: process.env.PROXY_UPSTREAM_BASE_URL,
    allowedModels,
    perIpPerHour: Number(process.env.PROXY_PER_IP_PER_HOUR ?? 15),
    dailyCap: Number(process.env.PROXY_DAILY_CAP ?? 200),
    maxTokens: Number(process.env.PROXY_MAX_TOKENS ?? 1024),
  },
});

console.log("BadPeer local range running (3 separate origins):");
console.log(`  peer-a : ${range.origins.peerAOrigin}`);
console.log(`  peer-b : ${range.origins.peerBOrigin}`);
console.log(`  router : ${range.origins.routerOrigin} (scripted attacker model + API + /proxy/v1)`);
console.log("Press Ctrl+C to stop.");

const shutdown = async () => {
  await range.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
