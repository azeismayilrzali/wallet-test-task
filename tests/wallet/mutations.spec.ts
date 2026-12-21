import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  DEPOSIT,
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

describe('mutations', () => {
  let replica: Replica;
  let db: PrismaClient;

  before(async () => {
    replica = await Replica.start();
    db = testDb();
  });
  after(async () => {
    await replica.close();
    await db.$disconnect();
  });

  function usdAccounts(...balances: string[]) {
    return createFundedAccounts(
      db,
      balances.map((balance) => ({ currency: 'USD', balance })),
    );
  }

  function mutate(query: string, input: Record<string, unknown>) {
    return replica.gql<MutationData>(query, {
      input: { idempotencyKey: key(), ...input },
    });
  }

  const rowCount = (accountId: number) =>
    db.transaction.count({
      where: { OR: [{ accountFromId: accountId }, { accountToId: accountId }] },
    });

  it('adds two deposits exactly', async () => {
    const [id] = await usdAccounts('0');
    const response = await mutate(DEPOSIT, { accountId: id, amount: '0.10' });
    const tx = response.data?.deposit.transaction;
    assert.ok(tx && tx.id > 0);
    assert.deepEqual(tx, {
      id: tx.id,
      fromAccountId: null,
      toAccountId: id,
      amount: '0.10',
      status: 'COMPLETED',
    });
    await mutate(DEPOSIT, { accountId: id, amount: '0.20' });
    assert.equal(await ledgerBalance(db, id), '0.30');
  });

  it('leaves one cent after withdrawing 99.99', async () => {
    const [id] = await usdAccounts('100.00');
    const response = await mutate(WITHDRAW, { accountId: id, amount: '99.99' });
    assert.equal(response.data!.withdraw.transaction.toAccountId, null);
    assert.equal(await ledgerBalance(db, id), '0.01');
  });

  it('transfers between accounts of the same currency', async () => {
    const [from, to] = await createFundedAccounts(db, [
      { currency: 'EUR', balance: '50.00' },
      { currency: 'EUR', balance: '0' },
    ]);
    const response = await mutate(TRANSFER, {
      fromAccountId: from,
      toAccountId: to,
      amount: '20.50',
    });
    assert.equal(response.errors, undefined);
    assert.equal(await ledgerBalance(db, from), '29.50');
    assert.equal(await ledgerBalance(db, to), '20.50');
  });

  it('rejects insufficient funds and writes nothing', async () => {
    const [id, other] = await usdAccounts('10.00', '0');
    const before = await rowCount(id);
    const withdraw = await mutate(WITHDRAW, { accountId: id, amount: '10.01' });
    assert.equal(errorCode(withdraw), 'INSUFFICIENT_FUNDS');
    const transfer = await mutate(TRANSFER, {
      fromAccountId: id,
      toAccountId: other,
      amount: '10.01',
    });
    assert.equal(errorCode(transfer), 'INSUFFICIENT_FUNDS');
    assert.equal(await rowCount(id), before);
    assert.equal(await ledgerBalance(db, id), '10.00');
  });

  it('counts outstanding holds against available funds', async () => {
    const [id] = await usdAccounts('100.00');
    await db.transaction.create({
      data: { accountFromId: id, amount: '70.00', status: 'HELD' },
    });
    const tooMuch = await mutate(WITHDRAW, { accountId: id, amount: '30.01' });
    assert.equal(errorCode(tooMuch), 'INSUFFICIENT_FUNDS');
    const ok = await mutate(WITHDRAW, { accountId: id, amount: '30.00' });
    assert.equal(ok.errors, undefined);
  });

  it('rejects unknown accounts', async () => {
    const [id] = await usdAccounts('10.00');
    for (const [query, input] of [
      [DEPOSIT, { accountId: 999_999_999, amount: '1.00' }],
      [WITHDRAW, { accountId: 999_999_999, amount: '1.00' }],
      [
        TRANSFER,
        { fromAccountId: id, toAccountId: 999_999_999, amount: '1.00' },
      ],
      [
        TRANSFER,
        { fromAccountId: 999_999_999, toAccountId: id, amount: '1.00' },
      ],
    ] as const) {
      const response = await mutate(query, { ...input });
      assert.equal(errorCode(response), 'ACCOUNT_NOT_FOUND');
    }
    assert.equal(await ledgerBalance(db, id), '10.00');
  });

  it('rejects invalid amounts', async () => {
    const [id] = await usdAccounts('10.00');
    for (const amount of [
      '0',
      '0.00',
      '-1.00',
      '0.001',
      '1.005',
      '12345678901234567',
    ]) {
      const response = await mutate(DEPOSIT, { accountId: id, amount });
      assert.equal(errorCode(response), 'INVALID_AMOUNT', amount);
    }
    for (const amount of [1.5, 'abc', '1e3', '']) {
      const response = await mutate(DEPOSIT, { accountId: id, amount });
      assert.equal(errorCode(response), 'BAD_USER_INPUT', String(amount));
    }
    assert.equal(await ledgerBalance(db, id), '10.00');
  });

  it('rejects currency mismatch and same-account transfers', async () => {
    const [usd, eur] = await createFundedAccounts(db, [
      { currency: 'USD', balance: '10.00' },
      { currency: 'EUR', balance: '10.00' },
    ]);
    const mismatch = await mutate(TRANSFER, {
      fromAccountId: usd,
      toAccountId: eur,
      amount: '1.00',
    });
    assert.equal(errorCode(mismatch), 'CURRENCY_MISMATCH');
    const same = await mutate(TRANSFER, {
      fromAccountId: usd,
      toAccountId: usd,
      amount: '1.00',
    });
    assert.equal(errorCode(same), 'SAME_ACCOUNT');
    assert.equal(await ledgerBalance(db, usd), '10.00');
    assert.equal(await ledgerBalance(db, eur), '10.00');
  });

  it('rejects malformed idempotency keys', async () => {
    const [id] = await usdAccounts('0');
    for (const idempotencyKey of [
      'short',
      'has space in it',
      'x'.repeat(129),
    ]) {
      const response = await mutate(DEPOSIT, {
        accountId: id,
        amount: '1.00',
        idempotencyKey,
      });
      assert.equal(errorCode(response), 'BAD_USER_INPUT');
    }
  });

  it('replays a duplicate idempotency key without writing again', async () => {
    const [id] = await usdAccounts('100.00');
    const input = { accountId: id, amount: '25.00', idempotencyKey: key() };
    const first = await replica.gql<MutationData>(WITHDRAW, { input });
    const second = await replica.gql<MutationData>(WITHDRAW, { input });
    assert.equal(first.data!.withdraw.replayed, false);
    assert.equal(second.data!.withdraw.replayed, true);
    assert.deepEqual(
      second.data!.withdraw.transaction,
      first.data!.withdraw.transaction,
    );
    assert.equal(await ledgerBalance(db, id), '75.00');
  });

  it('rejects an idempotency key reused with a different payload', async () => {
    const [id, other] = await usdAccounts('100.00', '0');
    const idempotencyKey = key();
    await mutate(WITHDRAW, { accountId: id, amount: '10.00', idempotencyKey });
    const differentAmount = await mutate(WITHDRAW, {
      accountId: id,
      amount: '10.01',
      idempotencyKey,
    });
    assert.equal(errorCode(differentAmount), 'IDEMPOTENCY_KEY_REUSED');
    const differentOperation = await mutate(DEPOSIT, {
      accountId: id,
      amount: '10.00',
      idempotencyKey,
    });
    assert.equal(errorCode(differentOperation), 'IDEMPOTENCY_KEY_REUSED');
    const differentTarget = await mutate(TRANSFER, {
      fromAccountId: id,
      toAccountId: other,
      amount: '10.00',
      idempotencyKey,
    });
    assert.equal(errorCode(differentTarget), 'IDEMPOTENCY_KEY_REUSED');
    assert.equal(await ledgerBalance(db, id), '90.00');
  });

  it('accepts "10" and "10.5" as 10.00 and 10.50 without rounding', async () => {
    const [id] = await usdAccounts('0');
    const a = await mutate(DEPOSIT, { accountId: id, amount: '10' });
    const b = await mutate(DEPOSIT, { accountId: id, amount: '10.5' });
    assert.equal(a.data!.deposit.transaction.amount, '10.00');
    assert.equal(b.data!.deposit.transaction.amount, '10.50');
  });
});
