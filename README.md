# Meetup Booking Management System

Internal booking tool for the company owner and staff. Staff register customers and meetup
bookings from a React Native (Expo) app; the AWS backend stores everything in DynamoDB and sends
booking confirmations from the company's official WhatsApp Business number via the Meta
WhatsApp Cloud API. Customers never use the app.

| Layer | Technology |
|---|---|
| Mobile app | React Native, Expo, TypeScript, Expo Router, React Native Paper, Cognito API client + SecureStore |
| Auth | Amazon Cognito (`MeetupBookingUsers` / `MeetupBookingMobile`), groups `Owner` / `Manager` / `Coordinator`; self sign-up with email code + owner approval |
| API | Amazon API Gateway HTTP API + Cognito JWT authorizer |
| Compute | AWS Lambda (Node.js 22, TypeScript, AWS SDK v3, bundled with esbuild) |
| Data | Amazon DynamoDB single table `MeetupBooking` (on-demand, PITR on) |
| Messaging | Amazon SQS `MeetupBookingMessageQueue` + `MeetupBookingMessageDLQ` |
| Email | Gmail SMTP from the owner's Gmail (App Password in Secrets Manager) |
| SMS | AWS End User Messaging SMS (delivery events) |
| Secrets | AWS Secrets Manager `meetup-booking/<stage>/whatsapp` |
| Ops | CloudWatch Logs, alarms → SNS email |
| WhatsApp | Meta WhatsApp Business Platform, Cloud API, webhooks, approved templates |

Region: **ap-southeast-1 (Singapore)**.

## Repository layout

```
meetup-booking/
├── docs/
│   ├── 01-architecture.md      ← system architecture, service communication, API, security
│   ├── 02-data-model.md        ← DynamoDB keys, indexes, access patterns
│   └── 03-phase1-setup.md      ← AWS account, budget, CLI/SAM, Meta prerequisites
├── infrastructure/
│   ├── template.yaml           ← AWS SAM template (all AWS resources)
│   ├── samconfig.toml          ← deploy settings
│   └── README.md
├── backend/                    ← Lambda TypeScript code (auth triggers + users API done; rest Phase 3+)
└── mobile/                     ← Phase 5+ (Expo app)
```

## Build phases

| Phase | Scope | Status |
|---|---|---|
| 1 | Architecture and AWS resource design | **Done – awaiting your confirmation** |
| 2 | AWS account, Cognito, authentication | – |
| 3 | DynamoDB and backend setup | – |
| 4 | API Gateway and Lambda integration | – |
| 5 | React Native app and Cognito login | – |
| 6 | Customer management | – |
| 7 | Booking management | – |
| 8 | WhatsApp templates and SQS integration | – |
| 9 | WhatsApp Cloud API and webhooks | – |
| 10 | Dashboard, testing, security hardening, deployment | – |

Start with [docs/01-architecture.md](docs/01-architecture.md), then follow
[docs/03-phase1-setup.md](docs/03-phase1-setup.md).
