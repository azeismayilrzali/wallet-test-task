import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Prisma } from '../../src/generated/prisma/client.js';
import { Replica, testDb, key } from '../helpers.js';

interface Account {
  id: number;
  currency: string;
  balance: string;
  available: string;
  transactions: {
    id: number;
    amount: string;
    createdAt: string;
    status: string;
  }[];
}
interface Stat {
  month: string;
  currency: string;
  income: string;
  expense: string;
  count: number;
}
interface UserData {
  user: { name: string; accounts: Account[]; monthlyStats: Stat[] } | null;
}

const USER_QUERY = `query($name: String!) {
  user(name: $name) {
    name
    accounts { id currency balance available transactions { id amount createdAt status } }
    monthlyStats { month currency income expense count }
  }
}`;

describe('user query', () => {
  let replica: Replica;
  const users = new Map<string, NonNullable<UserData['user']>>();

  before(async () => {
    replica = await Replica.start();
    for (const name of ['Alice', 'Bob', 'Charlie']) {
      const response = await replica.gql<UserData>(USER_QUERY, { name });
      assert.equal(response.errors, undefined);
      users.set(name, response.data!.user!);
    }
  });
  after(() => replica.close());

  const account = (user: string, id: number): Account =>
    users.get(user)!.accounts.find((a) => a.id === id)!;
  const balances = (user: string) =>
    users.get(user)!.accounts.map(({ id, currency, balance, available }) => ({
      id,
      currency,
      balance,
      available,
    }));

  it('responds to ping', async () => {
    const res = await replica.gql<{ ping: string }>('{ ping }');
    assert.equal(res.data?.ping, 'pong');
  });

  it('limits history per account without truncating balances or stats', async () => {
    const db = testDb();
    const name = key();
    try {
      const user = await db.user.create({ data: { name } });
      const createdAt = new Date('2026-02-01T00:00:00Z');
      for (const count of [101, 2]) {
        const account = await db.account.create({
          data: { userId: user.id, currency: 'USD' },
        });
        await db.transaction.createMany({
          data: Array.from({ length: count }, () => ({
            accountToId: account.id,
            amount: '1.00',
            status: 'COMPLETED' as const,
            createdAt,
          })),
        });
      }
      const response = await replica.gql<UserData>(USER_QUERY, { name });
      assert.equal(response.errors, undefined);
      const { accounts, monthlyStats } = response.data!.user!;
      assert.deepEqual(
        accounts.map((a) => a.transactions.length),
        [100, 2],
      );
      assert.deepEqual(
        accounts.map((a) => a.balance),
        ['101.00', '2.00'],
      );
      assert.equal(monthlyStats[0].count, 103);
      const ids = accounts[0].transactions.map((t) => t.id);
      assert.deepEqual(
        ids,
        [...ids].sort((a, b) => b - a),
      );
    } finally {
      await db.$disconnect();
    }
  });

  it('returns Alice, Bob and Charlie with exact balances', () => {
    assert.deepEqual(balances('Alice'), [
      { id: 101, currency: 'USD', balance: '5723.68', available: '5408.18' },
      { id: 102, currency: 'USD', balance: '501.23', available: '301.23' },
      { id: 103, currency: 'EUR', balance: '972.62', available: '972.62' },
      { id: 104, currency: 'GBP', balance: '0.00', available: '0.00' },
    ]);
    assert.deepEqual(balances('Bob'), [
      { id: 201, currency: 'USD', balance: '620.57', available: '560.57' },
      { id: 202, currency: 'EUR', balance: '309.40', available: '309.40' },
      { id: 203, currency: 'EUR', balance: '150.00', available: '116.67' },
    ]);
    assert.deepEqual(balances('Charlie'), [
      { id: 301, currency: 'USD', balance: '1047.23', available: '1047.23' },
      { id: 302, currency: 'GBP', balance: '0.00', available: '0.00' },
    ]);
  });

  it('adds 0.10 + 0.20 + 0.30 exactly (rows 2, 3, 12)', () => {
    const small = account('Alice', 101).transactions.filter((t) =>
      [2, 3, 12].includes(t.id),
    );
    const sum = small.reduce(
      (total, t) => total.plus(t.amount),
      new Prisma.Decimal(0),
    );
    assert.equal(sum.toFixed(2), '0.60');
  });

  it('matches names exactly and case-sensitively', async () => {
    const lower = await replica.gql<UserData>(USER_QUERY, { name: 'alice' });
    assert.deepEqual(
      lower.data!.user!.accounts.map((a) => a.id),
      [401],
    );
    const junior = await replica.gql<UserData>(USER_QUERY, {
      name: 'Alice Jr',
    });
    assert.deepEqual(
      junior.data!.user!.accounts.map((a) => a.id),
      [1001],
    );
    const charlotte = await replica.gql<UserData>(USER_QUERY, {
      name: 'Charlotte',
    });
    assert.deepEqual(
      charlotte.data!.user!.accounts.map((a) => a.id),
      [501],
    );
    for (const name of ['ALICE', 'Alic', 'Alice ', 'Nobody']) {
      const response = await replica.gql<UserData>(USER_QUERY, { name });
      assert.equal(response.errors, undefined);
      assert.equal(response.data!.user, null, name);
    }
  });

  it('returns a user without accounts (Dave) with empty lists', async () => {
    const response = await replica.gql<UserData>(USER_QUERY, { name: 'Dave' });
    assert.deepEqual(response.data!.user, {
      name: 'Dave',
      accounts: [],
      monthlyStats: [],
    });
  });

  it('rejects a missing name', async () => {
    const response = await replica.gql<UserData>(USER_QUERY, {});
    assert.equal(response.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
  });

  it('rejects an empty name', async () => {
    const response = await replica.gql<UserData>(USER_QUERY, { name: '' });
    assert.equal(response.errors?.[0]?.extensions?.code, 'BAD_USER_INPUT');
  });

  it('excludes failed transactions from history', () => {
    const ids = [...users.values()].flatMap((u) =>
      u.accounts.flatMap((a) => a.transactions.map((t) => t.id)),
    );
    for (const failed of [17, 26, 39, 57, 63, 65]) {
      assert.ok(!ids.includes(failed), `row ${failed}`);
    }
  });

  it('reserves only the remaining amount on open holds', () => {
    // $300 open + $80 held - $64.50 captured.
    const a101 = account('Alice', 101);
    assert.equal(
      new Prisma.Decimal(a101.balance).minus(a101.available).toFixed(2),
      '315.50',
    );
    const a102 = account('Alice', 102);
    assert.equal(
      new Prisma.Decimal(a102.balance).minus(a102.available).toFixed(2),
      '200.00',
    );
    assert.equal(account('Charlie', 302).available, '0.00');
    assert.equal(
      account('Charlie', 301).available,
      account('Charlie', 301).balance,
    );
  });

  it('returns signed entries, newest first', () => {
    for (const user of users.values()) {
      for (const acc of user.accounts) {
        const sum = acc.transactions.reduce(
          (total, t) => total.plus(t.amount),
          new Prisma.Decimal(0),
        );
        assert.equal(sum.toFixed(2), acc.balance, `account ${acc.id}`);
        assert.ok(acc.transactions.every((t) => t.status === 'COMPLETED'));
        const times = acc.transactions.map((t) => Date.parse(t.createdAt));
        assert.deepEqual(
          times,
          [...times].sort((a, b) => b - a),
        );
      }
    }
    assert.equal(
      account('Alice', 101).transactions.find((t) => t.id === 6)!.amount,
      '-1000.00',
    );
    assert.equal(
      account('Alice', 102).transactions.find((t) => t.id === 6)!.amount,
      '1000.00',
    );
    assert.deepEqual(
      account('Alice', 101)
        .transactions.filter((t) => [8, 9, 13, 21].includes(t.id))
        .map((t) => t.amount),
      ['100.00', '49.99', '50.00', '-199.99'],
    );
  });

  it('computes Alice monthly stats per UTC month and currency', () => {
    assert.deepEqual(users.get('Alice')!.monthlyStats, [
      {
        month: '2025-12',
        currency: 'USD',
        income: '2500.10',
        expense: '0.00',
        count: 1,
      },
      {
        month: '2026-01',
        currency: 'USD',
        income: '2550.40',
        expense: '265.66',
        count: 7,
      },
      {
        month: '2026-02',
        currency: 'EUR',
        income: '1012.00',
        expense: '59.97',
        count: 4,
      },
      {
        month: '2026-02',
        currency: 'USD',
        income: '226.77',
        expense: '1212.33',
        count: 10,
      },
      {
        month: '2026-03',
        currency: 'EUR',
        income: '20.69',
        expense: '0.10',
        count: 3,
      },
      {
        month: '2026-03',
        currency: 'USD',
        income: '2500.10',
        expense: '64.50',
        count: 2,
      },
      {
        month: '2026-12',
        currency: 'USD',
        income: '0.00',
        expense: '9.97',
        count: 1,
      },
    ]);
  });

  it('cuts months in UTC regardless of the stored offset', () => {
    const stat = (user: string, month: string, currency = 'USD') =>
      users
        .get(user)!
        .monthlyStats.find(
          (s) => s.month === month && s.currency === currency,
        )!;
    assert.equal(stat('Alice', '2026-01').expense, '265.66');
    assert.equal(stat('Alice', '2026-03').income, '2500.10');
    assert.equal(stat('Bob', '2026-02').expense, '575.25');
    assert.equal(stat('Bob', '2026-03').expense, '489.18');
    assert.equal(users.get('Charlie')!.monthlyStats[0].month, '2026-01');
    assert.equal(stat('Charlie', '2026-01').income, '1250.00');
  });

  it('never sums currencies together', () => {
    const feb = users
      .get('Alice')!
      .monthlyStats.filter((s) => s.month === '2026-02');
    assert.deepEqual(
      feb.map((s) => s.currency),
      ['EUR', 'USD'],
    );
  });
});
