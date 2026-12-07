/**
 * 인라인 편집기 (텍스트 박스·스티키 노트·스마트 본문 수정) — Phase 3 조건 1: 한글 IME 안전
 *  - 비제어 입력(defaultValue): 조합 중 React 상태 갱신이 없어 마지막 글자 중복이 생기지 않는다
 *  - Enter/Escape 판정은 editorKeyAction: isComposing·keyCode 229·compositionstart~end 구간이면 무시
 *  - 확정: Enter(한 줄) / Ctrl+Enter(여러 줄) / 바깥 클릭 / 다른 입력란으로 포커스 이동
 *  - 취소: Escape (조합 중 Escape는 IME가 조합만 취소)
 */
import type { Components } from 'react-markdown';
import Markdown from 'react-markdown';
import { MARKDOWN_REHYPE_PLUGINS, MARKDOWN_REMARK_PLUGINS, normalizeMathDelimiters } from '../../lib/markdown/plugins';
import type { CSSProperties, FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { editorKeyAction } from '../../lib/annotations/pure';
import type { ViewTransform } from '../../lib/coords/viewport';
import { pdfToViewport } from '../../lib/coords/viewport';
import { localToPdf } from '../../lib/geometry/box';
import { cancelEditing, commitEditing, registerLiveEditor } from '../../services/annotations/editing';
import { NOTE_ICON_SIZE } from '../../services/annotations/factory';
import type { EditingState } from '../../store/contracts';
import { annotationActions } from '../../store/documents/annotationActions';
import type { NoteAnnotation } from '../../types/annotations';
import type { TabId } from '../../types/brand';
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import { PREVIEW_KR_FAMILY, previewFontFamily } from '../viewer/textMeasure';

/** 회전된 PDF 상자를 화면에 겹칠 위치 (좌상단 + 회전각, CSS px) */
export interface ScreenFrame {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

export function screenFrame(transform: ViewTransform, rect: PdfRect, rotation: number): ScreenFrame {
  const hw = rect.width / 2;
  const hh = rect.height / 2;
  const tl = pdfToViewport(transform, localToPdf(rect, rotation, -hw, hh));
  const tr = pdfToViewport(transform, localToPdf(rect, rotation, hw, hh));
  const bl = pdfToViewport(transform, localToPdf(rect, rotation, -hw, -hh));
  return {
    left: tl.x,
    top: tl.y,
    width: Math.hypot(tr.x - tl.x, tr.y - tl.y),
    height: Math.hypot(bl.x - tl.x, bl.y - tl.y),
    angle: (Math.atan2(tr.y - tl.y, tr.x - tl.x) * 180) / Math.PI,
  };
}

function frameStyle(frame: ScreenFrame): CSSProperties {
  return {
    position: 'absolute',
    left: frame.left,
    top: frame.top,
    width: frame.width,
    minHeight: frame.height,
    transform: `rotate(${frame.angle}deg)`,
    transformOrigin: '0 0',
  };
}

type Field = HTMLTextAreaElement | HTMLInputElement;

/**
 * 편집기 공통 동작: 포커스, IME 조합 추적, 키 판정, 바깥 클릭/포커스 이동 시 확정.
 * keepZone: 이 영역(편집기 자신·속성 바 [data-editing-keep])을 누르면 확정하지 않는다
 */
function useEditorBehavior(mode: 'single' | 'multi', selectAll: boolean) {
  const rootRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<Field | null>(null);
  const composingRef = useRef(false);

  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    if (selectAll) field.select();
    else field.setSelectionRange(field.value.length, field.value.length);
    registerLiveEditor(() => fieldRef.current?.value ?? '');

    const inKeepZone = (target: EventTarget | null) =>
      target instanceof Node && (Boolean(rootRef.current?.contains(target)) || (target instanceof Element && target.closest('[data-editing-keep]') !== null));

    // 페이지 레이어가 pointerdown 기본 동작을 막아 blur가 안 생기므로 캡처 단계에서 직접 확정
    const onPointerDown = (event: PointerEvent) => {
      if (inKeepZone(event.target)) return;
      commitEditing(fieldRef.current?.value ?? '');
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      registerLiveEditor(null);
    };
  }, [selectAll]);

  const handlers = {
    onCompositionStart: () => {
      composingRef.current = true;
    },
    onCompositionEnd: () => {
      // 일부 브라우저는 compositionend 직후 같은 Enter의 keydown을 보내므로 한 틱 늦게 해제
      window.setTimeout(() => {
        composingRef.current = false;
      }, 0);
    },
    onKeyDown: (event: ReactKeyboardEvent<Field>) => {
      const native = event.nativeEvent;
      const action = editorKeyAction(
        {
          key: event.key,
          isComposing: native.isComposing || composingRef.current,
          keyCode: native.keyCode,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        },
        mode,
      );
      // Delete·Backspace·방향키 등이 페이지/주석 단축키로 새지 않도록 (Ctrl+S 등 저장 계열은 전역에서 처리)
      if (!(event.ctrlKey || event.metaKey)) event.stopPropagation();
      if (action === 'none') return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'commit') commitEditing(event.currentTarget.value);
      else cancelEditing();
    },
    onBlur: (event: ReactFocusEvent<Field>) => {
      // 창 전환(문서 포커스 상실)은 확정하지 않는다. 다른 입력란으로 Tab 이동 등만 확정
      const next = event.relatedTarget;
      if (!document.hasFocus() || next === null) return;
      if (next instanceof Node && rootRef.current?.contains(next)) return;
      if (next instanceof Element && next.closest('[data-editing-keep]')) return;
      commitEditing(event.currentTarget.value);
    },
  };
  return { rootRef, fieldRef, handlers };
}

function autoGrow(field: HTMLTextAreaElement, minHeight: number) {
  field.style.height = 'auto';
  field.style.height = `${Math.max(minHeight, field.scrollHeight)}px`;
}

function TextBoxEditor({ state, transform }: { state: Extract<EditingState, { kind: 'text' }>; transform: ViewTransform }) {
  const { draft } = state;
  const { rootRef, fieldRef, handlers } = useEditorBehavior('multi', false);
  const frame = screenFrame(transform, draft.rect, draft.rotation);
  const s = transform.scale;

  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (field instanceof HTMLTextAreaElement) autoGrow(field, frame.height);
  }, [fieldRef, frame.height, draft.style.fontSize, draft.style.bold]);

  return (
    <div ref={rootRef} className="editing-overlay z-30" style={frameStyle(frame)} onPointerDown={(e) => e.stopPropagation()}>
      <textarea
        ref={(el) => {
          fieldRef.current = el;
        }}
        aria-label="텍스트 상자 내용 (Ctrl+Enter 확정, Esc 취소)"
        defaultValue={draft.content}
        spellCheck={false}
        rows={1}
        onInput={(e) => autoGrow(e.currentTarget, frame.height)}
        {...handlers}
        style={{
          display: 'block',
          width: '100%',
          minHeight: frame.height,
          resize: 'none',
          overflow: 'hidden',
          border: 'none',
          outline: '2px solid var(--accent)',
          outlineOffset: 0,
          padding: draft.padding * s,
          margin: 0,
          background: draft.background ?? 'rgba(255,255,255,0.9)',
          color: draft.style.color,
          fontFamily: draft.content ? previewFontFamily(draft.content) : PREVIEW_KR_FAMILY,
          fontSize: draft.style.fontSize * s,
          fontWeight: draft.style.bold ? 700 : 400,
          fontStyle: draft.style.italic ? 'italic' : 'normal',
          lineHeight: draft.style.lineHeight,
          textAlign: draft.style.align,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          opacity: Math.max(0.6, draft.opacity),
        }}
      />
    </div>
  );
}

function SmartEditEditor({ state, transform }: { state: Extract<EditingState, { kind: 'smartTextEdit' }>; transform: ViewTransform }) {
  const { draft } = state;
  const { rootRef, fieldRef, handlers } = useEditorBehavior('single', state.isNew);
  const quarter = Math.abs(Math.round(draft.textAngle / 90)) % 2 === 1;
  const m = draft.originalRect;
  const pad = draft.maskPadding;
  const box = pdfRect(m.x - pad, m.y - pad, m.width + pad * 2, m.height + pad * 2);
  // 글자 방향 기준 로컬 상자 (세로쓰기 런은 가로·세로를 바꿔 같은 중심에)
  const local = quarter ? pdfRect(box.x + box.width / 2 - box.height / 2, box.y + box.height / 2 - box.width / 2, box.height, box.width) : box;
  const frame = screenFrame(transform, local, draft.textAngle);
  const s = transform.scale;

  const grow = (field: HTMLInputElement) => {
    field.style.width = '0px';
    field.style.width = `${Math.max(frame.width, field.scrollWidth + 4)}px`;
  };
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (field instanceof HTMLInputElement) grow(field);
  });

  return (
    <div ref={rootRef} className="editing-overlay z-30" style={{ ...frameStyle(frame), minHeight: undefined, height: frame.height }} onPointerDown={(e) => e.stopPropagation()}>
      <input
        ref={(el) => {
          fieldRef.current = el;
        }}
        aria-label="본문 텍스트 수정 (Enter 확정, Esc 취소)"
        defaultValue={draft.newText}
        spellCheck={false}
        onInput={(e) => grow(e.currentTarget)}
        {...handlers}
        style={{
          display: 'block',
          height: frame.height,
          width: frame.width,
          border: 'none',
          outline: '2px solid var(--accent)',
          padding: `0 ${pad * s}px`,
          margin: 0,
          background: draft.maskColor,
          color: draft.style.color,
          fontFamily: previewFontFamily(draft.newText),
          fontSize: draft.style.fontSize * s,
          fontWeight: draft.style.bold ? 700 : 400,
          fontStyle: draft.style.italic ? 'italic' : 'normal',
          lineHeight: `${frame.height}px`,
        }}
      />
      <div className="mt-1 whitespace-nowrap rounded bg-gray-900/80 px-1.5 py-0.5 text-[11px] text-white" style={{ width: 'max-content' }}>
        원문: {draft.originalText} · Enter 확정 · Esc 취소
      </div>
    </div>
  );
}

function notePopupPosition(transform: ViewTransform, note: NoteAnnotation) {
  const p = pdfToViewport(transform, note.anchor);
  const icon = NOTE_ICON_SIZE * transform.scale;
  // 아이콘 오른쪽, 페이지 오른쪽을 넘치면 왼쪽에
  const width = 240;
  const left = p.x + icon + 6 + width > transform.width ? Math.max(0, p.x - width - 6) : p.x + icon + 6;
  return { left, top: Math.max(0, p.y), width };
}

function NoteEditor({ state, transform }: { state: Extract<EditingState, { kind: 'note' }>; transform: ViewTransform }) {
  const { draft } = state;
  const { rootRef, fieldRef, handlers } = useEditorBehavior('multi', false);
  const pos = notePopupPosition(transform, draft);
  return (
    <div
      ref={rootRef}
      className="editing-overlay absolute z-30 flex flex-col rounded-md border border-amber-400 shadow-lg"
      style={{ left: pos.left, top: pos.top, width: pos.width, background: '#fff9db' }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between border-b border-amber-300 px-2 py-1 text-[11px] text-amber-900">
        <span>메모 {draft.origin === 'ai' ? '(AI)' : ''}</span>
        <span className="text-amber-700">Markdown · Ctrl+Enter 저장</span>
      </div>
      <textarea
        ref={(el) => {
          fieldRef.current = el;
        }}
        aria-label="메모 내용 (Ctrl+Enter 저장, Esc 취소)"
        defaultValue={draft.content}
        rows={6}
        spellCheck={false}
        {...handlers}
        className="w-full resize-y bg-transparent px-2 py-1.5 text-[13px] leading-snug text-gray-900 outline-none"
        style={{ fontFamily: PREVIEW_KR_FAMILY, minHeight: 110 }}
      />
      <div className="flex justify-end gap-1 border-t border-amber-300 px-2 py-1">
        <button type="button" className="rounded px-2 py-0.5 text-xs text-amber-900 hover:bg-amber-200" onClick={() => cancelEditing()}>
          취소
        </button>
        <button
          type="button"
          className="rounded bg-amber-500 px-2 py-0.5 text-xs font-medium text-white hover:bg-amber-600"
          onClick={() => commitEditing(fieldRef.current?.value ?? '')}
        >
          저장
        </button>
      </div>
    </div>
  );
}

/**
 * 메모 마크다운 표시 규칙
 *  - 링크는 새 창으로 (앱 자체가 다른 페이지로 넘어가 편집 화면을 잃지 않도록), http/https/mailto만
 *  - 원격 이미지는 그리지 않는다 (로컬 우선: 메모를 여는 것만으로 외부 요청이 나가지 않게)
 */
const NOTE_MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children }) =>
    href && /^(https?:|mailto:)/i.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
};

/** 편집 중이 아닌 메모의 읽기 팝업 (선택됐거나 '펼쳐 두기'인 메모) */
export function NotePopup({ tabId, note, transform }: { tabId: TabId; note: NoteAnnotation; transform: ViewTransform }) {
  const pos = notePopupPosition(transform, note);
  return (
    <div
      className="absolute z-20 max-h-72 overflow-auto rounded-md border border-amber-400 px-2.5 py-2 text-[13px] leading-snug text-gray-900 shadow-md"
      style={{ left: pos.left, top: pos.top, width: pos.width, background: '#fff9db', fontFamily: PREVIEW_KR_FAMILY }}
      onPointerDown={(e) => e.stopPropagation()}
      data-editing-keep
    >
      <div className="note-markdown">
        {note.content ? (
          <Markdown
            remarkPlugins={MARKDOWN_REMARK_PLUGINS}
            rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
            components={NOTE_MARKDOWN_COMPONENTS}
            disallowedElements={['img']}
            unwrapDisallowed
          >
            {normalizeMathDelimiters(note.content)}
          </Markdown>
        ) : (
          <span className="text-gray-500">(빈 메모)</span>
        )}
      </div>
      <div className="mt-1.5 flex justify-end gap-2 text-[11px] text-amber-800">
        <button
          type="button"
          className="hover:underline"
          onClick={() => annotationActions.update<NoteAnnotation>(tabId, note.id, { collapsed: !note.collapsed })}
        >
          {note.collapsed ? '펼쳐 두기' : '접기'}
        </button>
      </div>
    </div>
  );
}

export function EditingOverlay({ state, transform }: { state: EditingState; transform: ViewTransform }) {
  switch (state.kind) {
    case 'text':
      return <TextBoxEditor key={state.draft.id} state={state} transform={transform} />;
    case 'note':
      return <NoteEditor key={state.draft.id} state={state} transform={transform} />;
    case 'smartTextEdit':
      return <SmartEditEditor key={state.draft.id} state={state} transform={transform} />;
  }
}
