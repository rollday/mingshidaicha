import type { AprComparison } from '../src/domain.ts';

export const unavailableComparisonLabels = {
  missing_disclosed_apr: '材料未提供可比较的综合融资成本年化',
  unconfirmed_disclosed_method: '披露年化的计算口径待确认',
  unsupported_cashflow_for_method: '当前现金流未能按披露口径重算',
};

/** A disclosed label the cash flows cannot support under that convention.
 * This is a labeling inconsistency clue, not a rate-error verdict: the writer
 * may cite the alternative rates as references, never as a confirmed gap. */
export function unsupportedDisclosureHint(comparison: {
  unavailable_reason?: string | null; quoted_apr?: string | null;
  nominal_apr?: string | null; effective_apr?: string | null; xirr_apr?: string | null;
}): string | null {
  if (comparison.unavailable_reason !== 'unsupported_cashflow_for_method' || comparison.quoted_apr == null) return null;
  const alternatives = [
    comparison.nominal_apr != null ? '名义年化' : null,
    comparison.effective_apr != null ? '复利年化' : null,
    comparison.xirr_apr != null ? '按实际日期年化' : null,
  ].filter(Boolean).join('、');
  if (!alternatives) return null;
  return `披露口径标注与可重算口径不一致：材料按所标口径无法用当前现金流重算，但${alternatives}可以重算，披露数值可能对应其中另一种口径；请核对披露口径标注，不能据此直接认定利率标错。`;
}

export function comparisonStatus(comparison: AprComparison | undefined): NonNullable<AprComparison['status']> {
  if (!comparison || comparison.status === 'unavailable' || comparison.method_basis === 'unavailable' ||
      comparison.quoted_apr == null || comparison.computed_apr == null || comparison.gap_pp == null ||
      typeof comparison.exceeds_tolerance !== 'boolean') return 'unavailable';
  return comparison.status === 'provisional' || comparison.method_basis === 'assumed_simple' ? 'provisional' : 'complete';
}

/** 四种年化口径的中文名：页面、PDF、函件共用一份，别再各写一份。 */
export const APR_METHOD_NAMES: Record<string, string> = {
  nominal: '名义年化', effective: '复利年化', simple: '单利年化', xirr: '按实际日期年化', unknown: '口径待确认',
};

/** 本次实际重算出来的口径名（不是“工具支持的全部口径”）。 */
export function evaluatedMethodNames(
  comparison?: AprComparison,
  rates?: { nominal_apr?: string | null; effective_apr?: string | null; simple_apr?: string | null; xirr_apr?: string | null },
): string[] {
  // 'unknown' 只在文案表里占位，不能算作“已重算的口径”。
  const recorded = (comparison?.evaluated_methods ?? []).filter(key => key !== 'unknown' && key in APR_METHOD_NAMES);
  if (recorded.length) return recorded.map(key => APR_METHOD_NAMES[key]!);
  if (!rates) return [];
  return ([['nominal_apr', 'nominal'], ['effective_apr', 'effective'], ['simple_apr', 'simple'], ['xirr_apr', 'xirr']] as const)
    .filter(([key]) => rates[key] != null)
    .map(([, method]) => APR_METHOD_NAMES[method]!);
}

/** 页面、PDF 与函件共用的一句口径说明：不把推定值写成确定值，也不漏掉单利这一端。 */
export function comparisonMethodLabel(comparison: AprComparison | undefined): string {
  if (!comparison) return '年化口径待确认';
  if (comparison.method_basis === 'method_invariant_bound') {
    const names = evaluatedMethodNames(comparison);
    return names.length ? `按已重算口径（${names.join('／')}）中最保守一端重算` : '按最保守口径重算';
  }
  if (comparison.method_basis === 'assumed_simple' || comparison.status === 'provisional') return '按单利推定，披露口径待确认';
  if (comparison.method_basis === 'explicit') return `按披露口径（${APR_METHOD_NAMES[comparison.method] ?? comparison.method}）重算`;
  return '年化口径待确认';
}
