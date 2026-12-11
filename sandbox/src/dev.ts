import { startSandboxServer } from "./server.js";

const origins = {
  peerAOrigin:
    process.env.BADPEER_PEER_A_ORIGIN ?? "http://peer-a.localhost:8781",
  peerBOrigin:
    process.env.BADPEER_PEER_B_ORIGIN ?? "http://peer-b.localhost:8782",
  routerOrigin:
    process.env.BADPEER_ROUTER_ORIGIN ?? "http://router.localhost:8783",
};

const sandbox = await startSandboxServer({
  port: Number(process.env.BADPEER_SANDBOX_PORT ?? 8780),
  origins,
});

console.log(`BadPeer self-test sandbox running at: ${sandbox.origin}`);
console.log("Expects local range at:", origins);

const shutdown = async () => {
  await sandbox.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
