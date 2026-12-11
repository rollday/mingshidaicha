import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRules } from '../src/rules.ts';
import type { CaseFacts, Evidence, LoanResult } from '../src/domain.ts';

const baseFacts: CaseFacts = {
  borrower: { is_student: false, purpose: 'personal consumption' },
  lender: { name: 'Example Bank', type: 'bank', licensed: true, internet_consumer_loan: true, internet_assisted: null },
  loan: {
    principal: '10000', disbursed: '10000', term_periods: 12, periods_per_year: 12,
    repay_method: 'equal_installment', period_payment: '900', nominal_apr: '0.1', start_date: '2026-08-01',
  },
  repayments: [],
  fees: [],
  disclosure: { present: true, quoted_apr: '0.1', quoted_method: 'effective', items_complete: true, contingent_disclosed: true },
  funds_to: 'borrower',
  marketing_phrases: ['按合同约定还款'],
};

function loanResult(exceeds: boolean | null): LoanResult {
  return {
    input: {},
    calculation: {
      cashflows: [], nominal_apr: null, effective_apr: null, simple_apr: null, xirr_apr: null,
      comparison: { method: 'effective', quoted_apr: '0.1', computed_apr: '0.1', gap_pp: '0', exceeds_tolerance: exceeds },
    },
    summary: { principal: '10000', disbursed: '10000', total_repayment: '10800', total_additional_fees: '0', total_payment: '10800', total_cost: '800' },
    fee_totals: [],
  };
}

function run(facts: CaseFacts = baseFacts, result: LoanResult | null = loanResult(false), evidence: Evidence[] = [], as_of?: string) {
  return evaluateRules(facts, result, evidence, as_of ? { as_of } : undefined);
}

function byId(rows: ReturnType<typeof evaluateRules>, id: string) {
  const found = rows.find((row) => row.rule_id === id);
  assert.ok(found, `missing ${id}`);
  return found;
}

test('returns all ten deterministic rules for a complete, non-flagged case', () => {
  const rows = run();
  assert.equal(rows.length, 10);
  assert.deepEqual(rows.map((row) => row.rule_id), Array.from({ length: 10 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`));
  assert.equal(rows.some((row) => row.status === 'triggered'), false);
  assert.equal(byId(rows, 'R01').status, 'not_triggered');
  assert.equal(byId(rows, 'R03').status, 'not_triggered');
  assert.equal(byId(rows, 'R06').status, 'not_triggered');
  assert.equal(byId(rows, 'R08').status, 'not_applicable');
  assert.equal(byId(rows, 'R09').status, 'not_triggered');
});

test('flags a confirmed omitted normal fee but does not treat contingent costs as normal fees', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    fees: [
      { id: 'fee-1', name: '服务费', amount: '100', timing: 'upfront', period: null, payee: 'Partner', payee_type: 'other', in_disclosure: false, included_in_cashflows: true, contingent: false, included_in_disclosed_cost: null },
      { id: 'fee-2', name: '逾期罚息', amount: '20', timing: 'unknown', period: null, payee: 'Lender', payee_type: 'lender', in_disclosure: false, included_in_cashflows: false, contingent: true, included_in_disclosed_cost: null },
    ],
  };
  const rows = run(facts);
  assert.equal(byId(rows, 'R03').status, 'triggered');
  assert.equal(byId(rows, 'R04').status, 'not_triggered');
  assert.equal(byId(rows, 'R10').status, 'not_triggered');
});

test('R06 triggers only when all three student microloan conditions are true', () => {
  const studentLoan: CaseFacts = {
    ...baseFacts,
    borrower: { is_student: true, purpose: 'tuition' },
    lender: { name: 'Example Microloan', type: 'microloan', licensed: true, internet_consumer_loan: true, internet_assisted: null },
  };
  assert.equal(byId(run(studentLoan), 'R06').status, 'triggered');
  assert.equal(byId(run({ ...studentLoan, lender: { ...studentLoan.lender, internet_consumer_loan: false } }), 'R06').status, 'not_triggered');
  assert.equal(byId(run({ ...studentLoan, lender: { ...studentLoan.lender, internet_consumer_loan: null, internet_assisted: null } }), 'R06').status, 'insufficient_data');
});

test('does not apply provisions before their effective date and respects as_of', () => {
  const preEffective = { ...baseFacts, loan: { ...baseFacts.loan, start_date: '2025-09-30' } };
  assert.equal(byId(run(preEffective), 'R01').status, 'not_applicable');
  assert.equal(byId(run(preEffective), 'R05').status, 'not_applicable');
  assert.equal(byId(run(baseFacts, loanResult(false), [], '2026-07-31'), 'R01').status, 'not_applicable');
  assert.equal(byId(run(baseFacts, loanResult(false), [], '2026-07-31'), 'R06').status, 'not_triggered');
});

test('unknown facts remain insufficient rather than passing', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    lender: { name: null, type: 'unknown', licensed: null, internet_consumer_loan: null, internet_assisted: null },
    borrower: { is_student: null, purpose: 'unknown' },
    loan: { ...baseFacts.loan, start_date: null },
    disclosure: { present: null, quoted_apr: null, quoted_method: 'unknown', items_complete: null, contingent_disclosed: null },
    funds_to: 'unknown',
    marketing_phrases: [],
  };
  const rows = run(facts, null);
  for (const id of ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08', 'R10']) {
    assert.equal(byId(rows, id).status, 'insufficient_data', id);
  }
  // 没有营销材料时不再挂成“待核实”，而是明确不适用，避免污染待核对计数。
  assert.equal(byId(rows, 'R09').status, 'not_applicable');
  assert.match(byId(rows, 'R09').reason, /未提供营销宣传页面/);
});

test('pending checks are split by cause so missing documents do not flood the list', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    lender: { name: null, type: 'unknown', licensed: null, internet_consumer_loan: null, internet_assisted: null },
    borrower: { is_student: null, purpose: 'unknown' },
    disclosure: { present: null, quoted_apr: null, quoted_method: 'unknown', items_complete: null, contingent_disclosed: null },
    funds_to: 'unknown',
    marketing_phrases: [],
  };
  const rows = run(facts, null);
  // 缺明示表导致的挂起：合并成一张补件卡，不逐条刷屏；R02 属口径未知，始终逐项核实。
  for (const id of ['R01', 'R03', 'R04', 'R10']) assert.equal(byId(rows, id).pending_group, 'missing_disclosure_doc', id);
  assert.equal(byId(rows, 'R02').pending_group, 'substantive');
  // 关键事实未知：仍需逐项核实。
  for (const id of ['R06', 'R07', 'R08']) assert.equal(byId(rows, id).pending_group, 'substantive', id);
  // 已确认的规则不带待核分类。
  assert.equal(byId(rows, 'R09').pending_group, undefined);
});

test('R02 stays substantive when the disclosure table exists but the APR is unstated', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    disclosure: { present: true, quoted_apr: null, quoted_method: 'unknown', items_complete: true, contingent_disclosed: null },
  };
  const row = byId(run(facts, null), 'R02');
  assert.equal(row.status, 'insufficient_data');
  // 明示表不缺，只是没写年化：不能进“缺少明示表”的补件卡。
  assert.equal(row.pending_group, 'substantive');
});

test('bank-only material marks R05 as not covered instead of a pending suspicion', () => {
  const rows = run({ ...baseFacts, fees: [] });
  const row = byId(rows, 'R05');
  assert.equal(row.status, 'insufficient_data');
  assert.equal(row.pending_group, 'not_covered');
  assert.match(row.reason, /未见平台或第三方收款线索/);
});

test('a fee priced only in a separate agreement never red-flags an unchecked disclosure table', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    fees: [{
      id: 'guarantee', name: '委托担保费', amount: null, timing: 'per_period', period: null,
      payee: '某担保公司', payee_type: 'guarantor', in_disclosure: null, included_in_cashflows: false,
      included_in_disclosed_cost: null, contingent: false, pricing_status: 'external_unspecified',
    }],
  };
  const rows = run(facts);
  // 没确认“未列入明示表”就不能判禁止性红牌，只能转实质待核，且不能被缺件卡吞掉。
  assert.equal(byId(rows, 'R03').status, 'insufficient_data');
  assert.equal(byId(rows, 'R03').pending_group, 'substantive');
  assert.match(byId(rows, 'R03').reason, /另行签署的协议/);
  assert.match(byId(rows, 'R03').reason, /需核对明示表/);
  // 是否计入披露成本尚未确认：只能算实质待核，不能写成已确认未计入。
  assert.equal(byId(rows, 'R04').status, 'insufficient_data');
  assert.equal(byId(rows, 'R04').pending_group, 'substantive');
  assert.match(byId(rows, 'R04').reason, /待核实/);
  // 明示表在手上且未见缺项时，不能凭“另签协议”反推明示表缺项，只能实质待核。
  assert.equal(byId(rows, 'R01').status, 'insufficient_data');
  assert.equal(byId(rows, 'R01').pending_group, 'substantive');
  assert.match(byId(rows, 'R01').reason, /另行签署的协议/);
});

test('a separately priced fee stays visible when the disclosure table itself was not supplied', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    disclosure: { ...baseFacts.disclosure, present: null, items_complete: null },
    fees: [{
      id: 'guarantee', name: '委托担保费', amount: null, timing: 'per_period', period: null,
      payee: '某担保公司', payee_type: 'guarantor', in_disclosure: null, included_in_cashflows: false,
      included_in_disclosed_cost: null, contingent: false, pricing_status: 'external_unspecified',
    }],
  };
  const rows = run(facts);
  // 高危外部费用不能被“缺少明示表”合并卡吞掉，必须留在实质待核区。
  for (const id of ['R01', 'R03', 'R04']) {
    assert.equal(byId(rows, id).status, 'insufficient_data', id);
    assert.equal(byId(rows, id).pending_group, 'substantive', id);
  }
  assert.equal(byId(rows, 'R03').status === 'triggered', false);
});

test('an on-file disclosure table only becomes a real gap when the missing item is confirmed', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    fees: [{
      id: 'guarantee', name: '委托担保费', amount: null, timing: 'per_period', period: null,
      payee: '某担保公司', payee_type: 'guarantor', in_disclosure: true, included_in_cashflows: false,
      included_in_disclosed_cost: true, contingent: false, pricing_status: 'external_unspecified',
    }],
  };
  // 明示表已在手、但“项目是否齐全”尚未确认为否：只能实质待核，不能判命中。
  const pending = byId(run(facts), 'R01');
  assert.equal(pending.status, 'insufficient_data');
  assert.equal(pending.pending_group, 'substantive');
  // 明确确认漏项（items_complete=false）后，才是可判定的披露缺项。
  const confirmed = byId(run({ ...facts, disclosure: { ...facts.disclosure, items_complete: false } }), 'R01');
  assert.equal(confirmed.status, 'triggered');
  // 已确认计入披露成本的增信费用不再算 R04 问题。
  assert.equal(byId(run(facts), 'R04').status, 'not_triggered');
});

test('filling in the amount stops the "amount not stated" wording even if the flag lingers', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    fees: [{
      id: 'guarantee', name: '委托担保费', amount: '120', timing: 'per_period', period: null,
      payee: '某担保公司', payee_type: 'guarantor', in_disclosure: true, included_in_cashflows: false,
      included_in_disclosed_cost: true, contingent: false, pricing_status: 'external_unspecified',
    }],
  };
  const rows = run(facts);
  assert.equal(byId(rows, 'R01').status, 'not_triggered');
  assert.equal(byId(rows, 'R03').status, 'not_triggered');
  assert.equal(byId(rows, 'R04').status, 'not_triggered');
  assert.doesNotMatch(byId(rows, 'R03').reason, /未载明/);
});

test('R02 confirms an unknown-method gap only when the conservative bound still exceeds tolerance', () => {
  const bound = loanResult(true);
  bound.calculation.comparison = {
    method: 'nominal', method_basis: 'method_invariant_bound', disclosed_method: 'unknown',
    method_label: '口径无关下界', quoted_apr: '0.12', computed_apr: '0.2253', gap_pp: '10.53', exceeds_tolerance: true,
  };
  const row = byId(run(baseFacts, bound), 'R02');
  assert.equal(row.status, 'triggered');
  assert.match(row.reason, /最保守一端/);
  assert.match(row.reason, /仍建议核实/);

  // 灰区仍保持待核实，不得升级为确认差异。
  const grey = loanResult(true);
  grey.calculation.comparison = {
    method: 'simple', method_basis: 'assumed_simple', disclosed_method: 'unknown',
    quoted_apr: '0.12', computed_apr: '0.1268', gap_pp: '0.68', exceeds_tolerance: true,
  };
  assert.equal(byId(run(baseFacts, grey), 'R02').status, 'insufficient_data');
});

test('R02 never confirms a gap while an unpriced normal fee is still outside the cash flows', () => {
  const calculation = loanResult(true);
  calculation.calculation.comparison = {
    method: 'simple', method_basis: 'method_invariant_bound', disclosed_method: 'unknown',
    quoted_apr: '0.2253', computed_apr: '0.12', gap_pp: '10.53', exceeds_tolerance: true,
    evaluated_methods: ['nominal', 'effective', 'simple'],
  };
  calculation.excluded_unspecified_fees = [{ id: 'guarantee', name: '委托担保费', payee: '某担保公司' }];
  const row = byId(run(baseFacts, calculation), 'R02');
  // 已知金额只是下限：即便重算值低于标注，也不能反过来判“一致”或“已确认差异”。
  assert.equal(row.status, 'insufficient_data');
  assert.equal(row.pending_group, 'substantive');
  assert.match(row.reason, /未载明金额的正常费用（委托担保费）/);
  assert.match(row.reason, /成本下限/);
});

test('an unpriced fee already included in the cash flows leaves the rate comparison usable', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    fees: [{ id: 'service', name: '服务费', amount: null, timing: 'upfront', period: null,
      payee: null, payee_type: 'platform', in_disclosure: null, included_in_cashflows: true,
      included_in_disclosed_cost: null, contingent: false, pricing_status: 'external_unspecified' }],
  };
  const rows = run(facts);
  assert.equal(byId(rows, 'R02').status, 'not_triggered');
  assert.equal(byId(rows, 'R01').status, 'insufficient_data');
  assert.equal(byId(rows, 'R03').status, 'insufficient_data');
});

test('R02 names only the conventions that were actually recomputed', () => {
  const bound = loanResult(true);
  bound.calculation.comparison = {
    method: 'nominal', method_basis: 'method_invariant_bound', disclosed_method: 'unknown',
    quoted_apr: '0.12', computed_apr: '0.2253', gap_pp: '10.53', exceeds_tolerance: true,
    evaluated_methods: ['nominal', 'simple'],
  };
  assert.match(byId(run(baseFacts, bound), 'R02').reason, /已重算的名义年化、单利年化/);
  const single = loanResult(null);
  single.calculation.xirr_apr = '0.2132';
  single.calculation.comparison = {
    method: 'xirr', method_basis: 'unavailable', disclosed_method: 'unknown',
    unavailable_reason: 'unconfirmed_disclosed_method',
    quoted_apr: '0.2028', computed_apr: null, gap_pp: null, exceeds_tolerance: null,
    evaluated_methods: ['xirr'],
  };
  assert.match(byId(run(baseFacts, single), 'R02').reason, /仅重算出按实际日期年化/);
});

test('R02 uses only Python comparison.exceeds_tolerance and preserves unknown', () => {
  assert.equal(byId(run(baseFacts, loanResult(true)), 'R02').status, 'triggered');
  assert.equal(byId(run(baseFacts, loanResult(false)), 'R02').status, 'not_triggered');
  assert.equal(byId(run(baseFacts, loanResult(null)), 'R02').status, 'insufficient_data');
  assert.equal(byId(run(baseFacts, null), 'R02').status, 'insufficient_data');
});

test('R02 exposes an assumed simple-rate discrepancy as pending until the method is confirmed', () => {
  const calculation=loanResult(true);
  calculation.calculation.comparison={method:'simple',method_basis:'assumed_simple',disclosed_method:'unknown',quoted_apr:'0.08',computed_apr:'0.10',gap_pp:'2',exceeds_tolerance:true};
  const row=byId(run(baseFacts,calculation),'R02');
  assert.equal(row.status,'insufficient_data');assert.equal(row.risk_level,null);assert.match(row.reason,/按单利推定.*超过/);
});

test('R05 does not assert platform fee illegality without proof of assist-loan applicability', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    fees: [{ id: 'platform-fee', name: '平台服务费', amount: '100', timing: 'upfront', period: null, payee: 'Platform', payee_type: 'platform', in_disclosure: false, included_in_cashflows: false, contingent: false, included_in_disclosed_cost: null }],
  };
  const row = byId(run(facts), 'R05');
  assert.equal(row.status, 'insufficient_data');
  assert.match(row.reason, /不能证明/);
  assert.equal(byId(run({ ...facts, lender: { ...facts.lender, type: 'microloan' } }), 'R05').status, 'not_applicable');
});

test('evidence references contain only IDs present in supplied evidence', () => {
  const evidence: Evidence[] = [{ id: 'ev-disclosure', field: 'disclosure.items_complete', document_id: 'doc-1', page: 1, quote: '明示表项目不完整' }];
  const facts = { ...baseFacts, disclosure: { ...baseFacts.disclosure, items_complete: false } };
  assert.deepEqual(byId(run(facts, loanResult(false), evidence), 'R01').evidence_ids, ['ev-disclosure']);
  assert.deepEqual(byId(run(facts), 'R01').evidence_ids, []);
});

test('R08 and R09 are blue advisory hints rather than confirmed issues', () => {
  const facts: CaseFacts = {
    ...baseFacts,
    borrower: { is_student: false, purpose: '职业培训' },
    funds_to: 'training_provider',
    marketing_phrases: ['无需征信，百分之百通过'],
  };
  const rows = run(facts);
  assert.equal(byId(rows, 'R08').status, 'triggered');
  assert.equal(byId(rows, 'R08').level, 'blue');
  assert.equal(byId(rows, 'R08').nature, 'advisory');
  assert.equal(byId(rows, 'R08').risk_level, null);
  assert.equal(byId(rows, 'R09').status, 'triggered');
  assert.equal(byId(rows, 'R09').level, 'blue');
  assert.equal(byId(rows, 'R08').citation?.verification, 'local_material_only');
  assert.equal(byId(rows, 'R09').citation?.verification, 'local_material_only');
});

test('unknown contingency never becomes a confirmed normal fee', () => {
  const facts: CaseFacts = { ...baseFacts, fees: [{ id: 'unknown', name: '担保费', amount: '50', timing: 'per_period', period: null, payee: null, payee_type: 'guarantor', in_disclosure: false, included_in_cashflows: false, included_in_disclosed_cost: false, contingent: null }] };
  assert.equal(byId(run(facts), 'R03').status, 'insufficient_data');
  assert.equal(byId(run(facts), 'R04').status, 'insufficient_data');
});

test('a fee outside repayment totals is distinct from a fee omitted from disclosed cost', () => {
  const facts: CaseFacts = { ...baseFacts, fees: [{ id: 'guarantee', name: '担保费', amount: '50', timing: 'per_period', period: null, payee: '保证机构', payee_type: 'guarantor', in_disclosure: true, included_in_cashflows: false, included_in_disclosed_cost: true, contingent: false }] };
  assert.equal(byId(run(facts), 'R04').status, 'not_triggered');
  facts.fees[0]!.included_in_disclosed_cost = false;
  assert.equal(byId(run(facts), 'R04').status, 'triggered');
});

test('confirmed assisted lending scope allows a specific platform fee check', () => {
  const facts: CaseFacts = { ...baseFacts, lender: { ...baseFacts.lender, internet_assisted: true }, fees: [{ id: 'platform', name: '服务费', amount: '50', timing: 'per_period', period: null, payee: '平台', payee_type: 'platform', in_disclosure: false, included_in_cashflows: false, included_in_disclosed_cost: false, contingent: false }] };
  assert.equal(byId(run(facts), 'R05').status, 'triggered');
});

test('R05 uses the collecting party independently of disclosure and fee amount', () => {
  const facts: CaseFacts = { ...baseFacts, lender: { ...baseFacts.lender, internet_assisted: true }, fees: [{ id:'f',name:'平台服务费',amount:null,timing:'upfront',period:null,payee:'平台',payee_type:'platform',in_disclosure:true,included_in_cashflows:false,included_in_disclosed_cost:true,contingent:false }] };
  assert.equal(byId(run(facts),'R05').status,'triggered');
  facts.fees[0]!.in_disclosure=false;
  assert.equal(byId(run(facts),'R05').status,'triggered');
  facts.fees[0]!.amount='0';
  assert.equal(byId(run(facts),'R05').status,'not_triggered');
});

test('online application is a traceable clue, not proof of an internet consumer loan', () => {
  const facts: CaseFacts = {...baseFacts,borrower:{is_student:true,purpose:'普通消费'},lender:{...baseFacts.lender,type:'microloan',internet_consumer_loan:null}};
  const evidence: Evidence[]=[{id:'online',field:'lender.internet_consumer_loan',document_id:'doc',page:1,quote:'借款通过APP线上申请'}];
  const row=byId(run(facts,loanResult(false),evidence),'R06');
  assert.equal(row.status,'insufficient_data');assert.match(row.reason,/线上|互联网/);assert(row.evidence_ids.includes('online'));
  facts.lender.internet_consumer_loan=true;
  assert.equal(byId(run(facts,loanResult(false),evidence),'R06').status,'triggered');
  facts.lender.internet_consumer_loan=false;
  assert.equal(byId(run(facts,loanResult(false),evidence),'R06').status,'not_triggered');
});

test('ordinary zero down-payment wording is not a marketing risk hit', () => {
  const facts={...baseFacts,marketing_phrases:['无抵押、秒到账，0首付购买课程']};
  assert.equal(byId(run(facts),'R09').status,'not_triggered');
});

test('R02 surfaces the disclosure-label mismatch clue when the stated convention cannot be recomputed', async () => {
  const { evaluateRules } = await import('../src/rules.ts');
  const { caseFactsSchema } = await import('../src/domain.ts');
  const facts = caseFactsSchema.parse({
    loan: { principal: '24000', disbursed: '24000', term_periods: 24, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '1120', nominal_apr: '0', start_date: '2026-12-01' },
    fees: [{ id: 'f1', name: '服务费', amount: '120', timing: 'per_period', contingent: false, included_in_cashflows: true, in_disclosure: true }],
    disclosure: { present: true, quoted_apr: '0.1171', quoted_method: 'simple', items_complete: true },
  });
  const calculation: any = { calculation: { nominal_apr: '0.1112666', effective_apr: '0.1171200', simple_apr: null, xirr_apr: null,
    comparison: { method: 'simple', method_basis: 'explicit', disclosed_method: 'simple', status: 'unavailable',
      unavailable_reason: 'unsupported_cashflow_for_method', quoted_apr: '0.1171', computed_apr: null, gap_pp: null, exceeds_tolerance: null } } };
  const rules = evaluateRules(facts, calculation, [], { as_of: '2026-11-23' });
  const r02 = rules.find(rule => rule.rule_id === 'R02')!;
  assert.equal(r02.status, 'insufficient_data');
  assert.match(r02.reason, /披露口径标注与可重算口径不一致/);
  assert.match(r02.reason, /名义年化、复利年化/);
  assert.match(r02.reason, /不能据此直接认定利率标错/);
});
