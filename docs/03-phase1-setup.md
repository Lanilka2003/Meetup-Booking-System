# 3. Phase 1 Setup – AWS account, tools and Meta prerequisites

Phase 1 does not create any billable application resources yet. You prepare the account, the
budget, the tools, and start the Meta approvals (they can take several days, so start them now).

---

## Step 1 – AWS account and root user

1. Go to <https://aws.amazon.com> → **Create an AWS account**. Use a company email (e.g.
   `aws@yourcompany.lk`), not a personal one.
2. Choose the **Business** account type and complete payment and phone verification.
3. Sign in as root → top-right account menu → **Security credentials** →
   **Multi-factor authentication (MFA)** → **Assign MFA device** → *Authenticator app*. Scan with
   Google Authenticator / Microsoft Authenticator.
4. On the same page, make sure there are **no root access keys**. The root user is only for billing
   and emergencies from now on.

## Step 2 – Billing budget and alerts

1. Console search bar → **Billing and Cost Management** → **Budgets** → **Create budget**.
2. **Use a template** → **Monthly cost budget**.

   | Field | Value |
   |---|---|
   | Budget name | `MeetupBooking-Monthly` |
   | Budgeted amount | `20.00` USD |
   | Email recipients | the owner's email |

3. **Create budget**. The template creates alerts at 85% actual and 100% forecasted spend.
4. **Billing preferences** → enable **Receive Free Tier alerts** and **Receive CloudWatch billing alerts** →
   enter the same email → **Update**.

## Step 3 – Region

In the console top bar, choose **Asia Pacific (Singapore) ap-southeast-1**. Every resource in this
project lives in this region. Check the region selector whenever you open a service page.

## Step 4 – Admin user for daily work and deployments (IAM Identity Center)

1. Console → **IAM Identity Center** → **Enable** (choose *Enable with AWS Organizations* if asked).
   The Identity Center home region must be **ap-southeast-1**.
2. **Users** → **Add user**

   | Field | Value |
   |---|---|
   | Username | `meetup-admin` |
   | Email | owner or developer email |
   | First / last name | your name |

   → *Send an email to this user with password setup instructions* → **Next** → **Add user**.
3. **Permission sets** → **Create permission set** → *Predefined* → **AdministratorAccess** →
   Session duration `8 hours` → **Create**.
4. **AWS accounts** → tick your account → **Assign users or groups** → select `meetup-admin` →
   permission set `AdministratorAccess` → **Submit**.
5. Open the invitation email, set a password, and register MFA.
6. Copy the **AWS access portal URL** from the Identity Center **Dashboard** (looks like
   `https://d-xxxxxxxxxx.awsapps.com/start`).

> Admin rights are only for deploying. The Lambda functions themselves get least-privilege roles from
> the SAM template.

## Step 5 – Install tools on this Windows PC

Run these in PowerShell:

```powershell
winget install --id Amazon.AWSCLI -e
winget install --id Amazon.SAM-CLI -e
winget install --id Git.Git -e
```

Close and reopen VS Code so the new commands are on the PATH. Node.js is already installed (v24 locally
is fine; the Lambdas run on the AWS `nodejs22.x` runtime).

On your phone, install **Expo Go** (App Store or Google Play). You'll use it in Phase 5.

## Step 6 – Connect the CLI to your account

```powershell
aws configure sso
```

| Prompt | Answer |
|---|---|
| SSO session name | `meetup` |
| SSO start URL | the access portal URL from Step 4.6 |
| SSO region | `ap-southeast-1` |
| SSO registration scopes | press Enter (default) |
| (browser opens → **Allow**) | |
| Account / role | your account / `AdministratorAccess` |
| Default client Region | `ap-southeast-1` |
| Default output format | `json` |
| Profile name | `meetup` |

When the session expires later, run `aws sso login --profile meetup`.

## Step 7 – Verify Phase 1

From the project folder:

```powershell
aws sts get-caller-identity --profile meetup
sam --version
cd infrastructure
sam validate --lint --profile meetup
```

Expected results:

| Check | Expected |
|---|---|
| `get-caller-identity` | JSON with your 12-digit `Account` and an `Arn` containing `AWSReservedSSO_AdministratorAccess` |
| `sam --version` | `SAM CLI, version 1.x` |
| `sam validate --lint` | `template.yaml is a valid SAM Template` |
| Billing → Budgets | `MeetupBooking-Monthly` listed |

## Step 8 – Start the Meta WhatsApp prerequisites now

These need Meta review, so begin in parallel. Phase 9 finishes the technical setup.

1. **Meta Business Portfolio** – <https://business.facebook.com> → create/choose the company's business
   portfolio → **Settings → Business info** → start **Business verification** (company registration
   documents, website, address). Verification raises messaging limits and allows a display name.
2. **Meta developer app** – <https://developers.facebook.com> → **My Apps → Create app** → use case
   **Connect with customers through WhatsApp** → link it to the business portfolio. Name: `Meetup Booking`.
3. **Phone number** – the official company number:
   - It must be able to receive an SMS or voice call for verification.
   - If it is currently used in the WhatsApp or WhatsApp Business **phone app**, either use Meta's
     coexistence onboarding (keeps the Business app) or delete that WhatsApp account first. Decide
     this before Phase 9.
4. **Message templates** – WhatsApp Manager → **Message templates** → **Create template**, category
   **Utility**, language **English**. Submit these three (Meta usually approves Utility templates
   within minutes to hours):

   **`booking_confirmation`**
   ```
   Hello {{1}},

   Your meetup booking is confirmed.

   Date: {{2}}
   Time: {{3}}

   Thank you for booking with us!
   ```
   Sample values: `Nimal`, `1 December 2026`, `6:00 PM`

   **`booking_update`**
   ```
   Hello {{1}}, your meetup booking has been updated.

   New date: {{2}}
   New time: {{3}}

   Reply to this message if you have any questions.
   ```

   **`booking_cancellation`**
   ```
   Hello {{1}}, your meetup booking on {{2}} at {{3}} has been cancelled.

   Please contact us if you would like to rebook.
   ```

Do not create any access tokens yet. In Phase 9 we create a **System User** permanent token and store
it directly in Secrets Manager.

---

## Phase 1 checklist

- [ ] Root MFA on, no root access keys
- [ ] `MeetupBooking-Monthly` budget created
- [ ] Region set to ap-southeast-1
- [ ] Identity Center user `meetup-admin` with MFA
- [ ] AWS CLI, SAM CLI and Git installed
- [ ] `aws sts get-caller-identity --profile meetup` works
- [ ] `sam validate --lint` passes
- [ ] Meta business verification started, developer app created, 3 templates submitted
- [ ] Architecture ([01](01-architecture.md)) and data model ([02](02-data-model.md)) reviewed and approved

When these are done, reply **"Phase 1 complete"** (plus any changes you want to the design) and we
continue with **Phase 2 – Cognito and authentication**.
