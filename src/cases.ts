import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { commandSchema } from './contracts.ts';
import { caseFactsSchema, type CaseExtraction, type CaseFacts, type Evidence, type LoanResult, type OmittedVisualPages, type RuleResult, type SourceMaterial } from './domain.ts';
import { inferFeePrefills, type FeePrefill } from '../shared/fee-prefill.ts';
import { normalizeCaseFacts } from './facts.ts';
import type { Config } from './config.ts';
import { AppError } from './errors.ts';
import { CaseModel } from './case-model.ts';
import { runPython } from './python.ts';
import { evaluateRules } from './rules.ts';
import { displayDecimal, generateReport, omittedVisualPagesNotice, type AuditReport, type Correction } from './report.ts';
import { LenderSearchService, type LenderSearchResult } from './lender-search.ts';
import {OfficialInfoService} from './official-info.ts';
import type {Activity} from '../shared/progress.ts';
import { formatPageRanges } from '../shared/page-ranges.ts';

type Command = Extract<z.infer<typeof commandSchema>, { type: 'case.start' | 'case.confirm' | 'case.get' | 'case.report' | 'lender.search' | 'lender.detail' }>;
type Emit = (type: string, data: unknown) => void;
type Document = { path: string; mime: string };

/** 每批转写页数、并发批数，以及单份材料最多转录的页数。 */
export const VISUAL_BATCH_PAGES = 4, VISUAL_CONCURRENCY = 2, VISUAL_PAGE_LIMIT = 12;

/** 把需要转录的页码切成批次：≤4 页仍是一批，零额外调用。 */
export function batchVisualPages(pages: number[]): number[][] {
  const batches: number[][] = [];
  for (const page of pages.slice(0, VISUAL_PAGE_LIMIT)) {
    const last = batches.at(-1);
    if (last && last.length < VISUAL_BATCH_PAGES) last.push(page);
    else batches.push([page]);
  }
  return batches;
}

function readableTranscription(text: string): string {
  return /^(?:\s|\[无法辨认\]|【无法辨认】)*$/.test(text) ? '' : text;
}

type CaseRecord = {
  id: string; revision: number; status: 'review' | 'completed'; original: CaseFacts; facts: CaseFacts;
  extraction: CaseExtraction; materials: SourceMaterial[];
  prefill_history: FeePrefill[];
  manual_fee_ids: Set<string>;
  history: { revision: number; confirmed_at: string; changes: Correction[] }[];
  report: AuditReport | null;
  /** 本次未核到的图像页，重算时仍带进报告。 */
  omitted_visual_pages: OmittedVisualPages[];
  lender_search: LenderSearchResult | null;
  activities:Activity[];
  checked:{case_id:string;revision:number;calculation:LoanResult|null;rules:RuleResult[]}|null;
};

export function differences(before: unknown, after: unknown, path = ''): Correction[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (before !== null && after !== null && typeof before === 'object' && typeof after === 'object' && Array.isArray(before) === Array.isArray(after)) {
    const a = before as Record<string, unknown>, b = after as Record<string, unknown>;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key => differences(a[key] ?? null, b[key] ?? null, path ? Array.isArray(after) ? `${path}[${key}]` : `${path}.${key}` : key));
  }
  return [{ field: path, before: before ?? null, after: after ?? null }];
}

/** Fee identity survives display sorting and deletion; array positions do not. */
export function caseDifferences(before: CaseFacts, after: CaseFacts): Correction[] {
  const { fees: oldFees, ...oldFields } = before;
  const { fees: newFees, ...newFields } = after;
  const changes = differences(oldFields, newFields);
  for (const [index, fee] of newFees.entries()) {
    const previous = oldFees.find(item => item.id === fee.id);
    const feeChanges = previous ? differences(previous, fee, `fees[${index}]`)
      : [{ field: `fees[${index}]`, before: null, after: fee }];
    changes.push(...feeChanges.map(change => ({ ...change, fee_id: fee.id, fee_name: fee.name })));
  }
  for (const [index, fee] of oldFees.entries()) if (!newFees.some(item => item.id === fee.id)) {
    changes.push({ field: `fees[${index}]`, before: fee, after: null, fee_id: fee.id, fee_name: fee.name });
  }
  return changes;
}

export function remapFeeEvidence(evidence: Evidence[], source: CaseFacts, target: CaseFacts): Evidence[] {
  return evidence.flatMap(item => {
    const match = /^(?:facts\.)?fees\[(\d+)\](.*)$/.exec(item.field);
    if (!match) return [item];
    const id = source.fees[Number(match[1])]?.id;
    const index = target.fees.findIndex(fee => fee.id === id);
    // Keep the quotation for the historical prefill, but don't attribute a
    // removed fee's evidence to another fee occupying its former position.
    return [{ ...item, field: index < 0 ? `removed_fee.${id ?? 'unknown'}${match[2]}` : `fees[${index}]${match[2]}` }];
  });
}

export class CaseWorkflow {
  settings: Config;
  model: CaseModel;
  search: LenderSearchService;
  official: OfficialInfoService;
  records = new Map<string, CaseRecord>();
  constructor(settings: Config) { this.settings = settings; this.model = new CaseModel(settings); this.search = new LenderSearchService({url:settings.searchMcpURL,authorization:settings.searchAuthorization,timeout:settings.searchTimeout}); this.official=new OfficialInfoService(settings); }

  get(id: string) {
    const record = this.records.get(id);
    if (!record) throw new AppError('CASE_NOT_FOUND', '当前会话中没有该案件。', 404);
    return record;
  }
  view(record: CaseRecord) {
    const provenance: { source_facts?: CaseFacts; fee_prefills?: FeePrefill[]; manual_fee_ids?: string[] } = {
      source_facts: record.original, fee_prefills: [...new Map(record.prefill_history.map(item => [item.fee_id, item])).values()],
      manual_fee_ids: [...record.manual_fee_ids],
    };
    return { case_id: record.id, revision: record.revision, status: record.status, facts: record.facts,
      ...provenance,
      evidence: record.extraction.evidence, questions: record.extraction.questions, conflicts: record.extraction.conflicts,
      fee_suggestions: record.extraction.fee_suggestions,
      materials: record.materials, history: record.history, corrections: caseDifferences(record.original, record.facts), report: record.report, lender_search: record.lender_search,activities:record.activities,checked:record.checked };
  }
  async execute(command: Command, signal: AbortSignal, emit: Emit, document: (id: string) => Document | undefined) {
    const send=emit;
    let activeRecord=command.type==='case.start'?undefined:this.get(command.case_id);
    const pending:Activity[]=[];
    const log=(stage:string,status:Activity['status'],message:string,extra:Partial<Pick<Activity,'document_id'|'page'|'total_pages'|'evidence_ids'|'rule_ids'|'url'>>={},kind:Activity['kind']='process')=>{
      const entry:Activity={id:randomUUID(),timestamp:new Date().toISOString(),revision:activeRecord?.revision??null,stage,status,message:message.slice(0,800),kind,...extra};
      const entries=activeRecord?.activities??pending;entries.push(entry);if(entries.length>180)entries.splice(0,entries.length-180);
      if(activeRecord?.report)activeRecord.report.processing_activity=[...entries];
      send('task.activity',entry);
    };
    const labels:Record<string,string>={parse_pdf:'正在读取 PDF 原文',read_images:'正在转录图片文字',extract_case:'正在抽取字段并核对原文依据',prepare_review:'正在准备核对信息',calculate:'正在按确认数据生成现金流并核算',check_rules:'正在对照检查规则',write_report:'正在撰写报告',read_official_source:'正在读取官方接口正文',search_license:'正在检索许可与持牌来源',search_registry:'正在检索企业登记来源',search_penalty:'正在检索监管处罚来源'};
    emit=(type,data)=>{send(type,data);if(type==='task.progress'){const value=data as {stage:string;document_id?:string};log(value.stage,'started',labels[value.stage]??'正在处理',{...(value.document_id?{document_id:value.document_id}:{})});}};
    const checkpoint = () => { if (signal.aborted) throw new AppError('TASK_CANCELLED', '任务已取消。', 499); };
    const progress = (stage: string) => {
      let last = 0;
      return (bytes: number) => { if (Date.now() - last > 250) { last = Date.now(); emit('model.progress', { stage, received_bytes: bytes }); } };
    };
    if (command.type === 'case.get') { emit('case.snapshot', this.view(this.get(command.case_id))); return; }
    if (command.type === 'case.start') {
      if (this.records.size >= 5) throw new AppError('CASE_LIMIT', '每个会话最多保留五个案件。', 429);
      if (!command.manual_facts && !command.documents.length && !command.text?.trim()) throw new AppError('EMPTY_CASE', '请上传材料、输入文字或使用手工录入。');
      if (command.manual_facts && (command.documents.length || command.text)) throw new AppError('AMBIGUOUS_INPUT', '手工录入与模型抽取应分别提交。');
      const materials: SourceMaterial[] = [];
      const seen = new Set<string>();
      const prepared = new Map<string, { pages: SourceMaterial['pages']; visualPages: number[] }>();
      const omittedVisual: OmittedVisualPages[] = [];
      const pendingImages: { id: string; path: string }[] = [];
      for (const [documentIndex,item] of command.documents.entries()) {
        if (seen.has(item.document_id)) throw new AppError('DUPLICATE_DOCUMENT', '同一材料不能重复提交。');
        seen.add(item.document_id);
        const stored = document(item.document_id);
        if (!stored) throw new AppError('DOCUMENT_NOT_FOUND', '材料不存在或不属于当前会话。', 404);
        let pages: SourceMaterial['pages'] = [];
        let visualPages: number[] = [];
        if (stored.mime === 'application/pdf') {
          emit('task.progress', { stage: 'parse_pdf', document_id: item.document_id });
          const parsed = await runPython(this.settings, 'parse_pdf', { path: stored.path, max_pages: this.settings.maxPdfPages }, signal,p=>log('parse_pdf','completed',`第 ${documentIndex+1}/${command.documents.length} 份材料：已读取第 ${p.page}/${p.total_pages} 页`,{document_id:item.document_id,page:p.page,total_pages:p.total_pages})) as { pages: { page: number; text: string; tables?: string[] }[] };
          // 只把正文与还原表格送进模型；blocks/words 坐标留给 document.parsed 供前端高亮，避免挤占上下文。
          pages = parsed.pages.map(page => page.tables?.length
            ? { page: page.page, text: page.text, tables: page.tables }
            : { page: page.page, text: page.text });
          visualPages = pages.filter(p => !p.text.trim()).map(p => p.page);
          emit('document.parsed', { document_id: item.document_id, ...parsed });
          log('parse_pdf','completed',`PDF 原文读取完成，共 ${pages.length} 页`,{document_id:item.document_id});
        } else {
          // 独立截图先排队，全部材料读完后跨文档合批发给视觉模型，避免 10 张图串行等待。
          pendingImages.push({ id: item.document_id, path: stored.path });
          prepared.set(item.document_id, { pages: [], visualPages: [1] });
          continue;
        }
        if (visualPages.length) {
          emit('task.progress', { stage: 'read_images', document_id: item.document_id });
          // 扫描件页数多时按 4 页一批、最多同时两批：单批仍是原来的 1 次调用，
          // 少于 5 页的老路径完全不变，不引入额外等待。
          const batches = batchVisualPages(visualPages);
          const transcribed: { page: number; text: string }[] = [];
          for (let index = 0; index < batches.length; index += VISUAL_CONCURRENCY) {
            const group = batches.slice(index, index + VISUAL_CONCURRENCY);
            const results = await Promise.all(group.map(async pagesBatch => {
              const visual = await runPython(this.settings, 'prepare_visual', { path: stored.path, pages: pagesBatch, max_pages: pagesBatch.length, format: 'jpeg' }, signal) as { images: { page: number; data: string; mime?: string }[] };
              const pages = await this.model.transcribe(visual.images, signal, progress('read_images'));
              // 每批转完立刻上报：2 批并发时先完成的批次不必等慢批次。
              log('read_images', 'completed', `已完成第 ${formatPageRanges(pagesBatch)} 页图像识别（共 ${Math.min(visualPages.length, VISUAL_PAGE_LIMIT)} 页）`, { document_id: item.document_id });
              return pages;
            }));
            for (const pages of results) transcribed.push(...pages.map(page => ({ ...page, text: readableTranscription(page.text) })));
          }
          log('read_images','completed',`已从 ${transcribed.filter(page => page.text).length} 页图片中读出文字，金额仍需对照原图核对`,{document_id:item.document_id});
          const textPages = new Map(pages.map(p => [p.page, p]));
          for (const page of transcribed) textPages.set(page.page, page);
          pages = [...textPages.values()].sort((a, b) => a.page - b.page);
        }
        prepared.set(item.document_id, { pages, visualPages });
      }
      if (pendingImages.length) {
        emit('task.progress', { stage: 'read_images', document_id: pendingImages[0]!.id });
        const batches: (typeof pendingImages)[] = [];
        for (const entry of pendingImages) {
          const last = batches.at(-1);
          if (last && last.length < VISUAL_BATCH_PAGES) last.push(entry);
          else batches.push([entry]);
        }
        for (let index = 0; index < batches.length; index += VISUAL_CONCURRENCY) {
          const group = batches.slice(index, index + VISUAL_CONCURRENCY);
          await Promise.all(group.map(async batch => {
            const images = await Promise.all(batch.map(async entry => {
              const visual = await runPython(this.settings, 'prepare_visual', { path: entry.path, pages: [1], max_pages: 1, format: 'jpeg' }, signal) as { images: { page: number; data: string; mime?: string }[] };
              const image = visual.images[0];
              return image ? { id: entry.id, data: image.data, mime: image.mime } : null;
            }));
            const usable = images.filter((item): item is { id: string; data: string; mime: string | undefined } => item !== null);
            if (!usable.length) return;
            // 批内用虚拟页号 1..k 送给模型，再按顺序映射回各自的第 1 页。
            const transcribed = await this.model.transcribe(
              usable.map((item, page) => ({ page: page + 1, data: item.data, mime: item.mime })), signal, progress('read_images'));
            let readable = 0;
            for (const page of transcribed) {
              const owner = usable[page.page - 1];
              if (!owner) continue;
              const text = readableTranscription(page.text);
              if (text) readable++;
              prepared.set(owner.id, { pages: [{ page: 1, text }], visualPages: [1] });
            }
            log('read_images','completed',`已从 ${readable} 张截图中读出文字，金额仍需对照原图核对`,{document_id:usable[0]!.id});
          }));
        }
      }
      // 按用户提交顺序拼回，页序在各自材料内已经排好。
      for (const [index, item] of command.documents.entries()) {
        const entry = prepared.get(item.document_id);
        if (!entry) continue;
        materials.push({ id: item.document_id, role: item.role, pages: entry.pages, vision: entry.visualPages.length > 0 });
        if (!entry.visualPages.length) continue;
        const readablePages = new Set(entry.pages.filter(page => page.text.trim()).map(page => page.page));
        const omitted = entry.visualPages.filter(page => !readablePages.has(page));
        if (!omitted.length) continue;
        const coverage = {
          document_id: item.document_id, document_index: index + 1,
          total_visual_pages: entry.visualPages.length,
          transcribed_pages: entry.visualPages.filter(page => readablePages.has(page)),
          omitted_pages: omitted,
        };
        omittedVisual.push(coverage);
        log('read_images', 'warning', omittedVisualPagesNotice([coverage])[0]!, { document_id: item.document_id });
      }
      if (command.text?.trim()) materials.push({ id: 'text', role: 'other', pages: [{ page: 1, text: command.text }] });
      // 先保留全部原文，剩余空间才用于整张辅助表。不要截断表格或挤掉后续材料。
      const pages = materials.flatMap(material => material.pages);
      let remaining = 200000 - pages.reduce((n, page) => n + page.text.length, 0);
      if (remaining < 0) throw new AppError('DOCUMENT_TOO_LONG', '合并后的材料过长，请拆分。', 413);
      for (const page of pages) {
        if (!page.tables) continue;
        page.tables = page.tables.filter(table => {
          if (table.length > remaining) return false;
          remaining -= table.length;
          return true;
        });
        if (!page.tables.length) delete page.tables;
      }
      checkpoint();
      emit('task.progress', { stage: command.manual_facts ? 'prepare_review' : 'extract_case' });
      const extraction: CaseExtraction = command.manual_facts ? { facts: command.manual_facts, evidence: [], questions: [], conflicts: [] }
          : await this.model.extract(materials, command.context, signal, progress('extract_case'), code => {
            emit('model.retry', { stage: 'extract_case', code, attempt: 2 });
            log('extract_case', 'warning', '上一轮抽取未通过校验，正在重新核对原文。');
          });
      if (typeof command.context?.is_student === 'boolean') extraction.facts.borrower.is_student = command.context.is_student;
      if (command.context?.purpose && command.context.purpose !== 'unknown') extraction.facts.borrower.purpose = command.context.purpose;
      extraction.facts = normalizeCaseFacts(extraction.facts);
      checkpoint();
      const record: CaseRecord = { id: randomUUID(), revision: 0, status: 'review', original: structuredClone(extraction.facts), facts: structuredClone(extraction.facts), extraction, materials, prefill_history: structuredClone(extraction.fee_prefills ?? []), manual_fee_ids: new Set(), history: [], report: null, omitted_visual_pages: omittedVisual, lender_search: null,activities:pending,checked:null };
      activeRecord=record;
      log('review','completed',`已整理 ${extraction.evidence.length} 段原文依据、${extraction.questions.length} 项待确认信息，请先核对再计算`,{evidence_ids:extraction.evidence.slice(0,3).map(e=>e.id)},'analysis');
      this.records.set(record.id, record);
      emit('case.review', { ...this.view(record), requires_confirmation: true });
      return;
    }
    const record = this.get(command.case_id);
    if (record.revision !== command.expected_revision) throw new AppError('REVISION_CONFLICT', '案件已更新，请先读取最新版本。', 409);
    if(command.type==='lender.detail'){
      const lookup=record.lender_search;
      if(!lookup)throw new AppError('SEARCH_REQUIRED','请先检索机构的公开来源。',409);
      if(!lookup.categories.some(category=>category.sources.some(source=>source.url===command.url)))throw new AppError('SOURCE_NOT_FOUND','该链接不属于本次检索结果。',404);
      if(!lookup.official_documents?.[command.url] && Object.keys(lookup.official_documents??{}).length>=8)throw new AppError('DETAIL_LIMIT','每次检索最多保留八份官方详情。',429);
      emit('task.progress',{stage:'read_official_source'});
      const detail=await this.official.read(command.url,lookup.name,signal);
      checkpoint();
      lookup.official_documents={...lookup.official_documents,[command.url]:detail};
      log('read_official_source',detail.status==='retrieved'?'completed':'warning',detail.status==='retrieved'?`已读取官方正文；${detail.name_match==='subject_row'?'当事人栏匹配检索名称':detail.name_match==='text_only'?'正文提及该名称，未匹配独立当事人记录':'未匹配到完整机构名称'}`:'本次未能读取官方详情，不表示没有记录',{url:command.url},'analysis');
      if(record.report)record.report.public_source_search=lookup;
      emit('lender.result',{case_id:record.id,revision:record.revision,result:lookup});return;
    }
    if (command.type === 'lender.search') {
      const result = await this.search.search(command.name ?? record.facts.lender.name ?? '',signal,category => emit('task.progress',{stage:'search_'+category}),category=>{
        checkpoint();emit('lender.category',{category});
        log('search_'+category.kind,category.status==='unavailable'?'warning':'completed',`${{license:'许可与持牌',registry:'企业登记',penalty:'监管处罚'}[category.kind]}检索${category.status==='unavailable'?'未完成':`完成，返回 ${category.sources.length} 个公开页面`}`);
      });
      checkpoint(); record.lender_search = result;
      if (record.report) record.report.public_source_search = result;
      emit('lender.result',{case_id:record.id,revision:record.revision,result});
      return;
    }
    if (command.type === 'case.confirm') {
      const facts = normalizeCaseFacts(caseFactsSchema.parse(command.facts));
      const duplicateFees = new Set(facts.fees.map(f => f.id)).size !== facts.fees.length;
      if (duplicateFees) throw new AppError('DUPLICATE_FEE', '费用编号重复，请核对费用清单。');
      const requestedPrefills = new Set(command.prefill_fee_ids ?? []);
      if (requestedPrefills.size) {
        const suggestions = inferFeePrefills(facts, record.extraction.evidence, record.extraction.conflicts, record.original);
        const verified = [...requestedPrefills].map(id => suggestions.find(item => item.fee_id === id && facts.fees.find(fee => fee.id === id)?.included_in_cashflows === item.value));
        if (verified.some(item => !item)) throw new AppError('PREFILL_STALE', '预填依据与当前金额不再一致，请重新核对费用计入方式。', 422);
        for (const item of verified as FeePrefill[]) if (!record.prefill_history.some(previous => JSON.stringify(previous) === JSON.stringify(item))) record.prefill_history.push(item);
      }
      const changes = caseDifferences(record.facts, facts);
      for (const change of changes) if (change.fee_id && change.field.endsWith('.included_in_cashflows') && !requestedPrefills.has(change.fee_id)) record.manual_fee_ids.add(change.fee_id);
      for (const id of requestedPrefills) record.manual_fee_ids.delete(id);
      record.history.push({ revision: record.revision + 1, confirmed_at: new Date().toISOString(), changes });
      record.revision++;
      record.facts = structuredClone(facts);
      record.status = 'review'; record.report = null;
      record.lender_search = null;
      record.checked=null;
      const snapshot = this.view(record);
      emit('case.confirmed', { case_id: record.id, revision: record.revision, corrections: snapshot.corrections,
        source_facts: snapshot.source_facts, fee_prefills: snapshot.fee_prefills, manual_fee_ids: snapshot.manual_fee_ids });
    } else if (!record.history.length) throw new AppError('CONFIRMATION_REQUIRED', '请先核对并确认事实，再生成报告。', 409);
    checkpoint();
    log('calculate','started','将按确认的到账、还款和费用核算；已含费用与独立支付费用分开处理',{},'analysis');
    emit('task.progress', { stage: 'calculate' });
    let calculation: LoanResult | null = null, calculationError: { code: string; message: string } | null = null;
    try { calculation = await runPython(this.settings, 'calculate_loan', record.facts, signal) as LoanResult; }
    catch (error) {
      if (signal.aborted) throw error;
      if (!(error instanceof AppError) || error.status !== 422) throw error;
      calculationError = { code: error.code, message: error.message };
      const missing = (error.details as { fields?: string[] } | undefined)?.fields ?? [];
      for (const field of missing) if (!record.extraction.questions.some(q => q.field === field)) record.extraction.questions.push({ field, question: '请补充或确认该字段后重新计算。' });
      emit('case.calculation_unavailable', { case_id: record.id, ...calculationError, missing_fields: missing });
    }
    checkpoint();
    const paymentLabel = calculation?.excluded_unspecified_fees?.length ? '已知支付合计' : '预计实际支付';
    log('calculate',calculation?'completed':'warning',calculation?`核算完成：${paymentLabel} ${displayDecimal(calculation.summary.total_payment)} 元，其中借款成本（不含还本）${displayDecimal(calculation.summary.total_cost)} 元`:'现有材料不足以完成核算，后续只展示已知事实与待补充项',{},'analysis');
    emit('task.progress', { stage: 'check_rules' });
    const reportEvidence = remapFeeEvidence(record.extraction.evidence, record.original, record.facts);
    const rules = evaluateRules(record.facts, calculation, reportEvidence);
    record.checked={case_id:record.id,revision:record.revision,calculation,rules};
    emit('case.checked',record.checked);
    for(const rule of rules)log('check_rules','completed',`${rule.title}：${rule.reason}`,{rule_ids:[rule.rule_id],evidence_ids:rule.evidence_ids.slice(0,5)},'analysis');
    emit('task.progress', { stage: 'write_report' });
    const report = await generateReport(this.model, {
      facts: record.facts, calculation, calculation_error: calculationError,
      rules, evidence: reportEvidence, corrections: caseDifferences(record.original, record.facts),
      fee_prefills: record.prefill_history,
      omitted_visual_pages: record.omitted_visual_pages,
    }, signal, progress('write_report'),draft=>{
      emit('report.draft',draft);
      if(draft.status==='validating')log('validate_report','started',`第 ${draft.attempt} 次草稿已接收，正在校验金额占位符与规则引用`);
      if(draft.status==='retrying')log('write_report','warning','上一份草稿未通过校验，已撤回并重新撰写');
      if(draft.status==='discarded')log('write_report','warning',signal.aborted?'已取消报告草稿；已核算结果保留':'草稿不可用，改用确定性模板保留结果');
    });
    checkpoint();
    record.report = report; record.status = 'completed';
    report.public_source_search = record.lender_search;
    log('write_report','completed',report.generation.mode==='ai'?'报告已完成金额占位符与规则引用校验':'已生成确定性模板报告');
    report.processing_activity=[...record.activities];
    if (report.generation.error_code) emit('report.warning', { case_id: record.id, code: report.generation.error_code, message: 'AI 概要暂不可用，当前概要由规则核查结果生成。' });
    emit('report.result', { case_id: record.id, revision: record.revision, report });
  }
}
