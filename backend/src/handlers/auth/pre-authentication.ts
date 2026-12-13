/**
 * Cognito PRE AUTHENTICATION trigger – runs on every sign-in, after the
 * password is checked and before tokens are issued.
 *
 * Blocks accounts that are not in a role group yet (sign-ups the owner has
 * not approved). The app shows: "Your account is waiting for the owner's approval."
 */
import type { PreAuthenticationTriggerHandler } from 'aws-lambda';
import { AdminListGroupsForUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { PENDING_MESSAGE, topRole } from '../../lib/roles';

const cognito = new CognitoIdentityProviderClient({});

export const handler: PreAuthenticationTriggerHandler = async (event) => {
  const { Groups = [] } = await cognito.send(
    new AdminListGroupsForUserCommand({ UserPoolId: event.userPoolId, Username: event.userName }),
  );
  if (!topRole(Groups.map((g) => g.GroupName ?? ''))) throw new Error(PENDING_MESSAGE);
  return event;
};
