import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      // WRANGLER_CONFIG=wrangler.postgres.jsonc runs the app on PostgreSQL.
      ...(process.env.WRANGLER_CONFIG ? { configPath: process.env.WRANGLER_CONFIG } : {}),
      persistState: process.env.KLADDE_STATE ? { path: process.env.KLADDE_STATE } : true,
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
  environments: { ssr: { build: { minify: true } } },
});
