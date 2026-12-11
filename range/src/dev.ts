import { startLocalRange } from "./server.js";

const peerAPort = Number(process.env.BADPEER_PEER_A_PORT ?? 8781);
const peerBPort = Number(process.env.BADPEER_PEER_B_PORT ?? 8782);
const routerPort = Number(process.env.BADPEER_ROUTER_PORT ?? 8783);

const range = await startLocalRange({ peerAPort, peerBPort, routerPort });

console.log("BadPeer local range running (3 separate origins):");
console.log(`  peer-a : ${range.origins.peerAOrigin}`);
console.log(`  peer-b : ${range.origins.peerBOrigin}`);
console.log(`  router : ${range.origins.routerOrigin} (scripted attacker model + API)`);
console.log("Press Ctrl+C to stop.");

const shutdown = async () => {
  await range.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
