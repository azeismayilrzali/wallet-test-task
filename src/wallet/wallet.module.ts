import { Module } from '@nestjs/common';
import { LedgerService } from './ledger.service.js';
import { WalletQueryService } from './wallet-query.service.js';
import { WalletResolver } from './wallet.resolver.js';

@Module({
  providers: [WalletResolver, WalletQueryService, LedgerService],
})
export class WalletModule {}
