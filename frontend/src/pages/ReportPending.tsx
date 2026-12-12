import ProcessFold from '../components/ProcessFold.tsx';
import type { CaseState } from '../lib/case-client.ts';
import { activeStepIndex, pendingSteps } from '../lib/report-pending.ts';

export default function ReportPending({ state, onCancel }: { state: CaseState; onCancel: () => void }) {
  const steps = pendingSteps(state.stage, state.checked);
  const activeIndex = activeStepIndex(steps);
  const draft = state.draft && state.draft.status !== 'discarded' && state.draft.status !== 'accepted' ? state.draft : null;
  const summary = draft?.sections.find(section => section.kind === 'summary');
  const findings = draft?.sections.filter(section => section.kind === 'finding').length ?? 0;
  // 流刚开始或刚清空草稿时没有内容可秀：只有重写中或已有概要/发现才展示卡片，避免空态标题自相矛盾。
  const showDraft = draft !== null && (draft.status === 'retrying' || Boolean(summary) || findings > 0);
  return (
    <section className="animate-rise">
      <h1 className="font-serif text-display font-bold">正在生成你的报告</h1>
      <p className="mt-3 text-ink-soft">完成后会自动显示报告。你也可以取消并返回核对页修改。</p>
      <ol aria-label="报告生成进度" className="mt-6 flex flex-col gap-3">
        {steps.map((step, index) => {
          const active = index === activeIndex;
          return (
            <li key={step.key} aria-current={active ? 'step' : undefined} className={`flex items-start gap-3 rounded-lg border p-4 ${step.done ? 'border-green/30 bg-green/5' : active ? 'border-blue/30 bg-blue/5' : 'border-line bg-surface'}`}>
              <span aria-hidden="true" className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border text-2xs ${step.done ? 'border-green bg-green text-white' : active ? 'border-blue text-blue' : 'border-line-strong text-mute'}`}>
                {step.done ? '✓' : index + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{step.title}</span>
                <span className="mt-0.5 block text-sm text-ink-soft">{step.detail}</span>
              </span>
              <span className="text-2xs text-mute">{step.done ? '已完成' : active ? '进行中' : '等待中'}</span>
            </li>
          );
        })}
      </ol>
      {showDraft && draft ? (
        <div role="status" aria-live="polite" className="mt-5 rounded-lg border border-amber-line/50 bg-amber-bg/40 p-4">
          <p className="text-xs font-medium text-amber">{draft.status === 'retrying' ? '正在复核并重写报告概要…' : '报告概要已先到一步'}</p>
          {draft.status === 'retrying' ? null : summary ? (
            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-soft">{summary.text}</p>
          ) : <p className="mt-2 text-sm text-mute">概要内容正在到达。</p>}
          {findings > 0 ? <p className="mt-2 text-2xs text-mute">已核对 {findings} 条检查发现，完整报告还在生成。</p> : null}
          <p className="mt-2 text-2xs text-mute">实时草稿 · 校验完成后将自动展示完整报告</p>
        </div>
      ) : null}
      <div className="mt-6">
        <ProcessFold state={state} onCancel={onCancel} showCancel />
      </div>
    </section>
  );
}
