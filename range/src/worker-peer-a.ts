import { createPeerApp } from "./apps.js";
import { SupabaseRunStorage } from "./supabase-storage.js";

export interface PeerWorkerEnv {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  BADPEER_PEER_A_ORIGIN: string;
  BADPEER_PEER_B_ORIGIN: string;
  BADPEER_ROUTER_ORIGIN: string;
}

export default {
  fetch(request: Request, env: PeerWorkerEnv): Response | Promise<Response> {
    const storage = new SupabaseRunStorage({
      supabaseUrl: env.SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    });
    const app = createPeerApp("peer-a", {
      storage,
      origins: {
        peerAOrigin: env.BADPEER_PEER_A_ORIGIN,
        peerBOrigin: env.BADPEER_PEER_B_ORIGIN,
        routerOrigin: env.BADPEER_ROUTER_ORIGIN,
      },
    });
    return app.fetch(request);
  },
};
