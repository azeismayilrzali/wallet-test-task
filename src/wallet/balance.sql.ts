import { Prisma } from '../generated/prisma/client.js';

export interface AccountBalanceRow {
  id: number;
  currency: string;
  balance: string;
  available: string;
}

export function accountBalancesSql(where: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    WITH selected AS (
      -- accounts
      SELECT a.id, a.currency FROM accounts a WHERE ${where}
    ),
    balances AS (
      -- completed transactions
      SELECT a.id, a.currency,
             COALESCE(SUM(CASE WHEN t.account_to = a.id THEN t.amount ELSE -t.amount END), 0) AS balance
      FROM selected a
      LEFT JOIN transactions t
        ON (t.account_to = a.id OR t.account_from = a.id)
       AND t.status = 'COMPLETED'
      GROUP BY a.id, a.currency
    ),
    open_holds AS (
      -- remaining reservations
      SELECT h.account_from AS account_id,
             GREATEST(h.amount - COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'COMPLETED'), 0), 0) AS remaining
      FROM transactions h
      JOIN selected a ON a.id = h.account_from
      LEFT JOIN transactions c ON c.parent_id = h.id
      WHERE h.status = 'HELD'
      GROUP BY h.id
      -- A failed child releases the hold.
      HAVING COUNT(*) FILTER (WHERE c.status = 'FAILED') = 0
    )
    SELECT b.id, b.currency, b.balance::text AS balance,
           (b.balance - COALESCE(SUM(h.remaining), 0))::text AS available
    FROM balances b
    LEFT JOIN open_holds h ON h.account_id = b.id
    GROUP BY b.id, b.currency, b.balance
    ORDER BY b.id`;
}
