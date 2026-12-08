/**
 * PDF → 이미지, 이미지 → PDF 대화상자
 */
import type { DragEndEvent } from '@dnd-kit/core';
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { FileImage, ImagePlus, Images, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { notifyError } from '../../app/commands';
import { useFileDropTarget } from '../../app/fileDropTargets';
import { formatShortcut } from '../../app/shortcutRuntime';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { Field, NumberInput, Segmented, Slider, TextInput } from '../../components/ui/form';
import { toArrayBufferView } from '../../lib/bytes';
import { parsePageExpression } from '../../lib/pages/selector';
import type { ImagePageSize } from '../../services/convert/imagesToPdf';
import { buildPdfFromImages } from '../../services/convert/imagesToPdf';
import { exportPagesAsImages } from '../../services/convert/pdfToImages';
import { openGeneratedPdf } from '../../services/documents/openDocument';
import { toAppError } from '../../services/errors/toAppError';
import { getPlatform } from '../../services/platform/current';
import { IMAGE_FILTER } from '../../services/platform/StorageAdapter';
import { runTask } from '../../services/tasks/runTask';
import type { DocTab } from '../../store/contracts';
import { currentPageIndex } from '../../store/documents/selectors';
import { useUiStore } from '../../store/ui';
import type { PageId } from '../../types/brand';

type PageScope = 'current' | 'all' | 'selected' | 'range';

export function PdfToImagesDialog({ tab }: { tab: DocTab }) {
  const close = useUiStore((s) => s.closeDialog);
  const total = tab.model.pages.length;
  const selected = tab.model.pages.filter((p) => tab.selection.pageIds.includes(p.id)).map((p) => p.id);
  const [scope, setScope] = useState<PageScope>(selected.length > 0 ? 'selected' : 'current');
  const [range, setRange] = useState(`1-${total}`);
  const [format, setFormat] = useState<'png' | 'jpeg'>('png');
  const [dpi, setDpi] = useState<150 | 300>(150);
  const [quality, setQuality] = useState(0.9);

  const pages = ((): { ids: PageId[]; error: string | null } => {
    const all = tab.model.pages.map((p) => p.id);
    switch (scope) {
      case 'current':
        return { ids: [all[currentPageIndex(tab)]!].filter(Boolean), error: null };
      case 'all':
        return { ids: all, error: null };
      case 'selected':
        return { ids: selected, error: selected.length ? null : '선택한 페이지가 없습니다.' };
      case 'range': {
        const parsed = parsePageExpression(range, total);
        return parsed.ok ? { ids: parsed.value.map((i) => all[i]!), error: null } : { ids: [], error: parsed.error };
      }
    }
  })();

  // 대략적 용량 안내 (A4 기준)
  const approxMb = (pages.ids.length * (dpi === 300 ? 8.7 : 2.2) * (format === 'png' ? 0.12 : 0.06)).toFixed(0);

  return (
    <Dialog
      title="PDF → 이미지"
      onClose={close}
      className="w-[520px]"
      footer={
        <>
          <TextButton onClick={close}>취소</TextButton>
          <TextButton
            variant="primary"
            disabled={pages.ids.length === 0}
            onClick={() => {
              close();
              // 저장 대화상자는 클릭(사용자 제스처) 직후에 열어야 하므로 동기 호출
              void exportPagesAsImages({ tabId: tab.id, pageIds: pages.ids, format, dpi, jpegQuality: quality });
            }}
          >
            <FileImage className="size-4" /> {pages.ids.length > 1 ? `${pages.ids.length}장 ZIP으로 내보내기` : '이미지로 내보내기'}
          </TextButton>
        </>
      }
    >
      <Field label="페이지" error={pages.error}>
        <Segmented
          value={scope}
          onChange={setScope}
          options={[
            { value: 'current', label: `현재 (${currentPageIndex(tab) + 1}쪽)` },
            { value: 'all', label: `전체 (${total}쪽)` },
            { value: 'selected', label: `선택 (${selected.length})`, disabled: selected.length === 0 },
            { value: 'range', label: '범위' },
          ]}
        />
        {scope === 'range' && <TextInput className="mt-2" value={range} onChange={(e) => setRange(e.target.value)} placeholder="예: 1-5, 9" />}
      </Field>
      <div className="grid grid-cols-2 gap-x-4">
        <Field label="형식">
          <Segmented value={format} onChange={setFormat} options={[{ value: 'png', label: 'PNG (선명)' }, { value: 'jpeg', label: 'JPG (작은 용량)' }]} />
        </Field>
        <Field label="해상도">
          <Segmented value={String(dpi) as '150' | '300'} onChange={(v) => setDpi(Number(v) as 150 | 300)} options={[{ value: '150', label: '150 DPI' }, { value: '300', label: '300 DPI (인쇄용)' }]} />
        </Field>
      </div>
      {format === 'jpeg' && (
        <Field label="JPG 품질">
          <Slider value={quality} min={0.5} max={0.98} step={0.02} onChange={setQuality} format={(v) => `${Math.round(v * 100)}%`} />
        </Field>
      )}
      <p className="rounded-md bg-panel-muted px-2.5 py-2 text-[11px] leading-relaxed text-fg-muted">
        한 페이지씩 렌더링해서 바로 파일(ZIP)에 기록하고 캔버스를 즉시 해제하므로, 수백 쪽도 메모리가 쌓이지 않습니다. 진행 중 언제든 취소할 수 있고, 취소하면 부분
        파일은 남지 않습니다. 예상 크기 약 {approxMb}MB (문서 내용에 따라 다름).
      </p>
    </Dialog>
  );
}

interface ImageItem {
  readonly id: string;
  readonly blob: Blob;
  readonly name: string;
  readonly url: string;
}

function SortableImage({ item, onRemove }: { item: ImageItem; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
      className="group relative w-24 cursor-grab rounded-md border border-line bg-panel p-1"
      {...attributes}
      {...listeners}
    >
      <img src={item.url} alt={item.name} className="h-24 w-full rounded-sm object-contain" draggable={false} />
      <p className="mt-0.5 truncate text-[10px] text-fg-muted" title={item.name}>
        {item.name}
      </p>
      <button
        type="button"
        aria-label={`${item.name} 빼기`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onRemove}
        className="absolute top-0.5 right-0.5 hidden rounded bg-panel/90 p-0.5 text-fg-muted shadow group-hover:block hover:text-red-600"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

export function ImagesToPdfDialog() {
  const close = useUiStore((s) => s.closeDialog);
  const [items, setItems] = useState<ImageItem[]>([]);
  const [pageSize, setPageSize] = useState<ImagePageSize>('a4');
  const [margin, setMargin] = useState(24);
  const [name, setName] = useState('images');
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  // 닫힐 때 미리보기용 객체 URL 해제
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => () => itemsRef.current.forEach((i) => URL.revokeObjectURL(i.url)), []);

  const addBlobs = (entries: { blob: Blob; name: string }[]) => {
    const images = entries.filter((e) => e.blob.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(e.name));
    setItems((prev) => [...prev, ...images.map((e) => ({ id: crypto.randomUUID(), blob: e.blob, name: e.name, url: URL.createObjectURL(e.blob) }))]);
  };

  // 데스크톱 탐색기 드롭(네이티브)도 이 목록에 추가 (앱 전체 드롭 처리로 가지 않게)
  const dropZoneRef = useRef<HTMLDivElement>(null);
  useFileDropTarget(dropZoneRef, {
    onDrop: (files) => addBlobs(files.map((f) => ({ blob: new Blob([toArrayBufferView(f.bytes)], { type: f.mime }), name: f.name }))),
  });

  const pick = async () => {
    try {
      const files = await getPlatform().storage.pickFiles({ multiple: true, filters: [IMAGE_FILTER] });
      addBlobs(files.map((f) => ({ blob: new Blob([toArrayBufferView(f.bytes)], { type: f.mime }), name: f.name })));
    } catch (error) {
      notifyError(error);
    }
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    setItems((prev) => arrayMove(prev, prev.findIndex((i) => i.id === active.id), prev.findIndex((i) => i.id === over.id)));
  };

  const create = async () => {
    const blobs = items.map((i) => i.blob);
    close();
    try {
      const bytes = await runTask('이미지 → PDF', (ctx) => buildPdfFromImages(blobs, { pageSize, margin, title: name }, ctx));
      openGeneratedPdf(bytes, name || 'images');
      const saveKey = formatShortcut('file.save', { primaryOnly: true });
      useUiStore.getState().pushToast({
        level: 'success',
        message: `이미지 ${blobs.length}장으로 PDF를 만들어 새 탭에 열었습니다. ${saveKey ? `${saveKey}로` : '저장 버튼으로'} 저장하세요.`,
      });
    } catch (error) {
      const appError = toAppError(error);
      if (appError.kind === 'aborted') useUiStore.getState().pushToast({ level: 'info', message: 'PDF 만들기를 취소했습니다.' });
      else notifyError(error);
    }
  };

  return (
    <Dialog
      title="이미지 → PDF"
      onClose={close}
      className="w-[640px]"
      footer={
        <>
          <TextButton onClick={close}>취소</TextButton>
          <TextButton variant="primary" disabled={items.length === 0} onClick={() => void create()}>
            <Images className="size-4" /> PDF 만들기 ({items.length}장)
          </TextButton>
        </>
      }
    >
      <div
        ref={dropZoneRef}
        className="mb-3 min-h-36 rounded-md border-2 border-dashed border-line p-2"
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes('Files')) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onDrop={(e) => {
          if (!Array.from(e.dataTransfer.types).includes('Files')) return;
          e.preventDefault();
          e.stopPropagation();
          addBlobs(Array.from(e.dataTransfer.files).map((f) => ({ blob: f, name: f.name })));
        }}
      >
        {items.length === 0 ? (
          <div className="flex h-32 flex-col items-center justify-center gap-2 text-xs text-fg-muted">
            <ImagePlus className="size-7 opacity-60" />
            JPG · PNG · WebP 이미지를 여기에 끌어다 놓거나
            <TextButton onClick={() => void pick()}>이미지 선택…</TextButton>
          </div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={items.map((i) => i.id)} strategy={rectSortingStrategy}>
              <div className="flex max-h-72 flex-wrap gap-2 overflow-y-auto thin-scroll">
                {items.map((item) => (
                  <SortableImage
                    key={item.id}
                    item={item}
                    onRemove={() => {
                      URL.revokeObjectURL(item.url);
                      setItems((prev) => prev.filter((i) => i.id !== item.id));
                    }}
                  />
                ))}
                <button type="button" onClick={() => void pick()} className="grid h-[122px] w-24 place-items-center rounded-md border border-dashed border-line text-fg-muted hover:bg-hover">
                  <ImagePlus className="size-6" />
                </button>
              </div>
            </SortableContext>
          </DndContext>
        )}
      </div>
      <div className="grid grid-cols-3 gap-x-3">
        <Field label="페이지 크기">
          <Segmented value={pageSize} onChange={setPageSize} options={[{ value: 'a4', label: 'A4 맞춤' }, { value: 'image', label: '이미지 크기' }]} />
        </Field>
        <Field label="여백 (A4)">
          <NumberInput value={margin} min={0} max={144} onChange={setMargin} suffix="pt" />
        </Field>
        <Field label="파일 이름">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      </div>
      <p className="text-[11px] text-fg-muted">드래그로 순서를 바꿀 수 있습니다. 사진의 EXIF 회전은 자동으로 바로잡고, 이미지는 한 장씩 처리합니다.</p>
    </Dialog>
  );
}
