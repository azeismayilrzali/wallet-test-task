import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const url = `http://127.0.0.1:${process.env.WALLET_PORT ?? 3000}/graphql`;
const name = `replica-check-${randomUUID()}`;
const accountId = Number(
  execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'db',
      'sh',
      '-c',
      'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ],
    {
      input: `
  WITH owner AS (INSERT INTO users (name) VALUES ('${name}') RETURNING id)
  INSERT INTO accounts (user_id, currency) SELECT id, 'USD' FROM owner RETURNING id;
`,
    },
  ),
);
assert.ok(accountId > 0);

async function graphql(query, variables) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, 200);
  return {
    ...(await response.json()),
    instance: response.headers.get('x-instance-id'),
  };
}

const deposit = await graphql(
  'mutation($input: DepositInput!) { deposit(input: $input) { transaction { id } } }',
  { input: { accountId, amount: '100.00', idempotencyKey: randomUUID() } },
);
assert.ok(deposit.data?.deposit.transaction.id, JSON.stringify(deposit.errors));

function withdraw() {
  return graphql(
    'mutation($input: WithdrawInput!) { withdraw(input: $input) { transaction { id } } }',
    { input: { accountId, amount: '10.00', idempotencyKey: randomUUID() } },
  );
}

const results = await Promise.all(Array.from({ length: 20 }, withdraw));
const instances = new Set(results.map((r) => r.instance));
assert.ok(!instances.has(null) && !instances.has(''));
assert.equal(instances.size, 2);
assert.equal(results.filter((r) => r.data?.withdraw.transaction.id).length, 10);
assert.equal(
  results.filter((r) => r.errors?.[0].extensions.code === 'INSUFFICIENT_FUNDS')
    .length,
  10,
);

const { data } = await graphql(
  'query($name: String!) { user(name: $name) { accounts { balance available } } }',
  { name },
);
assert.deepEqual(data.user.accounts, [{ balance: '0.00', available: '0.00' }]);
console.log('2 replicas, 10 withdrawals, 10 insufficient funds, balance 0.00');
