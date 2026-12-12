import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/config.ts';
import { commandSchema } from '../src/contracts.ts';
import { caseFactsSchema } from '../src/domain.ts';
import { CaseWorkflow, caseDifferences, remapFeeEvidence, batchVisualPages } from '../src/cases.ts';
import { displayDecimal, generateReport, omittedVisualPagesNotice, type ReportInput } from '../src/report.ts';
import { formatPageRanges } from '../shared/page-ranges.ts';
import { CaseModel, locateQuote } from '../src/case-model.ts';
import {LenderSearchService} from '../src/lender-search.ts';
import {OfficialInfoService} from '../src/official-info.ts';

function facts() {
  return caseFactsSchema.parse({ borrower: { is_student: false, purpose: '普通消费' }, lender: { type: 'bank', internet_assisted: false },
    loan: { principal: '10000', disbursed: '10000', term_periods: 12, period_payment: '888.49', repay_method: 'equal_installment', start_date: '2026-09-01' },
    disclosure: { present: true, quoted_apr: '0.12', quoted_method: 'nominal', items_complete: true, contingent_disclosed: true },
    fees: [{ id: 'service', name: '服务费', amount: '50', timing: 'per_period', payee_type: 'platform', in_disclosure: false, included_in_cashflows: false, included_in_disclosed_cost: false, contingent: false }],
    funds_to: 'borrower', marketing_phrases: ['按合同约定还款'],
  });
}
function modelWriting(_system: string, content: any) {
  const input: ReportInput = JSON.parse(content);
  return { summary: '已按确认事实核算，额外费用合计{{summary.total_additional_fees}}，请核对明示项目。',
    findings: input.rules.filter(r => r.status === 'triggered').map(r => ({ rule_id: r.rule_id, explanation: '现有确认事实显示该项需要关注，请结合原文进一步核实。' })),
    actions: [{ rule_id: 'R03', text: '向贷款人索取完整收费清单并确认费用披露情况。' }],
    limitations: ['依据现有材料及用户确认信息，主体资质没有经过本系统联网核验。'],
  };
}

test('confirmation completes calculation, checks, AI report and revision history', async () => {
  const workflow = new CaseWorkflow({ ...config, apiKey: undefined });
  workflow.model.json = async (system, content) => modelWriting(system, content);
  const events: { type: string; data: any }[] = [];
  const emit = (type: string, data: unknown) => events.push({ type, data });
  await workflow.execute(commandSchema.parse({ type: 'case.start', request_id: 'a', manual_facts: facts() }) as any, new AbortController().signal, emit, () => undefined);
  const review = events.find(e => e.type === 'case.review')!.data;
  const changed = structuredClone(review.facts); changed.fees[0].amount = '55';
  await workflow.execute(commandSchema.parse({ type: 'case.confirm', request_id: 'b', case_id: review.case_id, expected_revision: 0, facts: changed }) as any, new AbortController().signal, emit, () => undefined);
  const report = events.find(e => e.type === 'report.result')!.data.report;
  assert.equal(report.generation.mode, 'ai');
  assert.match(report.narrative.summary, /660.00元/);
  assert.equal(report.calculation.summary.total_additional_fees, '660');
  assert.equal(report.rules.find((r: any) => r.rule_id === 'R02').status, 'triggered');
  assert.equal(report.rules.find((r: any) => r.rule_id === 'R03').status, 'triggered');
  assert.deepEqual(report.corrections, [{ field: 'fees[0].amount', before: '50', after: '55', fee_id: 'service', fee_name: '服务费' }]);
  const snapshot = workflow.view(workflow.get(review.case_id));
  assert.equal(snapshot.revision, 1); assert.equal(snapshot.history.length, 1); assert.equal(snapshot.status, 'completed');
  await assert.rejects(workflow.execute({ type: 'case.confirm', request_id: 'stale', case_id: review.case_id, expected_revision: 0, facts: changed }, new AbortController().signal, emit, () => undefined), { code: 'REVISION_CONFLICT' });
  assert.equal(snapshot.revision, workflow.get(review.case_id).revision);
});

test('report requires confirmation and cases are scoped to their session workflow', async () => {
  const workflow = new CaseWorkflow({ ...config, apiKey: undefined });
  let id = '';
  await workflow.execute({ type: 'case.start', request_id: 'a', documents: [], manual_facts: facts() }, new AbortController().signal, (_type, data: any) => { id = data.case_id; }, () => undefined);
  await assert.rejects(workflow.execute({ type: 'case.report', request_id: 'b', case_id: id, expected_revision: 0 }, new AbortController().signal, () => {}, () => undefined), { code: 'CONFIRMATION_REQUIRED' });
  assert.throws(() => new CaseWorkflow({ ...config, apiKey: undefined }).get(id), { code: 'CASE_NOT_FOUND' });
});

test('public source search stays versioned and never mutates licensing facts or risk rules',async()=>{
  const workflow=new CaseWorkflow({...config,apiKey:undefined});
  const url='https://www.nfra.gov.cn/cn/view/pages/ItemDetail.html?docId=900000011';
  workflow.search=new LenderSearchService({url:'https://search.example/mcp',timeout:1000},async()=>({content:[{type:'text',text:`[1] Title: 长川银行公告\nURL: ${url}\n[Text]: 长川银行相关公开信息`}]}));
  workflow.official=new OfficialInfoService(config,async()=>Response.json({rptCode:200,data:{docId:900000011,docClob:'<table><tr><th>当事人名称</th><th>行政处罚内容</th></tr><tr><td>长川银行</td><td>罚款50万元</td></tr></table>'}}));
  let id='';const emit=(type:string,data:any)=>{if(type==='case.review')id=data.case_id;};
  const original=facts();original.lender.name='长川银行';
  const signal=new AbortController().signal;
  await workflow.execute({type:'case.start',request_id:'a',documents:[],manual_facts:original},signal,emit,()=>undefined);
  await workflow.execute({type:'case.confirm',request_id:'b',case_id:id,expected_revision:0,facts:original},signal,emit,()=>undefined);
  const record=workflow.get(id),before=structuredClone(record.report!.rules);
  await assert.rejects(workflow.execute({type:'lender.detail',request_id:'no-search',case_id:id,expected_revision:1,url},signal,emit,()=>undefined),{code:'SEARCH_REQUIRED'});
  await workflow.execute({type:'lender.search',request_id:'c',case_id:id,expected_revision:1},signal,emit,()=>undefined);
  assert.equal(record.facts.lender.licensed,null);assert.deepEqual(record.report!.rules,before);assert.equal(record.revision,1);
  assert.equal(record.report!.public_source_search?.name,'长川银行');
  assert.equal(record.lender_search?.license_determination,'not_performed');
  await assert.rejects(workflow.execute({type:'lender.detail',request_id:'foreign-source',case_id:id,expected_revision:1,url:url+'2'},signal,emit,()=>undefined),{code:'SOURCE_NOT_FOUND'});
  await assert.rejects(workflow.execute({type:'lender.detail',request_id:'stale-detail',case_id:id,expected_revision:0,url},signal,emit,()=>undefined),{code:'REVISION_CONFLICT'});
  await workflow.execute(commandSchema.parse({type:'lender.detail',request_id:'detail',case_id:id,expected_revision:1,url}) as any,signal,emit,()=>undefined);
  assert.equal(record.report!.public_source_search?.official_documents?.[url]?.name_match,'subject_row');
  assert.equal(workflow.view(record).lender_search?.official_documents?.[url]?.matched_rows[0]?.cells[1],'罚款50万元');
  assert.equal(record.facts.lender.licensed,null);assert.deepEqual(record.report!.rules,before);assert.equal(record.revision,1);
  await assert.rejects(workflow.execute({type:'lender.search',request_id:'d',case_id:id,expected_revision:0},signal,emit,()=>undefined),{code:'REVISION_CONFLICT'});
  await workflow.execute({type:'case.confirm',request_id:'e',case_id:id,expected_revision:1,facts:original},signal,emit,()=>undefined);
  assert.equal(record.lender_search,null);assert.equal(record.report!.public_source_search,null);
});

test('missing calculation data yields a clearly partial template report during model outage', async () => {
  const workflow = new CaseWorkflow({ ...config, apiKey: undefined });
  const partial = facts(); partial.loan.disbursed = null;
  let review: any, report: any;
  const emit = (type: string, data: any) => { if (type === 'case.review') review = data; if (type === 'report.result') report = data.report; };
  await workflow.execute({ type: 'case.start', request_id: 'a', documents: [], manual_facts: partial }, new AbortController().signal, emit, () => undefined);
  await workflow.execute({ type: 'case.confirm', request_id: 'b', case_id: review.case_id, expected_revision: 0, facts: partial }, new AbortController().signal, emit, () => undefined);
  assert.equal(report.conclusion.partial, true); assert.equal(report.calculation, null);
  assert.equal(report.generation.mode, 'template'); assert.equal(report.calculation_error.code, 'MISSING_FIELDS');
  assert.equal(report.rules.find((r: any) => r.rule_id === 'R02').status, 'insufficient_data');
});

test('AI writing containing invented numbers or unrelated rules is rejected without losing facts', async () => {
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({ summary: '实际年化99%。', findings: [], actions: [], limitations: ['仅供参考。'] });
  const input: ReportInput = { facts: facts(), calculation: null, calculation_error: null, rules: [], evidence: [], corrections: [] };
  let report = await generateReport(model, input, new AbortController().signal, () => {});
  assert.equal(report.generation.mode, 'template'); assert.equal(report.generation.error_code, 'REPORT_UNSUPPORTED_CLAIM');
  model.json = async () => ({ summary: '需要核实。', findings: [{ rule_id: 'R99', explanation: '需核实。' }], actions: [], limitations: ['仅供参考。'] });
  report = await generateReport(model, input, new AbortController().signal, () => {});
  assert.equal(report.generation.error_code, 'REPORT_INVALID_REFERENCE'); assert.deepEqual(report.facts, input.facts);
});

test('display formatting preserves large decimals and performs only string/BigInt rounding', () => {
  assert.equal(displayDecimal('123456789012345678901234.995'), '123456789012345678901235.00');
  assert.equal(displayDecimal('0.126', 2, 2), '12.60');
  assert.equal(displayDecimal('-0.005', 2, 2), '-0.50');
});

test('rendering does not duplicate units adjacent to trusted numeric placeholders', async () => {
  const model = new CaseModel({ ...config, apiKey: undefined });
  model.json = async () => ({ summary: '本金{{loan.principal}}元，共{{loan.term_periods}}期。', findings: [], actions: [], limitations: ['仅根据提供材料。'] });
  const report = await generateReport(model, { facts: facts(), calculation: null, calculation_error: null, rules: [], evidence: [], corrections: [] }, new AbortController().signal, () => {});
  assert.equal(report.generation.mode, 'ai');
  assert.equal(report.narrative.summary, '本金10000.00元，共12期。');
});

test('layout-only quote matching restores source text and never changes a number', () => {
  assert.equal(locateQuote('实际到账 10000\n元。', '实际到账10000元。'), '实际到账 10000\n元。');
  assert.equal(locateQuote('实际到账 10000\n元。', '实际到账10001元。'), null);
  assert.equal(locateQuote('实际到账10000元。', '实际到账10000元，另收费。'), null);
});

test('quote matching tolerates half-width punctuation but still returns the full-width source', () => {
  const source = '借款本金：10,000元（共12期），年化12%';
  // 模型常把全角标点写成半角：能配上，但必须还原成原文的标点。
  assert.equal(locateQuote(source, '借款本金:10,000元(共12期),年化12%'), source);
  assert.equal(locateQuote(source, '借款本金:10,001元(共12期),年化12%'), null);
  assert.equal(locateQuote('服务费150元', '50元'), null);
  assert.equal(locateQuote('服务费1.50元', '50元'), null);
  assert.equal(locateQuote('服务费150元，管理费50元', '50元'), '50元');
  assert.equal(locateQuote('服务费１，１５０元', '150元'), null);
});

test('report accepts approved correction values directly and can also render correction placeholders', async () => {
  const model = new CaseModel({ ...config, apiKey: undefined });
  let calls = 0;
  model.json = async () => ++calls === 1
    ? { summary: '服务费从50元改为55元。', findings: [], actions: [], limitations: ['依据确认事实。'] }
    : { summary: '服务费从{{corrections.0.before}}调整为{{corrections.0.after}}。', findings: [], actions: [], limitations: ['依据确认事实。'] };
  const report = await generateReport(model, { facts: facts(), calculation: null, calculation_error: null, rules: [], evidence: [], corrections: [{ field: 'fees[0].amount', before: '50', after: '55' }] }, new AbortController().signal, () => {});
  assert.equal(calls, 1); assert.equal(report.generation.mode, 'ai'); assert.equal(report.generation.attempts, 1);
  assert.equal(report.narrative.summary, '服务费从50元改为55元。');
});

test('visual pages are transcribed in 4-page batches with a 12-page ceiling', () => {
  // ≤4 页仍是单批：老路径的调用次数和耗时完全不变。
  assert.deepEqual(batchVisualPages([1, 2, 3, 4]), [[1, 2, 3, 4]]);
  assert.deepEqual(batchVisualPages([2, 5, 9]), [[2, 5, 9]]);
  assert.deepEqual(batchVisualPages([]), []);
  // 9 页切成 3 批，两批并发跑完再跑最后一批。
  assert.deepEqual(batchVisualPages([1, 2, 3, 4, 5, 6, 7, 8, 9]), [[1, 2, 3, 4], [5, 6, 7, 8], [9]]);
  // 单份材料最多转录 12 页，超出部分不再切批（保持 30 页 PDF 的解析成本不变）。
  assert.deepEqual(batchVisualPages(Array.from({ length: 20 }, (_, index) => index + 1)), [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]]);
});

test('pages skipped by the 12-page visual ceiling land in the report limitations', async () => {
  // 第 13 页起不再送入转写（batchVisualPages 已锁 12 页上限），但报告必须自证这几页没核。
  assert.deepEqual(batchVisualPages(Array.from({ length: 13 }, (_, index) => index + 1)).flat(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const workflow = new CaseWorkflow({ ...config, apiKey: undefined });
  workflow.model.json = async (system, content) => modelWriting(system, content);
  let review: any, report: any;
  const emit = (type: string, data: any) => { if (type === 'case.review') review = data; if (type === 'report.result') report = data.report; };
  const signal = new AbortController().signal;
  await workflow.execute(commandSchema.parse({ type: 'case.start', request_id: 'a', manual_facts: facts() }) as any, signal, emit, () => undefined);
  workflow.get(review.case_id).omitted_visual_pages = [{
    document_id: 'doc-scan', document_index: 1, total_visual_pages: 13,
    transcribed_pages: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], omitted_pages: [13],
  }];
  await workflow.execute(commandSchema.parse({ type: 'case.confirm', request_id: 'b', case_id: review.case_id, expected_revision: 0, facts: facts() }) as any, signal, emit, () => undefined);
  assert.equal(report.conclusion.information_incomplete, true);
  assert.deepEqual(report.omitted_visual_pages[0].omitted_pages, [13]);
  assert(report.narrative.limitations.some((item: string) => item.includes('第 13 页未纳入抽取与核查')), report.narrative.limitations.join(' / '));
});

test('page ranges are collapsed for display', () => {
  assert.equal(formatPageRanges([13]), '13');
  assert.equal(formatPageRanges([13, 14, 15, 17]), '13–15、17');
  assert.equal(formatPageRanges([3, 1, 2, 9]), '1–3、9');
  assert.deepEqual(omittedVisualPagesNotice([{ document_id: 'd', document_index: 2, total_visual_pages: 15, transcribed_pages: [1], omitted_pages: [14, 15] }]),
    ['第 2 份材料第 14–15 页未纳入抽取与核查。请上传清晰版本，长扫描件可以拆分后再试。']);
});

test('a 13-page scanned PDF is truncated at page 12 and the skipped page is reported end to end', async (t) => {
  // 现有用例是手工塞 omitted_visual_pages；这里走真实 parse_pdf，锁住 case.start 自己记录缺页的分支。
  const dir = mkdtempSync(join(tmpdir(), 'mingshidaicha-scan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pdf = join(dir, 'scan.pdf');
  execFileSync(config.python, ['-c',
    'import fitz, sys\ndoc = fitz.open()\nfor _ in range(13):\n    doc.new_page()\ndoc.save(sys.argv[1])', pdf]);

  const workflow = new CaseWorkflow({ ...config, apiKey: undefined });
  const batches: number[][] = [];
  workflow.model.transcribe = async images => {
    batches.push(images.map(image => image.page));
    return images.map(image => ({ page: image.page, text: image.page === 2 ? '  ' : `第 ${image.page} 页扫描件：借款金额 10000 元，分 12 期还款。` }));
  };
  workflow.model.extract = async () => ({ facts: facts(), evidence: [], questions: [], conflicts: [] });
  workflow.model.json = async (system, content) => modelWriting(system, content);

  let review: any, report: any;
  const emit = (type: string, data: any) => { if (type === 'case.review') review = data; if (type === 'report.result') report = data.report; };
  const signal = new AbortController().signal;
  const scanned = '00000000-0000-4000-8000-000000000013';
  const document = (id: string) => id === scanned ? { path: pdf, mime: 'application/pdf' } : undefined;
  await workflow.execute(commandSchema.parse({ type: 'case.start', request_id: 'a', documents: [{ document_id: scanned, role: 'contract' }] }) as any, signal, emit, document);

  // 只把 1–12 页交给视觉模型，按 4 页一批切成 3 批，第 13 页不送。
  assert.deepEqual(batches.map(batch => batch.length), [4, 4, 4]);
  assert.deepEqual([...new Set(batches.flat())].sort((left, right) => left - right), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert(!batches.flat().includes(13));

  await workflow.execute(commandSchema.parse({ type: 'case.confirm', request_id: 'b', case_id: review.case_id, expected_revision: 0, facts: facts() }) as any, signal, emit, document);
  assert.deepEqual(report.omitted_visual_pages.map((item: any) => [item.document_index, item.omitted_pages]), [[1, [2, 13]]]);
  assert.deepEqual(report.omitted_visual_pages[0].transcribed_pages, [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(report.conclusion.information_incomplete, true);
  assert(report.narrative.limitations.some((item: string) => item.includes('第 2、13 页未纳入抽取与核查')), report.narrative.limitations.join(' / '));
});

test('an unreadable screenshot in a batch is reported against the right document', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mingshidaicha-images-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'screenshot.png');
  execFileSync(config.python, ['-c', 'from PIL import Image\nimport sys\nImage.new("RGB", (20, 20), "white").save(sys.argv[1])', path]);
  const workflow = new CaseWorkflow({ ...config, apiKey: undefined });
  workflow.model.transcribe = async () => [{ page: 2, text: '[无法辨认]' }, { page: 1, text: '借款本金 10000 元。[无法辨认]' }];
  const original = facts();
  workflow.model.extract = async materials => {
    assert.match(materials[0]!.pages[0]!.text, /借款本金/);
    assert.equal(materials[1]!.pages[0]!.text, '');
    return { facts: original, evidence: [], questions: [], conflicts: [] };
  };
  workflow.model.json = async (system, content) => modelWriting(system, content);
  const signal = new AbortController().signal;
  const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
  const document = () => ({ path, mime: 'image/png' });
  let caseId = '';
  await workflow.execute({ type: 'case.start', request_id: 'a', documents: ids.map(document_id => ({ document_id, role: 'contract' })) },
    signal, (type, data: any) => { if (type === 'case.review') caseId = data.case_id; }, document);
  await workflow.execute({ type: 'case.confirm', request_id: 'b', case_id: caseId, expected_revision: 0, facts: original }, signal, () => {}, document);

  const report = workflow.get(caseId).report!;
  assert.deepEqual(report.omitted_visual_pages, [{
    document_id: ids[1], document_index: 2, total_visual_pages: 1,
    transcribed_pages: [], omitted_pages: [1],
  }]);
  assert.equal(report.conclusion.partial, false);
  assert.equal(report.conclusion.information_incomplete, true);
  assert.match(report.narrative.limitations.join('\n'), /第 2 份材料第 1 页未纳入抽取与核查/);
});

test('contract keeps a total ceiling while per-type limits stay with the server', () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const parse = (count: number) => commandSchema.safeParse({ type: 'case.start', request_id: 'a', documents: Array.from({ length: count }, (_, index) => ({ document_id: id(index + 1), role: 'other' })) });
  // 10 张截图是本次新增的能力；11~15 由服务端按“PDF 5 份 / 图片 10 张”分别拦截。
  assert.equal(parse(10).success, true);
  assert.equal(parse(15).success, true);
  assert.equal(parse(16).success, false);
});

test('case.start forwards restored Markdown tables to the model while keeping layout coordinates only in document.parsed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mingshidaicha-table-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pdf = join(dir, 'table.pdf');
  execFileSync(config.python, ['-c',
    'import sys\nfrom reportlab.lib import colors\nfrom reportlab.platypus import SimpleDocTemplate, Table, TableStyle\ndoc = SimpleDocTemplate(sys.argv[1])\nt = Table([["Fee Item", "Amount", "Timing"], ["Service Fee", "50", "Per Month"]])\nt.setStyle(TableStyle([("GRID", (0,0), (-1,-1), 0.5, colors.black)]))\ndoc.build([t])', pdf]);

  const workflow = new CaseWorkflow({ ...config, apiKey: undefined });
  let seenMaterials: any[] = [];
  workflow.model.extract = async materials => {
    seenMaterials = materials;
    return { facts: facts(), evidence: [], questions: [], conflicts: [] };
  };

  let parsedEvent: any;
  const signal = new AbortController().signal;
  const docId = '00000000-0000-4000-8000-000000000021';
  await workflow.execute(
    commandSchema.parse({ type: 'case.start', request_id: 'a', documents: [{ document_id: docId, role: 'disclosure' }] }) as any,
    signal,
    (type, data) => { if (type === 'document.parsed') parsedEvent = data; },
    id => id === docId ? { path: pdf, mime: 'application/pdf' } : undefined,
  );

  const modelPage = seenMaterials[0]?.pages[0];
  assert.ok(modelPage);
  assert.ok(Array.isArray(modelPage.tables) && modelPage.tables.length === 1);
  assert.match(modelPage.tables[0], /\|.*Service Fee.*\|.*50.*\|/);
  assert.equal('blocks' in modelPage, false);
  assert.equal('words' in modelPage, false);

  assert.ok(Array.isArray(parsedEvent?.pages?.[0]?.blocks));
  assert.ok(Array.isArray(parsedEvent?.pages?.[0]?.words));

  // 重建表格只是辅助信息，不能挤掉原文，也不能让合并后的材料突破 20 万字。
  const text = '文'.repeat(200000 - modelPage.text.length);
  await workflow.execute(
    commandSchema.parse({ type: 'case.start', request_id: 'b', text, documents: [{ document_id: docId, role: 'disclosure' }] }) as any,
    signal, () => {}, id => id === docId ? { path: pdf, mime: 'application/pdf' } : undefined,
  );
  assert.equal(seenMaterials[0].pages[0].text, modelPage.text);
  assert.equal(seenMaterials[1].pages[0].text, text);
  assert.equal(seenMaterials[0].pages[0].tables, undefined);
});
