import { useEffect, useRef, type ReactNode } from 'react';
import type { AuditReport, CaseFacts, Evidence } from '../../types/audit.ts';
import { decimalAdd, decimalSub, decimalSum, money, moneyPlain, triState } from '../../lib/format.ts';
import { feeEvidence } from '../../lib/fee-review.ts';
import { isExternalUnspecifiedFee } from '../../../../shared/fee-status.ts';
import {
  contractPrincipal,
  dedupeEvidence,
  evidenceForFields,
  evidenceSourceLabel,
  feeDisplayTotal,
  feeTotalView,
  materialLabels,
  periodPaymentView,
  receivedAmount,
} from '../../lib/report-display.ts';
import { Card, Tag, Table, type Column, type Tone } from '../base/index.tsx';

const detailColumns: Column[] = [
  { key: 'name', label: '费用项目' },
  { key: 'amount', label: '单次金额', align: 'right' },
  { key: 'total', label: '核算合计', align: 'right' },
  { key: 'accounting', label: '费用计入方式' },
  { key: 'payee', label: '收取主体' },
  { key: 'disclosure', label: '明示表依据' },
];
const payeeNames: Record<CaseFacts['fees'][number]['payee_type'], string> = {
  lender: '放贷方', platform: '平台', guarantor: '担保方', other: '其他主体', unknown: '主体待确认',
};

/** 预填规则代码只用于内部追溯，界面上给人看的是这句话。 */
const prefillRuleLabels: Record<string, string> = {
  U_NET_NAMED: '原文明示从到账金额中扣除此项费用',
  P_TOTAL_NAMED: '原文明示每期还款额已经包含此项费用',
  U_SEPARATE_NAMED: '原文明示此项费用在实际到账之外另收',
  N_SEPARATE_NAMED: '原文明示此项费用在每期还款之外另收',
  A1_VERIFIED_ANNUITY: '先按本金、利率和期数独立复核每期本息，再确认此项为额外每期收费',
  'sep-explicit': '原文明示此项费用需要另行支付',
  'separate-explicit': '原文明示此项费用需要另行支付',
  'fee-included-explicit': '原文明示每期还款额已经包含此项费用',
  'net-disbursement': '原文明示已从到账净额中扣除此项费用',
};
const prefillRuleLabel = (ruleId: string) => prefillRuleLabels[ruleId] ?? '按原文摘录推定';

function feeAccountingLabel(fee: CaseFacts['fees'][number], excluded: boolean): string {
  if (fee.contingent === true) return '或有费用，不计入常规成本';
  if (fee.contingent === null) return '费用发生条件待确认';
  if (fee.included_in_cashflows === null) return '计入方式待确认';
  if (fee.included_in_cashflows === false) return isExternalUnspecifiedFee(fee) ? '另收，金额未纳入本次核算' : '另计入现金流';
  if (excluded) return '约定含在还款中，暂未算入估算金额';
  if (fee.timing === 'unknown') return '已计入，具体位置待确认';
  return fee.timing === 'upfront' || (fee.timing === 'specific_period' && fee.period === 0)
    ? '已在到账净额中扣除（不重复扣款）'
    : '已含在还款额中（不重复加收）';
}

function disclosureTag(
  value: boolean | null,
  evidence: readonly Evidence[],
  anchor: string,
  scope: 'item' | 'table' = 'item',
): ReactNode {
  const label = scope === 'table'
    ? (value === null ? '待确认' : '整表')
    : value === true ? '已列明' : value === false ? '未列明' : '待确认';
  const tone: Tone = scope === 'table'
    ? 'neutral'
    : value === true ? 'green' : value === false ? 'red' : 'neutral';
  const tag = <Tag tone={tone}>{label}</Tag>;
  if (!evidence.length) {
    return <span className="inline-flex flex-wrap items-center gap-1">{tag}<span className="text-2xs text-mute">依据待补</span></span>;
  }
  return <a href={`#${anchor}`} className="inline-flex flex-wrap items-center gap-1 text-xs text-blue underline underline-offset-2">{tag}<span>依据</span></a>;
}

type EvidenceRow = {
  anchor: string;
  label: string;
  evidence: readonly Evidence[];
};

function EvidenceSection({ rows, labels }: { rows: readonly EvidenceRow[]; labels?: ReadonlyMap<string, string> }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const anchorKey = rows.map((row) => row.anchor).join('|');
  useEffect(() => {
    // 地址里的锚点可能是非法转义（如 #%），decodeURIComponent 会抛 URIError；
    // 这里吞掉异常返回空串，避免在首帧 effect 里抛错导致整页白屏。
    const decodeAnchor = (value: string) => {
      try {
        return decodeURIComponent(value);
      } catch {
        return '';
      }
    };
    // 收起时浏览器定位不到 details 内部节点：先展开，再补一次滚动，避免“展开了但没跳过去”。
    const focusAnchor = (target: string) => {
      const node = target ? document.getElementById(target) : null;
      const details = detailsRef.current;
      if (!node || !details || details.open || !details.contains(node)) return;
      details.open = true;
      requestAnimationFrame(() => node.scrollIntoView({ block: 'start' }));
    };
    const reveal = () => focusAnchor(decodeAnchor(window.location.hash.slice(1)));
    // 同一个锚点重复点击时 hash 不变、不触发 hashchange，这里直接按链接目标展开。
    const onClick = (event: MouseEvent) => {
      const href = (event.target as HTMLElement | null)?.closest?.('a[href^="#"]')?.getAttribute('href') ?? '';
      if (href.length > 1) focusAnchor(decodeAnchor(href.slice(1)));
    };
    reveal();
    window.addEventListener('hashchange', reveal);
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('hashchange', reveal);
      document.removeEventListener('click', onClick);
    };
  }, [anchorKey]);
  return (
    <details ref={detailsRef} className="mt-4 border-t border-line pt-4" aria-label="逐项证据">
      <summary className="cursor-pointer text-sm font-medium">逐项依据（{rows.length} 项）</summary>
      <p className="mt-2 text-xs leading-relaxed text-mute">点上方“依据”可跳到对应原文摘录；没有找到原文的行标为“依据待补”。本金、利息的“整表”只说明明示表整体状态，不能代替逐项列明证据。</p>
      <div className="mt-3 flex flex-col gap-3">
        {rows.map((row) => <div key={row.anchor} id={row.anchor} className="scroll-mt-24 rounded-md bg-canvas p-3">
          <p className="text-sm font-medium">{row.label}</p>
          {row.evidence.length ? row.evidence.map((item) => (
            <blockquote key={item.id} className="mt-2 border-l-2 border-line pl-3 text-sm">
              <p className="text-xs text-mute">{evidenceSourceLabel(item, labels)}</p>
              <p className="mt-1 whitespace-pre-wrap break-words">{item.quote}</p>
            </blockquote>
          )) : <p className="mt-1 text-xs text-mute">没有找到可定位的原文，依据待补。</p>}
        </div>)}
      </div>
    </details>
  );
}


function feeLabel(fee: CaseFacts['fees'][number], termPeriods: number | null): ReactNode {
  if (fee.timing === 'per_period' && fee.amount !== null && termPeriods !== null) {
    return <>{fee.name}<span className="text-xs text-mute">（{moneyPlain(fee.amount)} 元 × {termPeriods} 期）</span></>;
  }
  return fee.name;
}

export function FeeTable({ report }: { report: AuditReport }) {
  const loan = report.facts.loan;
  const termPeriods = loan.term_periods;
  const totals = new Map((report.calculation?.fee_totals ?? []).map((item) => [item.id, item]));
  const excludedIds = new Set(report.calculation?.excluded_unspecified_fees?.map(fee => fee.id));
  const regular = report.facts.fees.filter((fee) => fee.contingent === false);
  const unknown = report.facts.fees.filter((fee) => fee.contingent === null);
  const contingent = report.facts.fees.filter((fee) => fee.contingent === true);
  // 未载明金额的费用已经按“只算下界”处理，不再提示“确认前无法给出年化”，否则与上方的重算结果打架。
  const unconfirmedAccounting = regular.filter((fee) => fee.included_in_cashflows === null && !isExternalUnspecifiedFee(fee));
  const summary = report.calculation?.summary;
  const ledger = report.calculation?.fee_ledger ?? [];
  // 口径对齐 python/loan_plan.py：total_repayment 是还款计划合计，已含「并入还款额」的费用；
  // 利息 = 还款计划合计 − 本金 − 并入还款额的费用。
  const includedInRepayment = ledger.length
    ? ledger.filter((item) => item.category === 'included_in_repayment').map((item) => item.total)
    : report.facts.fees
      .filter((fee) => fee.contingent === false && fee.included_in_cashflows === true && fee.timing !== 'upfront' && !(fee.timing === 'specific_period' && fee.period === 0))
      .map((fee) => feeTotalView(fee, totals, termPeriods).total);
  const deductedFromDisbursement = ledger.length
    ? ledger.filter((item) => item.category === 'deducted_from_disbursement')
    : [];
  const unknownRepaymentFee = regular.some(fee => fee.included_in_cashflows === true && fee.amount === null
    && fee.timing !== 'upfront' && !(fee.timing === 'specific_period' && fee.period === 0) && !excludedIds.has(fee.id));
  const allIncludedAmountsKnown = !unknownRepaymentFee && includedInRepayment.every((amount) => amount !== null);
  const includedTotal = allIncludedAmountsKnown ? decimalSum(includedInRepayment) : null;
  const interest = summary && allIncludedAmountsKnown ? decimalSub(decimalSub(summary.total_repayment, summary.principal), includedTotal ?? '0') : null;
  const deductedTotal = decimalSum(deductedFromDisbursement.map((item) => item.total));
  const totalPayment = summary?.total_payment ?? null;
  const received = receivedAmount(summary, loan);
  const principal = contractPrincipal(summary, loan);
  const paymentView = periodPaymentView(report.facts);
  const payment = paymentView.amount;
  const perPeriodFees = report.facts.fees.filter((fee) =>
    fee.timing === 'per_period' && fee.contingent === false && fee.included_in_cashflows === false,
  );
  const perPeriodFeeTotal = decimalSum(perPeriodFees.map((fee) => fee.amount));
  const perPeriodPayment = paymentView.kind === 'fixed' && payment !== null && perPeriodFeeTotal !== null
    ? decimalAdd(payment, perPeriodFeeTotal)
    : null;
  const lenderName = report.facts.lender.name ?? '放贷方';
  const tableEvidence = evidenceForFields(report.evidence, ['disclosure.present']);
  const principalEvidence = evidenceForFields(report.evidence, [
    'loan.principal', 'loan.disbursed', 'disclosure.principal', 'disclosure.disbursed',
  ]);
  const interestEvidence = evidenceForFields(report.evidence, [
    'loan.nominal_apr', 'loan.term_periods', 'disclosure.quoted_apr', 'disclosure.interest',
  ]);
  const feeAnchor = (fee: CaseFacts['fees'][number]) => `fee-evidence-${report.facts.fees.indexOf(fee)}`;
  const labels = materialLabels(report.evidence);
  const evidenceRows: EvidenceRow[] = [
    {
      anchor: 'disclosure-evidence',
      label: '明示表整体依据（整表级，不能代替逐项依据）',
      evidence: dedupeEvidence(tableEvidence),
    },
    {
      anchor: 'principal-evidence',
      label: '合同本金 / 实际到账的原文依据',
      evidence: dedupeEvidence(principalEvidence),
    },
    {
      anchor: 'interest-evidence',
      label: '利息的原文依据',
      evidence: dedupeEvidence(interestEvidence),
    },
    ...report.facts.fees.map((fee) => ({
      anchor: feeAnchor(fee),
      label: `费用：${fee.name}`,
      evidence: dedupeEvidence(feeEvidence(fee.id, report.facts, report.evidence)),
    })),
  ];
  const rowsFor = (fees: typeof report.facts.fees) => fees.map((fee) => {
    const totalView = feeTotalView(fee, totals, termPeriods);
    const externalUnspecified = isExternalUnspecifiedFee(fee);
    const totalLabel = externalUnspecified
      ? '未载明（见关联协议）'
      : fee.contingent === true
        ? '或有费用，单独列示'
        : fee.contingent === null
          ? '发生条件待确认'
          : totalView.total === null ? '尚未核算' : `${money(totalView.total)}${totalView.basis ? `（${totalView.basis}）` : ''}`;
    return {
      name: <span className="flex flex-wrap items-center gap-2">{fee.name}{externalUnspecified ? <Tag tone="amber">未载明金额</Tag> : null}{fee.contingent === true ? <Tag tone="amber">或有费用</Tag> : null}</span>,
      amount: externalUnspecified ? <span className="text-amber">未载明（见关联协议）</span> : fee.amount === null ? '待确认' : money(fee.amount),
      total: totalLabel,
      accounting: feeAccountingLabel(fee, excludedIds.has(fee.id)),
      payee: <span>{fee.payee ?? '主体待确认'}<span className="ml-1 text-xs text-mute">· {payeeNames[fee.payee_type]}</span></span>,
      disclosure: disclosureTag(fee.in_disclosure, feeEvidence(fee.id, report.facts, report.evidence), feeAnchor(fee)),
    };
  });
  const flags = [
    ['明示表是否存在', report.facts.disclosure.present],
    ['明示表栏目是否齐全', report.facts.disclosure.items_complete],
    ['或有费用是否披露', report.facts.disclosure.contingent_disclosed],
  ] as const;

  return (
    <section className="flex flex-col gap-4">
      <SectionHeading title="钱花在哪" subtitle="金额都用你确认过的材料算出来，可以逐项核对。" />
      <Card padding="none" className="p-4 sm:px-7 sm:py-6">
        <div className="flex flex-col">
          <table className="w-full border-collapse text-sm max-sm:block sm:table-fixed" aria-label="钱花在哪">
            <thead className="max-sm:hidden">
              <tr className="text-left text-mute">
                <th className="w-2/5 py-2 pr-4 font-normal">项目</th>
                <th className="w-1/4 py-2 pr-4 text-right font-normal">金额</th>
                <th className="w-1/5 py-2 pr-4 font-normal">收给谁</th>
                <th className="py-2 font-normal">明示表依据</th>
              </tr>
            </thead>
            <tbody className="max-sm:block">
              <tr className="border-t border-line max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:items-baseline max-sm:gap-x-3 max-sm:py-3">
                <td className="py-3 pr-4 align-top max-sm:py-0 max-sm:pr-0">合同本金</td>
                <td className="py-3 pr-4 text-right align-top num whitespace-nowrap max-sm:py-0 max-sm:pr-0">{principal === null ? '—' : money(principal)}</td>
                <td className="py-3 pr-4 align-top text-ink-soft max-sm:py-0 max-sm:pr-0 max-sm:text-xs max-sm:text-mute">—</td>
                <td className="py-3 align-top max-sm:py-0 max-sm:text-right">{disclosureTag(report.facts.disclosure.present, principalEvidence, 'principal-evidence', 'table')}</td>
              </tr>
              <tr className="border-t border-line max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:items-baseline max-sm:gap-x-3 max-sm:py-3">
                <td className="py-3 pr-4 align-top max-sm:py-0 max-sm:pr-0">实际到手</td>
                <td className="py-3 pr-4 text-right align-top num whitespace-nowrap max-sm:py-0 max-sm:pr-0">{received === null ? '待确认' : money(received)}</td>
                <td className="py-3 pr-4 align-top text-ink-soft max-sm:py-0 max-sm:pr-0 max-sm:text-xs max-sm:text-mute">—</td>
                <td className="py-3 align-top max-sm:py-0 max-sm:text-right">{disclosureTag(report.facts.disclosure.present, principalEvidence, 'principal-evidence', 'table')}</td>
              </tr>
              {interest !== null && !interest.startsWith('-') ? (
                <tr className="border-t border-line max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:items-baseline max-sm:gap-x-3 max-sm:py-3">
                  <td className="py-3 pr-4 align-top max-sm:py-0 max-sm:pr-0">利息（{termPeriods === null ? '全期' : `${termPeriods} 期`}合计）</td>
                  <td className="py-3 pr-4 text-right align-top num whitespace-nowrap max-sm:py-0 max-sm:pr-0">{money(interest)}</td>
                  <td className="py-3 pr-4 align-top text-ink-soft max-sm:py-0 max-sm:pr-0 max-sm:text-xs max-sm:text-mute">{lenderName}</td>
                  <td className="py-3 align-top max-sm:py-0 max-sm:text-right">{disclosureTag(report.facts.disclosure.present, interestEvidence, 'interest-evidence', 'table')}</td>
                </tr>
              ) : null}
              {regular.map((fee) => {
                // 主表默认可见，未载明金额的费用必须在这里就标出来，不能只藏在折叠明细里。
                const externalUnspecified = isExternalUnspecifiedFee(fee);
                const total = feeDisplayTotal(fee, totals, termPeriods);
                return (
                  <tr key={fee.id} className="border-t border-line max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:items-baseline max-sm:gap-x-3 max-sm:py-3">
                    <td className="py-3 pr-4 align-top max-sm:py-0 max-sm:pr-0">{feeLabel(fee, termPeriods)}{externalUnspecified ? <Tag tone="amber" className="ml-2">未载明金额</Tag> : null}</td>
                    <td className="py-3 pr-4 text-right align-top num whitespace-nowrap max-sm:py-0 max-sm:pr-0">{externalUnspecified ? <span className="text-amber">未载明（见关联协议）</span> : total === null ? '—' : money(total)}</td>
                    <td className="py-3 pr-4 align-top text-ink-soft max-sm:py-0 max-sm:pr-0 max-sm:text-xs max-sm:text-mute">{fee.payee ?? payeeNames[fee.payee_type]}</td>
                    <td className="py-3 align-top max-sm:py-0 max-sm:text-right">{disclosureTag(fee.in_disclosure, feeEvidence(fee.id, report.facts, report.evidence), feeAnchor(fee))}</td>
                  </tr>
                );
              })}
              <tr className="border-t-2 border-line-strong max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:items-baseline max-sm:gap-x-3 max-sm:py-3">
                <td className="py-3 pr-4 font-semibold max-sm:py-0 max-sm:pr-0">全期实际支付</td>
                <td className="py-3 pr-4 text-right font-semibold num whitespace-nowrap max-sm:py-0 max-sm:pr-0">{totalPayment === null ? '—' : money(totalPayment)}</td>
                <td colSpan={2} className="py-3 max-sm:hidden" />
              </tr>
            </tbody>
          </table>
          <EvidenceSection rows={evidenceRows} labels={labels} />
          {paymentView.kind !== 'none' && payment !== null ? (
            <p className="mt-3 text-sm leading-relaxed text-ink-soft">
              {paymentView.kind === 'fixed' ? (
                <>
                  {paymentView.label}实付 <strong className="font-medium num">{money(perPeriodPayment ?? payment)}</strong>
                  {perPeriodFees.length && perPeriodFeeTotal !== null ? <>（含 {perPeriodFees.map((fee) => `${fee.name} ${money(fee.amount)}`).join('、')}）</> : null}
                </>
              ) : (
                <>
                  {paymentView.label} <strong className="font-medium num">{money(payment)}</strong>
                  <span className="text-mute">（{paymentView.note}）</span>
                </>
              )}
              {termPeriods !== null ? <>，共 {termPeriods} 期</> : null}。
            </p>
          ) : <p className="mt-3 text-sm text-mute">{paymentView.note}{termPeriods !== null ? `，共 ${termPeriods} 期` : ''}。</p>}
          {paymentView.kind !== 'fixed' && perPeriodFees.length && perPeriodFeeTotal !== null ? (
            <p className="mt-2 text-sm text-amber">另有{perPeriodFees.map((fee) => `${fee.name} ${money(fee.amount)}`).join('、')}，每期是否合并、合并后实付多少仍需以还款计划确认；这里不把首笔当成每期合计。</p>
          ) : null}
          {includedTotal !== null ? <p className="mt-2 text-xs text-mute">其中 {money(includedTotal)}费用已含在还款计划里，不重复计入；利息已按「还款计划合计 − 本金 − 这部分费用」计算。</p> : null}
          {deductedTotal !== null ? <p className="mt-2 text-xs text-mute">另有 {money(deductedTotal)}费用在到账时已扣除，所以「到手」少于本金；这部分不在「全期实际支付」里，因为钱没有经过你的手。</p> : null}
        </div>
        {report.calculation_error?.code === 'CALCULATION_INCONSISTENT' ? <p role="alert" className="mt-3 text-sm text-amber">{report.calculation_error.message}</p> : null}
        {report.calculation?.reconciliation && report.calculation.fee_ledger ? <p className="mt-2 text-xs text-mute">已按确认数据核对 {report.calculation.fee_ledger.filter(item => item.category !== 'contingent').length} 项正常费用的计入位置及逐期现金流。</p> : null}
        {unconfirmedAccounting.length > 0 ? (
          <p role="status" className="mt-3 rounded-md bg-canvas p-3 text-sm text-amber">{unconfirmedAccounting.map((fee) => fee.name).join('、')}的计入方式待确认；确认前无法给出最终实际年化（APR）。</p>
        ) : null}
        {!report.calculation ? <p className="mt-3 text-sm text-mute">还款合计暂不可用。</p> : null}
        <details className="mt-3 border-t border-line pt-3">
          <summary className="cursor-pointer text-sm font-medium text-blue">查看全部费用与披露信息</summary>
          <div className="mt-4">
            {report.fee_prefills?.length ? (
              <div className="mb-5">
                <h3 className="text-sm font-medium">初始预填依据</h3>
                <p className="mt-1 text-xs text-mute">以下记录初始识别时的预填来源；当前计入方式以上方费用明细为准。贷款或费用信息修改后，请重新核对原文。</p>
                {report.fee_prefills.map((prefill, index) => {
                  const fee = report.facts.fees.find((item) => item.id === prefill.fee_id);
                  const current = fee ? (fee as unknown as Record<string, unknown>)[prefill.field.split('.').at(-1)!] : undefined;
                  const status = !fee ? '预填后费用已删除' : current === prefill.value ? '按原文预填' : '预填后已修改';
                  const sources = dedupeEvidence(report.evidence.filter((item) => prefill.evidence_ids.includes(item.id)));
                  return <details key={`${prefill.fee_id}-${prefill.field}-${index}`} className="mt-3 rounded-md bg-canvas p-3 text-sm">
                    <summary className="cursor-pointer">{fee?.name ?? '预填后已删除的费用'} · {status}</summary>
                    <p className="mt-2">初始预填：{{ in_period_payment: '已含在还款额中', deducted_from_disbursement: '已在到账净额中扣除', separate_charge: '另计入现金流' }[prefill.treatment]}；{prefill.reason}</p>
                    <p className="mt-1 text-xs text-mute">预填依据：{prefillRuleLabel(prefill.rule_id)}</p>
                    {sources.map((source) => <blockquote key={source.id} className="mt-2 border-l-2 border-line pl-3">
                      <p className="text-xs text-mute">{evidenceSourceLabel(source, labels)}</p>
                      <p className="mt-1 whitespace-pre-wrap break-words">{source.quote}</p>
                    </blockquote>)}
                    {!sources.length ? <p className="mt-2 text-xs text-mute">原文摘录暂不可用，请核对原始材料。</p> : null}
                  </details>;
                })}
              </div>
            ) : null}
            {regular.length ? <FeeGroup label="非或有费用" fees={regular} totals={totals} rows={rowsFor(regular)} termPeriods={termPeriods} report={report} /> : <p className="py-2 text-sm text-mute">没有已确认的非或有费用项目。</p>}
            {unknown.length > 0 && <div className="mt-5 border-t border-line pt-4"><h3 className="mb-2 text-base font-medium">费用发生条件待确认</h3><FeeGroup label="待确认费用" fees={unknown} totals={totals} rows={rowsFor(unknown)} termPeriods={termPeriods} report={report} /></div>}
            {contingent.length ? (
              <div className="mt-5 border-t border-line pt-4">
                <h3 className="mb-2 text-base font-medium">或有费用（单独列示，不计入上方常规合计）</h3>
                <FeeGroup label="或有费用" fees={contingent} totals={totals} rows={rowsFor(contingent)} termPeriods={termPeriods} report={report} />
              </div>
            ) : null}
            <div className="mt-5 grid gap-2 border-t border-line pt-4 sm:grid-cols-3">
              {flags.map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 text-sm"><span className="text-mute">{label}</span><Tag tone="neutral">{triState(value)}</Tag></div>)}
            </div>
            {report.facts.disclosure.items_complete === true && report.facts.fees.some((fee) => fee.in_disclosure === false) ? (
              <p className="mt-2 text-xs text-mute">“栏目齐全”与每笔费用是否列在明示表是不同字段；请查看下方逐项状态。</p>
            ) : null}
            {report.facts.fees.length ? (
              <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4 text-sm">
                <p className="text-mute">请分开核对费用是否已经包含在到账或还款额中，以及是否计入明示年化：</p>
                {report.facts.fees.map((fee) => <div key={fee.id} className="flex flex-wrap gap-x-5 gap-y-1"><span>{fee.name}</span><span className="text-mute">已含在到账或还款额中：{triState(fee.included_in_cashflows)}</span><span className="text-mute">已计入明示年化：{triState(fee.included_in_disclosed_cost)}</span></div>)}
              </div>
            ) : null}
            {report.calculation ? <p className="mt-4 border-t border-line pt-4 text-sm text-mute">独立支付费用合计：{money(report.calculation.summary.total_additional_fees)}；借款成本（不含归还本金）：{money(report.calculation.summary.total_cost)}</p> : <p className="mt-4 border-t border-line pt-4 text-sm text-mute">计算未完成，合计暂不可用。</p>}
          </div>
        </details>
      </Card>
    </section>
  );
}

function FeeGroup({
  label,
  fees,
  totals,
  rows,
  termPeriods,
  report,
}: {
  label: string;
  fees: AuditReport['facts']['fees'];
  totals: Map<string, NonNullable<AuditReport['calculation']>['fee_totals'][number]>;
  rows: Record<string, ReactNode>[];
  termPeriods: number | null;
  report: AuditReport;
}) {
  return <>
    <div className="flex flex-col gap-3 sm:hidden" aria-label={label}>
      {fees.map((fee) => {
        const totalView = feeTotalView(fee, totals, termPeriods);
        const externalUnspecified = isExternalUnspecifiedFee(fee);
        const totalLabel = externalUnspecified
          ? '未载明（见关联协议）'
          : fee.contingent === true
          ? '或有费用，单独列示'
          : fee.contingent === null
            ? '发生条件待确认'
            : totalView.total === null ? '尚未核算' : `${money(totalView.total)}${totalView.basis ? `（${totalView.basis}）` : ''}`;
        return <article key={fee.id} className="rounded-md bg-canvas p-4">
          <h4 className="text-base font-medium">{fee.name}</h4>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <dt className="text-mute">单次金额</dt><dd className="text-right num">{fee.amount === null ? (externalUnspecified ? '未载明（见关联协议）' : '待确认') : money(fee.amount)}</dd>
            <dt className="text-mute">核算合计</dt><dd className="text-right num">{totalLabel}</dd>
            <dt className="text-mute">费用计入方式</dt><dd className="text-right">{feeAccountingLabel(fee, report.calculation?.excluded_unspecified_fees?.some(item => item.id === fee.id) ?? false)}</dd>
            <dt className="text-mute">收取主体</dt><dd className="text-right">{fee.payee ?? '主体待确认'} · {payeeNames[fee.payee_type]}</dd>
            <dt className="text-mute">明示表依据</dt><dd className="text-right">{disclosureTag(fee.in_disclosure, feeEvidence(fee.id, report.facts, report.evidence), `fee-evidence-${report.facts.fees.indexOf(fee)}`)}</dd>
          </dl>
        </article>;
      })}
    </div>
    <div className="hidden overflow-x-auto sm:block">
      <Table label={label} columns={detailColumns} rows={rows} className="min-w-150" />
    </div>
  </>;
}

function SectionHeading({ title, subtitle }: { title: string; subtitle: string }) {
  return <header className="flex flex-col gap-1"><h2 className="text-lg font-medium">{title}</h2><p className="text-sm text-mute">{subtitle}</p></header>;
}
