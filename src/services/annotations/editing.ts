/**
 * 인라인 편집 확정·취소 (텍스트 박스·메모·스마트 본문 수정).
 * 새 객체는 확정할 때 처음 모델에 들어가므로 빈 상자를 만들었다 취소해도 Undo 기록이 없다.
 */
import { localToPdf } from '../../lib/geometry/box';
import { layoutLines } from '../../lib/annotations/pure';
import { pdfRect } from '../../types/geometry';
import { measureInBrowser } from '../../features/viewer/textMeasure';
import { annotationActions } from '../../store/documents/annotationActions';
import { useDocumentsStore } from '../../store/documents/store';
import { useEditingStore } from '../../store/editing';
import type { EditingState } from '../../store/contracts';
import type { NoteAnnotation, SmartTextEditAnnotation, TextBoxAnnotation } from '../../types/annotations';

/** 화면에 열린 편집기의 현재 값 (비제어 입력이라 DOM에서 직접 읽는다) */
let liveValue: (() => string) | null = null;

export function registerLiveEditor(getter: (() => string) | null): void {
  liveValue = getter;
}

/** 열린 편집기가 있으면 지금 값으로 확정 (저장·다른 객체 편집 시작 전) */
export function flushEditing(): void {
  if (!useEditingStore.getState().editing) return;
  if (liveValue) commitEditing(liveValue());
  else useEditingStore.getState().end();
}

export function beginEditing(state: EditingState): void {
  // 다른 편집이 열려 있으면 먼저 확정
  const current = useEditingStore.getState().editing;
  if (current && current.draft.id !== state.draft.id) flushEditing();
  useEditingStore.getState().begin(state);
  useDocumentsStore.getState().setSelection(state.tabId, { annotationIds: state.isNew ? [] : [state.draft.id], pageIds: [] });
}

/** 내용에 맞춰 텍스트 박스 높이 조절 (위쪽 변 고정) */
export function fitTextBoxHeight(box: TextBoxAnnotation, content: string): TextBoxAnnotation['rect'] {
  if (!box.autoHeight) return box.rect;
  const lines = layoutLines(content, Math.max(10, box.rect.width - box.padding * 2), box.style.fontSize, box.style.bold, measureInBrowser);
  const height = Math.max(box.style.fontSize * box.style.lineHeight, lines.length * box.style.fontSize * box.style.lineHeight) + box.padding * 2;
  if (box.rotation === 0) return pdfRect(box.rect.x, box.rect.y + box.rect.height - height, box.rect.width, height);
  // 회전된 상자: 로컬 위쪽 변의 중점을 고정하고, 로컬 아래 방향 (sinθ, −cosθ)으로 새 높이의 절반만큼 중심을 둔다
  const top = localToPdf(box.rect, box.rotation, 0, box.rect.height / 2);
  const rad = (box.rotation * Math.PI) / 180;
  const cx = top.x + Math.sin(rad) * (height / 2);
  const cy = top.y - Math.cos(rad) * (height / 2);
  return pdfRect(cx - box.rect.width / 2, cy - height / 2, box.rect.width, height);
}

export function commitEditing(value: string): void {
  const state = useEditingStore.getState().editing;
  if (!state) return;
  useEditingStore.getState().end();
  const { tabId, draft, isNew } = state;
  const text = value.replace(/\r\n?/g, '\n');
  let selectId = isNew ? null : draft.id;

  switch (state.kind) {
    case 'text': {
      const content = text.replace(/\s+$/u, '');
      if (content.trim().length === 0) {
        if (!isNew) annotationActions.remove(tabId, [draft.id]); // 비우면 삭제
        return;
      }
      const rect = fitTextBoxHeight(state.draft, content);
      if (isNew) {
        const { id: _id, zIndex: _z, createdAt: _c, updatedAt: _u, ...rest } = state.draft;
        void [_id, _z, _c, _u];
        selectId = annotationActions.add(tabId, { ...rest, content, rect });
      } else if (content !== state.draft.content || rect !== state.draft.rect) {
        annotationActions.update<TextBoxAnnotation>(tabId, draft.id, { content, rect });
      }
      break;
    }
    case 'note': {
      const content = text.trim();
      if (isNew && content.length === 0) return;
      if (isNew) {
        const { id: _id, zIndex: _z, createdAt: _c, updatedAt: _u, ...rest } = state.draft;
        void [_id, _z, _c, _u];
        selectId = annotationActions.add(tabId, { ...rest, content, collapsed: true });
      } else if (content !== state.draft.content) {
        annotationActions.update<NoteAnnotation>(tabId, draft.id, { content });
      }
      break;
    }
    case 'smartTextEdit': {
      const newText = text.replace(/\n/g, ' ');
      if (isNew && newText === state.draft.originalText) return; // 바뀐 것이 없으면 만들지 않음
      if (isNew) {
        const { id: _id, zIndex: _z, createdAt: _c, updatedAt: _u, ...rest } = state.draft;
        void [_id, _z, _c, _u];
        selectId = annotationActions.add(tabId, { ...rest, newText });
      } else if (newText !== state.draft.newText) {
        annotationActions.update<SmartTextEditAnnotation>(tabId, draft.id, { newText });
      }
      break;
    }
  }
  if (selectId) useDocumentsStore.getState().setSelection(tabId, { annotationIds: [selectId], pageIds: [] });
}

export function cancelEditing(): void {
  useEditingStore.getState().end();
}
