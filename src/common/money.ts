import { GraphQLError, GraphQLScalarType, Kind } from 'graphql';
import { Prisma } from '../generated/prisma/client.js';
import { WalletErrorCode, walletError } from './wallet-error.js';

export const MONEY_SCALE = 2;
const MAX_INTEGER_DIGITS = 16;
const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;

function parseMoney(value: unknown): string {
  if (typeof value !== 'string' || !DECIMAL_PATTERN.test(value)) {
    throw new GraphQLError('Expected a decimal string, e.g. "10.50"');
  }
  return value;
}

export const MoneyScalar = new GraphQLScalarType<string, string>({
  name: 'Money',
  description:
    'Exact decimal amount as a string with two decimals, e.g. "2500.10".',
  serialize(value: unknown): string {
    if (value instanceof Prisma.Decimal) {
      return value.toFixed(MONEY_SCALE);
    }
    if (typeof value === 'string' && DECIMAL_PATTERN.test(value)) {
      return new Prisma.Decimal(value).toFixed(MONEY_SCALE);
    }
    throw new GraphQLError('Money can only serialize decimal strings');
  },
  parseValue: parseMoney,
  parseLiteral(ast) {
    return parseMoney(ast.kind === Kind.STRING ? ast.value : undefined);
  },
});

export function parsePositiveAmount(raw: string): Prisma.Decimal {
  if (!DECIMAL_PATTERN.test(raw)) {
    throw walletError(
      WalletErrorCode.INVALID_AMOUNT,
      'Amount is not a decimal number',
    );
  }
  const amount = new Prisma.Decimal(raw);
  if (amount.lte(0)) {
    throw walletError(
      WalletErrorCode.INVALID_AMOUNT,
      'Amount must be greater than zero',
    );
  }
  if (amount.decimalPlaces() > MONEY_SCALE) {
    throw walletError(
      WalletErrorCode.INVALID_AMOUNT,
      `Amount must have at most ${MONEY_SCALE} decimal places`,
    );
  }
  if (amount.truncated().toFixed(0).length > MAX_INTEGER_DIGITS) {
    throw walletError(WalletErrorCode.INVALID_AMOUNT, 'Amount is too large');
  }
  return amount;
}
