/**
 * 一个判断，四处共用：确认页、报告主表、移动端明细、未确认计入方式提示。
 * 各写一份时已经漏出过三处不一致（提示自相矛盾、手机上仍显示待确认）。
 */
export type PricedFee = { amount?: string | null; pricing_status?: string | null };

/** 合同已约定收费，但当前材料未载明金额。计入方式由 included_in_cashflows 单独说明。 */
export function isExternalUnspecifiedFee(fee: PricedFee): boolean {
  return fee.pricing_status === 'external_unspecified' && (fee.amount ?? null) === null;
}
