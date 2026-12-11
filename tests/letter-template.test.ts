import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditReport } from '../frontend/src/types/audit.ts';
import { buildLetter, feeSavingEstimate, shanghaiDate } from '../frontend/src/lib/letter-template.ts';
import { decimal, percent } from '../frontend/src/lib/format.ts';

/** 与真实后端输出一致：nominal_apr 本身就是“含全部已确认费用”的 22.53%。 */
function report(overrides: { saving?: string; excluded?: boolean; provisional?: boolean } = {}): AuditReport {
  const excluded = overrides.excluded ?? false;
  return {
    facts: {
      lender: { name: '广州银行股份有限公司' },
      loan: { principal: '10000', term_periods: 12, period_payment: '888.49' },
    },
    calculation: {
      summary: { total_repayment: '10661.88', total_additional_fees: overrides.saving ?? '600', total_payment: '11261.88' },
      calculation: {
        nominal_apr: '0.225286669502280324793577035541612510212631453164447557930096',
        comparison: {
          quoted_apr: '0.12',
          computed_apr: '0.225286669502280324793577035541612510212631453164447557930096',
          gap_pp: '10.5286669502280324793577035541612510212631453164447557930096',
          method: 'nominal',
          method_basis: overrides.provisional ? 'assumed_simple' : 'explicit',
          status: overrides.provisional ? 'provisional' : 'complete',
        },
      },
      excluded_unspecified_fees: excluded ? [{ id: 'guarantee', name: '委托担保费', payee: null }] : [],
      without_undisclosed_fees: overrides.saving === '0' ? null : {
        fee_names: ['服务费'],
        saving_total: overrides.saving ?? '600',
        method: 'nominal',
        apr_with_fees: '0.225286669502280324793577035541612510212631453164447557930096',
        apr_without_fees: '0.12',
      },
    },
    rules: [
      { rule_id: 'R02', title: '自算与标注差异', reason: '按同一口径重算后与标注相差较大。', action: '向机构核实口径。', status: 'triggered', pending_group: undefined },
      { rule_id: 'R03', title: '正常履约费用未明示', reason: '明示表未列明担保费标准。', action: '索取担保合同。', status: 'insufficient_data', pending_group: 'substantive' },
      { rule_id: 'R06', title: '本次材料未覆盖的例行项', reason: '材料未覆盖。', action: '补充材料。', status: 'insufficient_data', pending_group: 'not_covered' },
      { rule_id: 'R01', title: '缺明示表挂起项', reason: '未上传明示表。', action: '补传明示表。', status: 'insufficient_data', pending_group: 'missing_disclosure_doc' },
    ],
    evidence: [
      { quote: '正常履约年化综合融资成本 11.71%（按现金流年化，单利口径）' },
      { quote: '正常履约年化综合融资成本 11.71%（按现金流年化，单利口径）' },
    ],
    generated_at: '2026-12-11T10:00:00.000Z',
  } as unknown as AuditReport;
}

test('格式化直接复用 format.ts，不经过 Number', () => {
  assert.equal(decimal('1234567.5'), '1,234,567.50');
  assert.equal(percent('0.2253'), '22.53%');
  assert.equal(percent(null), '—');
  assert.match(shanghaiDate(new Date('2026-12-10T17:30:00Z')), /^2026-12-11$/);
});

test('书面核实函：差额两位小数、口径写明、内部编号不泄漏', () => {
  const letter = buildLetter(report(), 'verify', { today: '2026-12-11', applicant: '张三' });
  assert.match(letter, /关于核实贷款综合融资成本的书面函/);
  assert.match(letter, /致：广州银行股份有限公司/);
  assert.match(letter, /合同本金：10,000\.00 元/);
  assert.match(letter, /合同或明示表标注的年化：12\.00%/);
  assert.match(letter, /按材料重算的年化：22\.53%（按披露口径（名义年化）重算）/);
  assert.match(letter, /两者相差：10\.53 个百分点/);
  // 60 位精度的原始 gap 不允许出现在函件里。
  assert.equal(letter.includes('10.5286669'), false);
  assert.match(letter, /自算与标注差异/);
  // 缺件项与未覆盖项不进对外函件。
  assert.equal(letter.includes('缺明示表挂起项'), false);
  assert.equal(letter.includes('本次材料未覆盖的例行项'), false);
  assert.equal(/R0\d/.test(letter), false);
});

test('按单利推定与未载明费用都必须写明，不能当成确定结论', () => {
  const provisional = buildLetter(report({ provisional: true }), 'verify', { today: '2026-12-11' });
  assert.match(provisional, /按单利推定，披露口径待确认/);

  const withExcluded = buildLetter(report({ excluded: true }), 'verify', { today: '2026-12-11' });
  assert.match(withExcluded, /未包含合同提及但未载明金额的费用（委托担保费），真实综合成本只会更高/);
});

test('同一段原文只引一次', () => {
  const letter = buildLetter(report(), 'verify', { today: '2026-12-11' });
  assert.equal(letter.split('正常履约年化综合融资成本 11.71%').length - 1, 1);
});

test('监管反馈版抬头是监管机构，诉求不预设违法或多收', () => {
  const letter = buildLetter(report(), 'complaint', { today: '2026-12-11' });
  assert.match(letter, /致：国家金融监督管理总局（12378 金融消费者投诉维权热线）/);
  assert.match(letter, /涉及机构：广州银行股份有限公司/);
  assert.equal(letter.includes('致：广州银行股份有限公司'), false);
  assert.match(letter, /对不符合披露或收费规定的情形，请依法处理/);
  assert.equal(letter.includes('多收取的费用'), false);
  // 抬头已改成监管机构，落款前也不能再对着“贵机构”说话。
  assert.equal(letter.includes('贵机构'), false);
  assert.match(letter, /如与涉及机构记录不一致，请以核查结果及机构书面说明为准/);
});

test('表外费用测算只读后端对照结果，没有就不给数字', () => {
  const saving = feeSavingEstimate(report());
  assert(saving);
  assert.equal(saving!.saving, '600');
  assert.equal(saving!.with_all_fees!.slice(0, 8), '0.225286');
  assert.equal(saving!.without_undisclosed, '0.12');
  assert.equal(saving!.method, 'nominal');
  assert.deepEqual(saving!.fee_names, ['服务费']);
  assert.equal(feeSavingEstimate(report({ saving: '0' })), null);
});
