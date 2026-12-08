import { env } from "cloudflare:workers";
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { app, servesPath } from "./api/app";

/** One Worker: Hono serves the API, MCP and OAuth screens; TanStack Start renders everything else. */
export default createServerEntry({
  fetch(request, opts) {
    if (servesPath(new URL(request.url).pathname)) return app.fetch(request, env);
    return handler.fetch(request, opts);
  },
});
