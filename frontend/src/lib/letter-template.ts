/**
 * 报告后的两种“立刻能用”的材料，全部由确定性模板生成：
 * 不调用模型、不消耗 token，同样输入永远得到同样输出。
 * 只重述报告里已确认的事实与已算出的数字，不新增任何结论。
 */
import type { AuditReport } from '../types/audit.ts';

export type LetterKind = 'verify' | 'complaint';

const KIND_TITLE: Record<LetterKind, string> = {
  verify: '关于核实贷款综合融资成本的书面函',
  complaint: '关于贷款综合融资成本披露问题的投诉材料（可提交 12378 或属地金融监管部门）',
};

/** 金额只做千分位与两位小数，不参与任何运算。 */
export function formatMoney(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const [integerPart = '', decimals = ''] = value.split('.');
  const sign = integerPart.startsWith('-') ? '-' : '';
  const digits = sign ? integerPart.slice(1) : integerPart;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${grouped}${decimals ? `.${decimals.padEnd(2, '0').slice(0, 2)}` : '.00'}`;
}

/** 年化用的是小数（0.2253），展示成 22.53%。 */
export function formatPercent(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return `${(Number(value) * 100).toFixed(2)}%`;
}

export type FeeSaving = {
  /** 只按本息算的名义年化。 */
  principal_only: string | null;
  /** 含已确认另付费用的年化。 */
  with_fees: string | null;
  /** 全期另付费用合计，也就是“如果这些费用免掉能少付多少”。 */
  saving: string;
};

/** 表外费用测算：只用报告里已有的数字，缺一项就返回 null，不猜。 */
export function feeSavingEstimate(report: AuditReport): FeeSaving | null {
  const calculation = report.calculation;
  if (!calculation) return null;
  const saving = calculation.summary.total_additional_fees;
  if (!saving || Number(saving) <= 0) return null;
  return {
    principal_only: calculation.calculation.nominal_apr,
    with_fees: calculation.calculation.comparison?.computed_apr ?? null,
    saving,
  };
}

/** 把命中与实质待核的规则整理成清单，只用用户看得懂的标题与理由。 */
function issues(report: AuditReport) {
  return report.rules
    .filter(rule => rule.status === 'triggered' || (rule.status === 'insufficient_data' && rule.pending_group !== 'not_covered'))
    .map(rule => ({ title: rule.title, reason: rule.reason, action: rule.action, triggered: rule.status === 'triggered' }));
}

export function buildLetter(
  report: AuditReport,
  kind: LetterKind,
  options: { today?: string; applicant?: string } = {},
): string {
  const { facts, calculation } = report;
  const loan = facts.loan;
  const lender = facts.lender.name ?? '贵机构';
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const applicant = options.applicant?.trim() || '（借款人姓名）';
  const issueList = issues(report);

  const basics = [
    `合同本金：${formatMoney(loan.principal)} 元`,
    loan.term_periods !== null ? `期数：${loan.term_periods} 期` : '',
    loan.period_payment !== null ? `每期还款：${formatMoney(loan.period_payment)} 元` : '',
    calculation ? `还款计划合计：${formatMoney(calculation.summary.total_repayment)} 元` : '',
    calculation ? `另付费用合计：${formatMoney(calculation.summary.total_additional_fees)} 元` : '',
    calculation ? `按材料重算的实际支付合计：${formatMoney(calculation.summary.total_payment)} 元` : '',
  ].filter(Boolean);

  const comparison = calculation?.calculation.comparison;
  const rateLines = comparison && comparison.quoted_apr
    ? [
        `合同或明示表标注的年化：${formatPercent(comparison.quoted_apr)}`,
        comparison.computed_apr ? `按材料重算的年化：${formatPercent(comparison.computed_apr)}` : '',
        comparison.gap_pp ? `两者相差：${comparison.gap_pp} 个百分点` : '',
      ].filter(Boolean)
    : [];

  const asks = kind === 'verify'
    ? [
        '请书面说明上述年化成本的计算口径（单利／复利／按实际现金流年化），并给出完整费用清单与收费主体。',
        '如明示表未载明某项收费标准，请补充对应的收费协议或条款原文。',
        '如上述重算结果与贵机构口径不一致，请说明差异原因并提供计算过程。',
      ]
    : [
        '请求核实该笔贷款综合融资成本的实际口径与披露是否一致，并责令补充披露全部收费项目。',
        '请求核查是否存在以服务费、担保费等形式变相提高融资成本的情形。',
        '请求将核查结果书面告知本人，并对多收取的费用依法处理。',
      ];

  const evidence = report.evidence.slice(0, 6).map((item, index) => `${index + 1}. ${item.quote.replace(/\s+/g, ' ').slice(0, 120)}`);

  return [
    KIND_TITLE[kind],
    '',
    `致：${lender}`,
    '',
    `本人${applicant}就与贵机构的一笔贷款，依据现有材料核对如下，请予核实。`,
    '',
    '一、基本情况',
    ...basics.map(line => `- ${line}`),
    ...(rateLines.length ? ['', '二、成本口径', ...rateLines.map(line => `- ${line}`)] : []),
    '',
    `${rateLines.length ? '三' : '二'}、需要核实的问题`,
    ...(issueList.length
      ? issueList.map((item, index) => `${index + 1}. ${item.title}：${item.reason}`)
      : ['暂未发现明确差异，仅请对方书面确认上述口径。']),
    '',
    `${rateLines.length ? '四' : '三'}、具体请求`,
    ...asks.map((item, index) => `${index + 1}. ${item}`),
    '',
    `${rateLines.length ? '五' : '四'}、随附材料`,
    '- 借款合同、还款计划及综合融资成本明示表（复印件或截图）',
    ...(evidence.length ? ['- 本函所引原文：', ...evidence.map(line => `  ${line}`)] : []),
    '',
    '请于收到本函后依法答复。以上内容依据本人提供的材料整理，如与贵机构记录不一致，请以贵机构书面说明为准。',
    '',
    `申请人：${applicant}`,
    `日期：${today}`,
  ].join('\n');
}
