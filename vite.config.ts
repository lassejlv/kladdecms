import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      // `vite build` (and so `bun run deploy`) builds production from wrangler.jsonc; `vite dev` runs on D1
      // from wrangler.dev.jsonc. WRANGLER_CONFIG picks another, e.g. wrangler.postgres.jsonc.
      configPath: process.env.WRANGLER_CONFIG ?? (command === "build" ? "wrangler.jsonc" : "wrangler.dev.jsonc"),
      persistState: process.env.KLADDE_STATE ? { path: process.env.KLADDE_STATE } : true,
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
  environments: { ssr: { build: { minify: true } } },
}));
