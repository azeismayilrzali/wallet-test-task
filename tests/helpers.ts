import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppModule } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
// Tests write rows; refuse to run against anything but a *_test database.
if (!/\/[\w-]*_test(\?|$)/.test(databaseUrl)) {
  throw new Error(
    `Refusing to run tests: DATABASE_URL must point to a *_test database`,
  );
}

export interface GraphQLResponse<T> {
  data?: T | null;
  errors?: { message: string; extensions?: { code?: string } }[];
}

export class Replica {
  private constructor(
    private readonly app: INestApplication,
    readonly url: string,
  ) {}

  static async start(): Promise<Replica> {
    const app = await NestFactory.create(AppModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer() as Server;
    const address = server.address() as { port: number };
    return new Replica(app, `http://127.0.0.1:${address.port}/graphql`);
  }

  async gql<T>(
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<GraphQLResponse<T>> {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    return (await response.json()) as GraphQLResponse<T>;
  }

  close(): Promise<void> {
    return this.app.close();
  }
}

export function testDb(): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
}

export const key = (): string => `test-${randomUUID()}`;

export async function createFundedAccounts(
  db: PrismaClient,
  accounts: { currency: string; balance: string }[],
): Promise<number[]> {
  const user = await db.user.create({
    data: { name: `test-user-${randomUUID()}` },
  });
  const ids: number[] = [];
  for (const { currency, balance } of accounts) {
    const account = await db.account.create({
      data: { userId: user.id, currency },
    });
    if (balance !== '0') {
      await db.transaction.create({
        data: { accountToId: account.id, amount: balance, status: 'COMPLETED' },
      });
    }
    ids.push(account.id);
  }
  return ids;
}

export async function ledgerBalance(
  db: PrismaClient,
  accountId: number,
): Promise<string> {
  const [row] = await db.$queryRaw<{ balance: string }[]>`
    SELECT (COALESCE(sum(amount) FILTER (WHERE account_to = ${accountId}), 0)
          - COALESCE(sum(amount) FILTER (WHERE account_from = ${accountId}), 0))::numeric(18, 2)::text AS balance
    FROM transactions
    WHERE status = 'COMPLETED' AND (account_from = ${accountId} OR account_to = ${accountId})`;
  return row.balance;
}

export const DEPOSIT = `mutation($input: DepositInput!) {
  deposit(input: $input) { replayed transaction { id fromAccountId toAccountId amount status } }
}`;
export const WITHDRAW = `mutation($input: WithdrawInput!) {
  withdraw(input: $input) { replayed transaction { id fromAccountId toAccountId amount status } }
}`;
export const TRANSFER = `mutation($input: TransferInput!) {
  transfer(input: $input) { replayed transaction { id fromAccountId toAccountId amount status } }
}`;

export interface MutationData {
  [operation: string]: {
    replayed: boolean;
    transaction: {
      id: number;
      fromAccountId: number | null;
      toAccountId: number | null;
      amount: string;
      status: string;
    };
  };
}

export function errorCode(
  response: GraphQLResponse<unknown>,
): string | undefined {
  return response.errors?.[0]?.extensions?.code;
}
