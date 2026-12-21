import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { Logger, Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { AppResolver } from './app.resolver.js';
import { isPublicErrorCode } from './common/wallet-error.js';
import { HealthController } from './health/health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { WalletModule } from './wallet/wallet.module.js';

const logger = new Logger('GraphQL');

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      playground: false,
      plugins: [ApolloServerPluginLandingPageLocalDefault()],
      formatError: (formatted, error) => {
        if (isPublicErrorCode(formatted.extensions?.code)) {
          const { code } = formatted.extensions ?? {};
          return {
            message: formatted.message,
            path: formatted.path,
            locations: formatted.locations,
            extensions: { code },
          };
        }
        logger.error(error);
        return {
          message: 'Internal server error',
          path: formatted.path,
          extensions: { code: 'INTERNAL_SERVER_ERROR' },
        };
      },
    }),
    PrismaModule,
    WalletModule,
  ],
  controllers: [HealthController],
  providers: [AppResolver],
})
export class AppModule {}
