/**
 * Account roles = Cognito groups. Precedence: Owner (1) > Manager (2) > Coordinator (3).
 * A confirmed user in NO group is a sign-up waiting for the owner's approval.
 */
export const ROLES = ['Owner', 'Manager', 'Coordinator'] as const;
export type Role = (typeof ROLES)[number];

export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

/** Highest role in a list of group names (undefined = no role = pending) */
export const topRole = (groups: string[]): Role | undefined => ROLES.find((r) => groups.includes(r));

/** Custom attribute the app writes at sign-up with the role the person asked for */
export const REQUESTED_ROLE_ATTR = 'custom:requested_role';

/** Same message the app recognises (it looks for "approval") */
export const PENDING_MESSAGE = 'Your account is waiting for the owner’s approval';

export const sameEmail = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
