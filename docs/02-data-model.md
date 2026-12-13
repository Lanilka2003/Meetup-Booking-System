# 2. DynamoDB Data Model

Single table **`MeetupBooking`** (on-demand capacity, point-in-time recovery, encryption at rest,
TTL attribute `ttl`).

## 2.1 Keys and indexes

| Index | Partition key | Sort key | Used for |
|---|---|---|---|
| Table | `PK` | `SK` | Direct get of any entity by its id |
| `GSI1` | `GSI1PK` | `GSI1SK` | Everything belonging to one customer (booking history, message history) |
| `GSI2` | `GSI2PK` | `GSI2SK` | Bookings by month/date range · customers by phone prefix |
| `GSI3` | `GSI3PK` | `GSI3SK` | Bookings by status · messages by status |
| `GSI4` | `GSI4PK` | `GSI4SK` | "All items of a type": customers by name, recent messages, templates, recent bookings |

All GSIs project `ALL` attributes (the data set is small; this avoids extra reads).

> **Design choice vs. the original suggestion.** The brief suggested storing bookings under the
> customer (`CUSTOMER#… | BOOKING#…`). Bookings and messages are instead stored under their **own id**
> (`BOOKING#<id> | META`) and linked to the customer through `GSI1`. Reason: every booking endpoint is
> `/bookings/{id}`, so a booking id alone must be enough to read/update it in one `GetItem`.
> The customer's history query (`GSI1PK = CUSTOMER#+94…`) gives exactly the same result as the original layout.

## 2.2 Entities

### Customer
| Attribute | Value |
|---|---|
| `PK` | `CUSTOMER#+94771234567` (normalized E.164 – this is what prevents duplicates) |
| `SK` | `PROFILE` |
| `GSI2PK` / `GSI2SK` | `CUSTOMER_PHONE` / `+94771234567` |
| `GSI4PK` / `GSI4SK` | `TYPE#CUSTOMER` / `NAME#nimal perera#+94771234567` (lower-cased name) |
| data | `entityType=CUSTOMER`, `customerId` (`CUS-7KQ2MXA1`), `fullName`, `phone`, `notes`, `bookingCount`, `lastBookingAt`, `lastInboundAt`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy` |

Created with `ConditionExpression: attribute_not_exists(PK)` → a second customer with the same normalized
phone is impossible, even with two staff saving at the same moment. The phone is the identity, so it is not
editable (to change a number: create a new customer).

### Booking
| Attribute | Value |
|---|---|
| `PK` / `SK` | `BOOKING#BK-261124-7KQ2MX` / `META` |
| `GSI1PK` / `GSI1SK` | `CUSTOMER#+94771234567` / `BOOKING#2026-12-01T18:00#BK-261124-7KQ2MX` |
| `GSI2PK` / `GSI2SK` | `BOOKING_MONTH#2026-12` / `2026-12-01T18:00#BK-261124-7KQ2MX` |
| `GSI3PK` / `GSI3SK` | `BOOKING_STATUS#CONFIRMED` / `2026-12-01T18:00#BK-261124-7KQ2MX` |
| `GSI4PK` / `GSI4SK` | `TYPE#BOOKING` / `2026-11-24T08:31:00.000Z#BK-…` (created time) |
| data | `bookingId`, `customerId`, `customerName`, `customerPhone`, `bookingDate` (`YYYY-MM-DD`), `bookingTime` (`HH:mm`), `bookingType`, `participants`, `notes`, `status`, `lastMessageId`, `lastMessageStatus`, `createdBy`, `createdAt`, `updatedBy`, `updatedAt`, `version` |

`status`: `PENDING` · `CONFIRMED` · `CANCELLED` · `COMPLETED` · `NO_SHOW`.
Booking id format: `BK-<YYMMDD>-<6 chars Crockford base32>` – short enough to read over the phone,
written with `attribute_not_exists(PK)` so a collision just retries. `version` gives optimistic locking on edits.

### WhatsApp message
| Attribute | Value |
|---|---|
| `PK` / `SK` | `MESSAGE#MSG-01JDX…` (ULID) / `META` |
| `GSI1PK` / `GSI1SK` | `CUSTOMER#+94771234567` / `MESSAGE#2026-11-24T08:31:00.000Z#MSG-…` |
| `GSI3PK` / `GSI3SK` | `MESSAGE_STATUS#FAILED` / `2026-11-24T08:31:00.000Z#MSG-…` |
| `GSI4PK` / `GSI4SK` | `TYPE#MESSAGE` / `2026-11-24T08:31:00.000Z#MSG-…` |
| data | `messageId`, `bookingId`, `customerPhone`, `customerName`, `templateId`, `metaTemplateName`, `language`, `parameters` (ordered values), `renderedBody`, `status`, `statusRank`, `wamid`, `attempts`, `lockExpiresAt`, `errorCode`, `errorTitle`, `errorMessage`, `statusHistory` (list of `{status, at}`), `createdBy`, `createdAt`, `sentAt`, `deliveredAt`, `readAt`, `failedAt` |

`status`: `QUEUED` → `SENDING` → `SENT` → `DELIVERED` → `READ`, or `FAILED`.

### WhatsApp id pointer (for webhooks)
| `PK` / `SK` | `WAMID#wamid.HBgM…` / `POINTER` |
|---|---|
| data | `messageId`, `ttl` (90 days) |

Meta's status webhook only contains the `wamid`; this item maps it to our message in one `GetItem`.

### Message template
| Attribute | Value |
|---|---|
| `PK` / `SK` | `TEMPLATE#BOOKING_CONFIRMATION` / `META` (id = upper snake case slug) |
| `GSI4PK` / `GSI4SK` | `TYPE#TEMPLATE` / `NAME#booking confirmation` |
| data | `templateId`, `name`, `purpose`, `body`, `metaTemplateName`, `metaLanguage`, `parameters`, `active`, `isDefault`, timestamps, actors |

### Dashboard counters
| `PK` / `SK` | `STATS` / `GLOBAL` |
|---|---|
| data | `totalCustomers`, `totalBookings`, `confirmedBookings`, `cancelledBookings`, `messagesSent`, `messagesDelivered`, `messagesRead`, `messagesFailed` |

Updated with atomic `ADD` inside the same transactions that create/change the entities, so the dashboard
never needs to count by scanning.

### Audit record
| `PK` / `SK` | `AUDIT#2026-11-24` / `2026-11-24T08:31:00.000Z#<ulid>` |
|---|---|
| data | `actorSub`, `actorEmail`, `actorRole`, `action` (`BOOKING_CREATED`, `MESSAGE_RESENT`, `USER_DISABLED`…), `entityType`, `entityId`, `changes`, `ttl` (365 days) |

## 2.3 Access patterns (no table scans)

| # | Access pattern | Operation |
|---|---|---|
| 1 | Get customer by phone / check duplicate | `GetItem PK=CUSTOMER#<phone>, SK=PROFILE` |
| 2 | Search customers by name prefix | `Query GSI4 PK=TYPE#CUSTOMER, SK begins_with NAME#<lower prefix>` |
| 3 | Search customers by phone prefix (`+9477…`) | `Query GSI2 PK=CUSTOMER_PHONE, SK begins_with <prefix>` |
| 4 | List customers A–Z (paginated) | `Query GSI4 PK=TYPE#CUSTOMER` |
| 5 | Customer booking history (newest first) | `Query GSI1 PK=CUSTOMER#<phone>, SK begins_with BOOKING#, ScanIndexForward=false` |
| 6 | Customer message history | `Query GSI1 PK=CUSTOMER#<phone>, SK begins_with MESSAGE#` |
| 7 | Get booking by id | `GetItem PK=BOOKING#<id>, SK=META` |
| 8 | Bookings for a date / date range | `Query GSI2 PK=BOOKING_MONTH#<yyyy-mm>, SK BETWEEN <from> AND <to>~` (one query per month in range) |
| 9 | Today's bookings | pattern 8 with today's date in business time zone (`Asia/Colombo`) |
| 10 | Upcoming bookings | `Query GSI3 PK=BOOKING_STATUS#CONFIRMED, SK >= <now>` (+ `PENDING`) |
| 11 | Bookings by status | `Query GSI3 PK=BOOKING_STATUS#<status>` |
| 12 | Recent bookings | `Query GSI4 PK=TYPE#BOOKING, ScanIndexForward=false` |
| 13 | Get message by id | `GetItem PK=MESSAGE#<id>, SK=META` |
| 14 | Recent messages | `Query GSI4 PK=TYPE#MESSAGE, ScanIndexForward=false` |
| 15 | Failed messages | `Query GSI3 PK=MESSAGE_STATUS#FAILED` |
| 16 | Message by Meta wamid (webhook) | `GetItem PK=WAMID#<wamid>, SK=POINTER` → pattern 13 |
| 17 | List templates | `Query GSI4 PK=TYPE#TEMPLATE` |
| 18 | Get template | `GetItem PK=TEMPLATE#<id>, SK=META` |
| 19 | Dashboard counters | `GetItem PK=STATS, SK=GLOBAL` |
| 20 | Audit log for a day | `Query PK=AUDIT#<date>` |

Free-text booking search (`q`) is applied as a `FilterExpression` on a bounded query (a date range or a
status), never on the whole table.

**Scale note:** `TYPE#…` and `CUSTOMER_PHONE` partitions hold every item of that type. A DynamoDB partition
handles ~3,000 reads/s and 1,000 writes/s, far beyond what a single company's staff will generate. If the
system ever grows to that level, these keys can be sharded (`TYPE#CUSTOMER#0..9`).

## 2.4 Example items

```json
{ "PK": "CUSTOMER#+94771234567", "SK": "PROFILE", "entityType": "CUSTOMER",
  "customerId": "CUS-7KQ2MXA1", "fullName": "Nimal Perera", "phone": "+94771234567",
  "notes": "Prefers evening sessions", "bookingCount": 1,
  "GSI2PK": "CUSTOMER_PHONE", "GSI2SK": "+94771234567",
  "GSI4PK": "TYPE#CUSTOMER", "GSI4SK": "NAME#nimal perera#+94771234567",
  "createdAt": "2026-11-24T08:31:00.000Z", "createdBy": "staff1@company.lk" }

{ "PK": "BOOKING#BK-261124-7KQ2MX", "SK": "META", "entityType": "BOOKING",
  "bookingId": "BK-261124-7KQ2MX", "customerId": "CUS-7KQ2MXA1",
  "customerName": "Nimal Perera", "customerPhone": "+94771234567",
  "bookingDate": "2026-12-01", "bookingTime": "18:00", "bookingType": "Group meditation",
  "participants": 2, "status": "CONFIRMED", "lastMessageStatus": "DELIVERED", "version": 1,
  "GSI1PK": "CUSTOMER#+94771234567", "GSI1SK": "BOOKING#2026-12-01T18:00#BK-261124-7KQ2MX",
  "GSI2PK": "BOOKING_MONTH#2026-12", "GSI2SK": "2026-12-01T18:00#BK-261124-7KQ2MX",
  "GSI3PK": "BOOKING_STATUS#CONFIRMED", "GSI3SK": "2026-12-01T18:00#BK-261124-7KQ2MX",
  "GSI4PK": "TYPE#BOOKING", "GSI4SK": "2026-11-24T08:31:00.000Z#BK-261124-7KQ2MX" }
```
