/**
 * Ctrl+V 이미지 붙여넣기 (Phase 2 조건 2)
 *  - <input>, <textarea>, contenteditable에 포커스가 있으면 아무것도 하지 않는다 → 브라우저 기본 붙여넣기 유지
 *  - 대화상자가 열려 있어도 무시
 *  - 그 외에는 클립보드의 이미지를 현재 보고 있는 페이지에 이미지 주석으로 삽입
 * (권한 팝업이 없는 'paste' 이벤트를 쓰므로 Ctrl+V 단축키로 따로 묶지 않는다)
 */
import { useEffect } from 'react';
import { isEditingContext } from '../lib/dom/editable';
import { imageFilesFromClipboard, insertImageIntoActivePage } from '../services/images/insertImage';
import { useUiStore } from '../store/ui';

export function useClipboardPaste(): void {
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (isEditingContext(document.activeElement, target)) return;
      if (useUiStore.getState().dialog !== null) return;
      const [image] = imageFilesFromClipboard(event.clipboardData);
      if (!image) return; // 텍스트 등은 Phase 3(객체 붙여넣기)에서 처리
      event.preventDefault();
      void insertImageIntoActivePage(image, 'clipboard');
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);
}
