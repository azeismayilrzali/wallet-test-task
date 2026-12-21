import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MoneyScalar, parsePositiveAmount } from '../../src/common/money.js';
import { Prisma } from '../../src/generated/prisma/client.js';

describe('money', () => {
  it('parses positive amounts with up to two decimals exactly', () => {
    assert.equal(parsePositiveAmount('0.1').toFixed(2), '0.10');
    assert.equal(
      parsePositiveAmount('9999999999999999.99').toFixed(2),
      '9999999999999999.99',
    );
    const sum = parsePositiveAmount('0.10').plus(parsePositiveAmount('0.20'));
    assert.ok(sum.equals(parsePositiveAmount('0.30')));
  });

  it('rejects instead of rounding', () => {
    for (const raw of ['0', '-0.01', '0.001', '10000000000000000', 'abc']) {
      assert.throws(() => parsePositiveAmount(raw), raw);
    }
  });

  it('serializes with two decimals and refuses JS numbers', () => {
    assert.equal(
      MoneyScalar.serialize(new Prisma.Decimal('2500.1')),
      '2500.10',
    );
    assert.equal(MoneyScalar.serialize('-0.5'), '-0.50');
    assert.throws(() => MoneyScalar.serialize(0.1));
    assert.throws(() => MoneyScalar.parseValue(0.1));
  });
});
