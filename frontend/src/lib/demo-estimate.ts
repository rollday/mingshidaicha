/**
 * 首屏滑块的本地即时估算：1 万元、12 期、每期还本息 888.49 元，另加每期服务费。
 * 只做示意，不进入核查流程，也不代表任何真实合同的核算结果。
 */
const PRINCIPAL = 10_000;
const PERIODS = 12;
const PERIOD_PAYMENT = 888.49;

export type DemoFeeEstimate = {
  fee_total: number;
  monthly_rate: number;
  /** 名义年化 = 月利率 × 12，与明示表主口径一致。 */
  annual_rate: number;
  /** 同样算法下不计这笔服务费的年化，作为对比基准。 */
  base_annual_rate: number;
  /** 含费年化减不含费年化，只在同一算法内可比。 */
  extra_pp: number;
};

function npv(monthlyRate: number, payment: number): number {
  let value = PRINCIPAL;
  for (let period = 1; period <= PERIODS; period += 1) value -= payment / (1 + monthlyRate) ** period;
  return value;
}

function monthlyIrr(payment: number): number {
  // 先收本金、后按期付款：净现值随月利率单调递增，二分收敛到净现值为零的点。
  let low = -0.9;
  let high = 1;
  for (let step = 0; step < 200; step += 1) {
    const middle = (low + high) / 2;
    if (npv(middle, payment) > 0) high = middle;
    else low = middle;
  }
  return (low + high) / 2;
}

/** 与明示表、报告页使用同一主口径：月利率 × 12（名义年化）。
 * 换成复利年化会让同一笔 1 万 / 12 期 / 888.49 元在首屏显示 25.0%、
 * 而点进样本报告却是 22.53%，同一屏自相矛盾。 */
const annualize = (monthlyRate: number) => monthlyRate * PERIODS;

export function estimateDemoFee(fee: number): DemoFeeEstimate {
  const safeFee = Number.isFinite(fee) ? Math.min(500, Math.max(0, fee)) : 0;
  const payment = PERIOD_PAYMENT + safeFee;
  const monthly = monthlyIrr(payment);
  const annual = annualize(monthly);
  const base = annualize(monthlyIrr(PERIOD_PAYMENT));
  return {
    fee_total: Number((safeFee * PERIODS).toFixed(2)),
    monthly_rate: monthly,
    annual_rate: annual,
    base_annual_rate: base,
    extra_pp: (annual - base) * 100,
  };
}

/** 首屏那句话由纯函数生成，文案和比较基准都能被测试直接锁住。 */
export function formatDemoFee(estimate: DemoFeeEstimate): string {
  // 与 S2 报告及 PPT 的 12.00% / 22.53% / 10.53 个百分点对齐到百分位。
  const annual = `${(estimate.annual_rate * 100).toFixed(2)}%`;
  const base = `${(estimate.base_annual_rate * 100).toFixed(2)}%`;
  const extra = `${estimate.extra_pp.toFixed(2)} 个百分点`;
  return `另付费用合计 ${estimate.fee_total.toLocaleString('zh-CN')} 元（12 期），按明示表名义年化口径（月利率×12）折算约 ${annual}；同样口径下不计这笔服务费约 ${base}，两者相差 ${extra}。`;
}
