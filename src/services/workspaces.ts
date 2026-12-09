import { and, asc, eq } from "drizzle-orm";
import { member, oauthConsent, organization } from "../db/schema";
import { isRole, type Role } from "../domain/roles";
import { atomic, type Database } from "./db";
import { insertDefaultProject } from "./projects";

/** Lowercase ASCII slug from a display name: "Lasse Vestergaard" -> "lasse-vestergaard". */
export const slugify = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[æ]/g, "ae")
    .replace(/[ø]/g, "o")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "") || "workspace";

const randomSuffix = () => crypto.randomUUID().slice(0, 6);

/**
 * Returns the user's workspace, creating a personal one they own when they have none.
 * Idempotent: called at sign-up and again on every new session, which covers users who existed
 * before workspaces did.
 */
export const ensurePersonalWorkspace = async (
  db: Database,
  user: { readonly id: string; readonly name: string; readonly email: string },
): Promise<string> => {
  const [existing] = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, user.id))
    .orderBy(asc(member.createdAt))
    .limit(1);
  if (existing) return existing.organizationId;

  const name = user.name.trim() || user.email.split("@")[0] || "Workspace";
  const base = slugify(name);
  const taken = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, base)).limit(1);
  const slug = taken.length === 0 ? base : `${base}-${randomSuffix()}`;
  const id = crypto.randomUUID();
  const now = new Date();
  await atomic(db, (d) => [
    d.insert(organization).values({ id, name, slug, createdAt: now }),
    d
      .insert(member)
      .values({ id: crypto.randomUUID(), organizationId: id, userId: user.id, role: "owner", createdAt: now }),
    insertDefaultProject(d, id),
  ]);
  return id;
};

/** The user's role in the workspace, or undefined when they don't belong to it. */
export const memberRole = async (db: Database, userId: string, organizationId: string): Promise<Role | undefined> => {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
    .limit(1);
  return row ? asRole(row.role) : undefined;
};

/** True when the user belongs to the workspace. */
export const isMember = async (db: Database, userId: string, organizationId: string) =>
  (await memberRole(db, userId, organizationId)) !== undefined;

/** A stored role; anything unknown counts as the least privileged one. */
export const asRole = (value: string): Role => (isRole(value) ? value : "member");

/** Workspaces the user belongs to, oldest membership first. */
export const listWorkspaces = (db: Database, userId: string) =>
  db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      role: member.role,
      versionControl: organization.versionControl,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt));

/** True while the user belongs to the workspace and still has a consent for the client there. */
export const hasClientAccess = async (db: Database, userId: string, clientId: string, organizationId: string) =>
  (
    await db
      .select({ id: oauthConsent.id })
      .from(oauthConsent)
      .innerJoin(
        member,
        and(eq(member.userId, oauthConsent.userId), eq(member.organizationId, oauthConsent.referenceId)),
      )
      .where(
        and(
          eq(oauthConsent.userId, userId),
          eq(oauthConsent.clientId, clientId),
          eq(oauthConsent.referenceId, organizationId),
        ),
      )
      .limit(1)
  ).length > 0;
