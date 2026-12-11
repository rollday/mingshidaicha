import { lazy, Suspense, useEffect, useState } from 'react';
import AppHeader from './components/AppHeader.tsx';
import StepTrail from './components/StepTrail.tsx';
import { Button, Card } from './components/base/index.tsx';
import Upload from './pages/Upload.tsx';
import { useCase } from './lib/use-case.ts';
import { errorCopy } from './lib/error-copy.ts';
import type { Mode } from './types/audit.ts';

// 首屏只留上传页与试算滑块；确认页（连带 zod 校验库）、报告页、等待页按需加载，
// 不进 index.js，首页白屏那几秒不必下载用户可能根本走不到的代码。
const Confirm = lazy(() => import('./pages/Confirm.tsx'));
const Report = lazy(() => import('./pages/Report.tsx'));
const ReportPending = lazy(() => import('./pages/ReportPending.tsx'));
const DevPreview = lazy(() => import('./pages/DevPreview.tsx'));
// 处理记录只在任务开始后出现，等真要用时再取。
const ProcessFold = lazy(() => import('./components/ProcessFold.tsx'));
const ProcessPanel = lazy(() => import('./components/ProcessPanel.tsx'));

/** 分块加载时占位，避免整页空白；尺寸接近真实页面，加载完不跳。 */
function ScreenSkeleton() {
  return <div role="status" aria-live="polite" className="space-y-4">
    <div className="h-4 w-32 animate-pulse rounded bg-line" />
    <div className="rounded-lg border border-line bg-surface p-5">
      <div className="h-5 w-2/3 animate-pulse rounded bg-line" />
      <div className="mt-3 h-3 w-full animate-pulse rounded bg-line" />
      <div className="mt-2 h-3 w-5/6 animate-pulse rounded bg-line" />
    </div>
    <p className="text-xs text-mute">正在加载这一页…</p>
  </div>;
}

function Workflow() {
  const { state, client } = useCase();
  const [mode, setMode] = useState<Mode>('general');
  const student = mode === 'student';
  const reportRunning = state.busy && state.screen === 'confirm' && state.current !== null &&
    !state.current.report && ['calculate', 'check_rules', 'write_report'].includes(state.stage);
  const showingReport = state.screen === 'report' && Boolean(state.current?.report);
  const hasProcessContent = state.busy || state.activities.length > 0 || Boolean(state.checked) ||
    Object.keys(state.parsed).length > 0 || state.liveCategories.length > 0 ||
    Boolean(state.draft && ['streaming', 'validating', 'retrying'].includes(state.draft.status));
  useEffect(() => {
    if (state.screen !== 'report' && /^#(?:rule-|report-rules$)/.test(window.location.hash)) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
    window.scrollTo(0,0);
  }, [state.screen, reportRunning]);
  const failure = state.error ? errorCopy(state.error) : null;
  return <><AppHeader mode={mode} onModeChange={setMode} locked={state.screen !== 'upload' || state.busy} /><main className="mx-auto max-w-page px-gutter pb-12 pt-7">{!showingReport && <StepTrail current={reportRunning ? 'report' : state.screen} />}
    {state.connection !== 'ready' && <div role="status" className="mb-5 flex flex-wrap items-center gap-3 rounded-md border border-line bg-surface p-4 text-sm text-mute">{state.connection === 'connecting' ? '正在连接服务…' : '服务连接已断开。'}{state.connection === 'offline' && <Button onClick={() => void client.open()}>重新连接</Button>}</div>}
    {state.error && failure && <Card inset className="mb-5" role="alert"><p className="text-base font-medium">{failure.title}</p><p className="mt-1 text-sm text-ink-soft" data-error-code={state.error.code}>{failure.body}</p>{state.error.code === 'UNAUTHORIZED' && <Button className="ml-3" onClick={() => void client.reset()}>新建会话</Button>}</Card>}
    {state.warning && (showingReport
      ? <p role="status" className="mb-3 text-2xs text-amber">{state.warning}</p>
      : <Card inset tone="amber" className="mb-5" role="status"><p className="text-sm">{state.warning}</p></Card>)}
    {!reportRunning && hasProcessContent && (state.screen !== 'report' || state.busy) &&
      <Suspense fallback={<div className="mb-5 h-16 animate-pulse rounded-lg border border-line bg-surface" />}>
        <ProcessFold key={state.screen + ':' + (state.startedAt ?? '')} state={state} onCancel={() => client.cancel()} />
      </Suspense>}
    {state.screen === 'upload' && <Upload state={state} mode={mode} onStart={(files,text,purpose) => void client.start(files,text,student,purpose)} onManual={() => client.manual(student)} onCancel={() => client.cancel()} />}
    <Suspense fallback={<ScreenSkeleton />}>
      {reportRunning && state.current && <ReportPending state={state} onCancel={() => client.cancel()} />}
      {state.screen === 'confirm' && state.current && !reportRunning && <Confirm key={state.current.case_id + ':' + state.current.revision} current={state.current} parsed={state.parsed} busy={state.busy} stage={state.stage} onConfirm={(facts, prefillFeeIds) => client.confirm(facts, prefillFeeIds)} onReset={() => void client.reset()} onCancel={() => client.cancel()} loadPage={client.previewDocument} />}
      {state.screen === 'report' && state.current?.report && <Report report={state.current.report} busy={state.busy} stage={state.stage} onBack={() => client.update({ screen: 'confirm', error: null })} onReset={() => void client.reset()} onRetry={() => client.retryReport()} onSearch={name=>client.searchLender(name)} onCancel={()=>client.cancel()} onReadOfficial={url=>client.readOfficial(url)} onDownloadPdf={()=>client.downloadReportPdf(state.current!.case_id,state.current!.revision)} />}
    </Suspense>
    {showingReport && !state.busy && hasProcessContent && <details className="mt-8 rounded-md border border-line bg-surface"><summary className="cursor-pointer px-5 py-4 text-sm font-medium">处理记录（{state.activities.length} 条）</summary><div className="px-4 pb-1"><Suspense fallback={<div className="my-3 h-16 animate-pulse rounded-md bg-canvas" />}><ProcessPanel state={state} onCancel={()=>client.cancel()}/></Suspense></div></details>}
    <footer className="mt-10 border-t border-line pt-5 text-xs text-mute">明示贷查 · 材料核对工具<span className="mx-2">/</span>基于现有材料与用户确认事实生成结果。</footer>
  </main></>;
}
export default function App() {
  // 组件预览只在 /dev/components 路由下加载，正常访问首页完全不会请求这份代码。
  if (location.pathname === '/dev/components') {
    return <Suspense fallback={<ScreenSkeleton />}><DevPreview /></Suspense>;
  }
  return <Workflow />;
}
