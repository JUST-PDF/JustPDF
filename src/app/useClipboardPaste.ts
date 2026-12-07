/**
 * 클립보드 (Phase 2 조건 2 + Phase 3 객체 복사)
 *  - <input>, <textarea>, contenteditable에 포커스가 있으면 아무것도 하지 않는다 → 브라우저 기본 동작 유지
 *  - 대화상자가 열려 있어도 무시
 *  - Ctrl+C / Ctrl+X: 텍스트 선택이 없고 객체가 선택돼 있으면 객체를 앱 내부 클립보드로 (OS 클립보드엔 표식만)
 *  - Ctrl+V: ① 표식이 일치하면 객체 붙여넣기(다른 페이지·다른 탭 가능) ② 이미지면 현재 페이지에 이미지 삽입
 * (권한 팝업이 없는 copy/paste 이벤트를 쓰므로 단축키로 따로 묶지 않는다)
 */
import { useEffect } from 'react';
import { isPresenting } from '../features/presentation/presentationStore';
import { isEditingContext } from '../lib/dom/editable';
import { copySelectedAnnotations, pasteAnnotations } from '../services/annotations/objectClipboard';
import { imageFilesFromClipboard, insertImageIntoActivePage } from '../services/images/insertImage';
import { useClipboardStore } from '../store/clipboard';
import { annotationActions } from '../store/documents/annotationActions';
import { getActiveTab } from '../store/documents/selectors';
import { useUiStore } from '../store/ui';

function hasTextSelection(): boolean {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0);
}

function blocked(event: ClipboardEvent): boolean {
  const target = event.target instanceof Element ? event.target : null;
  if (isEditingContext(document.activeElement, target)) return true;
  // 발표 중에는 편집 불가 (붙여넣기·복사로 문서가 바뀌지 않게)
  if (isPresenting()) return true;
  return useUiStore.getState().dialog !== null || useUiStore.getState().organizeGridOpen;
}

export function useClipboardPaste(): void {
  useEffect(() => {
    const onCopyOrCut = (event: ClipboardEvent) => {
      if (blocked(event) || hasTextSelection()) return;
      const tab = getActiveTab();
      if (!tab || tab.status.kind !== 'ready' || tab.selection.annotationIds.length === 0) return;
      if (!copySelectedAnnotations(tab.id)) return;
      event.preventDefault();
      event.clipboardData?.setData('text/plain', useClipboardStore.getState().marker ?? '');
      if (event.type === 'cut') annotationActions.remove(tab.id, tab.selection.annotationIds.filter((id) => tab.model.annotations[id]?.type !== 'smartTextEdit'));
      const count = useClipboardStore.getState().items.length;
      useUiStore.getState().pushToast({ level: 'info', message: `객체 ${count}개를 ${event.type === 'cut' ? '잘라냈습니다' : '복사했습니다'}. 다른 페이지나 탭에서 Ctrl+V로 붙여넣으세요.` });
    };

    const onPaste = (event: ClipboardEvent) => {
      if (blocked(event)) return;
      const tab = getActiveTab();
      const { marker, items } = useClipboardStore.getState();
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (tab && tab.status.kind === 'ready' && marker && items.length > 0 && text === marker) {
        event.preventDefault();
        pasteAnnotations(tab.id);
        return;
      }
      const [image] = imageFilesFromClipboard(event.clipboardData);
      if (!image) return;
      event.preventDefault();
      void insertImageIntoActivePage(image, 'clipboard');
    };

    document.addEventListener('copy', onCopyOrCut);
    document.addEventListener('cut', onCopyOrCut);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopyOrCut);
      document.removeEventListener('cut', onCopyOrCut);
      document.removeEventListener('paste', onPaste);
    };
  }, []);
}
