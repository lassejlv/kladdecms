import { and, asc, count, eq, gt, ne, sql } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, Forbidden, NotFound, PlanLimit } from "../api/errors";
import { invitation, member, organization, user } from "../db/schema";
import { atLeast, type Role } from "../domain/roles";
import { Billing } from "./billing";
import { type Database, Db } from "./db";
import { instanceUrl } from "./instance";
import { requireRole, Workspace } from "./workspace";
import { asRole } from "./workspaces";

/** How long an invitation link works. Inviting the same address again sends a fresh one. */
export const INVITATION_DAYS = 7;

const Email = Schema.String.check(
  Schema.isMaxLength(254),
  Schema.isPattern(/^\s*[^\s@]+@[^\s@]+\.[^\s@]+\s*$/, { message: "Enter a valid email address" }),
);

/** Invitations bring in admins or members; owners are made from members, by an owner. */
export const InviteMember = Schema.Struct({ email: Email, role: Schema.Literals(["admin", "member"]) });
export type InviteMember = typeof InviteMember.Type;

export const ChangeRole = Schema.Struct({ role: Schema.Literals(["owner", "admin", "member"]) });

export interface MemberView {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly joinedAt: string;
}

export interface InvitationView {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
  readonly invitedBy: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  /** The acceptance link; only admins and owners see invitations at all. */
  readonly url: string;
}

export interface MemberList {
  readonly members: ReadonlyArray<MemberView>;
  readonly invitations: ReadonlyArray<InvitationView>;
  /** People the plan allows, pending invitations included; null is unlimited. */
  readonly limit: number | null;
  /** Members plus pending invitations, as the limit counts them. */
  readonly used: number;
  /** The signed-in user's role here. */
  readonly role: Role;
}

/** What the invitation mail needs, besides the link. */
export interface SentInvitation {
  readonly invitation: InvitationView;
  readonly workspaceName: string;
  readonly inviterName: string;
  /** The invitee's saved language when they already have an account. */
  readonly language: string | null;
}

const lastOwner = () =>
  new Conflict({ message: "A workspace needs at least one owner. Make someone else an owner first." });

export const invitationUrl = (env: Pick<Env, "BETTER_AUTH_URL">, id: string) =>
  new URL(`/invite/${id}`, instanceUrl(env)).href;

const pending = (now: Date) => and(eq(invitation.status, "pending"), gt(invitation.expiresAt, now));

/** Members plus unexpired pending invitations: what the plan's member limit counts. */
export const seatsUsed = async (d: Database, workspaceId: string, now = new Date(), exceptEmail?: string) => {
  const [[members], [invites]] = await Promise.all([
    d.select({ total: count() }).from(member).where(eq(member.organizationId, workspaceId)),
    d
      .select({ total: count() })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, workspaceId),
          pending(now),
          exceptEmail ? ne(invitation.email, exceptEmail) : undefined,
        ),
      ),
  ]);
  return Number(members?.total ?? 0) + Number(invites?.total ?? 0);
};

/**
 * The active workspace's people: list, invite, revoke, change roles, remove, leave.
 * - owner: everything, including other owners; the last owner can't step down, be removed or leave
 * - admin: invites admins and members, changes and removes anyone but owners
 * - member: sees who's there, and can leave
 */
export class Members extends Context.Service<
  Members,
  {
    readonly list: Effect.Effect<MemberList>;
    readonly invite: (input: InviteMember) => Effect.Effect<SentInvitation, Forbidden | Conflict | PlanLimit>;
    readonly revoke: (invitationId: string) => Effect.Effect<void, Forbidden | NotFound>;
    readonly changeRole: (memberId: string, role: Role) => Effect.Effect<MemberView, Forbidden | NotFound | Conflict>;
    readonly remove: (memberId: string) => Effect.Effect<void, Forbidden | NotFound | Conflict>;
    readonly leave: Effect.Effect<void, Conflict>;
  }
>()("kladde/Members") {
  static readonly layer = (env: Pick<Env, "BETTER_AUTH_URL">) =>
    Layer.effect(
      Members,
      Effect.gen(function* () {
        const db = yield* Db;
        const billing = yield* Billing;
        const workspace = yield* Workspace;
        const actor = workspace.userId ?? "";
        const role = workspace.role ?? "member";
        const inWorkspace = eq(member.organizationId, workspace.id);
        const manage = requireRole(workspace, "admin", "Only workspace admins and owners can manage members");
        const orDie = <A>(effect: Effect.Effect<A, unknown>) => Effect.orDie(effect);

        const memberColumns = {
          id: member.id,
          userId: member.userId,
          name: user.name,
          email: user.email,
          role: member.role,
          createdAt: member.createdAt,
        };
        const toMember = (row: {
          id: string;
          userId: string;
          name: string;
          email: string;
          role: string;
          createdAt: Date;
        }): MemberView => ({
          id: row.id,
          userId: row.userId,
          name: row.name,
          email: row.email,
          role: asRole(row.role),
          joinedAt: row.createdAt.toISOString(),
        });

        const findMember = (memberId: string) =>
          orDie(
            db.run((d) =>
              d
                .select(memberColumns)
                .from(member)
                .innerJoin(user, eq(user.id, member.userId))
                .where(and(inWorkspace, eq(member.id, memberId)))
                .limit(1),
            ),
          ).pipe(
            Effect.flatMap(([row]) =>
              row ? Effect.succeed(toMember(row)) : Effect.fail(new NotFound({ message: "Member not found" })),
            ),
          );

        const owners = orDie(
          db.run((d) =>
            d
              .select({ total: count() })
              .from(member)
              .where(and(inWorkspace, eq(member.role, "owner"))),
          ),
        ).pipe(Effect.map(([row]) => Number(row?.total ?? 0)));

        /** Admins act on admins and members; only owners act on owners. */
        const requireAuthority = (target: MemberView) =>
          target.role === "owner" && role !== "owner"
            ? Effect.fail(new Forbidden({ message: "Only owners can change or remove another owner" }))
            : Effect.void;

        const list = Effect.gen(function* () {
          const now = new Date();
          const [members, invitations, entitlement, used] = yield* Effect.all(
            [
              orDie(
                db.run((d) =>
                  d
                    .select(memberColumns)
                    .from(member)
                    .innerJoin(user, eq(user.id, member.userId))
                    .where(inWorkspace)
                    .orderBy(asc(member.createdAt)),
                ),
              ),
              atLeast(role, "admin")
                ? orDie(
                    db.run((d) =>
                      d
                        .select({
                          id: invitation.id,
                          email: invitation.email,
                          role: invitation.role,
                          invitedBy: user.name,
                          createdAt: invitation.createdAt,
                          expiresAt: invitation.expiresAt,
                        })
                        .from(invitation)
                        .leftJoin(user, eq(user.id, invitation.inviterId))
                        .where(and(eq(invitation.organizationId, workspace.id), pending(now)))
                        .orderBy(asc(invitation.createdAt)),
                    ),
                  )
                : Effect.succeed([]),
              billing.entitlement(workspace.id),
              orDie(db.run((d) => seatsUsed(d, workspace.id, now))),
            ],
            { concurrency: 4 },
          );
          return {
            members: members.map(toMember),
            invitations: invitations.map((row) => ({
              id: row.id,
              email: row.email,
              role: asRole(row.role ?? "member"),
              invitedBy: row.invitedBy,
              createdAt: row.createdAt.toISOString(),
              expiresAt: row.expiresAt.toISOString(),
              url: invitationUrl(env, row.id),
            })),
            limit: entitlement.limits.members,
            used,
            role,
          };
        });

        const invite = Effect.fn("Members.invite")(function* (input: InviteMember) {
          yield* manage;
          const email = input.email.trim().toLowerCase();
          const now = new Date();
          const [[existingUser], [already], [open], [org], [inviter]] = yield* orDie(
            Effect.all(
              [
                db.run((d) =>
                  d
                    .select({ language: user.language })
                    .from(user)
                    .where(eq(sql`lower(${user.email})`, email))
                    .limit(1),
                ),
                db.run((d) =>
                  d
                    .select({ id: member.id })
                    .from(member)
                    .innerJoin(user, eq(user.id, member.userId))
                    .where(and(inWorkspace, eq(sql`lower(${user.email})`, email)))
                    .limit(1),
                ),
                db.run((d) =>
                  d
                    .select({ id: invitation.id })
                    .from(invitation)
                    .where(
                      and(
                        eq(invitation.organizationId, workspace.id),
                        eq(invitation.email, email),
                        eq(invitation.status, "pending"),
                      ),
                    )
                    .limit(1),
                ),
                db.run((d) =>
                  d.select({ name: organization.name }).from(organization).where(eq(organization.id, workspace.id)),
                ),
                db.run((d) => d.select({ name: user.name }).from(user).where(eq(user.id, actor))),
              ],
              { concurrency: 5 },
            ),
          );
          if (already) return yield* new Conflict({ message: `${email} is already a member of this workspace` });
          const { limits, plan } = yield* billing.entitlement(workspace.id);
          if (limits.members !== null) {
            const used = yield* orDie(db.run((d) => seatsUsed(d, workspace.id, now, email)));
            if (used >= limits.members) {
              return yield* new PlanLimit({
                limit: "members",
                message:
                  plan === "free"
                    ? "The Free plan has one member, the owner. Upgrade to Pro in Settings → Plan & billing to invite up to 25 people."
                    : `This workspace has reached the ${limits.members} members of the Pro plan, pending invitations included. Remove a member or revoke an invitation first.`,
              });
            }
          }
          const expiresAt = new Date(now.getTime() + INVITATION_DAYS * 86_400_000);
          const id = open?.id ?? crypto.randomUUID();
          yield* orDie(
            db.run((d) =>
              open
                ? d
                    .update(invitation)
                    .set({ role: input.role, expiresAt, inviterId: actor, createdAt: now })
                    .where(eq(invitation.id, open.id))
                : d.insert(invitation).values({
                    id,
                    organizationId: workspace.id,
                    email,
                    role: input.role,
                    status: "pending",
                    expiresAt,
                    createdAt: now,
                    inviterId: actor,
                  }),
            ),
          );
          return {
            invitation: {
              id,
              email,
              role: input.role,
              invitedBy: inviter?.name ?? null,
              createdAt: now.toISOString(),
              expiresAt: expiresAt.toISOString(),
              url: invitationUrl(env, id),
            },
            workspaceName: org?.name ?? "",
            inviterName: inviter?.name ?? "",
            language: existingUser?.language ?? null,
          };
        });

        const revoke = Effect.fn("Members.revoke")(function* (invitationId: string) {
          yield* manage;
          const updated = yield* orDie(
            db.run((d) =>
              d
                .update(invitation)
                .set({ status: "canceled" })
                .where(
                  and(
                    eq(invitation.id, invitationId),
                    eq(invitation.organizationId, workspace.id),
                    eq(invitation.status, "pending"),
                  ),
                )
                .returning({ id: invitation.id }),
            ),
          );
          if (updated.length === 0) return yield* new NotFound({ message: "Invitation not found" });
        });

        const changeRole = Effect.fn("Members.changeRole")(function* (memberId: string, next: Role) {
          yield* manage;
          const target = yield* findMember(memberId);
          yield* requireAuthority(target);
          if (next === "owner" && role !== "owner") {
            return yield* new Forbidden({ message: "Only owners can make someone an owner" });
          }
          if (target.role === next) return target;
          if (target.role === "owner" && (yield* owners) <= 1) return yield* lastOwner();
          yield* orDie(db.run((d) => d.update(member).set({ role: next }).where(eq(member.id, target.id))));
          return { ...target, role: next };
        });

        const remove = Effect.fn("Members.remove")(function* (memberId: string) {
          yield* manage;
          const target = yield* findMember(memberId);
          if (target.userId === actor) {
            return yield* new Conflict({ message: "Use Leave workspace to remove yourself" });
          }
          yield* requireAuthority(target);
          yield* orDie(db.run((d) => d.delete(member).where(eq(member.id, target.id))));
        });

        const leave = Effect.gen(function* () {
          if (role === "owner" && (yield* owners) <= 1) {
            return yield* new Conflict({
              message: "You're the only owner. Make someone else an owner before you leave this workspace.",
            });
          }
          yield* orDie(db.run((d) => d.delete(member).where(and(inWorkspace, eq(member.userId, actor)))));
        });

        return Members.of({ list, invite, revoke, changeRole, remove, leave });
      }),
    );
}

/** What the invitation page shows before anyone signs in: whoever holds the link (the invitee's inbox) sees it. */
export interface InvitationDetails {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
  readonly workspace: { readonly id: string; readonly name: string };
  readonly invitedBy: string | null;
  readonly status: "pending" | "accepted" | "canceled" | "expired";
  readonly expiresAt: string;
  /** Whether an account with this email exists, so the page offers sign-in instead of sign-up. */
  readonly hasAccount: boolean;
}

export const invitationDetails = async (
  d: Database,
  id: string,
  now = new Date(),
): Promise<InvitationDetails | undefined> => {
  const [row] = await d
    .select({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      workspaceId: organization.id,
      workspaceName: organization.name,
      invitedBy: user.name,
      hasAccount: sql<unknown>`exists (select 1 from ${user} where lower(${user.email}) = lower(${invitation.email}))`,
    })
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .leftJoin(user, eq(user.id, invitation.inviterId))
    .where(eq(invitation.id, id))
    .limit(1);
  if (!row) return undefined;
  const status =
    row.status === "pending"
      ? row.expiresAt.getTime() <= now.getTime()
        ? "expired"
        : "pending"
      : row.status === "accepted"
        ? "accepted"
        : "canceled";
  return {
    id: row.id,
    email: row.email,
    role: asRole(row.role ?? "member"),
    workspace: { id: row.workspaceId, name: row.workspaceName },
    invitedBy: row.invitedBy,
    status,
    expiresAt: row.expiresAt.toISOString(),
    hasAccount: Boolean(row.hasAccount) && row.hasAccount !== "0" && row.hasAccount !== 0,
  };
};

const invalid = (details: InvitationDetails | undefined) =>
  new NotFound({
    message: !details
      ? "This invitation doesn't exist"
      : details.status === "expired"
        ? "This invitation has expired. Ask for a new one."
        : "This invitation is no longer valid",
  });

/** A pending, unexpired invitation, or NotFound with the reason. */
export const pendingInvitation = (id: string) =>
  Db.use((db) => db.run((d) => invitationDetails(d, id))).pipe(
    Effect.orDie,
    Effect.flatMap((details) =>
      details?.status === "pending" ? Effect.succeed(details) : Effect.fail(invalid(details)),
    ),
  );

/**
 * Joins the invitation's workspace as the signed-in user, whose email has to be the invited one.
 * Accepting when they're already in the workspace just marks the invitation accepted.
 */
export const acceptInvitation = (id: string, account: { readonly id: string; readonly email: string }) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const details = yield* pendingInvitation(id);
    if (details.email.toLowerCase() !== account.email.toLowerCase()) {
      return yield* new Forbidden({
        message: `This invitation is for ${details.email}. Sign in with that address to accept it.`,
      });
    }
    const markAccepted = (d: Database) =>
      d
        .update(invitation)
        .set({ status: "accepted" })
        .where(and(eq(invitation.id, id), eq(invitation.status, "pending")));
    yield* db
      .atomic((d) => [
        d.insert(member).values({
          id: crypto.randomUUID(),
          organizationId: details.workspace.id,
          userId: account.id,
          role: details.role,
          createdAt: new Date(),
        }),
        markAccepted(d),
      ])
      .pipe(Effect.catchTag("UniqueViolation", () => Effect.orDie(db.run(markAccepted))));
    return { workspaceId: details.workspace.id };
  });
