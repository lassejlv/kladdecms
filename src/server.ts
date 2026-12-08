import { env } from "cloudflare:workers";
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { api } from "./api/app";

/** One Worker: Hono serves /api/*, TanStack Start renders everything else. */
export default createServerEntry({
  fetch(request, opts) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) return api.fetch(request, env);
    return handler.fetch(request, opts);
  },
});
