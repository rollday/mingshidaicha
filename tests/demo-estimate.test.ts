import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateDemoFee, formatDemoFee } from '../frontend/src/lib/demo-estimate.ts';

test('滑块试算只用本地现金流：另付合计与年化即时可得', () => {
  const base = estimateDemoFee(0);
  // 1 万元、12 期、每期 888.49 元 ≈ 名义年化 12%，与报告页同一口径。
  assert(Math.abs(base.annual_rate - 0.12) < 0.001, String(base.annual_rate));
  assert.equal(base.fee_total, 0);
  assert(Math.abs(base.extra_pp) < 1e-9);
  assert.equal(base.base_annual_rate, base.annual_rate);

  const fees = [5, 20, 50, 100];
  const results = fees.map(estimateDemoFee);
  assert(Math.abs(results[2]!.annual_rate - 0.2253) < 0.001, String(results[2]!.annual_rate));
  assert(Math.abs(results[2]!.extra_pp - 10.53) < 0.05, String(results[2]!.extra_pp));
  for (const [index, result] of results.entries()) {
    assert.equal(result.fee_total, fees[index]! * 12);
    assert(result.annual_rate > base.annual_rate);
    assert(Math.abs(result.base_annual_rate - base.annual_rate) < 1e-9);
    // 差额必须和页面写明的比较基准一致：含费年化减同一算法下的不含费年化。
    assert(Math.abs(result.extra_pp - (result.annual_rate - result.base_annual_rate) * 100) < 1e-9);
    assert(result.extra_pp > 0);
  }
  for (let index = 1; index < results.length; index += 1) {
    assert(results[index]!.annual_rate > results[index - 1]!.annual_rate);
  }
});

test('首屏那句话只在同一口径内比，并说明用的是明示表名义年化口径', () => {
  const sentence = formatDemoFee(estimateDemoFee(50));
  assert(sentence.includes('名义年化口径'), sentence);
  assert(sentence.includes('按明示表名义年化口径（月利率×12）折算约 22.53%'), sentence);
  assert(sentence.includes('不计这笔服务费'), sentence);
  assert(!sentence.includes('按实际现金流折算年化'), sentence);
  // 费用为 0 时同时出现约 12.00% 和 0.00 个百分点，两句话必须自洽。
  const zero = formatDemoFee(estimateDemoFee(0));
  assert(zero.includes('另付费用合计 0 元（12 期）'), zero);
  assert(zero.includes('两者相差 0.00 个百分点'), zero);
  assert(zero.includes('不计这笔服务费约 12.00%'), zero);
  // 与 S2 报告、PPT 的 10.53 个百分点严丝合缝。
  assert(sentence.includes('两者相差 10.53 个百分点'), sentence);
});

test('滑块试算对越界输入保持稳定', () => {
  assert.equal(estimateDemoFee(Number.NaN).fee_total, 0);
  assert.equal(estimateDemoFee(-50).fee_total, 0);
  assert(estimateDemoFee(1e6).annual_rate < 1e3);
});
