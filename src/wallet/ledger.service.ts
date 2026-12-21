import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { TransactionStatus } from '../generated/prisma/enums.js';
import type { Transaction } from '../generated/prisma/client.js';
import { parsePositiveAmount } from '../common/money.js';
import { WalletErrorCode, walletError } from '../common/wallet-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccountBalanceRow, accountBalancesSql } from './balance.sql.js';
import {
  DepositInput,
  LedgerTransaction,
  MutationResult,
  TransferInput,
  WithdrawInput,
} from './models/wallet.models.js';

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

interface Movement {
  fromAccountId: number | null;
  toAccountId: number | null;
  amount: Prisma.Decimal;
  idempotencyKey: string;
}

interface LockedAccount {
  id: number;
  currency: string;
}

@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  deposit(input: DepositInput) {
    return this.execute(input, null, input.accountId);
  }

  withdraw(input: WithdrawInput) {
    return this.execute(input, input.accountId, null);
  }

  transfer(input: TransferInput) {
    if (input.fromAccountId === input.toAccountId) {
      throw walletError(
        WalletErrorCode.SAME_ACCOUNT,
        'Cannot transfer to the same account',
      );
    }
    return this.execute(input, input.fromAccountId, input.toAccountId);
  }

  private async execute(
    input: DepositInput | WithdrawInput | TransferInput,
    fromAccountId: number | null,
    toAccountId: number | null,
  ): Promise<MutationResult> {
    const movement = {
      fromAccountId,
      toAccountId,
      amount: parsePositiveAmount(input.amount),
      idempotencyKey: validateKey(input.idempotencyKey),
    };

    try {
      return await this.prisma.$transaction((tx) => this.apply(tx, movement), {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 5000,
        timeout: 10000,
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;

      // The same key can race on unrelated accounts.
      if (error.code === 'P2002') {
        const existing = await this.prisma.transaction.findUnique({
          where: { idempotencyKey: movement.idempotencyKey },
        });
        if (existing) return replay(existing, movement);
      }
      const adapter = error.meta?.driverAdapterError as Error | undefined;
      const cause = adapter?.cause as { originalCode?: string } | undefined;
      if (
        error.code === 'P2034' ||
        error.code === 'P2024' ||
        cause?.originalCode === '55P03'
      ) {
        throw walletError(
          WalletErrorCode.ACCOUNT_BUSY,
          'Retry with the same idempotency key',
        );
      }
      throw error;
    }
  }

  private async apply(
    tx: Prisma.TransactionClient,
    movement: Movement,
  ): Promise<MutationResult> {
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;

    const { source, target } = await this.lockAccounts(tx, movement);
    const duplicate = await tx.transaction.findUnique({
      where: { idempotencyKey: movement.idempotencyKey },
    });
    if (duplicate) {
      return replay(duplicate, movement);
    }

    if (source && target && source.currency !== target.currency) {
      throw walletError(
        WalletErrorCode.CURRENCY_MISMATCH,
        `Cannot transfer ${source.currency} to a ${target.currency} account`,
      );
    }
    if (source) {
      // Read after locking to see the last commit.
      const [balance] = await tx.$queryRaw<AccountBalanceRow[]>(
        accountBalancesSql(Prisma.sql`a.id = ${source.id}`),
      );
      if (new Prisma.Decimal(balance.available).lt(movement.amount)) {
        throw walletError(
          WalletErrorCode.INSUFFICIENT_FUNDS,
          'Insufficient available funds',
        );
      }
    }

    const row = await tx.transaction.create({
      data: {
        accountFromId: movement.fromAccountId,
        accountToId: movement.toAccountId,
        amount: movement.amount,
        status: TransactionStatus.COMPLETED,
        idempotencyKey: movement.idempotencyKey,
      },
    });
    return { transaction: toLedgerTransaction(row), replayed: false };
  }

  private async lockAccounts(
    tx: Prisma.TransactionClient,
    { fromAccountId, toAccountId }: Movement,
  ) {
    const accountIds = [fromAccountId, toAccountId].filter((id) => id !== null);
    // Lock by ID in both directions.
    const rows = await tx.$queryRaw<LockedAccount[]>`
      SELECT id, currency FROM accounts
      WHERE id IN (${Prisma.join(accountIds)})
      ORDER BY id FOR UPDATE`;

    function account(id: number | null) {
      if (id === null) return null;
      const row = rows.find((a) => a.id === id);
      if (!row) {
        throw walletError(
          WalletErrorCode.ACCOUNT_NOT_FOUND,
          `Account ${id} not found`,
        );
      }
      return row;
    }
    return { source: account(fromAccountId), target: account(toAccountId) };
  }
}

function validateKey(key: string): string {
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw walletError(
      WalletErrorCode.BAD_USER_INPUT,
      'idempotencyKey must be 8-128 characters of letters, digits, ".", "_", ":" or "-"',
    );
  }
  return key;
}

function replay(existing: Transaction, requested: Movement): MutationResult {
  const samePayload =
    existing.accountFromId === requested.fromAccountId &&
    existing.accountToId === requested.toAccountId &&
    existing.amount.equals(requested.amount);
  if (!samePayload) {
    throw walletError(
      WalletErrorCode.IDEMPOTENCY_KEY_REUSED,
      'This idempotency key was already used for a different request',
    );
  }
  return { transaction: toLedgerTransaction(existing), replayed: true };
}

function toLedgerTransaction(row: Transaction): LedgerTransaction {
  return {
    id: row.id,
    fromAccountId: row.accountFromId,
    toAccountId: row.accountToId,
    amount: row.amount.toFixed(2),
    status: row.status,
    createdAt: row.createdAt,
  };
}
