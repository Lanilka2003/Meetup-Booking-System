# Infrastructure (AWS SAM)

[template.yaml](template.yaml) defines every AWS resource for the system. One command deploys or
updates the whole stack, so the setup is repeatable. Each later phase also explains the matching AWS
Console screens so you know what was created.

| Command | What it does |
|---|---|
| `sam validate --lint` | Checks the template syntax and best practices (Phase 1 test) |
| `sam build` | Bundles each Lambda from `../backend` with esbuild (from Phase 3 on) |
| `sam deploy` | Creates/updates the `meetup-booking-prod` CloudFormation stack |
| `sam deploy --config-env dev` | Separate `dev` stack with `-dev` suffixed resource names |
| `sam list stack-outputs --stack-name meetup-booking-prod` | Shows API URL, user pool ids, webhook URL |

Protected from accidental deletion: Cognito user pool, DynamoDB table and the WhatsApp secret all have
`Retain` policies (and deletion protection where AWS supports it). Deleting the stack keeps your data.
