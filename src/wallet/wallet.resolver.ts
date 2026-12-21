import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { WalletErrorCode, walletError } from '../common/wallet-error.js';
import { LedgerService } from './ledger.service.js';
import {
  DepositInput,
  MutationResult,
  TransferInput,
  User,
  WithdrawInput,
} from './models/wallet.models.js';
import { WalletQueryService } from './wallet-query.service.js';

@Resolver(() => User)
export class WalletResolver {
  constructor(
    private readonly queries: WalletQueryService,
    private readonly ledger: LedgerService,
  ) {}

  @Query(() => User, {
    nullable: true,
    description:
      'Exact, case-sensitive name match; null when no such user exists.',
  })
  user(@Args('name') name: string): Promise<User | null> {
    if (!name) {
      throw walletError(WalletErrorCode.BAD_USER_INPUT, 'name is required');
    }
    return this.queries.getUser(name);
  }

  @Mutation(() => MutationResult)
  deposit(@Args('input') input: DepositInput): Promise<MutationResult> {
    return this.ledger.deposit(input);
  }

  @Mutation(() => MutationResult)
  withdraw(@Args('input') input: WithdrawInput): Promise<MutationResult> {
    return this.ledger.withdraw(input);
  }

  @Mutation(() => MutationResult)
  transfer(@Args('input') input: TransferInput): Promise<MutationResult> {
    return this.ledger.transfer(input);
  }
}
