import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeStepIndex, pendingSteps } from '../frontend/src/lib/report-pending.ts';
import { gradeRule } from '../shared/rule-policy.ts';
import type { LoanResult, RuleResult } from '../src/domain.ts';

const rule = (rule_id: string, status: RuleResult['status']): RuleResult => ({
  rule_id, title: rule_id, status, reason: '', action: '', citation: null, evidence_ids: [],
  ...gradeRule('disclosure', status),
  ...(status === 'insufficient_data' ? { pending_group: 'substantive' as const } : {}),
});

function calculation(computed: string | null): LoanResult {
  return {
    input: {},
    calculation: {
      cashflows: [], nominal_apr: null, effective_apr: null, simple_apr: null, xirr_apr: null,
      comparison: { method: 'effective', quoted_apr: '0.12', computed_apr: computed, gap_pp: computed ? '0' : null, exceeds_tolerance: false },
    },
    summary: { principal: '10000', disbursed: '10000', total_repayment: '10800', total_additional_fees: '0', total_payment: '10800', total_cost: '800' },
    fee_totals: [],
  } as unknown as LoanResult;
}

test('等待页三步只由已推送的状态驱动，不新增请求', () => {
  const start = pendingSteps('calculate', null);
  assert.deepEqual(start.map((step) => step.done), [false, false, false]);
  assert.equal(activeStepIndex(start), 0);
  assert.match(start[0]!.detail, /正在按确认的本金/);

  const afterCalculation = pendingSteps('check_rules', { calculation: calculation('0.25'), rules: [] });
  assert.deepEqual(afterCalculation.map((step) => step.done), [true, false, false]);
  assert.equal(activeStepIndex(afterCalculation), 1);
  assert.match(afterCalculation[0]!.detail, /实际年化约 25\.00%/);
  assert.match(afterCalculation[1]!.detail, /正在逐条对照检查项/);

  const afterRules = pendingSteps('write_report', {
    calculation: calculation(null),
    rules: [rule('R01', 'triggered'), rule('R02', 'insufficient_data')],
  });
  assert.deepEqual(afterRules.map((step) => step.done), [true, true, false]);
  assert.equal(activeStepIndex(afterRules), 2);
  assert.match(afterRules[0]!.detail, /年化口径待确认/);
  assert.match(afterRules[1]!.detail, /已核对 2 项：已确认 1 项，待核实 1 项/);
  assert.match(afterRules[2]!.detail, /正在把结论写成看得懂的话/);
});
