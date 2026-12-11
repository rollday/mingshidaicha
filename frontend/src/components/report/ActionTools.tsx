/**
 * 报告页的“下一步能用”的工具区，全部离线、确定性：
 * 一键生成书面核实函 / 12378 反馈材料，以及表外费用能省多少的即时测算。
 */
import { useState } from 'react';
import type { AuditReport } from '../../types/audit.ts';
import { Button } from '../base/index.tsx';
import { decimal, percent } from '../../lib/format.ts';
import { buildLetter, feeSavingEstimate, savingMethodLabel, type LetterKind } from '../../lib/letter-template.ts';

export function ActionTools({ report }: { report: AuditReport }) {
  const [kind, setKind] = useState<LetterKind>('verify');
  const [copied, setCopied] = useState('');
  const saving = feeSavingEstimate(report);
  const letter = buildLetter(report, kind);

  const copy = async () => {
    // 先试异步剪贴板；被权限拦下时再退到 execCommand，只有真的成功才说成功。
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(letter);
        setCopied('已复制，可直接粘贴到机构客服、邮箱或投诉平台。');
        return;
      }
    } catch { /* 落到下面的兜底路径 */ }
    const area = document.createElement('textarea');
    area.value = letter;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    setCopied(ok ? '已复制，可直接粘贴到机构客服、邮箱或投诉平台。' : '浏览器不允许自动复制，请在文本框里全选后复制。');
  };

  return (
    <details className="rounded-lg border border-line bg-surface px-5 py-4">
      <summary className="cursor-pointer list-none text-sm font-medium [&::-webkit-details-marker]:hidden">
        生成书面核实 / 反馈材料
        <span className="ml-2 text-2xs font-normal text-mute">本地模板生成，不联网、不额外等待</span>
      </summary>

      {saving ? (
        <div className="mt-4 rounded-md border border-line bg-canvas p-3">
          <p className="text-sm font-medium">如果这些未明示的费用免掉，能少付多少</p>
          <p className="mt-1 text-sm text-ink-soft">
            {saving.fee_names.length ? <>涉及：{saving.fee_names.join('、')}。 </> : null}
            {saving.with_all_fees && saving.without_undisclosed ? (
              <>当前口径（含全部已确认费用）约 <b className="num">{percent(saving.with_all_fees)}</b>；剔除这些费用后约 <b className="num">{percent(saving.without_undisclosed)}</b>。</>
            ) : null}
            全期合计 <b className="num">{decimal(saving.saving)}</b> 元，这部分若免除即为可省金额。
          </p>
          {saving.with_all_fees && saving.without_undisclosed ? <p className="mt-1 text-2xs text-mute">两个年化都来自后端同一套现金流重算（{savingMethodLabel(saving.method)}口径），不做前端推算。</p> : null}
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
        {copied ? <span role="status" className="text-2xs text-mute">{copied}</span> : null}
      </div>
    </details>
  );
}
