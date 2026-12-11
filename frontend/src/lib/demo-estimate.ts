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
  annual_rate: number;
  /** 同样算法下不计这笔服务费的年化，作为对比基准。 */
  base_annual_rate: number;
  /** 含费年化减不含费年化，只在同一算法内可比，不能与合同名义年化相减。 */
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

const annualize = (monthlyRate: number) => (1 + monthlyRate) ** PERIODS - 1;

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
  const annual = `${(estimate.annual_rate * 100).toFixed(1)}%`;
  const base = `${(estimate.base_annual_rate * 100).toFixed(1)}%`;
  const extra = `${estimate.extra_pp.toFixed(1)} 个百分点`;
  return `另付费用合计 ${estimate.fee_total.toLocaleString('zh-CN')} 元（12 期），按实际现金流折算年化约 ${annual}；同样算法下不计这笔服务费约 ${base}，两者相差 ${extra}。`;
}
