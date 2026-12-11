import assert from 'node:assert/strict';
import test from 'node:test';
import { isExternalUnspecifiedFee } from '../shared/fee-status.ts';

test('未载明金额的另签协议费用才算外部未载明', () => {
  assert.equal(isExternalUnspecifiedFee({ pricing_status: 'external_unspecified', amount: null }), true);
  assert.equal(isExternalUnspecifiedFee({ pricing_status: 'external_unspecified' }), true);
  assert.equal(isExternalUnspecifiedFee({ pricing_status: 'external_unspecified', amount: '100.00' }), false);
  assert.equal(isExternalUnspecifiedFee({ pricing_status: 'included', amount: null }), false);
  assert.equal(isExternalUnspecifiedFee({ amount: null }), false);
});
