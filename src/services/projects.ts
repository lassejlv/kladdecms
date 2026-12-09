import { and, asc, count, countDistinct, desc, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, type Forbidden, NotFound, ValidationFailed } from "../api/errors";
import { collections, customDomains, entries, projects } from "../db/schema";
import { Slug } from "../domain/fields";
import type { CollectionSnapshot } from "../domain/history";
import { forgetHost } from "./custom-domains";
import { type Database, Db } from "./db";
import { History } from "./history";
import { type ProjectRef, requireRole, Workspace } from "./workspace";

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));
const Description = Schema.String.check(Schema.isMaxLength(1000));

export const CreateProject = Schema.Struct({
  slug: Slug,
  name: Name,
  description: Schema.optionalKey(Schema.NullOr(Description)),
});
export type CreateProject = typeof CreateProject.Type;

export const UpdateProject = Schema.Struct({
  slug: Schema.optionalKey(Slug),
  name: Schema.optionalKey(Name),
  description: Schema.optionalKey(Schema.NullOr(Description)),
});
export type UpdateProject = typeof UpdateProject.Type;

type ProjectRow = typeof projects.$inferSelect;
export type Project = ReturnType<typeof toProject>;

const toProject = (row: ProjectRow) => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  description: row.description,
  isDefault: row.isDefault,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const refColumns = { id: projects.id, slug: projects.slug, isDefault: projects.isDefault };

/** The statement that gives a new workspace its default project. */
export const insertDefaultProject = (d: Database, organizationId: string) =>
  d
    .insert(projects)
    .values({ id: crypto.randomUUID(), organizationId, slug: "default", name: "Default", isDefault: true });

/** A workspace's project by slug; undefined when it has none by that slug. */
export const projectBySlug = async (
  d: Database,
  organizationId: string,
  slug: string,
): Promise<ProjectRef | undefined> =>
  (
    await d
      .select(refColumns)
      .from(projects)
      .where(and(eq(projects.organizationId, organizationId), eq(projects.slug, slug)))
      .limit(1)
  )[0];

/** The project with this id when it is the workspace's, else the workspace's default project. */
export const projectByIdOrDefault = async (
  d: Database,
  organizationId: string,
  id: string | undefined,
): Promise<ProjectRef | undefined> =>
  (
    await d
      .select(refColumns)
      .from(projects)
      .where(
        and(
          eq(projects.organizationId, organizationId),
          id ? sql`(${projects.id} = ${id} or ${projects.isDefault})` : eq(projects.isDefault, true),
        ),
      )
      .orderBy(asc(projects.isDefault))
      .limit(1)
  )[0];

const notFound = (slug: string) => new NotFound({ message: `Project "${slug}" not found` });
const slugTaken = (slug: string) => () => Effect.fail(new Conflict({ message: `Project "${slug}" already exists` }));

export class Projects extends Context.Service<
  Projects,
  {
    /** The project this request acts in. */
    readonly current: ProjectRef;
    /**
     * The workspace's projects, default first, with how many collections, entries and published entries (on
     * main) each holds.
     */
    readonly list: Effect.Effect<
      ReadonlyArray<
        Project & { readonly collectionCount: number; readonly entryCount: number; readonly publishedCount: number }
      >
    >;
    readonly get: (slug: string) => Effect.Effect<Project, NotFound>;
    /** Creating, changing and deleting projects take an admin or owner. */
    readonly create: (input: CreateProject) => Effect.Effect<Project, Conflict | Forbidden>;
    readonly update: (slug: string, input: UpdateProject) => Effect.Effect<Project, NotFound | Conflict | Forbidden>;
    /**
     * Deletes a project with its collections and entries, on main only and never the default project.
     * `confirm` must be the project's name. Each collection's deletion is recorded as a commit.
     */
    readonly remove: (
      slug: string,
      confirm: string,
    ) => Effect.Effect<void, NotFound | Conflict | Forbidden | ValidationFailed>;
  }
>()("kladde/Projects") {
  static readonly layer = Layer.effect(
    Projects,
    Effect.gen(function* () {
      const db = yield* Db;
      const history = yield* History;
      const workspace = yield* Workspace;
      const inWorkspace = eq(projects.organizationId, workspace.id);
      const adminOnly = requireRole(workspace, "admin", "Only workspace admins and owners can change projects");

      const list = db
        .run((d) =>
          d
            .select({
              project: projects,
              collectionCount: countDistinct(collections.id),
              entryCount: count(entries.id),
              publishedCount: sql<number>`count(case when ${entries.status} = 'published' then 1 end)`,
            })
            .from(projects)
            .leftJoin(collections, eq(collections.projectId, projects.id))
            .leftJoin(entries, eq(entries.collectionId, collections.id))
            .where(inWorkspace)
            .groupBy(projects.id)
            .orderBy(desc(projects.isDefault), asc(projects.name)),
        )
        .pipe(
          Effect.orDie,
          Effect.map((rows) =>
            rows.map((row) => ({
              ...toProject(row.project),
              collectionCount: Number(row.collectionCount),
              entryCount: Number(row.entryCount),
              publishedCount: Number(row.publishedCount),
            })),
          ),
        );

      const get = Effect.fn("Projects.get")(function* (slug: string) {
        const [row] = yield* Effect.orDie(
          db.run((d) =>
            d
              .select()
              .from(projects)
              .where(and(inWorkspace, eq(projects.slug, slug)))
              .limit(1),
          ),
        );
        if (!row) return yield* notFound(slug);
        return toProject(row);
      });

      const create = Effect.fn("Projects.create")(function* (input: CreateProject) {
        yield* adminOnly;
        const [row] = yield* db
          .run((d) =>
            d
              .insert(projects)
              .values({
                id: crypto.randomUUID(),
                organizationId: workspace.id,
                slug: input.slug,
                name: input.name.trim() || input.slug,
                description: input.description?.trim() || null,
              })
              .returning(),
          )
          .pipe(Effect.catchTag("UniqueViolation", slugTaken(input.slug)));
        if (!row) return yield* Effect.die(new Error("Insert returned no row"));
        return toProject(row);
      });

      const update = Effect.fn("Projects.update")(function* (slug: string, input: UpdateProject) {
        yield* adminOnly;
        const current = yield* get(slug);
        const [row] = yield* db
          .run((d) =>
            d
              .update(projects)
              .set({
                slug: input.slug ?? current.slug,
                name: input.name === undefined ? current.name : input.name.trim() || current.name,
                description: input.description === undefined ? current.description : input.description?.trim() || null,
                updatedAt: new Date(),
              })
              .where(and(inWorkspace, eq(projects.id, current.id)))
              .returning(),
          )
          .pipe(Effect.catchTag("UniqueViolation", slugTaken(input.slug ?? slug)));
        if (!row) return yield* notFound(slug);
        return toProject(row);
      });

      const remove = Effect.fn("Projects.remove")(function* (slug: string, confirm: string) {
        yield* adminOnly;
        if (workspace.branch) {
          return yield* new Conflict({ message: "Projects can only be deleted on main. Switch to main to delete it." });
        }
        const current = yield* get(slug);
        if (current.isDefault) {
          return yield* new Conflict({ message: "The default project can't be deleted" });
        }
        if (confirm !== current.name) {
          return yield* new ValidationFailed({
            message: "Type the project's name to delete it",
            issues: [{ path: "confirm", message: `Expected "${current.name}"` }],
          });
        }
        const owned = yield* Effect.orDie(
          db.run((d) =>
            d
              .select()
              .from(collections)
              .where(and(eq(collections.organizationId, workspace.id), eq(collections.projectId, current.id))),
          ),
        );
        const recordings = (yield* Effect.forEach(owned, (collection) => {
          const snapshot: CollectionSnapshot = {
            slug: collection.slug,
            name: collection.name,
            fields: collection.fields,
            project: collection.projectId,
          };
          return history.record({
            kind: "collection",
            targetId: collection.id,
            op: "delete",
            message: `Deleted with project "${current.name}"`,
            before: snapshot,
            after: snapshot,
          });
        })).flat();
        const domains = yield* Effect.orDie(
          db.run((d) =>
            d
              .select({ hostname: customDomains.hostname })
              .from(customDomains)
              .where(eq(customDomains.projectId, current.id)),
          ),
        );
        yield* Effect.orDie(
          db.atomic((d) => [
            d.delete(projects).where(and(inWorkspace, eq(projects.id, current.id))),
            ...recordings.map((recording) => recording(d)),
          ]),
        );
        // Its domains now serve the default project (the foreign key sets theirs to null).
        for (const domain of domains) forgetHost(domain.hostname);
      });

      return Projects.of({ current: workspace.project, list, get, create, update, remove });
    }),
  );
}
