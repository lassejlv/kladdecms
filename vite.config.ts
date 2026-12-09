import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(() => ({
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      // wrangler.jsonc (the self-host template) unless WRANGLER_CONFIG picks another: wrangler.prod.jsonc for
      // app.kladdecms.com (`bun run deploy:prod`), wrangler.postgres.jsonc for Postgres.
      configPath: process.env.WRANGLER_CONFIG ?? "wrangler.jsonc",
      persistState: process.env.KLADDE_STATE ? { path: process.env.KLADDE_STATE } : true,
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
  environments: { ssr: { build: { minify: true } } },
}));
