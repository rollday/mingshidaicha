import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caseFactsSchema } from '../src/domain.ts';
import { validateCaseFacts } from '../frontend/src/lib/validate-facts.ts';

/** 同一批输入分别喂给服务端 schema 与前端零依赖校验，结论必须一致。 */
function compare(input: unknown) {
  const zod = caseFactsSchema.safeParse(input);
  const front = validateCaseFacts(input);
  assert.equal(front.success, zod.success, `结论不一致：${JSON.stringify(input)}`);
  if (zod.success && front.success) assert.deepEqual(front.data, zod.data);
  return front;
}

const full = {
  borrower: { is_student: true, purpose: '培训' },
  lender: { name: '某银行', type: 'bank', licensed: true, internet_consumer_loan: false, internet_assisted: null },
  loan: {
    principal: '10000', disbursed: '9800', term_periods: 12, periods_per_year: 12,
    repay_method: 'equal_installment', period_payment: '888.49', nominal_apr: '0.12', start_date: '2026-09-01',
  },
  repayments: [{ amount: '888.49', period: 1 }, { amount: '888.49', date: '2026-10-01' }],
  fees: [{
    id: 'fee-1', name: '服务费', amount: '50', timing: 'per_period', period: null,
    payee: '某平台', payee_type: 'platform', in_disclosure: false, included_in_cashflows: false,
    included_in_disclosed_cost: false, contingent: false, pricing_status: 'stated',
  }],
  disclosure: { present: true, quoted_apr: '0.12', quoted_method: 'nominal', items_complete: true, contingent_disclosed: true },
  funds_to: 'borrower',
  marketing_phrases: ['低息', '秒到账'],
};

test('合法事实：默认值、可空字段与嵌套对象结果与服务端 schema 完全一致', () => {
  const parsed = compare(full);
  assert(parsed.success);
  // 空对象走默认值，同样必须一致。
  const empty = compare({});
  assert(empty.success);
  assert.deepEqual(empty.data.loan, { principal: null, disbursed: null, term_periods: null, periods_per_year: 12, repay_method: 'unknown', period_payment: null, nominal_apr: null, start_date: null });
});

test('多余键：顶层与费用条目都要拒绝', () => {
  assert.equal(compare({ ...full, extra: 1 }).success, false);
  compare({ ...full, fees: [{ ...full.fees[0], surprise: true }] });
  compare({ ...full, loan: { ...full.loan, apr: '0.2' } });
});

test('金额与范围：非法十进制、负数、超范围期数都拒绝', () => {
  compare({ ...full, loan: { ...full.loan, principal: '-1' } });
  compare({ ...full, loan: { ...full.loan, principal: 10000 } });
  compare({ ...full, loan: { ...full.loan, principal: '1e5' } });
  compare({ ...full, loan: { ...full.loan, term_periods: 0 } });
  compare({ ...full, loan: { ...full.loan, term_periods: 601 } });
  compare({ ...full, loan: { ...full.loan, periods_per_year: 367 } });
  compare({ ...full, fees: [{ ...full.fees[0], period: 601 }] });
});

test('类型与枚举：布尔必须是布尔、枚举值必须存在、日期必须 YYYY-MM-DD', () => {
  compare({ ...full, borrower: { is_student: 'true' } });
  compare({ ...full, lender: { ...full.lender, type: 'bank_of_nowhere' } });
  compare({ ...full, fees: [{ ...full.fees[0], timing: 'weekly' }] });
  compare({ ...full, fees: [{ ...full.fees[0], pricing_status: 'unknown_future' }] });
  compare({ ...full, loan: { ...full.loan, start_date: '2026/09/01' } });
  compare({ ...full, repayments: [{ amount: 888 }] });
  compare({ ...full, repayments: [{ amount: '1', period: 0 }] });
  // 服务端 repayments[].date 是 optional 而非 nullable：显式 null 必须拒收，前后端一致。
  compare({ ...full, repayments: [{ amount: '100', date: null }] });
  // 服务端 fees[].id 是 min(1).max(80)：空字符串必须拒收。
  compare({ ...full, fees: [{ ...full.fees[0], id: '' }] });
});

test('数组上限与空值：费用最多 50 条、营销话术最多 30 条，null 视为未填写', () => {
  compare({ ...full, fees: Array.from({ length: 51 }, (_, index) => ({ ...full.fees[0], id: `f-${index}` })) });
  compare({ ...full, marketing_phrases: Array.from({ length: 31 }, () => '低息') });
  const parsed = compare({ ...full, loan: { ...full.loan, principal: null, start_date: null } });
  assert(parsed.success);
});

test('错误信息带路径，确认页能直接展示', () => {
  const result = validateCaseFacts({ ...full, loan: { ...full.loan, principal: 'abc' } });
  assert.equal(result.success, false);
  if (!result.success) {
    assert.deepEqual(result.error.issues[0]?.path, ['loan', 'principal']);
    assert.match(result.error.issues[0]!.message, /十进制/);
  }
});
