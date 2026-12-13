# 1. System Architecture

## 1.1 Overview diagram

```mermaid
flowchart TD
    subgraph Client["Company devices"]
        APP["React Native app (Expo)<br/>Owner / Manager / Coordinator"]
    end

    subgraph AWS["AWS ap-southeast-1"]
        COG["Amazon Cognito<br/>User pool MeetupBookingUsers<br/>Groups: Owner, Manager, Coordinator"]
        APIGW["API Gateway HTTP API<br/>JWT authorizer + throttling"]
        subgraph L["Lambda – API handlers"]
            FC[customers]
            FB[bookings]
            FM[messages]
            FT[templates]
            FD[dashboard]
            FU[users]
        end
        DDB[("DynamoDB<br/>MeetupBooking<br/>PITR enabled")]
        SQS["SQS MeetupBookingMessageQueue"]
        DLQ["SQS MeetupBookingMessageDLQ"]
        FS["Lambda whatsapp-sender"]
        FW["Lambda whatsapp-webhook"]
        SM["Secrets Manager<br/>meetup-booking/&lt;stage&gt;/whatsapp"]
        CW["CloudWatch Logs + Alarms → SNS email"]
    end

    META["Meta WhatsApp Cloud API<br/>(official company number)"]
    CUST(("Customer's WhatsApp"))

    APP -- "1. sign-up / login (email+password)" --> COG
    COG -- "2. access / id / refresh tokens" --> APP
    APP -- "3. HTTPS + Bearer access token" --> APIGW
    APIGW -- "4. validates JWT (issuer, client_id)" --> COG
    APIGW --> L
    FU -- "Admin* APIs" --> COG
    L -- "read / write" --> DDB
    FB -- "enqueue send job" --> SQS
    FM -- "enqueue resend job" --> SQS
    SQS -- "event source mapping<br/>batch 5, partial failures" --> FS
    SQS -- "after 5 failed receives" --> DLQ
    FS -- "GetSecretValue" --> SM
    FS -- "POST /messages (template)" --> META
    FS -- "status SENT / FAILED + wamid" --> DDB
    META --> CUST
    META -- "status webhooks (signed)" --> APIGW
    APIGW -- "public route, no JWT" --> FW
    FW -- "GetSecretValue (app secret)" --> SM
    FW -- "DELIVERED / READ / FAILED" --> DDB
    L -.-> CW
    FS -.-> CW
    FW -.-> CW
    DLQ -.-> CW
```

Plain-text version:

```
 React Native app (owner/staff)
        │  1. login (SRP)                       ┌──────────────────────────┐
        ├──────────────────────────────────────▶│ Amazon Cognito           │
        │  2. JWT tokens                        │ MeetupBookingUsers       │
        │◀──────────────────────────────────────┤ Owner/Manager/Coordinat. │
        │  3. HTTPS + Bearer token              └────────────▲─────────────┘
        ▼                                                    │ 4. JWT check
 API Gateway HTTP API ───────────────────────────────────────┘
        │ (throttled, JWT authorizer)
        ▼
 Lambda API handlers ───────────▶ DynamoDB  MeetupBooking  ◀──────────────┐
 customers/bookings/messages/           ▲                                  │
 templates/dashboard/users              │ 7. status SENT/FAILED            │ 10. DELIVERED/READ/FAILED
        │ 5. enqueue job                │                                  │
        ▼                               │                                  │
 SQS MeetupBookingMessageQueue ──▶ whatsapp-sender Lambda          whatsapp-webhook Lambda
        │ (5 failures)                  │ 6a. GetSecretValue               ▲ 9. signed POST
        ▼                               ▼                                  │
 SQS MeetupBookingMessageDLQ     Secrets Manager                   API Gateway (public route)
        │                               │ 6b. send template               ▲
        ▼                               ▼                                  │
 CloudWatch alarm → email        Meta WhatsApp Cloud API ──────────────────┘
                                        │ 8. delivers
                                        ▼
                                  Customer's WhatsApp
```

## 1.2 How each service communicates

| From → To | Mechanism | Security |
|---|---|---|
| App → Cognito | Direct Cognito API calls (`mobile/src/shared/cognito.ts`): `SignUp`, `ConfirmSignUp`, `InitiateAuth` (`USER_PASSWORD_AUTH`), `ChangePassword` | HTTPS only, public app client, no secret; tokens in SecureStore; self-sign-up gated by Lambda triggers (see 1.4) |
| App → API Gateway | HTTPS, `Authorization: Bearer <access token>` | TLS 1.2+, JWT authorizer validates signature, `iss`, `client_id`, expiry |
| API Gateway → Lambda | AWS_PROXY integration (payload v2.0) | Lambda resource policy allows only this API |
| Lambda → Cognito (users fn) | `AdminAddUserToGroup` (approve), `AdminDeleteUser` (reject), `AdminDisableUser`… | IAM role scoped to the one user pool |
| Lambda → DynamoDB | AWS SDK v3 `DynamoDBDocumentClient` over HTTPS | IAM role scoped to the table + its indexes, only the actions each function needs |
| Lambda → SQS | `SendMessage` | Only bookings & messages functions may send; queue policy denies non-TLS |
| SQS → sender Lambda | Lambda event source mapping (poller managed by AWS) | `ReportBatchItemFailures`, max concurrency 5 |
| sender Lambda → Secrets Manager | `GetSecretValue`, cached in memory for 5 min | IAM limited to one secret ARN |
| sender Lambda → Meta | HTTPS `POST graph.facebook.com/<ver>/<phoneNumberId>/messages` | Permanent System User token from secret |
| Meta → webhook Lambda | HTTPS via API Gateway public routes `GET/POST /webhooks/whatsapp` | GET: `hub.verify_token` check; POST: `X-Hub-Signature-256` HMAC-SHA256 with app secret, constant-time compare |
| App → dashboard data | `GET /dashboard`, `GET /messages` (polling / pull-to-refresh) | Same JWT protection |
| All Lambdas → CloudWatch | Structured JSON logs; alarms → SNS email | No PII beyond masked phone in logs |

**Key rule:** the mobile app talks only to Cognito and API Gateway. It never holds AWS credentials,
never touches DynamoDB directly and never sees WhatsApp tokens.

## 1.3 AWS resources

All resources are defined in [infrastructure/template.yaml](../infrastructure/template.yaml). Names below are for `Stage=prod`;
other stages get a `-<stage>` suffix.

| Resource | Name / value | Key settings |
|---|---|---|
| Cognito user pool | `MeetupBookingUsers` | Email sign-in, self sign-up with email code + owner approval, password ≥ 10 chars mixed, optional TOTP MFA, deletion protection; triggers PreSignUp / PostConfirmation / PreAuthentication |
| Cognito app client | `MeetupBookingMobile` | No secret, `ALLOW_USER_PASSWORD_AUTH` + `ALLOW_USER_SRP_AUTH` + `ALLOW_REFRESH_TOKEN_AUTH`, access token 60 min, refresh 30 days, user-existence errors hidden |
| Cognito groups | `Owner` (1), `Manager` (2), `Coordinator` (3) | Precedence in brackets; a user in no group is waiting for approval |
| DynamoDB table | `MeetupBooking` | PK/SK + GSI1–GSI4, on-demand, PITR, SSE, TTL attr `ttl`, deletion protection, `Retain` policy |
| SQS queue | `MeetupBookingMessageQueue` | Visibility 180 s, retention 4 days, long polling 20 s, SSE, redrive → DLQ after 5 receives |
| SQS DLQ | `MeetupBookingMessageDLQ` | Retention 14 days, SSE |
| Secret | `meetup-booking/prod/whatsapp` | JSON: accessToken, phoneNumberId, businessAccountId, appSecret, webhookVerifyToken, graphApiVersion |
| HTTP API | `MeetupBookingApi` | JWT authorizer `CognitoJwt` default on all routes; webhook routes public; throttle 20 rps / burst 50; JSON access logs |
| Lambda functions | `meetup-customers`, `-bookings`, `-messages`, `-templates`, `-dashboard`, `-users`, `-message-sender`, `-message-events`, `-whatsapp-webhook` | Node.js 22, arm64, 256 MB, X-Ray tracing, JSON logs, 30-day log retention, one IAM role each |
| SNS topic | `meetup-booking-alarms-prod` | Email subscription to alarm address |
| CloudWatch alarms | DLQ not empty, sender errors, webhook errors, API 5xx | → SNS |

### Why one Lambda per domain (not one per endpoint, not one monolith)

- Each function gets **its own least-privilege IAM role** (e.g. only `users` can call Cognito Admin APIs,
  only `whatsapp-sender` can read the WhatsApp secret for sending).
- 8 functions are easy to manage; a small router inside each function handles its routes.

## 1.4 Roles and permissions

Roles come from the `cognito:groups` claim in the access token, which the JWT authorizer passes to
Lambda. The backend re-checks the role on every request (the app hides buttons too, but the server is
the authority).

**Creating accounts (self sign-up with approval):**

1. In the app, *Create an account*: name, email, role (Owner / Manager / Coordinator), password.
2. **PreSignUp** trigger: only `OwnerEmail` may ask for Owner (and that email must ask for Owner).
3. Cognito emails a 6-digit code; the person enters it (*ConfirmSignUp*).
4. **PostConfirmation** trigger: `OwnerEmail` → `Owner` group straight away. Anyone else → no group.
5. **PreAuthentication** trigger blocks sign-in for users in no group ("waiting for the owner's approval").
6. The Owner opens *Team & accounts* → **Approve** (as Manager or Coordinator) or **Reject** (deletes the sign-up).
7. Any signed-in user can **change their password** (More → Change password, Cognito `ChangePassword`).

| Capability | Owner | Manager | Coordinator |
|---|:-:|:-:|:-:|
| Customers: create / view / search / edit | ✅ | ✅ | ✅ |
| Bookings: create / view / edit / cancel | ✅ | ✅ | ✅ |
| Messages: view / preview / resend failed | ✅ | ✅ | ✅ |
| Templates: view | ✅ | ✅ | ✅ |
| Templates: create / edit / activate / delete | ✅ | ✅ | ❌ |
| Dashboard | ✅ | ✅ | ✅ |
| Users: view team and pending sign-ups | ✅ | ✅ | ❌ |
| Users: approve / reject sign-ups, change roles | ✅ | ❌ | ❌ |
| Users: disable / enable | ✅ | ✅ (Coordinators only) | ❌ |
| Change own password | ✅ | ✅ | ✅ |

## 1.5 API endpoints

Base URL: `https://<api-id>.execute-api.ap-southeast-1.amazonaws.com`. All routes require the Cognito
JWT except the two webhook routes.

| Method | Path | Function | Min role | Purpose |
|---|---|---|---|---|
| POST | `/customers` | customers | Coordinator | Create customer (409 if phone exists) |
| GET | `/customers?q=&cursor=` | customers | Coordinator | Search by name prefix or phone prefix |
| GET | `/customers/{phone}` | customers | Coordinator | Profile (phone URL-encoded, e.g. `%2B94771234567`) |
| PUT | `/customers/{phone}` | customers | Coordinator | Update name / notes |
| GET | `/customers/{phone}/bookings` | customers | Coordinator | Booking history |
| POST | `/customers/lookup` | customers | Coordinator | Normalize phone and return existing customer or `null` (step 3 of workflow) |
| POST | `/bookings` | bookings | Coordinator | Create booking (+ customer if new) + queue WhatsApp |
| GET | `/bookings?from=&to=&status=&q=&cursor=` | bookings | Coordinator | List / filter |
| GET | `/bookings/{id}` | bookings | Coordinator | Details incl. message status |
| PUT | `/bookings/{id}` | bookings | Coordinator | Edit (optionally send update message) |
| DELETE | `/bookings/{id}` | bookings | Coordinator | Cancel (soft delete, optional cancellation message) |
| GET | `/messages?status=&cursor=` | messages | Coordinator | Recent messages / by status |
| GET | `/messages/{id}` | messages | Coordinator | Message detail with error info |
| POST | `/messages/{id}/resend` | messages | Coordinator | Re-queue a FAILED message |
| POST | `/messages/preview` | messages | Coordinator | Render template with booking data, no send |
| GET | `/templates` | templates | Coordinator | List |
| POST | `/templates` | templates | Manager | Create |
| PUT | `/templates/{id}` | templates | Manager | Edit / activate / deactivate |
| DELETE | `/templates/{id}` | templates | Manager | Delete (blocked if it's the active default) |
| GET | `/dashboard` | dashboard | Coordinator | Stats |
| GET | `/users` | users | Manager | List team + sign-ups waiting for approval |
| POST | `/users/{username}/approve` | users | Owner | Approve a sign-up as `Manager` / `Coordinator` (adds to group) |
| DELETE | `/users/{username}` | users | Owner | Reject a sign-up still waiting (deletes it) |
| PUT | `/users/{username}` | users | Owner | Change role (Manager ↔ Coordinator) |
| POST | `/users/{username}/disable` · `/enable` | users | Manager | Disable / re-enable (Manager: coordinators only) |
| GET | `/webhooks/whatsapp` | whatsapp-webhook | public | Meta verification handshake |
| POST | `/webhooks/whatsapp` | whatsapp-webhook | public (signed) | Status + inbound events |

Error format (all endpoints): `{ "error": { "code": "VALIDATION_ERROR", "message": "...", "details": [...] } }`.

## 1.6 Booking → WhatsApp workflow

```mermaid
sequenceDiagram
    autonumber
    participant S as Staff (app)
    participant A as API GW + bookings λ
    participant D as DynamoDB
    participant Q as SQS
    participant W as sender λ
    participant M as Meta Cloud API
    participant H as webhook λ

    S->>A: POST /customers/lookup {phone}
    A->>D: GetItem CUSTOMER#+9477…/PROFILE
    A-->>S: existing customer or null
    S->>A: POST /bookings {phone, name, date, time, type, templateId}
    A->>A: validate, normalize phone, generate BK id
    A->>D: TransactWrite: customer (if new) + booking + message(QUEUED) + stats counters
    A->>Q: SendMessage {messageId}
    A-->>S: 201 booking + message status QUEUED (no waiting for WhatsApp)
    Q->>W: batch of jobs
    W->>D: conditional update QUEUED→SENDING (idempotency lock)
    W->>M: POST template message
    M-->>W: wamid
    W->>D: SENDING→SENT, store wamid + WAMID pointer
    M->>H: webhook statuses delivered / read / failed
    H->>D: advance status (never backwards)
    S->>A: GET /bookings/{id} or /dashboard → sees latest status
```

### Retries and duplicate protection

1. **API side** – booking, message record and stats are written in **one DynamoDB transaction**; the SQS
   send happens after. If SQS send fails, the message stays `QUEUED` and the API returns `201` with
   `messageStatus: "QUEUED_PENDING"`; staff can press *Resend* (and a scheduled sweeper in Phase 10
   re-queues stale `QUEUED` records).
2. **Sender idempotency** – SQS is at-least-once. Before calling Meta, the sender does a conditional
   update `status IN (QUEUED) OR (status = SENDING AND lockExpiresAt < now)` → `SENDING`. A second copy of
   the same job fails the condition and is dropped. If the record is already `SENT/DELIVERED/READ`, the job
   is acknowledged and skipped.
3. **Error classification**
   - *Retryable* (HTTP 429, 5xx, network timeout, Meta codes 130429/131000/131016/131048): mark back to
     `QUEUED`, report the item as a batch failure → SQS redelivers after the 180 s visibility timeout.
   - *Permanent* (invalid number 131026, template param mismatch 132000, template not approved 132001,
     auth error 190…): mark `FAILED` with `errorCode`, `errorMessage`; acknowledge (no retry).
4. After **5 receives** a job goes to the **DLQ**; a CloudWatch alarm emails the owner. The message
   record is marked `FAILED` by the sender on the 5th attempt (`ApproximateReceiveCount`), so the app
   always shows it and staff can resend.
5. **Webhook ordering** – statuses have ranks `QUEUED 0 < SENDING 1 < SENT 2 < DELIVERED 3 < READ 4`;
   webhooks only move forward (conditional update on rank). `FAILED` from Meta overrides `SENT/DELIVERED`.

## 1.7 Message templates (two layers)

WhatsApp only allows **business-initiated messages** with a **Meta-approved template** (outside the
24-hour customer-service window). So each app template has:

| Field | Example | Purpose |
|---|---|---|
| `name` | Booking confirmation | Shown in app |
| `body` | `Hello {{customer_name}}, your meetup booking is confirmed. Date: {{booking_date}} Time: {{booking_time}} …` | Preview text in app (and free-text body when inside 24 h window) |
| `metaTemplateName` | `booking_confirmation` | Approved template name in WhatsApp Manager |
| `metaLanguage` | `en` | Template language code |
| `parameters` | `["customer_name","booking_date","booking_time"]` | Maps Meta's `{{1}} {{2}} {{3}}` to our placeholders, in order |
| `purpose` | `BOOKING_CONFIRMATION` / `BOOKING_UPDATE` / `BOOKING_CANCELLATION` / `CUSTOM` | Which event uses it by default |
| `active` | `true` | Only active templates can be chosen |

Supported placeholders: `{{customer_name}}`, `{{booking_date}}`, `{{booking_time}}`, `{{booking_type}}`,
`{{participants}}`, `{{booking_id}}`, `{{notes}}`, `{{company_name}}`. Unknown placeholders are rejected at
template save time. The **backend** replaces placeholders; the app only shows the result from
`/messages/preview`.

Send mode: the sender always uses the approved Meta template unless the customer messaged the company
within the last 24 h (`lastInboundAt` captured by the webhook) **and** the template has no Meta name,
in which case it sends the rendered body as a text message.

## 1.8 Security summary

| Requirement | Implementation |
|---|---|
| Authentication | Cognito (email + password over TLS), self sign-up with verified email + owner approval, optional TOTP MFA |
| Authorization | API GW JWT authorizer + server-side group check per route |
| Least privilege | One IAM role per Lambda, scoped to table/indexes, queue, one secret, one user pool |
| Transport | HTTPS only; SQS policy denies `aws:SecureTransport=false` |
| Secrets | WhatsApp token/app secret only in Secrets Manager; nothing secret in the app bundle |
| Input validation | `zod` schemas on every body/query; E.164 phone validation with `libphonenumber-js` |
| Throttling | HTTP API default route 20 req/s, burst 50 |
| Webhook | Verify token on GET; HMAC-SHA256 signature check on raw body on POST |
| Data protection | DynamoDB encryption at rest, PITR (35 days), deletion protection, `Retain` policy |
| Reliability | SQS DLQ, partial batch failures, idempotent sender, alarms |
| Audit | Every create/update/cancel/resend/user change writes an `AUDIT#<date>` item (kept 1 year via TTL) |
| Monitoring | JSON logs (30-day retention), X-Ray, alarms on DLQ, Lambda errors, API 5xx |
| Phone privacy | Phone numbers masked in logs (`+9477****567`) |

## 1.9 Rough monthly cost (small company, a few hundred bookings/month)

| Service | Estimate |
|---|---|
| Cognito (≤ 10 staff) | Free tier |
| Lambda, API Gateway, SQS | Free tier / < $1 |
| DynamoDB on-demand + PITR | < $1 |
| Secrets Manager | $0.40 |
| CloudWatch logs/alarms | ~$1 |
| **AWS total** | **≈ $2–4 / month** |
| Meta WhatsApp | Charged per delivered template message by Meta, rate depends on country and category (utility) – check Meta's current pricing |

## 1.10 Email and SMS notifications (added)

Customers can be notified on **three channels**. Staff choose any combination per booking
(and per cancellation); each channel becomes its own message record with its own status.

| Channel | Sent through | From | Delivery status source | Statuses |
|---|---|---|---|---|
| WhatsApp | Meta WhatsApp Cloud API | Company WhatsApp number | Meta webhook → `whatsapp-webhook` λ | Queued → Sent → Delivered → Read / Failed |
| Email | **Gmail SMTP** (`smtp.gmail.com:465`, App Password from secret `meetup-booking/<stage>/email`) | Owner's Gmail `rathnaweeralanillka90@gmail.com` (`SenderEmail`) | Gmail's reply when sending (no later delivery events) | Queued → Sent / Failed |
| SMS | **AWS End User Messaging SMS** (`sms-voice:SendTextMessage`, configuration set `meetup-booking-sms-<stage>`) | Sender ID `SmsSenderId` (where the country allows) | SMS events → SNS `meetup-message-events-<stage>` → `message-events` λ | Queued → Sent → Delivered / Failed |

```
POST /bookings {channels: ["WHATSAPP","EMAIL","SMS"]}
   └─ bookings λ: 1 message record per channel (QUEUED) → 1 SQS job per message
        └─ message-sender λ  ── WHATSAPP → Meta Cloud API (token from Secrets Manager)
                             ── EMAIL    → Gmail SMTP with nodemailer (App Password from Secrets Manager)
                             ── SMS      → End User Messaging SendTextMessage
SMS delivery events   → SNS topic → message-events λ → DynamoDB status update
Meta delivery webhook → API Gateway → whatsapp-webhook λ → DynamoDB status update
```

**Why Gmail, not Amazon SES:** booking emails must come from the owner's Gmail address. Mail sent
*as* a `@gmail.com` address through Amazon SES fails Gmail's anti-spoofing checks (SPF/DKIM/DMARC)
and often lands in spam. Sending through Gmail's own server passes those checks, and every sent
email also appears in the Gmail **Sent** folder. Bounces arrive as normal emails in the Gmail inbox.

**Limits:** a personal Gmail account can send about **500 emails per day**. If the business
outgrows that, switch to a company domain (e.g. `bookings@yourcompany.lk`) on Google Workspace or
Amazon SES. Only the email part of the sender function changes.

Data model changes: customers get an optional `email`; message items get `channel`, `recipient`,
`subject` (email) and `providerMessageId` (Meta `wamid`, Gmail `Message-ID` or SMS `MessageId`).
Templates get `emailSubject` and an optional short `smsBody` (the app shows the character count and
the number of SMS parts).

### Go-live requirements (one-time)

**Gmail App Password** (lets the backend send from your Gmail, without your real password):
1. Sign in to the Gmail account → **Google Account → Security**.
2. Turn on **2-Step Verification**. App Passwords only appear once it's on.
3. **Security → App passwords** (or search "App passwords") → name it `Meetup Booking` → **Create**.
4. Copy the 16-letter password shown. You only see it once.
5. After the first deploy: AWS Console → **Secrets Manager** → `meetup-booking/prod/email` →
   **Retrieve secret value → Edit** → set `appPassword` to the 16 letters (no spaces) → **Save**.
6. Never put this password in the app or in git. Revoke it in Google Account → App passwords if it
   ever leaks.

**SMS:**
| What to do | Why |
|---|---|
| **Request production access** for End User Messaging SMS and raise the monthly spend limit | New accounts are in the SMS sandbox (verified destination numbers only, $1 spend limit) |
| Check the Sri Lanka (LK) entry in AWS's *supported countries* list: sender ID support and registration rules | Rules differ per country |

### Cost (approximate, check current pricing)
- **Email (Gmail):** free.
- **SMS:** charged per message part, and the price depends on the destination country. SMS is the most
  expensive channel, so the app leaves it **off by default** and warns when a text needs more than 2 parts.
  A local Sri Lankan SMS gateway can be cheaper; the sender function keeps the SMS provider behind one
  function, so it can be swapped later.
