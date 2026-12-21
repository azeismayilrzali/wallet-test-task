import {
  Field,
  InputType,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { TransactionStatus } from '../../generated/prisma/enums.js';
import { MoneyScalar } from '../../common/money.js';

registerEnumType(TransactionStatus, { name: 'TransactionStatus' });

@ObjectType()
export class AccountTransaction {
  @Field(() => Int)
  id!: number;

  @Field(() => MoneyScalar, {
    description: 'Positive for credits, negative for debits.',
  })
  amount!: string;

  @Field()
  createdAt!: Date;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => Int, { nullable: true })
  parentId!: number | null;
}

@ObjectType()
export class Account {
  @Field(() => Int)
  id!: number;

  @Field()
  currency!: string;

  @Field(() => MoneyScalar, {
    description: 'Settled: sum of COMPLETED movements.',
  })
  balance!: string;

  @Field(() => MoneyScalar, {
    description:
      'Balance minus the uncaptured part of outgoing HELD reservations.',
  })
  available!: string;

  @Field(() => [AccountTransaction], {
    description: 'Latest 100 settled entries.',
  })
  transactions!: AccountTransaction[];
}

@ObjectType()
export class MonthlyStat {
  @Field({ description: 'UTC calendar month, YYYY-MM.' })
  month!: string;

  @Field()
  currency!: string;

  @Field(() => MoneyScalar)
  income!: string;

  @Field(() => MoneyScalar)
  expense!: string;

  @Field(() => Int, {
    description: 'Transactions counted in income or expense.',
  })
  count!: number;
}

@ObjectType()
export class User {
  @Field(() => Int)
  id!: number;

  @Field()
  name!: string;

  @Field(() => [Account])
  accounts!: Account[];

  @Field(() => [MonthlyStat])
  monthlyStats!: MonthlyStat[];
}

@ObjectType()
export class LedgerTransaction {
  @Field(() => Int)
  id!: number;

  @Field(() => Int, { nullable: true })
  fromAccountId!: number | null;

  @Field(() => Int, { nullable: true })
  toAccountId!: number | null;

  @Field(() => MoneyScalar)
  amount!: string;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field()
  createdAt!: Date;
}

@ObjectType()
export class MutationResult {
  @Field(() => LedgerTransaction)
  transaction!: LedgerTransaction;

  @Field({
    description: 'True for a replayed request.',
  })
  replayed!: boolean;
}

@InputType()
class MoneyInput {
  @Field(() => MoneyScalar)
  amount!: string;

  @Field({
    description:
      'Client-generated key (e.g. a UUID), 8-128 chars of [A-Za-z0-9._:-].',
  })
  idempotencyKey!: string;
}

@InputType()
export class DepositInput extends MoneyInput {
  @Field(() => Int)
  accountId!: number;
}

@InputType()
export class WithdrawInput extends MoneyInput {
  @Field(() => Int)
  accountId!: number;
}

@InputType()
export class TransferInput extends MoneyInput {
  @Field(() => Int)
  fromAccountId!: number;

  @Field(() => Int)
  toAccountId!: number;
}
