/**
 * 报告页的“下一步能用”的工具区，全部离线、确定性：
 * 一键生成书面核实函 / 12378 反馈材料，以及表外费用能省多少的即时测算。
 */
import { useState } from 'react';
import type { AuditReport } from '../../types/audit.ts';
import { Button, Tag } from '../base/index.tsx';
import { buildLetter, feeSavingEstimate, formatMoney, formatPercent, type LetterKind } from '../../lib/letter-template.ts';

export function ActionTools({ report }: { report: AuditReport }) {
  const [kind, setKind] = useState<LetterKind>('verify');
  const [copied, setCopied] = useState('');
  const saving = feeSavingEstimate(report);
  const letter = buildLetter(report, kind);

  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(letter);
      else {
        const area = document.createElement('textarea');
        area.value = letter;
        document.body.append(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      setCopied('已复制，可直接粘贴到机构客服、邮箱或投诉平台。');
    } catch {
      setCopied('复制被浏览器拦下了，可以手动全选文本框内容复制。');
    }
  };

  return (
    <details className="rounded-lg border border-line bg-surface px-5 py-4">
      <summary className="cursor-pointer list-none text-sm font-medium [&::-webkit-details-marker]:hidden">
        生成书面核实 / 反馈材料
        <span className="ml-2 text-2xs font-normal text-mute">本地模板生成，不联网、不额外等待</span>
      </summary>

      {saving ? (
        <div className="mt-4 rounded-md border border-line bg-canvas p-3">
          <p className="text-sm font-medium">如果把表外费用免掉，能少付多少</p>
          <p className="mt-1 text-sm text-ink-soft">
            仅按本息重算约 <b className="num">{formatPercent(saving.principal_only)}</b>
            {saving.with_fees ? <>，含另付费用约 <b className="num">{formatPercent(saving.with_fees)}</b></> : null}
            ；全期另付费用合计 <b className="num">{formatMoney(saving.saving)}</b> 元，这部分若免除即为可省金额。
          </p>
          <p className="mt-1 text-2xs text-mute">两个年化都来自本报告已算出的结果，不做新推算；可省金额是已确认的另付费用合计。</p>
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {([['verify', '书面核实函'], ['complaint', '12378 / 监管反馈']] as const).map(([value, label]) => (
          <Button key={value} variant="chip" pressed={kind === value} onClick={() => { setKind(value); setCopied(''); }}>{label}</Button>
        ))}
      </div>
      <p className="mt-2 text-2xs text-mute">
        内容取自本报告的已确认事实、重算结果与命中的检查项；机构名、金额与原文摘录都会一并写入，发送前请自行核对。
      </p>
      <textarea
        readOnly
        aria-label="生成的函件内容"
        className="mt-3 min-h-64 w-full rounded-md border border-line-strong bg-canvas p-3 text-xs leading-relaxed text-ink-soft"
        value={letter}
      />
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={() => void copy()}>一键复制</Button>
        {copied ? <span role="status" className="text-2xs text-mute">{copied}</span> : <Tag tone="neutral">0 Token</Tag>}
      </div>
    </details>
  );
}
