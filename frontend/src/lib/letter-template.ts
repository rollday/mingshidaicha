/**
 * 报告后的两种“立刻能用”的材料，全部由确定性模板生成：
 * 不调用模型、不消耗 token，同样输入永远得到同样输出。
 * 只重述报告里已确认的事实与已算出的数字，不新增任何结论。
 */
import type { AuditReport } from '../types/audit.ts';
import { decimal, percent } from './format.ts';
import { dedupeEvidence } from './report-display.ts';
import { ruleListGroups } from '../../../shared/rule-policy.ts';
import { APR_METHOD_NAMES, comparisonMethodLabel } from '../../../shared/apr-comparison.ts';
import { formatPageRanges } from '../../../shared/page-ranges.ts';

export type LetterKind = 'verify' | 'complaint';

const KIND_TITLE: Record<LetterKind, string> = {
  verify: '关于核实贷款综合融资成本的书面函',
  complaint: '关于贷款综合融资成本披露问题的反馈材料（可提交 12378 或属地金融监管部门）',
};

/** 北京时间当天，避免凌晨 0–8 点落成昨天。 */
export function shanghaiDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export type FeeSaving = {
  /** 剔除未明示且另付费用后的同口径年化。 */
  without_undisclosed: string | null;
  /** 当前口径（含全部已确认费用）的年化。 */
  with_all_fees: string | null;
  /** 两个年化用的口径：nominal / effective / simple / xirr。 */
  method: string;
  /** 这些费用全期合计，也就是免掉能少付的金额。 */
  saving: string;
  fee_names: string[];
};

/** 费用对照测算的年化口径名，跟后端 returned method 对齐；调用方还会拼一个“口径”后缀，故 unknown 退成“年化”。 */
export function savingMethodLabel(method: string): string {
  return method === 'unknown' ? '年化' : (APR_METHOD_NAMES[method] ?? '年化');
}

/**
 * 表外费用测算只读后端同口径对照结果（without_undisclosed_fees）。
 * 老报告没有该字段时返回 null：宁可不显示，也不拿含费年化冒充“仅按本息”。
 */
export function feeSavingEstimate(report: AuditReport): FeeSaving | null {
  const result = report.calculation?.without_undisclosed_fees;
  if (!result || !(Number(result.saving_total) > 0)) return null;
  return {
    without_undisclosed: result.apr_without_fees,
    with_all_fees: result.apr_with_fees,
    method: result.method,
    saving: result.saving_total,
    fee_names: result.fee_names,
  };
}

/** 已确认问题与实质待核项；缺件（自己没传明示表）与未覆盖项不进对外函件。 */
function issues(report: AuditReport) {
  return ruleListGroups(report.rules).active
    .filter(rule => rule.status === 'triggered' || rule.pending_group !== 'not_covered')
    .map(rule => ({
      title: rule.title,
      reason: rule.reason,
      citation: rule.status === 'triggered' && rule.citation?.verification === 'official_checked'
        ? [rule.citation.document, rule.citation.article].filter(Boolean).join(' ')
        : '',
    }));
}

export function buildLetter(
  report: AuditReport,
  kind: LetterKind,
  options: { today?: string; applicant?: string } = {},
): string {
  const { facts, calculation } = report;
  const loan = facts.loan;
  const lender = facts.lender.name ?? '（机构名称待确认）';
  const today = options.today ?? shanghaiDate();
  const applicant = options.applicant?.trim() || '（借款人姓名）';
  const issueList = issues(report);
  const confirmed = issueList.length > 0;
  const target = kind === 'complaint'
    ? ['致：国家金融监督管理总局（12378 金融消费者投诉维权热线）', `涉及机构：${lender}`]
    : [`致：${lender}`];

  const excluded = calculation?.excluded_unspecified_fees ?? [];
  const omitted = report.omitted_visual_pages ?? [];
  const knownOnly = excluded.length > 0;

  const basics = [
    `合同本金：${decimal(loan.principal)} 元`,
    loan.term_periods !== null ? `期数：${loan.term_periods} 期` : '',
    loan.period_payment !== null ? `每期还款：${decimal(loan.period_payment)} 元` : '',
    calculation ? `还款计划合计：${decimal(calculation.summary.total_repayment)} 元` : '',
    calculation ? `另付费用合计：${decimal(calculation.summary.total_additional_fees)} 元` : '',
    calculation ? `按材料重算的实际支付合计：${decimal(calculation.summary.total_payment)} 元${knownOnly ? '（仅含已知金额）' : ''}` : '',
  ].filter(Boolean);

  const comparison = calculation?.calculation.comparison;
  const rateLines = comparison && comparison.quoted_apr
    ? [
        `合同或明示表标注的年化：${percent(comparison.quoted_apr)}`,
        comparison.computed_apr
          ? `按材料重算的年化：${percent(comparison.computed_apr)}（${comparisonMethodLabel(comparison)}${knownOnly ? '，仅含已知金额' : ''}）`
          : '',
        // 有未载明金额的费用时，重算只是成本下限，不能把差额写成已确认差异。
        comparison.gap_pp && !knownOnly ? `两者相差：${decimal(comparison.gap_pp, 2)} 个百分点` : '',
        knownOnly && comparison.computed_apr
          ? `上述重算仅覆盖已知金额，属成本下限，暂不含未载明费用，是否与标注存在差异需补齐后再判。`
          : '',
      ].filter(Boolean)
    : [];

  const excludedNote = excluded.length
    ? [`当前重算年化未包含合同提及但未载明金额的费用（${excluded.map(fee => fee.name).join('、')}），真实综合成本只会更高，请一并补充说明。`]
    : [];
  const omittedNote = omitted.length
    ? [`本次未核查的图像页：${omitted.map(item => `第 ${item.document_index} 份材料第 ${formatPageRanges(item.omitted_pages)} 页`).join('；')}，请补传后由本人另行核对。`]
    : [];

  const asks = kind === 'verify'
    ? [
        '请书面说明上述年化成本的计算口径（单利／复利／按实际现金流年化），并给出完整费用清单与收费主体。',
        '如明示表未载明某项收费标准，请补充对应的收费协议或条款原文。',
        ...(confirmed ? ['如上述重算结果与贵机构口径不一致，请说明差异原因并提供计算过程。'] : []),
      ]
    : [
        `请求核实该笔贷款综合融资成本的${confirmed ? '实际口径与披露是否一致' : '计算口径与披露是否清晰完整'}。`,
        ...(confirmed
          ? ['请求核查是否存在以服务费、担保费等形式变相提高融资成本的情形。', '对不符合披露或收费规定的情形，请依法处理。']
          : ['如披露内容清晰完整，也请将核查结论书面告知本人。']),
      ];

  const evidence = dedupeEvidence(report.evidence).slice(0, 6)
    .map((item, index) => `${index + 1}. ${item.quote.replace(/\s+/g, ' ').slice(0, 120)}`);

  const section = (index: number) => ['一', '二', '三', '四', '五', '六'][index - 1];

  return [
    KIND_TITLE[kind],
    '',
    ...target,
    '',
    `本人${applicant}就${kind === 'complaint' ? `与涉及机构的` : `与贵机构的`}一笔贷款，依据现有材料核对如下，请予核实。`,
    '',
    `${section(1)}、基本情况`,
    ...basics.map(line => `- ${line}`),
    ...(rateLines.length ? ['', `${section(2)}、成本口径`, ...rateLines.map(line => `- ${line}`)] : []),
    '',
    `${section(rateLines.length ? 3 : 2)}、需要核实的问题`,
    ...(excludedNote.length ? excludedNote.map(line => `- ${line}`) : []),
    ...(omittedNote.length ? omittedNote.map(line => `- ${line}`) : []),
    ...(confirmed
      ? issueList.map((item, index) => `${index + 1}. ${item.title}：${item.reason}${item.citation ? `（依据：${item.citation}）` : ''}`)
      : ['暂未发现明确差异，仅请对方书面确认上述口径。']),
    '',
    `${section(rateLines.length ? 4 : 3)}、具体请求`,
    ...asks.map((item, index) => `${index + 1}. ${item}`),
    '',
    `${section(rateLines.length ? 5 : 4)}、随附材料`,
    '- 借款合同、还款计划及综合融资成本明示表（复印件或截图）',
    ...(evidence.length ? ['- 本函所引原文：', ...evidence.map(line => `  ${line}`)] : []),
    '',
    kind === 'complaint'
      ? '以上内容依据本人提供的材料整理，不构成法律意见；如与涉及机构记录不一致，请以核查结果及机构书面说明为准。'
      : '以上内容依据本人提供的材料整理，不构成法律意见；如与贵机构记录不一致，请以贵机构书面说明为准。',
    '',
    `申请人：${applicant}`,
    `日期：${today}`,
  ].join('\n');
}
