import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  DEPOSIT,
  GraphQLResponse,
  MutationData,
  Replica,
  TRANSFER,
  WITHDRAW,
  createFundedAccounts,
  errorCode,
  key,
  ledgerBalance,
  testDb,
} from '../helpers.js';

describe('concurrency across two replicas', () => {
  let replicas: [Replica, Replica];
  let db: PrismaClient;

  before(async () => {
    replicas = [await Replica.start(), await Replica.start()];
    db = testDb();
  });
  after(async () => {
    await Promise.all(replicas.map((r) => r.close()));
    await db.$disconnect();
  });

  function fireTogether<T>(
    requests: { query: string; input: Record<string, unknown> }[],
  ): Promise<GraphQLResponse<T>[]> {
    return Promise.all(
      requests.map((r, i) =>
        replicas[i % 2].gql<T>(r.query, { input: r.input }),
      ),
    );
  }

  const succeeded = (responses: GraphQLResponse<unknown>[]) =>
    responses.filter((r) => !r.errors);
  const failures = (responses: GraphQLResponse<unknown>[]) =>
    responses.filter((r) => r.errors).map(errorCode);

  for (const { count, amount, approved, balance } of [
    { count: 2, amount: '80.00', approved: 1, balance: '20.00' },
    { count: 20, amount: '10.00', approved: 10, balance: '0.00' },
  ]) {
    it(`allows ${approved} of ${count} concurrent withdrawals from $100`, async () => {
      const [accountId] = await createFundedAccounts(db, [
        { currency: 'USD', balance: '100.00' },
      ]);
      const results = await fireTogether(
        Array.from({ length: count }, () => ({
          query: WITHDRAW,
          input: { accountId, amount, idempotencyKey: key() },
        })),
      );
      assert.equal(succeeded(results).length, approved);
      assert.deepEqual(
        failures(results),
        Array(count - approved).fill('INSUFFICIENT_FUNDS'),
      );
      assert.equal(await ledgerBalance(db, accountId), balance);
    });
  }

  it('returns ACCOUNT_BUSY when a lock times out', async () => {
    const [accountId] = await createFundedAccounts(db, [
      { currency: 'USD', balance: '10.00' },
    ]);
    await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`;
        const result = await replicas[0].gql(WITHDRAW, {
          input: { accountId, amount: '1.00', idempotencyKey: key() },
        });
        assert.equal(errorCode(result), 'ACCOUNT_BUSY');
      },
      { timeout: 15000 },
    );
    assert.equal(await ledgerBalance(db, accountId), '10.00');
  });

  it('keeps both balances after opposite transfers', async () => {
    const [a, b] = await createFundedAccounts(db, [
      { currency: 'EUR', balance: '1000.00' },
      { currency: 'EUR', balance: '1000.00' },
    ]);
    const responses = await fireTogether(
      Array.from({ length: 40 }, (_, i) => ({
        query: TRANSFER,
        input: {
          fromAccountId: i % 4 < 2 ? a : b,
          toAccountId: i % 4 < 2 ? b : a,
          amount: '7.25',
          idempotencyKey: key(),
        },
      })),
    );
    assert.deepEqual(failures(responses), []);
    assert.equal(await ledgerBalance(db, a), '1000.00');
    assert.equal(await ledgerBalance(db, b), '1000.00');
  });

  it('writes once for concurrent retries', async () => {
    const [id] = await createFundedAccounts(db, [
      { currency: 'USD', balance: '100.00' },
    ]);
    const input = { accountId: id, amount: '30.00', idempotencyKey: key() };
    const responses = await fireTogether<MutationData>(
      Array.from({ length: 10 }, () => ({ query: WITHDRAW, input })),
    );
    assert.deepEqual(failures(responses), []);
    const results = responses.map((r) => r.data!.withdraw);
    assert.equal(results.filter((r) => !r.replayed).length, 1);
    assert.equal(new Set(results.map((r) => r.transaction.id)).size, 1);
    assert.equal(
      await db.transaction.count({
        where: { idempotencyKey: input.idempotencyKey },
      }),
      1,
    );
    assert.equal(await ledgerBalance(db, id), '70.00');
  });

  it('enforces unique keys across accounts', async () => {
    const ids = await createFundedAccounts(
      db,
      Array.from({ length: 6 }, () => ({ currency: 'USD', balance: '0' })),
    );
    const idempotencyKey = key();
    // Different locks, same unique key.
    const responses = await fireTogether(
      ids.map((accountId) => ({
        query: DEPOSIT,
        input: { accountId, amount: '5.00', idempotencyKey },
      })),
    );
    assert.equal(succeeded(responses).length, 1);
    assert.deepEqual(
      failures(responses),
      Array(5).fill('IDEMPOTENCY_KEY_REUSED'),
    );
    assert.equal(await db.transaction.count({ where: { idempotencyKey } }), 1);
  });

  it('rolls back on commit failure', async () => {
    const [from, to] = await createFundedAccounts(db, [
      { currency: 'USD', balance: '100.00' },
      { currency: 'USD', balance: '0' },
    ]);
    // Force a failure at COMMIT.
    await db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_fail_at_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected failure at commit'; END $$`);
    await db.$executeRawUnsafe(`
      CREATE CONSTRAINT TRIGGER test_fail_at_commit AFTER INSERT ON transactions
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      WHEN (NEW.account_from = ${from}) EXECUTE FUNCTION test_fail_at_commit()`);
    const input = {
      fromAccountId: from,
      toAccountId: to,
      amount: '40.00',
      idempotencyKey: key(),
    };
    try {
      const failed = await replicas[0].gql(TRANSFER, { input });

      assert.equal(errorCode(failed), 'INTERNAL_SERVER_ERROR');
      assert.equal(failed.errors![0].message, 'Internal server error');
    } finally {
      await db.$executeRawUnsafe(
        'DROP TRIGGER test_fail_at_commit ON transactions',
      );
      await db.$executeRawUnsafe('DROP FUNCTION test_fail_at_commit()');
    }
    assert.equal(await ledgerBalance(db, from), '100.00');
    assert.equal(await ledgerBalance(db, to), '0.00');
    assert.equal(
      await db.transaction.count({
        where: { idempotencyKey: input.idempotencyKey },
      }),
      0,
    );

    const retried = await replicas[1].gql<MutationData>(TRANSFER, { input });
    assert.equal(retried.data!.transfer.replayed, false);
    assert.equal(await ledgerBalance(db, from), '60.00');
  });

  it('reconciles concurrent deposits and withdrawals', async () => {
    const [id] = await createFundedAccounts(db, [
      { currency: 'GBP', balance: '50.00' },
    ]);
    const requests = Array.from({ length: 60 }, (_, i) =>
      i % 2 === 0
        ? {
            query: DEPOSIT,
            input: { accountId: id, amount: '3.33', idempotencyKey: key() },
          }
        : {
            query: WITHDRAW,
            input: { accountId: id, amount: '9.99', idempotencyKey: key() },
          },
    );
    const responses = await fireTogether<MutationData>(requests);

    let expectedCents = 5000;
    responses.forEach((response, i) => {
      if (response.errors) {
        assert.equal(requests[i].query, WITHDRAW);
        assert.equal(errorCode(response), 'INSUFFICIENT_FUNDS');
        return;
      }
      expectedCents += requests[i].query === DEPOSIT ? 333 : -999;
    });
    const balance = await ledgerBalance(db, id);
    assert.equal(balance, (expectedCents / 100).toFixed(2));
    assert.ok(expectedCents >= 0);

    const rows = await db.transaction.count({
      where: { OR: [{ accountFromId: id }, { accountToId: id }] },
    });
    assert.equal(rows, succeeded(responses).length + 1);
  });
});
