import { Schema } from "effect";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { Slug } from "../../domain/fields";
import { Entries } from "../../services/entries";
import { kladdeHeaders } from "../../services/request-context";
import { type AppEnv, handler } from "../handler";
import { PageQuery } from "./query";

const cacheControl = "public, max-age=60, stale-while-revalidate=300";

const EntryListQuery = Schema.Struct({ ...PageQuery.fields, collection: Schema.optionalKey(Slug) });

/**
 * Public read API for one workspace (mounted at /w/:workspace): published entries only, cacheable,
 * and readable from any origin, cookies aside (preview tokens go in the Authorization header).
 */
export const publicApi = new Hono<AppEnv>()
  .use(cors({ origin: "*", exposeHeaders: kladdeHeaders }))
  .get(
    "/entries",
    handler({ access: "workspace", cacheControl, query: EntryListQuery }, ({ query }) =>
      Entries.use((entries) =>
        entries.listPublished({ limit: query.limit ?? 20, cursor: query.cursor, collection: query.collection }),
      ),
    ),
  )
  .get(
    "/entries/:id",
    handler({ access: "workspace", cacheControl, params: Schema.Struct({ id: Schema.String }) }, ({ params }) =>
      Entries.use((entries) => entries.getPublished(params.id)),
    ),
  )
  .get(
    "/collections/:collection/entries/:slug",
    handler(
      { access: "workspace", cacheControl, params: Schema.Struct({ collection: Slug, slug: Slug }) },
      ({ params }) => Entries.use((entries) => entries.getPublishedBySlug(params.collection, params.slug)),
    ),
  );
