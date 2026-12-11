import { useRef, useState } from 'react';
import type { AuditReport } from '../types/audit.ts';
import { Button } from '../components/base/index.tsx';
import { money } from '../lib/format.ts';
import { CorrectionsNotice } from '../components/report/CorrectionsNotice.tsx';
import { ActionTools } from '../components/report/ActionTools.tsx';
import { FeeTable } from '../components/report/FeeTable.tsx';
import { Glossary } from '../components/report/Glossary.tsx';
import { LenderCheck } from '../components/report/LenderCheck.tsx';
import { RuleList } from '../components/report/RuleList.tsx';
import { VerdictCard } from '../components/report/VerdictCard.tsx';

export default function Report({
  report,
  onBack,
  onReset,
  onRetry,
  busy,
  stage,
  onSearch,
  onCancel,
  onReadOfficial,
}: {
  report: AuditReport;
  onBack: () => void;
  onReset: () => void;
  onRetry: () => void;
  busy: boolean;
  stage:string;
  onSearch:(name:string)=>void;
  onCancel:()=>void;
  onReadOfficial:(url:string)=>void;
}) {
  const reportRef = useRef<HTMLElement>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState('');
  const loan = report.facts.loan;
  const downloadPdf = async () => {
    const reportElement = reportRef.current;
    if (downloadingPdf || busy || !reportElement) return;
    setDownloadingPdf(true);
    setPdfError('');
    try {
      const { captureReportPdf } = await import('../lib/capture-report-pdf.ts');
      const blob = await captureReportPdf(reportElement);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const date = report.generated_at.slice(0, 10).replace(/[^0-9-]/g, '') || 'report';
      link.href = url;
      link.download = `loan-audit-report-${date}.pdf`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setPdfError('PDF 报告生成失败，请重试下载。');
    } finally {
      setDownloadingPdf(false);
    }
  };
  return (
    <section ref={reportRef} className="mx-auto flex w-full max-w-220 animate-rise flex-col gap-6">
      <header className="flex flex-col gap-3 border-b border-line pb-4 sm:flex-row sm:items-end sm:justify-between sm:pb-6">
        <div className="flex min-w-0 flex-col gap-1">
          <Button variant="text" onClick={onBack} disabled={busy} className="w-fit text-sm text-mute hover:text-ink">← 返回修改信息</Button>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-serif text-display font-bold">{report.title}</h1>
            {report.generation.mode === 'template' ? (
              <span title={report.generation.error_code ?? 'AI 概要未通过校验，已改用规则结果生成'}>
                <span className="rounded-full bg-canvas px-3 py-1 text-xs text-mute">规则概要</span>
              </span>
            ) : null}
          </div>
          <p className="text-sm text-ink-soft">
            {report.facts.lender.name ?? '放款方待确认'}
            {loan.principal !== null ? ` · 合同本金 ${money(loan.principal)}` : ''}
            {loan.term_periods !== null ? ` · 共 ${loan.term_periods} 期` : ''}
          </p>
          <p className="text-sm text-mute">
            生成时间：{new Date(report.generated_at).toLocaleString('zh-CN')}
          </p>
        </div>
        <div data-report-pdf-exclude className={`grid ${busy ? 'grid-cols-2' : 'grid-cols-3'} gap-2 sm:flex sm:flex-wrap sm:justify-end`}>
          <Button variant="secondary" className="w-full !px-2 !text-2xs sm:w-auto sm:!px-5 sm:!text-base" onClick={onRetry} disabled={busy}>{busy ? (stage==='read_official_source'?'正在读取官方详情…':stage.startsWith('search_') ? '正在检索公开来源…' : '正在生成报告…') : '重新生成报告'}</Button>
          {busy && <Button className="w-full sm:w-auto" onClick={onCancel}>取消任务</Button>}
          <Button variant="secondary" className="w-full !px-2 !text-2xs sm:w-auto sm:!px-5 sm:!text-base" disabled={busy || downloadingPdf} onClick={() => void downloadPdf()}>{downloadingPdf ? '正在生成 PDF…' : '下载 PDF 报告'}</Button>
          <Button variant="primary" className="w-full !px-2 !text-2xs sm:w-auto sm:!px-7 sm:!text-base" disabled={busy} onClick={onReset}>新建核查</Button>
        </div>
      </header>

      {pdfError ? <p data-report-pdf-exclude className="-mt-5 text-sm text-red" role="alert">{pdfError}</p> : null}

      <div className="flex flex-col gap-6">
        <VerdictCard report={report} />
        <FeeTable report={report} />
        <RuleList report={report} onReset={onReset} />
        <ActionTools report={report} />
        <LenderCheck report={report} busy={busy} onSearch={onSearch} onReadOfficial={onReadOfficial} />
        <Glossary />
        <CorrectionsNotice report={report} />
      </div>
    </section>
  );
}
