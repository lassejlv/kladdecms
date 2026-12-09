import { waitUntil } from "cloudflare:workers";
import { and, asc, count, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { Effect } from "effect";
import {
  account,
  accountDeletion,
  customDomains,
  entries,
  invitation,
  media,
  member,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  organization,
  session,
  user,
  verification,
  workspacePlan,
} from "../db/schema";
import { revokeSubscription } from "./billing";
import { forgetHost } from "./custom-domains";
import { type Database, databaseFor } from "./db";
import { Hostnames } from "./hostnames";
import { instanceUrl } from "./instance";
import { accountDeletedMail } from "./mailer";
import { withDatabaseScope } from "./request-context";

export interface WorkspaceLine {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

/** What deleting an account does to each of its workspaces. */
export interface DeletionPlan {
  /** Owned alone with nobody else in them: deleted with everything in them. */
  readonly deletes: ReadonlyArray<WorkspaceLine & { readonly entries: number; readonly mediaBytes: number }>;
  /** Someone else's, or co-owned: the account just leaves. */
  readonly leaves: ReadonlyArray<WorkspaceLine>;
  /** Owned alone but with other members: ownership has to move first. */
  readonly blockers: ReadonlyArray<WorkspaceLine>;
}

export const deletionPlan = async (d: Database, userId: string): Promise<DeletionPlan> => {
  const mine = await d
    .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt));
  const owned = mine.filter((row) => row.role === "owner").map((row) => row.id);
  const counts =
    owned.length === 0
      ? []
      : await d
          .select({
            id: member.organizationId,
            people: count(),
            owners: sql<number>`sum(case when ${member.role} = 'owner' then 1 else 0 end)`,
          })
          .from(member)
          .where(inArray(member.organizationId, owned))
          .groupBy(member.organizationId);
  const countOf = new Map(counts.map((row) => [row.id, { people: Number(row.people), owners: Number(row.owners) }]));
  const line = ({ id, name, slug }: WorkspaceLine) => ({ id, name, slug });
  const doomed = mine.filter((row) => row.role === "owner" && (countOf.get(row.id)?.people ?? 1) <= 1);
  const sizes =
    doomed.length === 0
      ? []
      : await Promise.all(
          doomed.map(async (row) => {
            const [[e], [m]] = await Promise.all([
              d.select({ total: count() }).from(entries).where(eq(entries.organizationId, row.id)),
              d
                .select({ bytes: sql<number>`coalesce(sum(${media.size}), 0)` })
                .from(media)
                .where(eq(media.organizationId, row.id)),
            ]);
            return { ...line(row), entries: Number(e?.total ?? 0), mediaBytes: Number(m?.bytes ?? 0) };
          }),
        );
  return {
    deletes: sizes,
    leaves: mine
      .filter((row) => row.role !== "owner" || (countOf.get(row.id)?.owners ?? 0) > 1)
      .filter((row) => !doomed.some((gone) => gone.id === row.id))
      .map(line),
    blockers: mine
      .filter(
        (row) =>
          row.role === "owner" && (countOf.get(row.id)?.owners ?? 0) <= 1 && (countOf.get(row.id)?.people ?? 1) > 1,
      )
      .map(line),
  };
};

/**
 * Records the deletion and locks the account out at once: sessions, password and every OAuth grant
 * go now, so nobody can sign in or call MCP while the rest runs. Asking again returns the same job.
 */
export const requestDeletion = async (
  d: Database,
  account_: { readonly id: string; readonly email: string; readonly language: string | null },
  workspaces: ReadonlyArray<string>,
) => {
  const id = crypto.randomUUID();
  await d
    .insert(accountDeletion)
    .values({
      id,
      userId: account_.id,
      email: account_.email,
      language: account_.language,
      workspaces,
      nextRunAt: new Date(),
    })
    .onConflictDoNothing({ target: accountDeletion.userId });
  await Promise.all([
    // Nobody joins a workspace that is about to go.
    ...(workspaces.length > 0
      ? [
          d
            .update(invitation)
            .set({ status: "canceled" })
            .where(and(inArray(invitation.organizationId, [...workspaces]), eq(invitation.status, "pending"))),
        ]
      : []),
    d.delete(session).where(eq(session.userId, account_.id)),
    d.delete(account).where(eq(account.userId, account_.id)),
    d.delete(oauthConsent).where(eq(oauthConsent.userId, account_.id)),
    d.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, account_.id)),
    d.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, account_.id)),
  ]);
  const [job] = await d
    .select({ id: accountDeletion.id })
    .from(accountDeletion)
    .where(eq(accountDeletion.userId, account_.id));
  return job?.id ?? id;
};

/** How long a run may work before it hands the rest to the next one (the cron sweep). */
const BUDGET_MS = 20_000;
const LEASE_MS = 60_000;
const R2_PAGE = 1000;

class OutOfTime extends Error {}

/** Polar statuses after which there is nothing left to revoke. */
const ENDED = new Set(["canceled", "revoked"]);

type Job = typeof accountDeletion.$inferSelect;

/** Deletes one workspace and everything that lives outside its rows. Safe to run again after any failure. */
const deleteWorkspace = async (env: Env, d: Database, workspaceId: string, deadline: number) => {
  const [org] = await d.select({ id: organization.id }).from(organization).where(eq(organization.id, workspaceId));
  if (!org) return;
  // Billing first: a workspace that is gone must stop being charged.
  const [plan] = await d.select().from(workspacePlan).where(eq(workspacePlan.organizationId, workspaceId));
  if (plan?.subscriptionId && env.POLAR_ACCESS_TOKEN?.trim() && !ENDED.has(plan.status)) {
    await revokeSubscription(env, plan.subscriptionId);
  }
  const domains = await d.select().from(customDomains).where(eq(customDomains.organizationId, workspaceId));
  for (const domain of domains) {
    if (domain.cloudflareId) {
      await Effect.runPromise(
        Hostnames.use((hostnames) => hostnames.remove(domain.cloudflareId ?? "")).pipe(
          Effect.provide(Hostnames.layer(env)),
        ),
      );
    }
    await d.delete(customDomains).where(eq(customDomains.id, domain.id));
    forgetHost(domain.hostname);
  }
  // Media bytes, a page at a time; a large library continues on the next run.
  const prefix = `w/${workspaceId}/`;
  for (;;) {
    const page = await env.STORAGE.list({ prefix, limit: R2_PAGE });
    if (page.objects.length === 0) break;
    await env.STORAGE.delete(page.objects.map((object) => object.key));
    if (Date.now() > deadline) throw new OutOfTime();
  }
  if (env.REQUEST_COUNTER) {
    await env.REQUEST_COUNTER.get(env.REQUEST_COUNTER.idFromName(workspaceId)).wipe();
  }
  // Grants other people gave apps for this workspace point at it without a foreign key.
  await Promise.all([
    d.delete(oauthConsent).where(eq(oauthConsent.referenceId, workspaceId)),
    d.delete(oauthAccessToken).where(eq(oauthAccessToken.referenceId, workspaceId)),
    d.delete(oauthRefreshToken).where(eq(oauthRefreshToken.referenceId, workspaceId)),
  ]);
  // Everything else (entries, collections, commits, branches, change requests, media rows, preview
  // tokens, the plan, members and invitations) goes with the workspace row.
  await d.delete(organization).where(eq(organization.id, workspaceId));
};

/** The account's own rows. Its memberships elsewhere go with the user; what it wrote there stays, unattributed. */
const deleteUser = async (d: Database, job: Job) => {
  await Promise.all([
    d.delete(verification).where(or(eq(verification.value, job.userId), eq(verification.identifier, job.email))),
    d.delete(oauthClient).where(eq(oauthClient.userId, job.userId)),
    // Invitations addressed to the account in other workspaces (the ones it sent go with the user).
    d.delete(invitation).where(eq(sql`lower(${invitation.email})`, job.email.toLowerCase())),
  ]);
  await d.delete(user).where(eq(user.id, job.userId));
};

const sendConfirmation = async (env: Env, job: Job) => {
  const [{ requestTranslator }, { sendMail }] = await Promise.all([import("../i18n/server"), import("./auth")]);
  const { t } = await requestTranslator(undefined, job.language);
  await sendMail(env, accountDeletedMail(job.email, instanceUrl(env), t));
};

/** Takes the job unless another runner holds it. */
const claim = async (d: Database, id: string, now: Date) => {
  const claimed = await d
    .update(accountDeletion)
    .set({ lockedUntil: new Date(now.getTime() + LEASE_MS) })
    .where(
      and(eq(accountDeletion.id, id), or(isNull(accountDeletion.lockedUntil), lt(accountDeletion.lockedUntil, now))),
    )
    .returning();
  return claimed[0];
};

export type RunOutcome = "done" | "continues" | "failed" | "busy" | "missing";

/**
 * Runs one deletion as far as it gets within the budget. Finished: the confirmation mail goes out and
 * the job row is deleted. Out of time: it continues on the next run. Failed: it retries with backoff
 * (1, 2, 4… minutes, at most an hour), and the error is kept on the job for the operator.
 */
export const runDeletion = async (env: Env, id: string, budgetMs = BUDGET_MS): Promise<RunOutcome> => {
  const d = databaseFor(env);
  const now = new Date();
  const [exists] = await d.select({ id: accountDeletion.id }).from(accountDeletion).where(eq(accountDeletion.id, id));
  if (!exists) return "missing";
  const job = await claim(d, id, now);
  if (!job) return "busy";
  const deadline = now.getTime() + budgetMs;
  try {
    for (const workspaceId of job.workspaces) await deleteWorkspace(env, d, workspaceId, deadline);
    await deleteUser(d, job);
    await sendConfirmation(env, job).catch((error) => console.error("Deletion confirmation mail failed", error));
    await d.delete(accountDeletion).where(eq(accountDeletion.id, id));
    return "done";
  } catch (error) {
    const outOfTime = error instanceof OutOfTime;
    const attempts = outOfTime ? job.attempts : job.attempts + 1;
    const wait = outOfTime ? 0 : Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60_000;
    const message = outOfTime ? null : (error instanceof Error ? error.message : String(error)).slice(0, 500);
    if (!outOfTime) console.error("Account deletion failed; it will be retried", id, message);
    await d
      .update(accountDeletion)
      .set({
        attempts,
        lastError: message ?? job.lastError,
        nextRunAt: new Date(Date.now() + wait),
        lockedUntil: null,
      })
      .where(eq(accountDeletion.id, id));
    return outOfTime ? "continues" : "failed";
  }
};

/** The cron's share: every deletion that is due, one after another, within the budget. */
export const sweepDeletions = async (env: Env, budgetMs = BUDGET_MS) => {
  const started = Date.now();
  const due = await databaseFor(env)
    .select({ id: accountDeletion.id })
    .from(accountDeletion)
    .where(lte(accountDeletion.nextRunAt, new Date()))
    .orderBy(asc(accountDeletion.createdAt))
    .limit(20);
  const outcomes: Array<RunOutcome> = [];
  for (const job of due) {
    const left = budgetMs - (Date.now() - started);
    if (left <= 0) break;
    outcomes.push(await runDeletion(env, job.id, left));
  }
  return outcomes;
};

/** Deletions started in the background after a request; tests await them. */
const running = new Set<Promise<unknown>>();

export const flushDeletions = async () => {
  while (running.size > 0) await Promise.all([...running]);
};

/** Starts a deletion right after the request that asked for it, in its own database scope. */
export const kickDeletion = (env: Env, id: string) => {
  const run = withDatabaseScope(env, () => runDeletion(env, id)).catch((error) =>
    console.error("Account deletion run failed", error),
  );
  running.add(run);
  void run.finally(() => running.delete(run));
  waitUntil(run);
};
