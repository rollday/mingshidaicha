import assert from 'node:assert/strict';
import test from 'node:test';
import { CaseModel } from '../src/case-model.ts';
import { caseFactsSchema } from '../src/domain.ts';

test('source-backed disclosure keeps the APR, confirms its method when stated and does not relabel loan interest as total APR', async () => {
  const table = '个人贷款综合融资成本明示表\n贷款利息\n';
  for (const item of [
    { text: table + '年化 18.2500%（月利率 1.520833%）\n其他息费\n无', expected: ['0.1825', 'nominal'] },
    { text: table + '年化 8.0000%，单利计息，按月付息\n其他息费\n无', expected: ['0.08', 'simple'] },
    { text: table + '年化 0.0000%（月利率 0.000000%）\n其他息费\n无', expected: ['0', 'unknown'] },
    { text: table + '年化 7.2000%（月利率 0.600000%）\n每期费用\n另付 150.00 元', expected: [null, 'unknown'] },
    { text: '借款年化利率 10.08%（单利）\n**借款年化综合资金成本：** 【16.08】**%**', expected: ['0.1608', 'unknown'] },
    { text: table + '年化 8.0000%，单利计息\n到期日一次性偿还本金 50000 元及利息\n4000 元，合计 54000 元\n违约或有成本', expected: ['0.08', 'simple'] },
  ]) {
    const model = new CaseModel(config);
    model.json = async () => ({ facts: caseFactsSchema.parse({disclosure:{quoted_apr:'0.99', quoted_method:'xirr'}}), evidence:[], questions:[], conflicts:[] });
    const result = await model.extract([{ id: 'd', role: 'contract', pages: [{ page: 1, text: item.text }] }], undefined, new AbortController().signal, () => {});
    assert.deepEqual([result.facts.disclosure.quoted_apr, result.facts.disclosure.quoted_method], item.expected, item.text);
    assert(result.evidence.every(evidence => item.text.includes(evidence.quote)));
    assert.equal(result.evidence.some(evidence => evidence.field === 'disclosure.quoted_apr'), item.expected[0] !== null);
  }
});
import { config } from '../src/config.ts';
import { samples } from '../src/samples.ts';

test('two aggregate APRs on one line conflict instead of keeping only the first', async () => {
  // rollday 原句：同一行并排写了两个不同口径的年化，不能只认第一个。
  for (const text of [
    '个人贷款综合融资成本明示表\n年化综合融资成本（单利）12%；年化综合融资成本（复利）18%',
    '个人贷款综合融资成本明示表\n年化综合融资成本（单利）12%，年化综合融资成本（复利）18%',
  ]) {
    const model = new CaseModel(config);
    model.json = async () => ({
      facts: caseFactsSchema.parse({ disclosure: { quoted_apr: '0.12', quoted_method: 'simple' } }),
      evidence: [], questions: [], conflicts: [],
    });
    const result = await model.extract([{ id: 'd', role: 'disclosure', pages: [{ page: 1, text }] }], undefined, new AbortController().signal, () => {});
    assert.equal(result.facts.disclosure.quoted_apr, null, text);
    assert.equal(result.facts.disclosure.quoted_method, 'unknown', text);
    assert(result.questions.some(question => question.field === 'disclosure.quoted_apr'), text);
  }
});

test('a parenthesised APR written before a bare one is not swallowed by pattern order', async () => {
  // 前一条带（单利）、后一条普通写法：要按原文位置取第一个，不能按正则数组顺序取到后面的 18%。
  const text = '个人贷款综合融资成本明示表\n年化综合融资成本（单利）12%，年化综合融资成本 18%';
  const model = new CaseModel(config);
  model.json = async () => ({
    facts: caseFactsSchema.parse({ disclosure: { quoted_apr: '0.12', quoted_method: 'simple' } }),
    evidence: [], questions: [], conflicts: [],
  });
  const result = await model.extract([{ id: 'd', role: 'disclosure', pages: [{ page: 1, text }] }], undefined, new AbortController().signal, () => {});
  assert.equal(result.facts.disclosure.quoted_apr, null);
  assert.equal(result.facts.disclosure.quoted_method, 'unknown');
  assert(result.questions.some(question => question.field === 'disclosure.quoted_apr'));
});

test('a second APR on the same line keeps the original clause as its quote', async () => {
  // 两条同为 12%，但后一条带（单利）：口径引文必须还是原文，不能变成 NFKC 之后的半角标点。
  const text = '个人贷款综合融资成本明示表\n年化综合融资成本 12%，年化综合融资成本（单利）12%';
  const model = new CaseModel(config);
  model.json = async () => ({
    facts: caseFactsSchema.parse({ disclosure: { quoted_apr: '0.12', quoted_method: 'unknown' } }),
    evidence: [], questions: [], conflicts: [],
  });
  const result = await model.extract([{ id: 'd', role: 'disclosure', pages: [{ page: 1, text }] }], undefined, new AbortController().signal, () => {});
  assert.equal(result.facts.disclosure.quoted_apr, '0.12');
  assert.equal(result.facts.disclosure.quoted_method, 'simple');
  const methodQuote = result.evidence.find(item => item.field === 'disclosure.quoted_method');
  assert(methodQuote, '口径引文应存在');
  assert(text.includes(methodQuote!.quote), methodQuote!.quote);
  assert.match(methodQuote!.quote, /（单利）/);
});

test('extraction does not turn unproven missing disclosure into confirmed defects', async () => {
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({
    facts: caseFactsSchema.parse({disclosure:{present:true,items_complete:false,contingent_disclosed:false}}),
    evidence: [
      {id:'a',field:'disclosure.items_complete',document_id:'d',page:1,quote:'收取方式：按月'},
      {id:'b',field:'disclosure.contingent_disclosed',document_id:'d',page:1,quote:'逾期罚息按日计算'},
    ], questions:[],conflicts:[],
  });
  const result=await model.extract([{id:'d',role:'disclosure',pages:[{page:1,text:'收取方式：按月。逾期罚息按日计算。'}]}],undefined,new AbortController().signal,()=>{});
  assert.equal(result.facts.disclosure.items_complete,null);
  assert.equal(result.facts.disclosure.contingent_disclosed,null);
  assert(result.questions.some(q=>q.field==='disclosure.items_complete'));
  assert(result.questions.some(q=>q.field==='disclosure.contingent_disclosed'));
});

test('explicit negative disclosure statements remain available for human confirmation', async () => {
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({
    facts: caseFactsSchema.parse({disclosure:{present:true,items_complete:false,contingent_disclosed:false}}),
    evidence:[
      {id:'a',field:'disclosure.items_complete',document_id:'d',page:1,quote:'明示表未列收费主体'},
      {id:'b',field:'disclosure.contingent_disclosed',document_id:'d',page:1,quote:'合同未披露违约金'},
    ],questions:[],conflicts:[],
  });
  const result=await model.extract([{id:'d',role:'disclosure',pages:[{page:1,text:'明示表未列收费主体。合同未披露违约金。'}]}],undefined,new AbortController().signal,()=>{});
  assert.equal(result.facts.disclosure.items_complete,false);
  assert.equal(result.facts.disclosure.contingent_disclosed,false);
});

test('an omitted fee is distinct from a missing required column', async () => {
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({facts:caseFactsSchema.parse({disclosure:{present:true,items_complete:false}}),evidence:[{id:'a',field:'disclosure.items_complete',document_id:'d',page:1,quote:'管理费未列入上述综合融资成本明示表'}],questions:[],conflicts:[]});
  const result=await model.extract([{id:'d',role:'contract',pages:[{page:1,text:'管理费未列入上述综合融资成本明示表。'}]}],undefined,new AbortController().signal,()=>{});
  assert.equal(result.facts.disclosure.items_complete,null);
});

test('assumed interest method is retained in the report even when AI omits it', async () => {
  const {generateReport}=await import('../src/report.ts');
  const {evaluateRules}=await import('../src/rules.ts');
  const facts=caseFactsSchema.parse({loan:{principal:'1000',disbursed:'1000',term_periods:1,periods_per_year:1,repay_method:'bullet',period_payment:'1100',start_date:'2026-09-01'},disclosure:{present:true,items_complete:true,quoted_apr:'0.08',quoted_method:'unknown',contingent_disclosed:true},borrower:{is_student:false},lender:{type:'bank',internet_assisted:false},marketing_phrases:['按合同还款']});
  const calculation={input:{},calculation:{cashflows:[],nominal_apr:'0.1',effective_apr:'0.1',simple_apr:'0.1',xirr_apr:null,comparison:{method:'simple',method_basis:'assumed_simple' as const,disclosed_method:'unknown',quoted_apr:'0.08',computed_apr:'0.1',gap_pp:'2',exceeds_tolerance:true}},summary:{principal:'1000',disbursed:'1000',total_repayment:'1100',total_additional_fees:'0',total_payment:'1100',total_cost:'100'},fee_totals:[]};
  const model=new CaseModel({...config,apiKey:undefined});
  model.json=async()=>({summary:'费用与标注有差额。',findings:[],actions:[],limitations:['以确认的资料为准。']});
  const report=await generateReport(model,{facts,calculation,calculation_error:null,rules:evaluateRules(facts,calculation,[]),evidence:[],corrections:[]},new AbortController().signal,()=>{});
  assert.match(report.conclusion.summary,/按单利推定.*待确认/);
  assert(report.narrative.limitations.some(value=>value.includes('按单利推定')));
});

test('AI cannot label an explicitly nominal calculation as an assumed simple rate', async () => {
  const {generateReport}=await import('../src/report.ts');
  const facts=caseFactsSchema.parse({disclosure:{quoted_apr:'0.1',quoted_method:'nominal'}});
  const calculation={input:{},calculation:{cashflows:[],nominal_apr:'0.1',effective_apr:'0.105',simple_apr:null,xirr_apr:null,comparison:{method:'nominal',method_basis:'explicit' as const,disclosed_method:'nominal',quoted_apr:'0.1',computed_apr:'0.1',gap_pp:'0',exceeds_tolerance:false}},summary:{principal:'1000',disbursed:'1000',total_repayment:'1100',total_additional_fees:'0',total_payment:'1100',total_cost:'100'},fee_totals:[]};
  const model=new CaseModel({...config,apiKey:undefined});
  model.json=async()=>({summary:'按单利推定口径核算。',findings:[],actions:[],limitations:['以确认的资料为准。']});
  const report=await generateReport(model,{facts,calculation,calculation_error:null,rules:[],evidence:[],corrections:[]},new AbortController().signal,()=>{});
  assert.equal(report.generation.mode,'template');assert.equal(report.generation.error_code,'REPORT_UNSUPPORTED_CLAIM');assert.doesNotMatch(report.conclusion.summary,/单利推定/);
  const partial=await generateReport(model,{facts,calculation:null,calculation_error:null,rules:[],evidence:[],corrections:[]},new AbortController().signal,()=>{});
  assert.equal(partial.generation.mode,'template');assert.doesNotMatch(partial.conclusion.summary,/单利推定/);
});

test('AI may explicitly negate an assumed simple-rate comparison', async () => {
  const {generateReport}=await import('../src/report.ts');
  const facts=caseFactsSchema.parse({disclosure:{quoted_apr:'0.1',quoted_method:'nominal'}});
  const calculation={input:{},calculation:{cashflows:[],nominal_apr:'0.1',effective_apr:'0.105',simple_apr:null,xirr_apr:null,comparison:{method:'nominal',method_basis:'explicit' as const,disclosed_method:'nominal',quoted_apr:'0.1',computed_apr:'0.1',gap_pp:'0',exceeds_tolerance:false}},summary:{principal:'1000',disbursed:'1000',total_repayment:'1100',total_additional_fees:'0',total_payment:'1100',total_cost:'100'},fee_totals:[]};
  const model=new CaseModel({...config,apiKey:undefined});
  model.json=async()=>({summary:'并非按单利推定，本次按明示表标注的名义年化口径比较。',findings:[],actions:[],limitations:['以确认的资料为准。']});
  const report=await generateReport(model,{facts,calculation,calculation_error:null,rules:[],evidence:[],corrections:[]},new AbortController().signal,()=>{});
  assert.equal(report.generation.mode,'ai');
  assert.match(report.conclusion.summary,/名义年化口径比较/);
});

test('table-split aggregate APR lines are grounded with their exact two-line quote', async () => {
  const text = '附件二 综合融资成本明示表\n正常履约年化综合融资成本\n11.71%（按现金流年化，单利口径）\n提前还款\n不减免已发生的服务费';
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({ facts: caseFactsSchema.parse({}), evidence: [], questions: [], conflicts: [] });
  const result = await model.extract([{ id: 'd', role: 'contract', pages: [{ page: 3, text }] }], undefined, new AbortController().signal, () => {});
  assert.equal(result.facts.disclosure.quoted_apr, '0.1171');
  assert.equal(result.facts.disclosure.quoted_method, 'simple');
  const quote = result.evidence.find(e => e.field === 'disclosure.quoted_apr');
  assert(quote);
  assert.equal(quote!.quote, '正常履约年化综合融资成本\n11.71%（按现金流年化，单利口径）');
  assert(text.includes(quote!.quote));
});

test('a bare loan interest rate is not kept as total APR when other fees exist', async () => {
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({
    facts: caseFactsSchema.parse({
      disclosure: { quoted_apr: '0.12', quoted_method: 'nominal' },
      fees: [{ id: 'f1', name: '服务费', amount: '50', timing: 'per_period', contingent: false }],
    }),
    evidence: [{ id: 'r', field: 'disclosure.quoted_apr', document_id: 'd', page: 1, quote: '贷款年利率 12%' }],
    questions: [], conflicts: [],
  });
  const result = await model.extract([{ id: 'd', role: 'contract', pages: [{ page: 1, text: '借款合同\n贷款年利率 12%\n每期还款 888.49 元' }] }], undefined, new AbortController().signal, () => {});
  // 有正常费用时，纯利息年利率不能顶替综合融资成本年化。
  assert.equal(result.facts.disclosure.quoted_apr, null);
  assert.equal(result.facts.disclosure.quoted_method, 'unknown');
});

test('a kept fallback quote still needs its method word in the source', async () => {
  const build = (quote: string) => async () => ({
    facts: caseFactsSchema.parse({ disclosure: { quoted_apr: '0.12', quoted_method: 'nominal' } }),
    evidence: [{ id: 'r', field: 'disclosure.quoted_apr', document_id: 'd', page: 1, quote }],
    questions: [], conflicts: [],
  });
  // 原文写明了单利，兜底保留时口径要跟着这句话走，而不是沿用模型猜的 nominal。
  const stated = new CaseModel({ ...config, apiKey: undefined });
  stated.json = build('本合同项下资金的年化成本为 12%（单利）');
  const kept = await stated.extract([{ id: 'd', role: 'contract', pages: [{ page: 1, text: '本合同项下资金的年化成本为 12%（单利）' }] }], undefined, new AbortController().signal, () => {});
  assert.equal(kept.facts.disclosure.quoted_apr, '0.12');
  assert.equal(kept.facts.disclosure.quoted_method, 'simple');

  // 原文没写口径词：落回 unknown，不能把模型的猜测当成已确认口径。
  const guessed = new CaseModel({ ...config, apiKey: undefined });
  guessed.json = build('本合同项下资金的年化成本为 12%');
  const unknown = await guessed.extract([{ id: 'd', role: 'contract', pages: [{ page: 1, text: '本合同项下资金的年化成本为 12%' }] }], undefined, new AbortController().signal, () => {});
  assert.equal(unknown.facts.disclosure.quoted_apr, '0.12');
  assert.equal(unknown.facts.disclosure.quoted_method, 'unknown');
});

test('parenthesised method qualifiers after a comma are recognised without inventing labels', async () => {
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({ facts: caseFactsSchema.parse({}), evidence: [], questions: [], conflicts: [] });
  for (const [line, method] of [
    ['年化综合融资成本：8.00%（按现金流年化，复利口径）', 'effective'],
    ['年化综合融资成本 7.2%（XIRR，按实际日期）', 'xirr'],
    ['年化综合融资成本 12%（其中包含担保费）', 'unknown'],
    ['年化综合融资成本 8%（按月复利年化）', 'unknown'],
  ] as const) {
    const result = await model.extract([{ id: 'd', role: 'contract', pages: [{ page: 1, text: line }] }], undefined, new AbortController().signal, () => {});
    assert.equal(result.facts.disclosure.quoted_method, method, line);
  }
});

test('a mid-line nominal total cost clause in the S2 sample is grounded instead of erased', async () => {
  const s2 = samples.find(sample => sample.id === 'S2')!;
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({ facts: caseFactsSchema.parse({}), evidence: [], questions: [], conflicts: [] });
  const result = await model.extract([{ id: 'd', role: 'contract', pages: [{ page: 1, text: s2.text }] }], undefined, new AbortController().signal, () => {});
  assert.equal(result.facts.disclosure.quoted_apr, '0.12');
  assert.equal(result.facts.disclosure.quoted_method, 'nominal');
  const quote = result.evidence.find(e => e.field === 'disclosure.quoted_apr');
  assert(quote);
  assert(s2.text.includes(quote!.quote));
  assert.match(quote!.quote, /名义年化综合融资成本12%/);
});

test('a model rate quote survives when the wording escapes the pattern but the percentage matches', async () => {
  const text = '第七条：本笔贷款按一次性收取方式计费，综合成本折算为13.5%（具体以放款日为准）。';
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({
    facts: caseFactsSchema.parse({ disclosure: { quoted_apr: '0.135', quoted_method: 'unknown' } }),
    evidence: [{ id: 'r', field: 'disclosure.quoted_apr', document_id: 'd', page: 1, quote: '综合成本折算为13.5%' }],
    questions: [], conflicts: [],
  });
  const result = await model.extract([{ id: 'd', role: 'contract', pages: [{ page: 1, text }] }], undefined, new AbortController().signal, () => {});
  assert.equal(result.facts.disclosure.quoted_apr, '0.135');
  assert(result.evidence.some(e => e.field === 'disclosure.quoted_apr' && e.quote === '综合成本折算为13.5%'));
  assert(result.questions.some(q => q.field === 'disclosure.quoted_method'));
  assert(!result.questions.some(q => q.field === 'disclosure.quoted_apr'));
});

test('a model rate quote is still erased when no quoted percentage matches its value', async () => {
  const text = '第七条：本笔贷款按一次性收取方式计费，综合成本折算为13.5%（具体以放款日为准）。';
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({
    facts: caseFactsSchema.parse({ disclosure: { quoted_apr: '0.2', quoted_method: 'nominal' } }),
    evidence: [{ id: 'r', field: 'disclosure.quoted_apr', document_id: 'd', page: 1, quote: '综合成本折算为13.5%' }],
    questions: [], conflicts: [],
  });
  const result = await model.extract([{ id: 'd', role: 'contract', pages: [{ page: 1, text }] }], undefined, new AbortController().signal, () => {});
  assert.equal(result.facts.disclosure.quoted_apr, null);
  assert(result.questions.some(q => q.field === 'disclosure.quoted_apr'));
});
