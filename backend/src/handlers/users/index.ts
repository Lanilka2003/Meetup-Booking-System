/**
 * `users` Lambda – team accounts in Amazon Cognito (API Gateway HTTP API).
 *
 *  GET    /users                       Owner, Manager   everyone + sign-ups waiting for approval
 *  POST   /users/{username}/approve    Owner            { role: Manager | Coordinator }
 *  DELETE /users/{username}            Owner            reject a sign-up that is still waiting
 *  PUT    /users/{username}            Owner            { role: Manager | Coordinator }
 *  POST   /users/{username}/disable    Owner, Manager   (Manager: coordinators only)
 *  POST   /users/{username}/enable     Owner, Manager   (Manager: coordinators only)
 *
 * The caller's role comes from the `cognito:groups` claim checked by the JWT
 * authorizer. Errors: { "error": { "code": "...", "message": "..." } }
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import {
  AdminAddUserToGroupCommand,
  AdminDeleteUserCommand,
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  AdminRemoveUserFromGroupCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
  ListUsersInGroupCommand,
  type AttributeType,
} from '@aws-sdk/client-cognito-identity-provider';
import { REQUESTED_ROLE_ATTR, ROLES, isRole, topRole, type Role } from '../../lib/roles';

const cognito = new CognitoIdentityProviderClient({});
const USER_POOL_ID = process.env.USER_POOL_ID!;

/** What the app receives (matches AppUser in mobile/src/shared/data.ts) */
interface AppUser {
  username: string;
  email: string;
  name: string;
  role: Role;
  enabled: boolean;
  approved: boolean;
  createdAt: string;
}

class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
const forbidden = (msg = 'You do not have permission to do this.') => new HttpError(403, 'FORBIDDEN', msg);

const json = (status: number, body?: unknown): APIGatewayProxyResultV2 => ({
  statusCode: status,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? '' : JSON.stringify(body),
});

/* ---------------------------------------------------------------- helpers */

/** HTTP API passes array claims as "[Owner Manager]" strings */
function claimGroups(claim: unknown): string[] {
  if (Array.isArray(claim)) return claim.map(String);
  if (typeof claim !== 'string') return [];
  return claim.replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean);
}

const attr = (attrs: AttributeType[] | undefined, name: string) => attrs?.find((a) => a.Name === name)?.Value;

/** Role shown for a pending sign-up = the role they asked for (never Owner) */
const requestedRole = (attrs: AttributeType[] | undefined): Exclude<Role, 'Owner'> => {
  const r = attr(attrs, REQUESTED_ROLE_ATTR);
  return r === 'Manager' ? 'Manager' : 'Coordinator';
};

function toAppUser(u: { Username?: string; Attributes?: AttributeType[]; UserAttributes?: AttributeType[]; Enabled?: boolean; UserCreateDate?: Date }, role: Role | undefined): AppUser {
  const attrs = u.Attributes ?? u.UserAttributes;
  const email = attr(attrs, 'email') ?? '';
  return {
    username: u.Username!,
    email,
    name: attr(attrs, 'name') ?? email,
    role: role ?? requestedRole(attrs),
    enabled: u.Enabled ?? true,
    approved: !!role,
    createdAt: u.UserCreateDate?.toISOString() ?? '',
  };
}

async function getUser(username: string): Promise<AppUser & { status?: string }> {
  try {
    const [u, g] = await Promise.all([
      cognito.send(new AdminGetUserCommand({ UserPoolId: USER_POOL_ID, Username: username })),
      cognito.send(new AdminListGroupsForUserCommand({ UserPoolId: USER_POOL_ID, Username: username })),
    ]);
    return { ...toAppUser(u, topRole((g.Groups ?? []).map((x) => x.GroupName ?? ''))), status: u.UserStatus };
  } catch (e) {
    if ((e as Error).name === 'UserNotFoundException') throw new HttpError(404, 'NOT_FOUND', 'User not found.');
    throw e;
  }
}

async function listAll(): Promise<AppUser[]> {
  // role of every grouped user
  const roleOf = new Map<string, Role>();
  for (const role of [...ROLES].reverse()) {
    // reverse so the highest role wins if someone is in two groups
    let NextToken: string | undefined;
    do {
      const r = await cognito.send(new ListUsersInGroupCommand({ UserPoolId: USER_POOL_ID, GroupName: role, NextToken }));
      r.Users?.forEach((u) => roleOf.set(u.Username!, role));
      NextToken = r.NextToken;
    } while (NextToken);
  }
  // every user (skip sign-ups that never verified their email)
  const users: AppUser[] = [];
  let PaginationToken: string | undefined;
  do {
    const r = await cognito.send(new ListUsersCommand({ UserPoolId: USER_POOL_ID, PaginationToken }));
    r.Users?.filter((u) => u.UserStatus !== 'UNCONFIRMED').forEach((u) => users.push(toAppUser(u, roleOf.get(u.Username!))));
    PaginationToken = r.PaginationToken;
  } while (PaginationToken);
  return users;
}

function bodyRole(event: APIGatewayProxyEventV2WithJWTAuthorizer): Exclude<Role, 'Owner'> {
  let role: unknown;
  try {
    role = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : event.body ?? '{}').role;
  } catch {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid JSON body.');
  }
  if (role === 'Owner') throw forbidden('The owner role cannot be given to someone else.');
  if (!isRole(role)) throw new HttpError(400, 'VALIDATION_ERROR', 'Role must be Manager or Coordinator.');
  return role as Exclude<Role, 'Owner'>;
}

const signOutEverywhere = (username: string) =>
  cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: USER_POOL_ID, Username: username }));

/* ---------------------------------------------------------------- handler */

export const handler = async (event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyResultV2> => {
  try {
    const claims = event.requestContext.authorizer.jwt.claims;
    const callerRole = topRole(claimGroups(claims['cognito:groups']));
    const callerUsername = String(claims['cognito:username'] ?? claims.username ?? '');
    if (!callerRole) throw forbidden();
    const isOwner = callerRole === 'Owner';
    const username = event.pathParameters?.username ? decodeURIComponent(event.pathParameters.username) : '';

    switch (event.routeKey) {
      /* ---- list ---- */
      case 'GET /users': {
        if (callerRole === 'Coordinator') throw forbidden();
        return json(200, { users: await listAll() });
      }

      /* ---- approve a sign-up ---- */
      case 'POST /users/{username}/approve': {
        if (!isOwner) throw forbidden('Only the owner can approve new accounts.');
        const role = bodyRole(event);
        const target = await getUser(username);
        if (target.approved) throw new HttpError(409, 'CONFLICT', 'This account is already approved.');
        if (target.status === 'UNCONFIRMED') throw new HttpError(409, 'CONFLICT', 'This person has not verified their email yet.');
        await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: USER_POOL_ID, Username: username, GroupName: role }));
        console.log(JSON.stringify({ msg: 'user approved', username, role, by: callerUsername }));
        return json(200, { ...target, role, approved: true, status: undefined });
      }

      /* ---- reject a sign-up ---- */
      case 'DELETE /users/{username}': {
        if (!isOwner) throw forbidden('Only the owner can reject new accounts.');
        const target = await getUser(username);
        if (target.approved) throw new HttpError(409, 'CONFLICT', 'Approved accounts cannot be deleted – disable them instead.');
        await cognito.send(new AdminDeleteUserCommand({ UserPoolId: USER_POOL_ID, Username: username }));
        console.log(JSON.stringify({ msg: 'sign-up rejected', username, by: callerUsername }));
        return json(204);
      }

      /* ---- change role ---- */
      case 'PUT /users/{username}': {
        if (!isOwner) throw forbidden('Only the owner can change roles.');
        const role = bodyRole(event);
        if (username === callerUsername) throw forbidden('You cannot change your own role.');
        const target = await getUser(username);
        if (!target.approved) throw new HttpError(409, 'CONFLICT', 'Approve this account first.');
        if (target.role === 'Owner') throw forbidden('The owner role cannot be changed here.');
        if (target.role !== role) {
          await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: USER_POOL_ID, Username: username, GroupName: role }));
          await cognito.send(new AdminRemoveUserFromGroupCommand({ UserPoolId: USER_POOL_ID, Username: username, GroupName: target.role }));
          await signOutEverywhere(username); // new role applies at their next sign-in
        }
        return json(200, { ...target, role, status: undefined });
      }

      /* ---- disable / enable ---- */
      case 'POST /users/{username}/disable':
      case 'POST /users/{username}/enable': {
        if (callerRole === 'Coordinator') throw forbidden();
        const enable = event.routeKey.endsWith('/enable');
        if (username === callerUsername) throw forbidden('You cannot disable your own account.');
        const target = await getUser(username);
        if (target.role === 'Owner') throw forbidden('The owner account cannot be disabled.');
        if (!isOwner && target.role !== 'Coordinator') throw forbidden('Only the owner can disable or enable managers.');
        if (enable) {
          await cognito.send(new AdminEnableUserCommand({ UserPoolId: USER_POOL_ID, Username: username }));
        } else {
          await cognito.send(new AdminDisableUserCommand({ UserPoolId: USER_POOL_ID, Username: username }));
          await signOutEverywhere(username);
        }
        return json(200, { ...target, enabled: enable, status: undefined });
      }

      default:
        throw new HttpError(404, 'NOT_FOUND', 'Route not found.');
    }
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: { code: e.code, message: e.message } });
    console.error(JSON.stringify({ msg: 'users handler failed', error: (e as Error).name, detail: (e as Error).message }));
    return json(500, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' } });
  }
};
