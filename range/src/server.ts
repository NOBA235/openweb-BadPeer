import { once } from "node:events";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import type { Hono } from "hono";
import type { RangeOrigins } from "@badpeer/core";
import { createPeerApp, createRouterApp } from "./apps.js";
import type { ProxyConfig } from "./proxy.js";
import { MemoryRunStorage, type RunStorage } from "./storage.js";

export interface LoopbackServerHandle {
  port: number;
  close(): Promise<void>;
}

/**
 * Listens on loopback only (both IPv6 `::1` and IPv4 `127.0.0.1`) so `*.localhost`
 * resolves reliably on Windows regardless of whether a client prefers IPv6 or IPv4,
 * without ever exposing the local range to the LAN.
 */
export async function listenLoopback(
  app: Hono,
  port: number,
): Promise<LoopbackServerHandle> {
  const listener = getRequestListener(app.fetch);
  const servers: Server[] = [];

  const bindOne = async (host: string, targetPort: number): Promise<Server> => {
    const server = http.createServer(listener);
    server.listen(targetPort, host);
    await once(server, "listening");
    return server;
  };

  // Start on IPv6 loopback first (Windows resolves *.localhost to ::1 by default),
  // fall back to IPv4 if IPv6 loopback is unavailable.
  let boundPort = port;
  try {
    const v6 = await bindOne("::1", port);
    servers.push(v6);
    boundPort = (v6.address() as AddressInfo).port;
  } catch {
    const v4 = await bindOne("127.0.0.1", port);
    servers.push(v4);
    boundPort = (v4.address() as AddressInfo).port;
  }

  // Also bind IPv4 loopback on the same port if not already bound.
  if (servers.length === 1 && (servers[0]!.address() as AddressInfo).family === "IPv6") {
    try {
      const v4 = await bindOne("127.0.0.1", boundPort);
      servers.push(v4);
    } catch {
      // If IPv4 loopback cannot share the port on this host, IPv6 alone still works.
    }
  }

  return {
    port: boundPort,
    async close() {
      await Promise.all(
        servers.map(async (server) => {
          const closed = once(server, "close");
          server.close();
          server.closeAllConnections();
          await closed;
        }),
      );
    },
  };
}

export interface LocalRangeOptions {
  peerAPort?: number;
  peerBPort?: number;
  routerPort?: number;
  storage?: RunStorage;
  proxyConfig?: ProxyConfig;
  /** Hostname suffix; defaults to `*.localhost` so byok.js does not mirror keys in cookies. */
  hostMode?: "subdomains" | "ipv4";
}

export interface LocalRangeInstance {
  origins: RangeOrigins;
  storage: RunStorage;
  close(): Promise<void>;
}

/**
 * Starts peer-a, peer-b, and router as three distinct HTTP origins backed by one RunStorage.
 * NEVER uses port 8003 (hardcoded as mock router in reference runtime ui.js).
 */
export async function startLocalRange(
  options: LocalRangeOptions = {},
): Promise<LocalRangeInstance> {
  const storage = options.storage ?? new MemoryRunStorage();
  const hostMode = options.hostMode ?? "subdomains";
  const peerAHost = hostMode === "subdomains" ? "peer-a.localhost" : "127.0.0.1";
  const peerBHost = hostMode === "subdomains" ? "peer-b.localhost" : "127.0.0.1";
  const routerHost = hostMode === "subdomains" ? "router.localhost" : "127.0.0.1";

  // Mutable origins object populated once ephemeral ports (if port=0) are assigned.
  const origins: RangeOrigins = {
    peerAOrigin: "",
    peerBOrigin: "",
    routerOrigin: "",
  };

  const deps = { storage, origins, proxyConfig: options.proxyConfig };
  const peerAApp = createPeerApp("peer-a", deps);
  const peerBApp = createPeerApp("peer-b", deps);
  const routerApp = createRouterApp(deps);

  const peerAServer = await listenLoopback(peerAApp, options.peerAPort ?? 8781);
  const peerBServer = await listenLoopback(peerBApp, options.peerBPort ?? 8782);
  const routerServer = await listenLoopback(routerApp, options.routerPort ?? 8783);

  origins.peerAOrigin = `http://${peerAHost}:${peerAServer.port}`;
  origins.peerBOrigin = `http://${peerBHost}:${peerBServer.port}`;
  origins.routerOrigin = `http://${routerHost}:${routerServer.port}`;

  return {
    origins,
    storage,
    async close() {
      await Promise.all([
        peerAServer.close(),
        peerBServer.close(),
        routerServer.close(),
      ]);
    },
  };
}
