import ProcessFold from '../components/ProcessFold.tsx';
import type { CaseState } from '../lib/case-client.ts';
import { activeStepIndex, pendingSteps } from '../lib/report-pending.ts';

export default function ReportPending({ state, onCancel }: { state: CaseState; onCancel: () => void }) {
  const steps = pendingSteps(state.stage, state.checked);
  const activeIndex = activeStepIndex(steps);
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
      <div className="mt-6">
        <ProcessFold state={state} onCancel={onCancel} showCancel />
      </div>
    </section>
  );
}
