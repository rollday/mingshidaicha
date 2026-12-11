/**
 * 图片手动打码：原生 Canvas，零依赖，不把原图传到任何地方。
 * 只有在点“完成”时才用 toBlob 生成一张新图替换待上传文件。
 * 按需加载（React.lazy），不进首屏包体。
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from './base';

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

export default function ImageMaskModal({ file, onCancel, onDone }: { file: File; onCancel: () => void; onDone: (file: File) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement | null>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [drag, setDrag] = useState<{ from: Point; to: Point } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // 图片只读进内存一次：用 object URL 打开，卸载时释放。
  useEffect(() => {
    const url = URL.createObjectURL(file);
    const bitmap = new Image();
    bitmap.onload = () => { image.current = bitmap; paint([]); };
    bitmap.onerror = () => setError('这张图片打不开，换一张试试。');
    bitmap.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const paint = (list: Box[], preview?: Box | null) => {
    const target = canvas.current, bitmap = image.current;
    if (!target || !bitmap) return;
    if (target.width !== bitmap.naturalWidth) {
      target.width = bitmap.naturalWidth;
      target.height = bitmap.naturalHeight;
    }
    const context = target.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, target.width, target.height);
    context.drawImage(bitmap, 0, 0);
    context.fillStyle = '#000';
    for (const box of [...list, ...(preview ? [preview] : [])]) context.fillRect(box.x, box.y, box.width, box.height);
  };

  const point = (event: React.PointerEvent<HTMLCanvasElement>): Point => {
    const target = event.currentTarget, rect = target.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (target.width / rect.width),
      y: (event.clientY - rect.top) * (target.height / rect.height),
    };
  };

  const normalize = (from: Point, to: Point): Box => ({
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x),
    height: Math.abs(to.y - from.y),
  });

  const commit = () => {
    const target = canvas.current;
    if (!target || busy) return;
    setBusy(true);
    target.toBlob((blob) => {
      if (!blob) { setBusy(false); setError('生成打码图片失败，请重试。'); return; }
      onDone(new File([blob], file.name, { type: 'image/png' }));
    }, 'image/png');
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="涂抹隐私" className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4">
      <div className="flex max-h-full w-full max-w-3xl flex-col gap-3 overflow-auto rounded-lg bg-surface p-4 shadow-lg">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="text-base font-medium">涂抹隐私</h2>
          <p className="text-2xs text-mute">在图片上按住拖拽，把身份证号、银行卡号、手机号盖成黑块；改完再上传。</p>
        </div>
        <canvas
          ref={canvas}
          className="max-h-[60vh] w-full cursor-crosshair touch-none rounded-md border border-line bg-canvas object-contain"
          onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); setDrag({ from: point(event), to: point(event) }); }}
          onPointerMove={(event) => { if (!drag) return; const to = point(event); setDrag({ ...drag, to }); paint(boxes, normalize(drag.from, to)); }}
          onPointerUp={() => {
            if (!drag) return;
            const box = normalize(drag.from, drag.to);
            setDrag(null);
            if (box.width < 4 || box.height < 4) { paint(boxes); return; }
            const next = [...boxes, box];
            setBoxes(next); paint(next);
          }}
        />
        {error && <p role="alert" className="text-sm text-ink-soft">{error}</p>}
        <div className="flex flex-wrap gap-3">
          <Button variant="primary" onClick={commit} disabled={busy}>{busy ? '正在生成…' : '完成'}</Button>
          <Button onClick={() => { const next = boxes.slice(0, -1); setBoxes(next); paint(next); }} disabled={busy || boxes.length === 0}>撤销上一块</Button>
          <Button onClick={() => { setBoxes([]); paint([]); }} disabled={busy || boxes.length === 0}>全部重置</Button>
          <Button variant="text" onClick={onCancel} disabled={busy}>取消</Button>
        </div>
      </div>
    </div>
  );
}
