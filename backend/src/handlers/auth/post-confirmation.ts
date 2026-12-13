/**
 * Cognito POST CONFIRMATION trigger – runs after the email code is accepted.
 *
 *  - OWNER_EMAIL → added to the Owner group (can sign in straight away)
 *  - everyone else → stays in no group = waiting for the owner's approval
 *    (the owner approves them in the app: POST /users/{username}/approve)
 */
import type { PostConfirmationTriggerHandler } from 'aws-lambda';
import { AdminAddUserToGroupCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { sameEmail } from '../../lib/roles';

const cognito = new CognitoIdentityProviderClient({});
const OWNER_EMAIL = process.env.OWNER_EMAIL ?? '';

export const handler: PostConfirmationTriggerHandler = async (event) => {
  // also fires after "forgot password" – nothing to do then
  if (event.triggerSource !== 'PostConfirmation_ConfirmSignUp') return event;

  if (sameEmail(event.request.userAttributes.email, OWNER_EMAIL)) {
    await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: event.userPoolId, Username: event.userName, GroupName: 'Owner' }));
    console.log(JSON.stringify({ msg: 'owner account confirmed', username: event.userName }));
  } else {
    console.log(JSON.stringify({ msg: 'sign-up waiting for approval', username: event.userName }));
  }
  return event;
};
