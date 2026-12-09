/**
 * Workspace roles, highest first:
 * - owner: billing, version control, deleting the workspace, every member (owners too), settings, content
 * - admin: members other than owners, settings (custom domain, preview tokens), schema, content
 * - member: content only (entries, media, branches, change requests without schema changes)
 */
export type Role = "owner" | "admin" | "member";

export const ROLES: ReadonlyArray<Role> = ["owner", "admin", "member"];

const rank: Record<Role, number> = { member: 1, admin: 2, owner: 3 };

export const isRole = (value: unknown): value is Role => ROLES.includes(value as Role);

/** Whether `role` grants at least what `min` does; unknown or missing roles grant nothing. */
export const atLeast = (role: unknown, min: Role) => isRole(role) && rank[role] >= rank[min];
