import { GraphQLError } from 'graphql';

export enum WalletErrorCode {
  BAD_USER_INPUT = 'BAD_USER_INPUT',
  INVALID_AMOUNT = 'INVALID_AMOUNT',
  ACCOUNT_NOT_FOUND = 'ACCOUNT_NOT_FOUND',
  SAME_ACCOUNT = 'SAME_ACCOUNT',
  CURRENCY_MISMATCH = 'CURRENCY_MISMATCH',
  INSUFFICIENT_FUNDS = 'INSUFFICIENT_FUNDS',
  IDEMPOTENCY_KEY_REUSED = 'IDEMPOTENCY_KEY_REUSED',
  ACCOUNT_BUSY = 'ACCOUNT_BUSY',
}

const PUBLIC_CODES = new Set<string>([
  ...Object.values(WalletErrorCode),
  'GRAPHQL_PARSE_FAILED',
  'GRAPHQL_VALIDATION_FAILED',
  'BAD_REQUEST',
  'PERSISTED_QUERY_NOT_FOUND',
]);

export function walletError(
  code: WalletErrorCode,
  message: string,
): GraphQLError {
  return new GraphQLError(message, { extensions: { code } });
}

export function isPublicErrorCode(code: unknown): boolean {
  return typeof code === 'string' && PUBLIC_CODES.has(code);
}
