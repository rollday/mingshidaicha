import type { AuditReport } from '../../types/audit.ts';
import { Tag } from '../base/index.tsx';

/** 结论卡里的概要块：只作为 VerdictCard 的内嵌区域，不单独成卡。 */
export function SummaryCard({ report }: { report: AuditReport }) {
  const aiGenerated = report.generation.mode === 'ai';
  // 有未载明金额的费用时代码会主动跳过 AI，此时 template 是预期结果，不是校验失败。
  const intentionalTemplate = !aiGenerated && !report.generation.error_code;
  const summaryText = report.narrative.summary?.trim() || '报告未提供概要，请以核查结果为准。';
  const label = aiGenerated ? 'AI 概要' : '核查概要';
  const modeTag = <Tag tone={aiGenerated ? 'blue' : 'neutral'}>{aiGenerated ? 'AI 生成' : intentionalTemplate ? '规则生成' : '模板回退'}</Tag>;
  const fallbackNote = aiGenerated ? null : intentionalTemplate
    ? <p className="text-xs leading-relaxed text-mute">当前材料存在未载明金额的费用，为避免对不完整金额做误判，本概要直接按已确认规则结果生成。</p>
    : <p className="text-xs leading-relaxed text-mute">AI 概要暂不可用，以下概要由已确认规则结果生成；费用计算和核查结论不受影响。</p>;

  return (
    <div className="rounded-md border border-blue/20 bg-blue/5 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-blue"><span>{label}</span>{modeTag}</div>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-soft">{summaryText}</p>
      <p className="mt-2 text-2xs text-mute">原文保留 · 报告生成时的概要</p>
      {fallbackNote}
    </div>
  );
}
