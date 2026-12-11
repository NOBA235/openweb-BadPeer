import { startLocalRange } from "@badpeer/range";
import { startSandboxServer } from "./server.js";

const range = await startLocalRange({
  peerAPort: Number(process.env.BADPEER_PEER_A_PORT ?? 8781),
  peerBPort: Number(process.env.BADPEER_PEER_B_PORT ?? 8782),
  routerPort: Number(process.env.BADPEER_ROUTER_PORT ?? 8783),
});

const sandbox = await startSandboxServer({
  port: Number(process.env.BADPEER_SANDBOX_PORT ?? 8780),
  origins: range.origins,
});

console.log("BadPeer Phase 1 local stack running (4 isolated origins):");
console.log(`  sandbox : ${sandbox.origin}   <-- OPEN THIS IN YOUR BROWSER`);
console.log(`  peer-a  : ${range.origins.peerAOrigin}`);
console.log(`  peer-b  : ${range.origins.peerBOrigin}`);
console.log(`  router  : ${range.origins.routerOrigin} (scripted attacker model + API)`);
console.log("Press Ctrl+C to stop.");

const shutdown = async () => {
  await Promise.all([sandbox.close(), range.close()]);
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
