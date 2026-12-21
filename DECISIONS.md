# Decisions

## Scope

I kept the solution simple. The priority was a working API that gives the
same result whichever replica handles the request. Both instances share
Postgres. A transfer is one ledger entry, so there's no second write to
keep in sync.

For this dataset, summing the ledger is cheap. It also makes it easy to
check a balance against the entries that produced it. The cost grows with
account history, and a withdrawal holds a row lock during that calculation.

If that becomes a bottleneck, I'd add a denormalized `accounts.balance`
column. I'd update both balances and insert the transfer in the same DB
transaction, then periodically reconcile the balances against the ledger.
Open holds still reduce what's available to spend. I'd measure query time
and lock waits before taking on that extra bookkeeping.

For longer histories, I'd add cursor pagination on `(created_at, id)`.
The current API only returns the latest 100 settled entries per account.

## Money type

Chosen: Postgres `NUMERIC(18,2)`, Prisma `Decimal`, GraphQL `Money` string (`src/common/money.ts`).

<!-- OWNER: which type you store and return amounts as, and why; what the
README output would look like with the other option -->

## Primary keys and seed data

Chosen: `SERIAL` IDs. The migration resets each sequence after seeding (`prisma/migrations/20261218000000_money_constraints_idempotency`).

<!-- OWNER: what happens on the first insert after the seed, and how you
handled it -->

## Balance and available

Chosen: Settled credits minus debits. Available also deducts open hold amounts left after capture (`src/wallet/balance.sql.ts`).

<!-- OWNER: which transactions count towards balance and towards available
(statuses, holds, parent_id), with an example from the data -->

## Monthly stats

Chosen: UTC month and currency. Exclude transfers within the same user. Count refunds as income when settled (`src/wallet/wallet-query.service.ts`).

<!-- OWNER: how months are cut (time zone), what counts as income and
expense (own-account transfers, refunds, chargebacks), and what you do about
accounts in different currencies -->

## Mutations and concurrency

Chosen: `READ COMMITTED`, account locks in ID order and a unique idempotency key (`src/wallet/ledger.service.ts`).

<!-- OWNER: what stops two concurrent withdrawals or transfers from
overdrawing an account when the app runs in two replicas -->

## Nested data in GraphQL

Chosen: Up to four queries in one `REPEATABLE READ` snapshot for user, accounts, history and stats (`src/wallet/wallet-query.service.ts`).

The query loads the full wallet even if the client selects fewer fields.
That keeps the query count independent of the number of accounts. If
small queries become common, I'd load history and stats on demand.

<!-- OWNER: how user -> accounts -> transactions / monthlyStats are loaded,
and what queries hit the database for the README query (without
transactions) -->

## Database initialization

Chosen: A single `migrate` job runs before both API replicas (`docker-compose.yml`).

<!-- OWNER: how and where migrations run, what happens when two replicas
start at the same time, and how you would make them run exactly once -->

## Dockerfile

Chosen: Multi-stage build. The runtime uses Node 24 Alpine, production deps and compiled JS (`Dockerfile`).

<!-- OWNER: what ends up in the final image and why; its size and start
time -->

## Template conventions

Chosen: One NestJS app, DB locks, SQL aggregates and `node:test` (`src/wallet/`, `tests/`).

<!-- OWNER: which conventions from .claude/skills you kept, changed or
removed, and why -->

## What I delegated

<!-- OWNER: what you wrote or decided yourself, what you delegated to a
tool, and how you checked the result -->
