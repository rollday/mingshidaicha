import type { LoanResult, RuleResult } from '../../../src/domain.ts';
import { comparisonStatus } from '../../../shared/apr-comparison.ts';
import { ruleListGroups, summarizeRules } from '../../../shared/rule-policy.ts';
import { methodNames, percent } from './format.ts';

export type PendingStep = { key: 'calculation' | 'rules' | 'summary'; title: string; done: boolean; detail: string };

/**
 * 报告生成期的三步进度完全由已推送的 stage / checked 推导，不触发任何请求。
 * 抽成纯函数，便于在没有 DOM 的测试里锁住勾选条件和文案。
 */
export function pendingSteps(
  stage: string,
  checked: { calculation: LoanResult | null; rules: RuleResult[] } | null,
): PendingStep[] {
  const calculation = checked?.calculation ?? null;
  const comparison = calculation?.calculation.comparison ?? null;
  const status = comparisonStatus(comparison ?? undefined);
  const computed = comparison?.computed_apr ?? null;
  const rules = checked?.rules?.length ? checked.rules : null;
  const summary = rules ? summarizeRules(rules) : null;
  const groups = rules ? ruleListGroups(rules) : null;
  // 核算失败但规则已经跑完时，第 1 步也算过去，否则会出现“第 1 步没完成、第 2 步已完成”。
  // 注意：stage 切到 check_rules 后 case.checked 可能还在路上，尚未收到 checked 前不能误报“暂不足以完成成本核算”。
  const calcChecked = checked !== null || stage === 'write_report';
  const calcSettled = Boolean(calculation) || Boolean(rules) || stage === 'check_rules' || stage === 'write_report';
  return [
    {
      key: 'calculation',
      title: '现金流与年化核算',
      done: calcSettled,
      detail: calculation
        ? status === 'complete' && computed != null
          // 只有口径已确认（complete）才敢说“实际年化”。
          ? `已按确认数据生成现金流，实际年化约 ${percent(computed)}`
          : status === 'provisional' && computed != null
            ? `现金流已生成，按${methodNames[comparison?.method ?? 'unknown']}推定约 ${percent(computed)}，口径待确认`
            : '现金流已生成，年化口径待确认'
        : stage === 'calculate'
          ? '正在按确认的本金、还款额和费用生成现金流'
          : calcChecked
            ? '当前材料暂不足以完成成本核算，将先输出可核查的规则结果'
            : calcSettled
              ? '现金流核算完成，正在汇总结果'
              : '等待开始核算',
    },
    {
      key: 'rules',
      title: '规则核查',
      done: Boolean(rules),
      detail: rules
        ? [
            `已核对 ${rules.length} 项：已确认 ${summary?.counts.confirmed_issues ?? 0} 项，待核实 ${groups?.substantive.length ?? 0} 项`,
            groups?.missingDocument.length ? `另有 ${groups.missingDocument.length} 项需补传明示表` : null,
          ].filter(Boolean).join('，')
        : stage === 'check_rules'
          ? '正在逐条对照检查项'
          : '等待核算完成后开始',
    },
    {
      key: 'summary',
      title: '生成通俗概要',
      done: false,
      detail: stage === 'write_report' ? '正在把结论写成看得懂的话' : '等待规则核查完成',
    },
  ];
}

export function activeStepIndex(steps: readonly PendingStep[]): number {
  return steps.findIndex((step) => !step.done);
}
