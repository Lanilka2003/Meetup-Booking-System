/**
 * Cognito PRE SIGN-UP trigger – runs before a self sign-up is accepted.
 *
 *  - The role asked for (custom:requested_role) must be Owner, Manager or Coordinator
 *  - Only OWNER_EMAIL may sign up as Owner
 *  - OWNER_EMAIL always signs up as Owner (so the owner can't lock themselves out)
 *
 * Throwing an Error rejects the sign-up; Cognito shows the message to the app
 * as "PreSignUp failed with error <message>."
 */
import type { PreSignUpTriggerHandler } from 'aws-lambda';
import { isRole, REQUESTED_ROLE_ATTR, sameEmail } from '../../lib/roles';

const OWNER_EMAIL = process.env.OWNER_EMAIL ?? '';

export const handler: PreSignUpTriggerHandler = async (event) => {
  // Accounts made by an administrator in the AWS console are not checked here
  if (event.triggerSource !== 'PreSignUp_SignUp') return event;

  const email = event.request.userAttributes.email;
  const role = event.request.userAttributes[REQUESTED_ROLE_ATTR];
  const isOwnerEmail = sameEmail(email, OWNER_EMAIL);

  if (!isRole(role)) throw new Error('Choose a role: Owner, Manager or Coordinator');
  if (role === 'Owner' && !isOwnerEmail) throw new Error('Only the company owner’s email address can sign up as Owner');
  if (role !== 'Owner' && isOwnerEmail) throw new Error('This is the owner’s email address – choose the Owner role');

  // Never auto-confirm: everyone must prove the email with the code
  event.response.autoConfirmUser = false;
  event.response.autoVerifyEmail = false;
  return event;
};
