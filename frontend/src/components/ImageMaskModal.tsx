/**
 * 图片手动打码：原生 Canvas，零依赖，不把原图传到任何地方。
 * 只有在点“完成”时才用 toBlob 生成一张新图替换待上传文件。
 * 按需加载（React.lazy），不进首屏包体。
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from './base';

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

const MAX_BYTES = 10 * 1024 * 1024;

/** 手机截图的 PNG 通常更小，照片的 JPEG 转 PNG 会暴涨，所以按源格式导出。 */
function isJpeg(file: File): boolean {
  return file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name);
}

function renamed(file: File, extension: '.png' | '.jpg'): string {
  const base = file.name.replace(/\.[^.]+$/, '') || 'image';
  return `${base}${extension}`;
}

function encode(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}

export default function ImageMaskModal({ file, onCancel, onDone }: { file: File; onCancel: () => void; onDone: (file: File) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [drag, setDrag] = useState<{ from: Point; to: Point } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // 图片只读进内存一次：用 object URL 打开，卸载时释放。
  useEffect(() => {
    const url = URL.createObjectURL(file);
    const bitmap = new Image();
    bitmap.onload = () => { image.current = bitmap; setLoaded(true); paint([]); };
    bitmap.onerror = () => setError('这张图片打不开，换一张试试。');
    bitmap.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Esc 关闭：不打断用户的取消路径。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const paint = (list: Box[], preview?: Box | null) => {
    const target = canvas.current, bitmap = image.current;
    if (!target || !bitmap) return;
    // 位图尺寸始终等于原图；CSS 只做等比缩放，避免坐标与画布错位。
    if (target.width !== bitmap.naturalWidth || target.height !== bitmap.naturalHeight) {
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
    const scaleX = rect.width ? target.width / rect.width : 1;
    const scaleY = rect.height ? target.height / rect.height : 1;
    return {
      x: Math.min(target.width, Math.max(0, (event.clientX - rect.left) * scaleX)),
      y: Math.min(target.height, Math.max(0, (event.clientY - rect.top) * scaleY)),
    };
  };

  const normalize = (from: Point, to: Point): Box => ({
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x),
    height: Math.abs(to.y - from.y),
  });

  const cancelDrag = () => { if (!drag) return; setDrag(null); paint(boxes); };

  const commit = async () => {
    const target = canvas.current;
    if (!target || !loaded || busy) return;
    setBusy(true);
    setError('');
    const jpeg = isJpeg(file);
    const type = jpeg ? 'image/jpeg' : 'image/png';
    let blob = await encode(target, type, jpeg ? 0.92 : undefined);
    if (blob && blob.size > MAX_BYTES && jpeg) blob = await encode(target, type, 0.82);
    if (!blob || blob.size > MAX_BYTES) {
      setBusy(false);
      setError('打码后的图片仍超过 10MB，换一张分辨率低一点的截图，或先裁剪再上传。');
      return;
    }
    onDone(new File([blob], renamed(file, jpeg ? '.jpg' : '.png'), { type }));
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
          className="mx-auto block max-h-[60vh] max-w-full cursor-crosshair touch-none rounded-md border border-line bg-canvas"
          onPointerDown={(event) => {
            if (!loaded) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setDrag({ from: point(event), to: point(event) });
          }}
          onPointerMove={(event) => { if (!drag) return; const to = point(event); setDrag({ ...drag, to }); paint(boxes, normalize(drag.from, to)); }}
          onPointerUp={() => {
            if (!drag) return;
            const box = normalize(drag.from, drag.to);
            setDrag(null);
            if (box.width < 4 || box.height < 4) { paint(boxes); return; }
            const next = [...boxes, box];
            setBoxes(next); paint(next);
          }}
          onPointerCancel={cancelDrag}
        />
        {!loaded && !error ? <p className="text-sm text-mute">正在打开图片…</p> : null}
        {error && <p role="alert" className="text-sm text-ink-soft">{error}</p>}
        <div className="flex flex-wrap gap-3">
          <Button variant="primary" onClick={() => void commit()} disabled={busy || !loaded}>{busy ? '正在生成…' : '完成'}</Button>
          <Button onClick={() => { const next = boxes.slice(0, -1); setBoxes(next); paint(next); }} disabled={busy || boxes.length === 0}>撤销上一块</Button>
          <Button onClick={() => { setBoxes([]); paint([]); }} disabled={busy || boxes.length === 0}>全部重置</Button>
          <Button variant="text" onClick={onCancel} disabled={busy}>取消</Button>
        </div>
      </div>
    </div>
  );
}
