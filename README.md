# Tomato: food-delivery dispatch backend

Node 20 + TypeScript + Fastify, PostgreSQL (source of truth), Redis (rider GEO index, pub/sub, BullMQ queue).
One deployable, clear modules. OpenAPI docs at **`/docs`**.

## Architecture

```
HTTP (Fastify) ──► Order API ──(READY)──► BullMQ queue ──► Dispatch worker ──► Postgres (offers/orders)
   │                                           ▲  expiry + 3s sweeper                │
   ├─► Rider pings ─► Redis GEO + ZSET ────────┘ (nearest ONLINE riders)            │
   ├─► Payment webhook (HMAC) ─► Postgres                                           ▼
   └─► SSE /track ◄── Redis pub/sub ◄── status events + location pings        order_events (audit)
                                                                                    ▲
                      /api/support/ask ── tool calls (read-only, owner-scoped) ─────┘
```

| Module | Path |
|---|---|
| Auth, roles, error format | `src/auth.ts`, `src/errors.ts` |
| Orders and state machine | `src/modules/orders`, `src/stateMachine.ts` |
| Payments | `src/modules/payments` |
| Rider locations | `src/modules/locations` |
| Dispatch (service, worker, routes) | `src/modules/dispatch` |
| Live tracking and ETA | `src/modules/tracking` |
| AI support and delay classification | `src/modules/support` |

## Run

```bash
cp .env.example .env
docker compose up -d postgres redis
npm ci && npm run migrate && npm run dev     # http://localhost:3000/docs
# or everything in containers:
docker compose up --build
```

## Test, simulate

```bash
npm test                  # unit + integration (needs postgres + redis, migrated)
npm run test:race         # dispatch race tests only
npm run simulate          # 100 riders, 300 orders, 120s; exits non-zero on any violation
```

## API summary

| Method | Path | Role |
|---|---|---|
| POST | `/api/orders` (header `Idempotency-Key`) | customer |
| GET | `/api/orders/:id` | owner, restaurant, assigned rider, admin |
| POST | `/api/orders/:id/status` `{status}` | by transition rules |
| POST | `/api/riders/:id/location` `{lat,lng}` | rider (self) |
| GET | `/api/riders/:id/offers` | rider |
| POST | `/api/riders/:id/offers/:offerId/accept` (also `/decline`) | rider |
| GET | `/api/orders/:id/track` (SSE; `?token=` for EventSource) | order participants |
| POST | `/api/payments/webhook` | provider (HMAC) |
| POST | `/api/support/ask` `{question, order_id?}` | customer, admin |
| GET | `/api/ops/delays?hours=24` | admin |
| POST | `/api/eval/actors` | test hook, only when `EVAL_ENABLED=true` |

Errors always look like `{"error":{"code","message","details"}}`.

### Tracking stream (SSE)
`snapshot` on connect, then `status` (every state change, includes rider and ETA), `location` (every ping, with a fresh ETA),
`eta` (every 15s so it counts down while the rider is stationary), and `end` on DELIVERED/CANCELLED.
Reconnect-safe: each connection starts with a full snapshot.

## Key design decisions

**No double assignment (three layers).**
1. A partial unique index `offers(order_id) WHERE status IN ('PENDING','ACCEPTED')` makes a second live offer physically impossible.
2. Offer creation runs under row locks (rider, then order) and re-checks the order is still READY and unassigned.
3. Accept re-checks under the same locks. Lock order is always rider, order, offer, so there are no deadlocks.

**Capacity.** Pending offers reserve slots. Load is carried orders plus live pending offers, counted under the rider row lock, so
two parallel orders can't both see "1 of 2 used". Accept re-verifies it.

**Accept after timeout.** The deadline is compared with the database clock inside the accept transaction. A lapsed offer returns
`410 OFFER_EXPIRED` even if the expiry job hasn't run. The expiry job and a sweeper (every 3s) re-offer the order to the next rider,
skipping riders who ignored it in the last 60s.

**Location writes.** A ping is one pipelined Redis round trip (GEOADD + ZADD + PUBLISH), with no Postgres on the hot path.
5,000 riders pinging every 5s is about 1,000 writes/s. Riders silent for 60s are filtered at read time and removed by an atomic Lua sweeper.
To scale further, shard the GEO key by city or geohash.

**Payments.** HMAC-SHA256 over the raw body, constant-time compare, 5-minute timestamp window, event-id primary key for replays,
amount check, and a row lock so parallel deliveries process once. A successful payment moves PLACED to ACCEPTED.

**AI support.** The model only gets facts through read-only tools scoped to the caller's own orders (authorization lives in the tool,
not the prompt). An answer with no tool call, or one that contradicts the real status, is discarded. With no API key, a rules path
uses the same tools. Delay reasons are classified deterministically from `order_events` stage durations.

**Idempotent orders.** `UNIQUE(customer_id, idempotency_key)` with `INSERT ... ON CONFLICT DO NOTHING`. Same key with a different body gives 422.

## Bonus features
- **Rate limiting**: Redis-backed, per verified user (IP for anonymous), 1,200/min default, 20/min on the LLM route. Webhook, eval hooks and docs are exempt.
- **Batching**: `BATCHING_ENABLED=true` prefers riders already holding a READY order with a nearby pickup and drop-off. Capacity is still enforced. Off by default so assignment stays strictly nearest-first.

## Configuration

| Env | Default | Notes |
|---|---|---|
| `DATABASE_URL`, `REDIS_URL` | localhost | add `?sslmode=require` if the provider needs TLS |
| `JWT_SECRET` | dev value | set in production |
| `EVAL_ENABLED` | false | enables `/api/eval/actors` |
| `WEBHOOK_SECRET` | `whsec_aiopen_r2_test` | |
| `OFFER_TTL_SEC` | 30 | |
| `DISPATCH_RADIUS_M` | 5000 | |
| `RIDER_OFFLINE_AFTER_SEC` | 60 | |
| `RUN_WORKER` | true | set false on API-only replicas |
| `RATE_LIMIT_ENABLED` / `RATE_LIMIT_MAX` | true / 1200 | |
| `ANTHROPIC_API_KEY` | empty | empty means rules-only support answers |

## Known limitations
- ETA is distance-based (straight line x 1.3 at a fixed speed), and a routing API would replace `computeEta`.
- Enqueue happens after commit; a crash in between is healed by the sweeper (an outbox would remove the gap).
- Redis pub/sub is at-most-once; clients recover through the next event or the snapshot on reconnect.