/**
 * 서명·도장 보관함 — 그리기 / 이미지 업로드(흰 배경 제거) / 글자 도장.
 * 고른 서명은 자산(assetStore)으로 복사돼 페이지를 클릭하면 배치된다.
 * 보관함(IndexedDB)에서 지워도 이미 배치한 서명은 문서에 그대로 남는다.
 */
import { Eraser, PenLine, Stamp, Trash2, Upload } from 'lucide-react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../../components/ui/Dialog';
import { IconButton, TextButton } from '../../components/ui/buttons';
import { Checkbox, Segmented, TextInput } from '../../components/ui/form';
import { alphaBounds, removeLightBackground } from '../../lib/annotations/pure';
import { assetStore } from '../../services/assets/AssetStore';
import { useEditingStore } from '../../store/editing';
import type { SignatureEntry } from '../../store/signatures';
import { useSignatureStore } from '../../store/signatures';
import { useUiStore } from '../../store/ui';
import type { AssetId, HexColor, SignatureId } from '../../types/brand';
import { PREVIEW_KR_FAMILY } from '../viewer/textMeasure';

type Mode = 'vault' | 'draw' | 'upload' | 'stamp';

interface Prepared {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
}

/** 보관함 항목 → 이번 세션의 자산 (같은 서명을 여러 번 배치해도 자산은 하나) */
const assetForSignature = new Map<SignatureId, AssetId>();

function stagePlacement(item: { blob: Blob; width: number; height: number; kind: SignatureEntry['kind'] }, signatureId: SignatureId | null) {
  let assetId = signatureId ? assetForSignature.get(signatureId) : undefined;
  if (!assetId) {
    assetId = assetStore.put({ blob: item.blob, mime: 'image/png', width: item.width, height: item.height });
    if (signatureId) assetForSignature.set(signatureId, assetId);
  }
  useEditingStore.getState().setPendingSignature({ assetId, signatureId, kind: item.kind, width: item.width, height: item.height });
  const ui = useUiStore.getState();
  ui.setTool('signature');
  ui.closeDialog();
  ui.pushToast({ level: 'info', message: '서명을 놓을 위치를 페이지에서 클릭하세요. (Esc: 취소)' });
}

/** 캔버스 → 흰 배경 제거(선택) → 여백 자르기 → PNG */
async function finalize(source: HTMLCanvasElement, removeWhite: boolean, padding = 6): Promise<Prepared | null> {
  const ctx = source.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const image = ctx.getImageData(0, 0, source.width, source.height);
  if (removeWhite) removeLightBackground(image.data);
  const bounds = alphaBounds(image.data, image.width, image.height);
  if (!bounds) return null;
  const out = document.createElement('canvas');
  out.width = bounds.width + padding * 2;
  out.height = bounds.height + padding * 2;
  const octx = out.getContext('2d');
  if (!octx) return null;
  const cropped = new ImageData(bounds.width, bounds.height);
  for (let y = 0; y < bounds.height; y++) {
    const from = ((bounds.y + y) * image.width + bounds.x) * 4;
    cropped.data.set(image.data.subarray(from, from + bounds.width * 4), y * bounds.width * 4);
  }
  octx.putImageData(cropped, padding, padding);
  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
  const result = blob ? { blob, width: out.width, height: out.height } : null;
  out.width = 0;
  out.height = 0;
  return result;
}

const INK_COLORS: readonly HexColor[] = ['#111111', '#1c3faa', '#c92a2a'];

function DrawPad({ onReady }: { onReady: (canvas: HTMLCanvasElement | null) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [color, setColor] = useState<HexColor>('#111111');
  const [width, setWidth] = useState(2.5);
  const [empty, setEmpty] = useState(true);
  const last = useRef<{ x: number; y: number } | null>(null);
  const scale = 2;

  useEffect(() => {
    onReady(empty ? null : canvasRef.current);
  }, [empty, onReady]);

  const pos = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - box.left) * scale, y: (e.clientY - box.top) * scale };
  };
  const line = (from: { x: number; y: number }, to: { x: number; y: number }, pressure: number) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width * scale * (0.6 + 0.8 * (pressure || 0.5));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  };

  return (
    <div>
      <canvas
        ref={canvasRef}
        width={520 * scale}
        height={180 * scale}
        aria-label="서명 그리기 영역"
        className="h-[180px] w-[520px] max-w-full cursor-crosshair touch-none rounded-md border border-dashed border-line bg-white"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          last.current = pos(e);
          line(last.current, { x: last.current.x + 0.1, y: last.current.y }, e.pressure);
          setEmpty(false);
        }}
        onPointerMove={(e) => {
          if (!last.current) return;
          for (const ev of e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent]) {
            const box = e.currentTarget.getBoundingClientRect();
            const p = { x: (ev.clientX - box.left) * scale, y: (ev.clientY - box.top) * scale };
            line(last.current, p, ev.pressure);
            last.current = p;
          }
        }}
        onPointerUp={() => {
          last.current = null;
        }}
      />
      <div className="mt-2 flex items-center gap-3 text-xs">
        <div className="flex items-center gap-1">
          {INK_COLORS.map((c) => (
            <button key={c} type="button" aria-label={`잉크 ${c}`} onClick={() => setColor(c)} className={`size-5 rounded-full border ${color === c ? 'ring-2 ring-accent ring-offset-1' : 'border-line'}`} style={{ background: c }} />
          ))}
        </div>
        <label className="flex items-center gap-1 text-fg-muted">
          굵기
          <input type="range" min={1} max={6} step={0.5} value={width} onChange={(e) => setWidth(Number(e.target.value))} className="w-24 accent-[var(--accent)]" />
        </label>
        <IconButton
          icon={Eraser}
          label="지우기"
          showLabel
          onClick={() => {
            const c = canvasRef.current;
            c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
            setEmpty(true);
          }}
        />
      </div>
    </div>
  );
}

function UploadPane({ onReady, removeWhite, setRemoveWhite }: { onReady: (c: HTMLCanvasElement | null) => void; removeWhite: boolean; setRemoveWhite: (v: boolean) => void }) {
  const [preview, setPreview] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  const load = async (file: File) => {
    const bitmap = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * k);
    canvas.height = Math.round(bitmap.height * k);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    canvasRef.current = canvas;
    setPreview(URL.createObjectURL(file));
    onReady(canvas);
  };

  return (
    <div>
      <label className="flex h-[150px] cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed border-line bg-panel-muted text-sm text-fg-muted hover:bg-hover">
        {preview ? <img src={preview} alt="업로드한 서명" className="max-h-[130px] max-w-full object-contain" /> : <Upload className="size-6" />}
        <span>{preview ? '다른 이미지 선택' : '서명·도장 사진(PNG·JPG) 선택'}</span>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void load(file);
          }}
        />
      </label>
      <div className="mt-2">
        <Checkbox checked={removeWhite} onChange={setRemoveWhite} label="흰 배경 투명하게 (종이에 쓴 서명 사진)" />
      </div>
    </div>
  );
}

function StampPane({ onReady }: { onReady: (c: HTMLCanvasElement | null) => void }) {
  const [text, setText] = useState('');
  const [shape, setShape] = useState<'circle' | 'square' | 'rect'>('circle');
  const [color, setColor] = useState<HexColor>('#d6336c');
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const value = text.trim();
    if (!value) {
      onReady(null);
      return;
    }
    const W = canvas.width;
    const H = canvas.height;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 14;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const chars = [...value];
    if (shape === 'rect') {
      // 가로형 직인/결재 도장
      ctx.font = `700 110px ${PREVIEW_KR_FAMILY}`;
      const tw = Math.min(W - 80, ctx.measureText(value).width + 80);
      ctx.strokeRect((W - tw) / 2, H / 2 - 90, tw, 180);
      ctx.fillText(value, W / 2, H / 2 + 6, tw - 50);
    } else {
      const size = 340;
      if (shape === 'circle') {
        ctx.beginPath();
        ctx.arc(W / 2, H / 2, size / 2, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.strokeRect(W / 2 - size / 2, H / 2 - size / 2, size, size);
      }
      // 2~4자: 2열 세로쓰기(인감 형식), 그 외: 한 줄
      if (chars.length >= 2 && chars.length <= 4) {
        const cols = chars.length <= 2 ? [chars] : [chars.slice(0, Math.ceil(chars.length / 2)), chars.slice(Math.ceil(chars.length / 2))];
        const fontPx = chars.length <= 2 ? 120 : 105;
        ctx.font = `700 ${fontPx}px ${PREVIEW_KR_FAMILY}`;
        cols.forEach((col, ci) => {
          // 오른쪽 열부터 읽는 전통 방식
          const x = cols.length === 1 ? W / 2 : W / 2 + (ci === 0 ? 1 : -1) * fontPx * 0.58;
          col.forEach((ch, ri) => {
            const y = H / 2 + (ri - (col.length - 1) / 2) * fontPx * 1.08;
            ctx.fillText(ch, x, y);
          });
        });
      } else {
        ctx.font = `700 ${Math.max(50, Math.min(120, 600 / chars.length))}px ${PREVIEW_KR_FAMILY}`;
        ctx.fillText(value, W / 2, H / 2 + 4, size - 40);
      }
    }
    onReady(canvas);
  }, [text, shape, color, onReady]);

  return (
    <div className="flex gap-4">
      <canvas ref={canvasRef} width={720} height={420} aria-label="도장 미리보기" className="h-[140px] w-[240px] rounded-md border border-line bg-white" />
      <div className="flex-1 space-y-2">
        <TextInput placeholder="도장 글자 (예: 홍길동, 승인)" value={text} onChange={(e) => setText(e.target.value)} />
        <Segmented
          value={shape}
          onChange={setShape}
          options={[
            { value: 'circle', label: '원형' },
            { value: 'square', label: '사각' },
            { value: 'rect', label: '가로형' },
          ]}
        />
        <div className="flex gap-1">
          {(['#d6336c', '#c92a2a', '#1c3faa', '#111111'] as const).map((c) => (
            <button key={c} type="button" aria-label={`도장 색 ${c}`} onClick={() => setColor(c)} className={`size-5 rounded-full border ${color === c ? 'ring-2 ring-accent ring-offset-1' : 'border-line'}`} style={{ background: c }} />
          ))}
        </div>
      </div>
    </div>
  );
}

function VaultList() {
  const { items, loaded, remove, rename } = useSignatureStore();
  if (!loaded) return <p className="py-8 text-center text-sm text-fg-muted">불러오는 중…</p>;
  if (items.length === 0) return <p className="py-8 text-center text-sm text-fg-muted">저장한 서명·도장이 없습니다. 그리기·업로드·도장 탭에서 만들어 보세요.</p>;
  return (
    <ul className="grid max-h-[300px] grid-cols-3 gap-2 overflow-auto">
      {items.map((item) => (
        <li key={item.id} className="group relative rounded-md border border-line bg-white p-1.5 hover:border-accent">
          <button type="button" className="block w-full" title="이 서명을 배치" onClick={() => stagePlacement(item, item.id)}>
            <img src={item.url} alt={item.name} className="mx-auto h-16 max-w-full object-contain" />
          </button>
          <input
            aria-label="서명 이름"
            defaultValue={item.name}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== item.name) void rename(item.id, name);
            }}
            className="mt-1 w-full truncate bg-transparent text-center text-[11px] text-gray-700 outline-none focus:bg-gray-100"
          />
          <button
            type="button"
            aria-label={`${item.name} 삭제`}
            title="보관함에서 삭제 (이미 배치한 서명은 유지)"
            onClick={() => void remove(item.id)}
            className="absolute top-1 right-1 hidden rounded bg-white/90 p-0.5 text-red-600 shadow group-hover:block"
          >
            <Trash2 className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function SignatureVaultDialog({ initialMode }: { initialMode: 'vault' | 'draw' | 'stamp' }) {
  const close = useUiStore((s) => s.closeDialog);
  const load = useSignatureStore((s) => s.load);
  const add = useSignatureStore((s) => s.add);
  const count = useSignatureStore((s) => s.items.length);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [source, setSource] = useState<HTMLCanvasElement | null>(null);
  const [removeWhite, setRemoveWhite] = useState(true);
  const [save, setSave] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void load().then(() => {
      if (initialMode === 'vault' && useSignatureStore.getState().items.length === 0) setMode('draw');
    });
  }, [load, initialMode]);

  const place = async () => {
    if (!source) return;
    setBusy(true);
    try {
      const prepared = await finalize(source, mode === 'upload' ? removeWhite : false);
      if (!prepared) {
        useUiStore.getState().pushToast({ level: 'warning', message: '서명 내용이 비어 있습니다.' });
        return;
      }
      const kind = mode === 'stamp' ? 'stamp' : mode === 'upload' ? 'uploaded' : 'drawn';
      let signatureId: SignatureId | null = null;
      if (save) {
        const name = kind === 'stamp' ? '도장' : `서명 ${count + 1}`;
        signatureId = await add(prepared.blob, { name, kind, width: prepared.width, height: prepared.height }).catch(() => null);
      }
      stagePlacement({ ...prepared, kind }, signatureId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="서명 · 도장"
      onClose={close}
      className="w-[600px]"
      footer={
        mode === 'vault' ? (
          <TextButton onClick={close}>닫기</TextButton>
        ) : (
          <>
            <span className="mr-auto">
              <Checkbox checked={save} onChange={setSave} label="보관함에 저장" />
            </span>
            <TextButton onClick={close}>취소</TextButton>
            <TextButton variant="primary" disabled={!source || busy} onClick={() => void place()}>
              페이지에 배치
            </TextButton>
          </>
        )
      }
    >
      <Segmented
        className="mb-3"
        value={mode}
        onChange={(m) => {
          setSource(null);
          setMode(m);
        }}
        options={[
          { value: 'vault', label: `보관함 (${count})` },
          { value: 'draw', label: '그리기' },
          { value: 'upload', label: '이미지' },
          { value: 'stamp', label: '도장' },
        ]}
      />
      {mode === 'vault' && <VaultList />}
      {mode === 'draw' && <DrawPad onReady={setSource} />}
      {mode === 'upload' && <UploadPane onReady={setSource} removeWhite={removeWhite} setRemoveWhite={setRemoveWhite} />}
      {mode === 'stamp' && <StampPane onReady={setSource} />}
      <p className="mt-3 flex items-center gap-1.5 text-[11px] text-fg-muted">
        {mode === 'stamp' ? <Stamp className="size-3.5" /> : <PenLine className="size-3.5" />}
        서명은 이 브라우저(IndexedDB)에만 저장되며 외부로 전송되지 않습니다.
      </p>
    </Dialog>
  );
}
