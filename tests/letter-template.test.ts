import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditReport } from '../frontend/src/types/audit.ts';
import { buildLetter, feeSavingEstimate, formatMoney, formatPercent } from '../frontend/src/lib/letter-template.ts';

function report(overrides: { additional?: string } = {}): AuditReport {
  return {
    facts: {
      lender: { name: '广州银行股份有限公司' },
      loan: { principal: '10000', term_periods: 12, period_payment: '888.49' },
    },
    calculation: {
      summary: { total_repayment: '10661.88', total_additional_fees: overrides.additional ?? '600', total_payment: '11261.88' },
      calculation: { nominal_apr: '0.12', comparison: { quoted_apr: '0.12', computed_apr: '0.2253', gap_pp: '10.53' } },
    },
    rules: [
      { rule_id: 'R02', title: '自算与标注差异', reason: '按同一口径重算后与标注相差较大。', action: '向机构核实口径。', status: 'triggered' },
      { rule_id: 'R03', title: '正常履约费用未明示', reason: '明示表未列明担保费标准。', action: '索取担保合同。', status: 'insufficient_data', pending_group: 'substantive' },
      { rule_id: 'R06', title: '本次材料未覆盖的例行项', reason: '材料未覆盖。', action: '补充材料。', status: 'insufficient_data', pending_group: 'not_covered' },
    ],
    evidence: [{ quote: '正常履约年化综合融资成本 11.71%（按现金流年化，单利口径）' }],
    generated_at: '2026-12-11T10:00:00.000Z',
  } as unknown as AuditReport;
}

test('格式函数只做展示，不改数值', () => {
  assert.equal(formatMoney('1234567.5'), '1,234,567.50');
  assert.equal(formatMoney('-600'), '-600.00');
  assert.equal(formatMoney(null), '—');
  assert.equal(formatPercent('0.2253'), '22.53%');
  assert.equal(formatPercent(null), '—');
});

test('书面核实函只重述报告结论，不泄露内部规则编号', () => {
  const letter = buildLetter(report(), 'verify', { today: '2026-12-11', applicant: '张三' });
  assert.match(letter, /关于核实贷款综合融资成本的书面函/);
  assert.match(letter, /致：广州银行股份有限公司/);
  assert.match(letter, /合同本金：10,000\.00 元/);
  assert.match(letter, /合同或明示表标注的年化：12\.00%/);
  assert.match(letter, /按材料重算的年化：22\.53%/);
  assert.match(letter, /两者相差：10\.53 个百分点/);
  assert.match(letter, /自算与标注差异/);
  assert.match(letter, /正常履约费用未明示/);
  // 未覆盖项不进函件，避免把“没查”写成“有问题”。
  assert.equal(letter.includes('本次材料未覆盖的例行项'), false);
  // 内部编号不得出现在交给机构看的文字里。
  assert.equal(/R0\d/.test(letter), false);
  assert.match(letter, /日期：2026-12-11/);
});

test('监管反馈版把诉求改成核查与书面答复', () => {
  const letter = buildLetter(report(), 'complaint', { today: '2026-12-11' });
  assert.match(letter, /12378/);
  assert.match(letter, /请求核实该笔贷款综合融资成本/);
  assert.equal(letter.includes('请书面说明上述年化成本的计算口径'), false);
});

test('表外费用测算只用已有数字，没有费用就不给结论', () => {
  const saving = feeSavingEstimate(report());
  assert(saving);
  assert.equal(saving!.saving, '600');
  assert.equal(saving!.principal_only, '0.12');
  assert.equal(saving!.with_fees, '0.2253');
  assert.equal(feeSavingEstimate(report({ additional: '0' })), null);
});
