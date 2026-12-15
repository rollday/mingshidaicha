import test from 'node:test';
import assert from 'node:assert/strict';
import { caseFactsSchema, type CaseFacts, type Evidence } from '../src/domain.ts';
import { addFeeBreakdownEvidence, inferFeePrefills, resolveFeeBreakdownConflicts } from '../shared/fee-prefill.ts';

const make = (): CaseFacts => caseFactsSchema.parse({
  loan: { principal: '20000', disbursed: '18871', period_payment: '913.69', term_periods: 24,
    periods_per_year: 12, nominal_apr: '0.09', repay_method: 'equal_installment' },
  fees: [['服务费','600','upfront'],['咨询费','499','upfront'],['资料费','30','upfront'],['担保费','120','per_period'],['平台费','88','per_period']]
    .map(([name, amount, timing], i) => ({ id: `f${i}`, name, amount, timing, contingent: false })),
});
const evidence = (field: string, quote: string, id = field): Evidence => ({ id, field, quote, document_id: 'doc', page: 1 });
const upfront = () => [0,1,2].map(i => evidence(`fees[${i}].included_in_cashflows`, '扣除服务费600元、咨询费499元、资料费30元后，实际到账18871元。'));
const annuity = () => [
  evidence('loan.principal','本金20000元'), evidence('loan.period_payment','每期本息913.69元'),
  evidence('loan.term_periods','共24期'), evidence('loan.periods_per_year','按月还款'),
  evidence('loan.repay_method','采用等额本息'), evidence('loan.nominal_apr','月利率0.75%'),
];
const recurring = (text = '每期本息913.69元，另行收取担保费120元、平台费88元。') => [3,4].map(i => evidence(`fees[${i}].included_in_cashflows`, text));

test('synthetic v2 explicitly named additional fees and net deduction resolve all five fees', () => {
  const facts = make(), before = structuredClone(facts);
  const result = inferFeePrefills(facts, [...upfront(), ...recurring()], []);
  assert.deepEqual(result.map(r => r.value), [true,true,true,false,false]);
  assert.deepEqual(result.map(r => r.treatment), ['deducted_from_disbursement','deducted_from_disbursement','deducted_from_disbursement','separate_charge','separate_charge']);
  assert.deepEqual(facts, before);
});

test('synthetic v3 single net deduction and included recurring amounts use selected totals', () => {
  const facts = make(); facts.loan.disbursed = '15559';
  facts.fees = [caseFactsSchema.parse({ fees: [{id:'v3',name:'服务费',amount:'4441',timing:'upfront',contingent:false}] }).fees[0]!];
  assert.equal(inferFeePrefills(facts, [evidence('fees[0].amount','扣除服务费4441元后，实际到账15559元。')], [])[0]?.value, true);
  const included = make(); included.loan.period_payment = '1121.69';
  assert.deepEqual(inferFeePrefills(included, recurring('每期还款总额1121.69元，含担保费120元、平台费88元。'), []).map(r => r.value), [true,true]);
});

test('the same named fee can be deducted upfront and charged monthly when each occurrence is independently bound', () => {
  const clauses = [
    '1.2 放款日一次性扣费：乙方于放款日一次性收取平台服务费 1,000.00 元，从借款本金中直接扣除。',
    '1.3 实际到账金额：人民币 49,000.00 元。',
    '除贷款本息外，甲方每期另支付平台服务费 150.00 元。',
    '每期还款额',
    '4,480.95 元（其中贷款本息 4,330.95 元 + 每期平台服务费 150.00 元）',
  ];
  for (const [period_payment, recurring] of [['4480.95', true], ['4330.95', false]] as const) {
    const facts = caseFactsSchema.parse({ loan: { principal: '50000', disbursed: '49000', period_payment, repay_method: 'equal_installment' },
      fees: [{ id: 'up', name: '平台服务费（放款日一次性扣费）', timing: 'upfront', amount: '1000', contingent: false },
        { id: 'period', name: '平台服务费（每期）', timing: 'per_period', amount: '150', contingent: false }] });
    const extraction = { facts, evidence: [evidence('fees[1].amount', clauses[2]!)], questions: [], conflicts: [] };
    const material = { id: 'doc', role: 'contract' as const, pages: [{ page: 1, text: clauses.join('\n') }] };
    addFeeBreakdownEvidence(extraction, [material]);
    assert.deepEqual(inferFeePrefills(facts, extraction.evidence, []).map(item => [item.fee_id, item.value]), [['up', true], ['period', recurring]]);
    facts.loan.disbursed = '48500';
    facts.loan.period_payment = '4500';
    assert.deepEqual(inferFeePrefills(facts, extraction.evidence, []), []);
  }
});

test('base-only and all-in amounts are reconciled only when every conflict quotation agrees with the exact breakdown', () => {
  const facts = caseFactsSchema.parse({loan: {period_payment: '4330.95', repay_method: 'equal_installment'},
    fees: [{id: 'fee', name: '平台服务费（每期）', timing: 'per_period', contingent: false, amount: '150'}]});
  const field = 'fees[0].included_in_cashflows';
  const evidenceRows = [
    evidence(field, '除贷款本息外，甲方每期另支付平台服务费150元。', 'base'),
    evidence(field, '每期还款额4480.95元（其中贷款本息4330.95元 + 每期平台服务费150元）', 'total'),
    evidence(field, '每期费用（平台服务费）150元/期，已计入每期还款现金流。', 'repeat'),
  ];
  const conflict = {field, description: '本息与总额范围不同', evidence_ids: ['base','total','repeat']};
  const compatible = {facts, evidence: evidenceRows, questions: [], conflicts: [conflict]};
  resolveFeeBreakdownConflicts(compatible);
  assert.equal(compatible.conflicts.length, 0);
  assert.equal(inferFeePrefills(facts, evidenceRows, compatible.conflicts)[0]?.value, false);
  const inconsistent = {...compatible, conflicts: [conflict],
    evidence: evidenceRows.map(row => row.id === 'repeat' ? {...row, quote: row.quote.replace('150','175')} : row)};
  resolveFeeBreakdownConflicts(inconsistent);
  assert.equal(inconsistent.conflicts.length, 1);
});

test('independently evidenced A1 allows co-collection only for verified standard annuity', () => {
  const quote = '担保费120元、平台费88元与每期本息一并扣划。';
  const facts = make(), proof = [...annuity(), ...recurring(quote)];
  const result = inferFeePrefills(facts, proof, []);
  assert.equal(result.length, 2); assert.ok(result.every(r => r.rule_id === 'A1_VERIFIED_ANNUITY' && !r.value));
  for (const field of ['loan.principal','loan.period_payment','loan.term_periods','loan.periods_per_year','loan.repay_method','loan.nominal_apr']) {
    assert.deepEqual(inferFeePrefills(facts, proof.filter(e => e.field !== field), []), [], field);
  }
  assert.deepEqual(inferFeePrefills(facts, recurring(quote), []), []);
  facts.loan.period_payment = '900'; assert.deepEqual(inferFeePrefills(facts, proof, []), []);
});

test('A1 is disabled for subsidies, hypothetical statements, missing rates and explicit schedules', () => {
  for (const change of [(f: CaseFacts) => { f.loan.nominal_apr = null; }, (f: CaseFacts) => { f.repayments = [{period:1,amount:'913.69'}]; }]) {
    const facts = make(); change(facts);
    assert.deepEqual(inferFeePrefills(facts, [...annuity(),...recurring('担保费120元、平台费88元每期收取。')], []), []);
  }
  for (const qualifier of ['首期补贴', '例如', '尾期调整']) {
    assert.deepEqual(inferFeePrefills(make(), [...annuity(), evidence('loan.nominal_apr',qualifier),...recurring('担保费120元、平台费88元每期收取。')], []), []);
  }
});

test('a mixed upfront deduction and separate payment never subtracts every upfront fee', () => {
  const facts = make(); facts.loan.disbursed = '19400';
  const es = [evidence('fees[0].amount','扣除服务费600元后，实际到账19400元。'),
    evidence('fees[1].amount','实际到账19400元，另行支付咨询费499元。')];
  assert.deepEqual(inferFeePrefills(facts, es, []).map(r => [r.fee_id,r.value]), [['f0',true],['f1',false]]);
});

test('gross selected disbursement, mismatching totals and positive/negative contradictions stay unresolved', () => {
  const facts = make(); facts.loan.disbursed = '20000';
  assert.deepEqual(inferFeePrefills(facts, upfront(), []), []);
  const inc = recurring('每期还款总额1121.69元，含担保费120元、平台费88元。');
  assert.deepEqual(inferFeePrefills(make(), inc, []), []);
  facts.loan.period_payment = '1121.69';
  const conflicting = recurring('每期还款总额1121.69元，另行收取担保费120元、平台费88元。');
  assert.deepEqual(inferFeePrefills(facts, [...inc,...conflicting], []), []);
  assert.deepEqual(inferFeePrefills(facts, inc, [{field:'loan.period_payment',description:'冲突',evidence_ids:[]}]), []);
});

test('a different collection channel or unspecified net amount does not establish exclusion', () => {
  assert.deepEqual(inferFeePrefills(make(), recurring('担保费120元、平台费88元不与每期本息一并扣划。'), []), []);
  assert.deepEqual(inferFeePrefills(make(), [evidence('fees[0].amount','放款后另行支付服务费600元。')], []), []);
});

test('source fee IDs preserve evidence after reorder; modified names amounts and schedules require new support', () => {
  const source = make(), facts = structuredClone(source); facts.fees.reverse();
  const results = inferFeePrefills(facts, [...upfront(), ...recurring()], [], source);
  assert.equal(results.length,5); assert.equal(results[0]?.field,'fees[0].included_in_cashflows'); assert.equal(results[0]?.fee_id,'f4');
  facts.fees[0]!.amount = '99';
  assert.equal(inferFeePrefills(facts, recurring(), [], source).some(r => r.fee_id === 'f4'), false);
  facts.fees[1]!.name = '不同费用';
  assert.deepEqual(inferFeePrefills(facts, recurring(), [], source), []);
});

test('all three existing states get equivalent suggestions and sub-cent decimals are exact', () => {
  for (const state of [null,true,false]) {
    const facts = make(); facts.fees.forEach(f => { f.included_in_cashflows = state; });
    assert.deepEqual(inferFeePrefills(facts,[...upfront(),...recurring()],[]).map(r=>r.value),[true,true,true,false,false]);
  }
  const f = make(); f.loan.period_payment='0.3'; f.fees=f.fees.slice(3); f.fees[0]!.amount='0.1';f.fees[1]!.amount='0.2';
  const es=[0,1].map(i=>evidence(`fees[${i}].amount`,'每期还款总额0.3元，含担保费0.1元、平台费0.2元。'));
  assert.equal(inferFeePrefills(f,es,[]).length,2);
  f.fees[1]!.amount='0.2001';es.forEach(e=>{e.quote=e.quote.replace('0.2元','0.2001元');});
  assert.deepEqual(inferFeePrefills(f,es,[]),[]);
});

test('unsupported timing, contingent fees, unscoped evidence and duplicate names are not guessed', () => {
  const f=make(); f.fees[0]!.contingent=true;f.fees[1]!.timing='at_maturity';f.fees[2]!.name='服务费';
  assert.deepEqual(inferFeePrefills(f,upfront(),[]),[]);
  assert.deepEqual(inferFeePrefills(make(),[evidence('fees[88].amount','每期本息913.69元，另行收取担保费120元。')],[]),[]);
});

test('explicit named exclusion is usable but contradictory inclusion remains unresolved', () => {
  const f=make();
  const excluded=evidence('fees[3].included_in_cashflows','担保费120元未计入每期还款额913.69元内。');
  assert.equal(inferFeePrefills(f,[excluded],[])[0]?.value,false);
  const included=evidence('fees[3].included_in_cashflows','每期还款额913.69元，含担保费120元。','included');
  assert.deepEqual(inferFeePrefills(f,[excluded,included],[]),[]);
  assert.deepEqual(inferFeePrefills(f,[included,...annuity()],[]),[]);
});

test('partial browser edits never throw or generate suggestions', () => {
  for (const value of ['1.','abc','','-1','1e3','NaN','9'.repeat(81),1,undefined]) {
    const f=make(); (f.loan as unknown as Record<string, unknown>).principal=value;
    assert.doesNotThrow(()=>inferFeePrefills(f,upfront(),[])); assert.deepEqual(inferFeePrefills(f,upfront(),[]),[]);
    const fee=make(); (fee.fees[0] as unknown as Record<string, unknown>).amount=value;
    assert.deepEqual(inferFeePrefills(fee,upfront(),[]),[]);
  }
  for (const value of [0,-1,1.5,NaN,Infinity,'24',601]) {
    const f=make(); (f.loan as unknown as Record<string, unknown>).term_periods=value;
    assert.deepEqual(inferFeePrefills(f,upfront(),[]),[]);
  }
});

test('scoped forward exclusions, explicit outside-amount fees, P2 and P4 bind selected amounts', () => {
  const f=make();
  for (const quote of ['每期还款总额913.69元，不包含担保费120元、平台费88元。',
    '每期本息913.69元，在该金额之外另行收取担保费120元、平台费88元。']) {
    assert.deepEqual(inferFeePrefills(f,recurring(quote),[]).map(r=>r.value),[false,false]);
  }
  f.loan.period_payment='1121.69';
  for (const quote of ['担保费120元已计入每期还款总额1121.69元内。',
    '每期还款总额1121.69元，担保费120元已计入上述还款额。']) {
    assert.equal(inferFeePrefills(f,[evidence('fees[3].amount',quote)],[])[0]?.value,true);
    f.fees[3]!.amount='121'; assert.deepEqual(inferFeePrefills(f,[evidence('fees[3].amount',quote)],[]),[]);f.fees[3]!.amount='120';
  }
  const pos=recurring('每期还款总额1121.69元，含担保费120元、平台费88元。');
  const neg=recurring('每期还款总额1121.69元，不包含担保费120元、平台费88元。');
  assert.deepEqual(inferFeePrefills(f,[...pos,...neg],[]),[]);
});

test('A1 rejects negated repayment methods and conflicting or negated rate evidence', () => {
  for (const [field,quote] of [['loan.repay_method','非等额本息'],['loan.repay_method','不是等额本息'],
    ['loan.nominal_apr','不是月利率0.75%'],['loan.nominal_apr','月利率0.8%'],
    ['loan.nominal_apr','月利率0.75%，年利率8%']]) {
    const es=[...annuity(),evidence(field!,quote!,'contradiction'),...recurring('担保费120元、平台费88元每期收取。')];
    assert.deepEqual(inferFeePrefills(make(),es,[]),[],quote!);
  }
});

test('an unbound same-fee separate charge cannot resurrect a rejected upfront inclusion', () => {
  const f=make(); f.loan.disbursed='19400';
  const positive='扣除服务费600元后，实际到账19400元。';
  for (const statement of ['服务费600元额外收取。','服务费另行收取。','另外支付服务费600元。',
    '服务费600元已免收。','若服务费600元已支付则不再扣除。']) {
    const quote=positive+statement;
    assert.deepEqual(inferFeePrefills(f,[evidence('fees[0].included_in_cashflows',quote)],[]),[],statement);
    assert.deepEqual(inferFeePrefills(f,[evidence('fees[0].included_in_cashflows',positive),
      evidence('fees[0].amount',statement,'other')],[]),[],statement);
  }
  assert.deepEqual(inferFeePrefills(f,[evidence('fees[0].amount','服务费600元额外收取。')],[]),[]);
  assert.equal(inferFeePrefills(f,[evidence('fees[0].included_in_cashflows',positive+'资料费30元额外收取。')],[])[0]?.value,true);
});

test('A1 binds principal, payment and full term instead of unrelated matching numbers', () => {
  const recurringProof=recurring('担保费120元、平台费88元每期收取。');
  for (const [field,quote] of [
    ['loan.principal','贷款本金18000元，担保最高金额20000元'],
    ['loan.principal','贷款本金20000元，实际借款本金18000元'],
    ['loan.principal','担保最高金额20000元'],
    ['loan.term_periods','共36期，其中前24期享受折扣'],
    ['loan.term_periods','共36期，其中前24期按时支付'],
    ['loan.term_periods','共24期，实际共36期'],
    ['loan.period_payment','每期本息900元，担保费用合计913.69元'],
    ['loan.principal','贷款本金20000元，减免利息'],
  ]) {
    const es=annuity().map(e=>e.field===field?evidence(field!,quote!):e);
    assert.deepEqual(inferFeePrefills(make(),[...es,...recurringProof],[]),[],quote!);
  }
  for (const [field,quote] of [['loan.principal','贷款本金18000元'],['loan.term_periods','共36期'],['loan.period_payment','每期本息900元']]) {
    assert.deepEqual(inferFeePrefills(make(),[...annuity(),evidence(field!,quote!,'contradiction'),...recurringProof],[]),[],quote!);
  }
});

test('A1 requires affirmative ordinary-loan semantics and rejects inclusion hidden in a fee quotation', () => {
  const feeProof=recurring('担保费120元、平台费88元每期收取。');
  for (const [field,quote] of [['loan.periods_per_year','不按月还款'],['loan.term_periods','本合同不采用24期'],
    ['loan.repay_method','禁止采用等额本息'],['loan.nominal_apr','逾期年利率9%'],
    ['loan.nominal_apr','罚息年利率9%'],['loan.nominal_apr','综合年利率9%'],
    ['loan.repay_method','无需采用等额本息'],['loan.periods_per_year','季度还款，每月提醒'],
  ]) {
    const es=annuity().map(e=>e.field===field?evidence(field!,quote!):e);
    assert.deepEqual(inferFeePrefills(make(),[...es,...feeProof],[]),[],quote!);
  }
  for (const quote of ['每期还款913.69元（内含担保费120元）。','每期担保费120元已免收。',
    '每期担保费120元予以减收。','每期担保费120元无需支付。']) {
    assert.deepEqual(inferFeePrefills(make(),[...annuity(),evidence('fees[3].amount',quote)],[]),[],quote);
  }
});

test('parenthesised inclusion and equation schedule notes bind the named per-period fee', () => {
  const facts = caseFactsSchema.parse({
    loan: { principal: '24000', disbursed: '24000', term_periods: 24, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '1120', nominal_apr: '0' },
    fees: [{ id: 'f1', name: '服务费', amount: '120', timing: 'per_period', contingent: false }],
  });
  for (const text of [
    '每期还款\n人民币 1,120.00 元（含每期服务费 120.00 元）',
    '说明：每期还款 1,120.00 元 = 本金 1,000.00 元 + 服务费 120.00 元；本合同不收取贷款利息。',
    '每期还款额\n1,120.00 元（含服务费 120.00 元）',
  ]) {
    const output = { facts: structuredClone(facts), evidence: [] as Evidence[], questions: [], conflicts: [] };
    addFeeBreakdownEvidence(output as never, [{ id: 'doc', role: 'contract', pages: [{ page: 1, text }] }]);
    const result = inferFeePrefills(output.facts, output.evidence, []);
    assert(result.length > 0, text);
    assert.equal(result[0]!.value, true, text);
    assert.equal(result[0]!.treatment, 'in_period_payment', text);
    assert(output.evidence.every(e => text.includes(e.quote)), text);
  }
});

test('a fee outside the stated payment is never inferred as included by the new bindings', () => {
  const facts = caseFactsSchema.parse({
    loan: { principal: '24000', disbursed: '24000', term_periods: 24, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '1000', nominal_apr: '0' },
    fees: [{ id: 'f1', name: '服务费', amount: '120', timing: 'per_period', contingent: false }],
  });
  const output = { facts, evidence: [] as Evidence[], questions: [], conflicts: [] };
  addFeeBreakdownEvidence(output as never, [{ id: 'doc', role: 'contract', pages: [{ page: 1, text: '每期还款 1,000.00 元；另收服务费 120.00 元。' }] }]);
  assert.deepEqual(inferFeePrefills(output.facts, output.evidence, []).filter(r => r.value), []);
});

test('contingent-cost disclosure notes about other charges do not veto a verified normal-fee inclusion', () => {
  const facts = caseFactsSchema.parse({
    loan: { principal: '24000', disbursed: '24000', term_periods: 24, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '1120', nominal_apr: '0' },
    fees: [{ id: 'f1', name: '服务费', amount: '120', timing: 'per_period', contingent: false }],
  });
  const evidence = [
    { id: 'a', field: 'fees[0].included_in_cashflows', document_id: 'doc', page: 1,
      quote: '每期还款 1,120.00 元（含每期服务费 120.00 元）' },
    { id: 'b', field: 'fees[0].contingent', document_id: 'doc', page: 3,
      quote: '本表仅列示正常履约情形下的本金与费用，不含逾期罚息、挪用罚息等或有成本；' },
  ] as Evidence[];
  const result = inferFeePrefills(facts, evidence, []);
  assert.equal(result[0]?.value, true);
  assert(!result[0]?.evidence_ids.includes('b'));
});

test('the S2 clause "每期在上述X元还本息之外另向平台支付" prefills a separate charge', () => {
  const facts = caseFactsSchema.parse({
    loan: { principal: '10000', disbursed: '10000', term_periods: 12, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '888.49', nominal_apr: '0.12' },
    fees: [{ id: 's2', name: '服务费', amount: '50', timing: 'per_period', contingent: false }],
  });
  const result = inferFeePrefills(facts, [evidence('fees[0].included_in_cashflows',
    '借款合同第七条：每期在上述888.49元还本息之外，另向某平台支付服务费50元。')], []);
  assert.equal(result.length, 1);
  assert.equal(result[0]?.value, false);
  assert.equal(result[0]?.treatment, 'separate_charge');
});

test('mixed disclosure and repayment statements keep conflicting fees unconfirmed', () => {
  const facts = caseFactsSchema.parse({
    loan: { principal: '10000', disbursed: '10000', term_periods: 12, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '938.49', nominal_apr: '0.12' },
    fees: [{ id: 's2', name: '服务费', amount: '50', timing: 'per_period', contingent: false }],
  });
  const included = '每期还款总额938.49元（含每期服务费50元）。';
  for (const quote of [
    '服务费未计入每期还款额，也未列入明示表。',
    '该服务费未计入明示表中的每期还款总额。',
    '服务费不计入还款额也不计入明示年化。',
  ]) {
    for (const field of ['in_disclosure', 'included_in_disclosed_cost']) {
      assert.deepEqual(inferFeePrefills(facts, [
        evidence('fees[0].amount', included),
        evidence(`fees[0].${field}`, quote),
      ], []), [], field + ': ' + quote);
    }
    assert.deepEqual(inferFeePrefills(facts, [evidence('fees[0].amount', included + quote)], []), [], quote);
  }
});

test('disclosure-only negations never veto verified cashflow prefills while real cashflow negations still block', () => {
  const facts = caseFactsSchema.parse({
    loan: { principal: '10000', disbursed: '10000', term_periods: 12, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '888.49', nominal_apr: '0.12' },
    fees: [{ id: 's2', name: '服务费', amount: '50', timing: 'per_period', contingent: false }],
  });
  const s2Paragraph = '借款合同第七条：每期在上述888.49元还本息之外，另向某平台支付服务费50元。该服务费未列入明示表，也未计入明示的年化合计。此为正常履约收费。';
  const s2Single = inferFeePrefills(facts, [evidence('fees[0].included_in_cashflows', s2Paragraph, 'e1')], []);
  assert.equal(s2Single.length, 1);
  assert.equal(s2Single[0]?.value, false);
  assert.equal(s2Single[0]?.treatment, 'separate_charge');
  assert.equal(s2Single[0]?.rule_id, 'N_SEPARATE_NAMED');

  const s2Split = inferFeePrefills(facts, [
    evidence('fees[0].included_in_cashflows', '借款合同第七条：每期在上述888.49元还本息之外，另向某平台支付服务费50元。', 'e1'),
    evidence('fees[0].in_disclosure', '该服务费未列入明示表，也未计入明示的年化合计。', 'e2'),
    evidence('fees[0].included_in_disclosed_cost', '该服务费未列入明示表，也未计入明示的年化合计。', 'e3'),
  ], []);
  assert.equal(s2Split.length, 1);
  assert.equal(s2Split[0]?.value, false);
  assert.equal(s2Split[0]?.rule_id, 'N_SEPARATE_NAMED');

  const includedFacts = structuredClone(facts);
  includedFacts.loan.period_payment = '938.49';
  const includedPrefill = inferFeePrefills(includedFacts, [
    evidence('fees[0].included_in_cashflows', '每期还款总额938.49元（含每期服务费50元），该服务费未列入明示表，也未计入明示的年化合计。', 'inc'),
  ], []);
  assert.equal(includedPrefill.length, 1);
  assert.equal(includedPrefill[0]?.value, true);
  assert.equal(includedPrefill[0]?.treatment, 'in_period_payment');

  const adversarialFacts = caseFactsSchema.parse({
    loan: { principal: '24000', disbursed: '24000', term_periods: 24, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '1121.69', nominal_apr: '0' },
    fees: [{ id: 'adv', name: '服务费', amount: '50', timing: 'per_period', contingent: false }],
  });
  assert.deepEqual(inferFeePrefills(adversarialFacts, [
    evidence('fees[0].included_in_cashflows', '每期还款总额1121.69元（含服务费50元），未包含在还款额中，也未列入明示表。', 'adv'),
  ], []), []);

  const a1Facts = caseFactsSchema.parse({
    loan: { principal: '10000', disbursed: '10000', term_periods: 12, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '888.49', nominal_apr: '0.12' },
    fees: [{ id: 'a1', name: '服务费', amount: '50', timing: 'per_period', contingent: false }],
  });
  const a1Proof = [
    evidence('loan.principal', '贷款本金10000元'),
    evidence('loan.period_payment', '每期还本息888.49元'),
    evidence('loan.term_periods', '共12期'),
    evidence('loan.periods_per_year', '按月等额本息还款'),
    evidence('loan.repay_method', '按月等额本息还款'),
    evidence('loan.nominal_apr', '名义年化12%'),
    evidence('fees[0].amount', '每期收取服务费50元，该服务费未列入明示表，也未计入明示的年化合计。'),
  ];
  const a1Result = inferFeePrefills(a1Facts, a1Proof, []);
  assert.equal(a1Result.length, 1);
  assert.equal(a1Result[0]?.value, false);
  assert.equal(a1Result[0]?.rule_id, 'A1_VERIFIED_ANNUITY');
});

test('real contract wordings — 人民币 net receipt, 借款金额, 应偿还本息合计 and 收费标准的每期人民币 — bind exactly', () => {
  const net = caseFactsSchema.parse({
    loan: { principal: '20000', disbursed: '18871', term_periods: 24, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '913.69', nominal_apr: '0.09' },
    fees: [{ id: 'up', name: '服务费', amount: '1129', timing: 'upfront', contingent: false }],
  });
  assert.equal(inferFeePrefills(net, [evidence('fees[0].amount',
    '放款时扣除服务费1,129.00元后，实际到账人民币 18,871.00 元。')], [])[0]?.value, true);

  const aliased = caseFactsSchema.parse({
    loan: { principal: '10000', disbursed: '10000', term_periods: 12, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '888.49', nominal_apr: '0.12' },
    fees: [{ id: 'p', name: '服务费', amount: '50', timing: 'per_period', contingent: false }],
  });
  const annuity = [
    evidence('loan.principal', '借款金额10000元'),
    evidence('loan.period_payment', '每期应偿还本息合计人民币 888.49 元'),
    evidence('loan.term_periods', '共12期'),
    evidence('loan.periods_per_year', '按月还款'),
    evidence('loan.repay_method', '采用等额本息'),
    evidence('loan.nominal_apr', '月利率1%'),
  ];
  const derived = inferFeePrefills(aliased, [...annuity, evidence('fees[0].amount', '每期收取服务费50元。')], []);
  assert.equal(derived[0]?.value, false);

  const inclusive = caseFactsSchema.parse({
    loan: { principal: '24000', disbursed: '24000', term_periods: 24, periods_per_year: 12,
      repay_method: 'equal_installment', period_payment: '1120', nominal_apr: '0' },
    fees: [{ id: 'g', name: '担保费', amount: '120', timing: 'per_period', contingent: false }],
  });
  assert.equal(inferFeePrefills(inclusive, [evidence('fees[0].included_in_cashflows',
    '担保费收费标准的每期人民币 120.00 元已计入每期还款总额 1,120.00 元内。')], [])[0]?.value, true);
});
