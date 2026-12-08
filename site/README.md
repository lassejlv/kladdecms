# kladdecms.com

The landing page, served from the apex domain by its own static Worker (`kladdecms-site`). It is separate from the app Worker in the repository root, which serves app.kladdecms.com.

Astro builds the page to plain HTML with inlined CSS. The only client script is an inline handler of about 1 KB for the MCP client tabs, the Copy buttons and closing the mobile menu. Fonts (Inter Variable, Geist Mono) are self-hosted through Astro's font API, and Inter is preloaded. Icons are Lunicons in `src/icons`; the Claude, Claude Code and Cursor logos in `src/logos` come from svgl.

## Develop

```sh
bun install
bun run dev       # http://localhost:4321
bun run check     # astro check (types)
bun run build     # static output in dist/
bun run preview   # serve dist/ in the Workers runtime, with _headers applied
```

## Deploy

```sh
bun run deploy    # astro build && wrangler deploy
```

`wrangler.jsonc` attaches the custom domains kladdecms.com and www.kladdecms.com. Wrangler creates their DNS records, so no other DNS record or redirect rule may exist for those hostnames.

Caching: `public/_headers` marks everything under `/_astro/` (hashed fonts and assets) as immutable for a year. HTML is revalidated on each request.
