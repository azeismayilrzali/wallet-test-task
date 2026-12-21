import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccountBalanceRow, accountBalancesSql } from './balance.sql.js';
import {
  Account,
  AccountTransaction,
  MonthlyStat,
  User,
} from './models/wallet.models.js';

const TRANSACTIONS_PER_ACCOUNT = 100;

interface TransactionRow extends AccountTransaction {
  accountId: number;
}

// Read balances and history from the same snapshot.
@Injectable()
export class WalletQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async getUser(name: string): Promise<User | null> {
    return this.prisma.$transaction(
      async (tx) => {
        const user = await tx.user.findUnique({
          where: { name },
          select: { id: true, name: true },
        });
        if (!user) {
          return null;
        }
        const accounts = await this.loadAccounts(tx, user.id);
        const monthlyStats = await this.loadMonthlyStats(tx, user.id);
        return { ...user, accounts, monthlyStats };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async loadAccounts(
    tx: Prisma.TransactionClient,
    userId: number,
  ): Promise<Account[]> {
    const balances = await tx.$queryRaw<AccountBalanceRow[]>(
      accountBalancesSql(Prisma.sql`a.user_id = ${userId}`),
    );
    if (!balances.length) return [];
    const history = new Map<number, AccountTransaction[]>();
    const rows = await this.loadTransactions(tx, userId);
    for (const { accountId, ...entry } of rows) {
      const entries = history.get(accountId) ?? [];
      entries.push(entry);
      history.set(accountId, entries);
    }
    return balances.map((account) => ({
      ...account,
      transactions: history.get(account.id) ?? [],
    }));
  }

  private loadTransactions(
    tx: Prisma.TransactionClient,
    userId: number,
  ): Promise<TransactionRow[]> {
    return tx.$queryRaw<TransactionRow[]>`
      WITH history AS (
        SELECT a.id AS "accountId", t.id, t.created_at AS "createdAt",
               t.parent_id AS "parentId", t.status::text AS status,
               CASE WHEN t.account_to = a.id THEN t.amount ELSE -t.amount END AS amount,
               ROW_NUMBER() OVER (
                 PARTITION BY a.id ORDER BY t.created_at DESC, t.id DESC
               ) AS position
        FROM accounts a
        JOIN transactions t ON a.id IN (t.account_from, t.account_to)
        WHERE a.user_id = ${userId} AND t.status = 'COMPLETED'
      )
      SELECT "accountId", id, "createdAt", "parentId", status, amount::text
      FROM history
      WHERE position <= ${TRANSACTIONS_PER_ACCOUNT}
      ORDER BY "accountId", position`;
  }

  private loadMonthlyStats(
    tx: Prisma.TransactionClient,
    userId: number,
  ): Promise<MonthlyStat[]> {
    return tx.$queryRaw<MonthlyStat[]>`
      SELECT to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
             a.currency,
             SUM(CASE WHEN t.account_to = a.id THEN t.amount ELSE 0 END)::text AS income,
             SUM(CASE WHEN t.account_from = a.id THEN t.amount ELSE 0 END)::text AS expense,
             COUNT(*)::int AS count
      FROM accounts a
      JOIN transactions t ON a.id IN (t.account_from, t.account_to)
      WHERE a.user_id = ${userId} AND t.status = 'COMPLETED'
        -- Exclude transfers between the user's own accounts.
        AND NOT EXISTS (
          SELECT 1 FROM accounts other
          WHERE other.user_id = a.user_id AND other.id <> a.id
            AND other.id IN (t.account_from, t.account_to)
        )
      GROUP BY month, a.currency
      ORDER BY month, a.currency`;
  }
}
