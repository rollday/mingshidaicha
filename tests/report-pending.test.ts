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

test('推定年化只说推定，不说成实际年化', () => {
  const assumed = calculation('0.15');
  assumed.calculation.comparison = {
    method: 'simple', method_basis: 'assumed_simple', disclosed_method: 'unknown',
    quoted_apr: '0.12', computed_apr: '0.15', gap_pp: '3', exceeds_tolerance: false,
  };
  const steps = pendingSteps('check_rules', { calculation: assumed, rules: [] });
  assert.match(steps[0]!.detail, /按单利年化推定约 15\.00%，口径待确认/);
  assert.doesNotMatch(steps[0]!.detail, /实际年化/);

  const unknown = calculation(null);
  const pending = pendingSteps('check_rules', { calculation: unknown, rules: [] });
  assert.match(pending[0]!.detail, /年化口径待确认/);
});

test('缺件不计入等待页的待核实数量', () => {
  const missing = { ...rule('R03', 'insufficient_data'), pending_group: 'missing_disclosure_doc' as const };
  const steps = pendingSteps('write_report', {
    calculation: calculation('0.12'),
    rules: [rule('R07', 'triggered'), rule('R02', 'insufficient_data'), missing],
  });
  assert.match(steps[1]!.detail, /待核实 1 项/);
  assert.match(steps[1]!.detail, /另有 1 项需补传明示表/);
});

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

test('check_rules 阶段尚未收到 checked 时不误闪无法核算', () => {
  const beforeChecked = pendingSteps('check_rules', null);
  assert.equal(beforeChecked[0]!.done, true);
  assert.doesNotMatch(beforeChecked[0]!.detail, /暂不足以完成成本核算/);
  assert.match(beforeChecked[0]!.detail, /正在汇总结果/);

  const checkedUnavailable = pendingSteps('check_rules', { calculation: null, rules: [rule('R03', 'triggered')] });
  assert.equal(checkedUnavailable[0]!.done, true);
  assert.match(checkedUnavailable[0]!.detail, /当前材料暂不足以完成成本核算/);

  const movedToReportUnavailable = pendingSteps('write_report', null);
  assert.match(movedToReportUnavailable[0]!.detail, /当前材料暂不足以完成成本核算/);
});
