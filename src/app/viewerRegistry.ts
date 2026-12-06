/**
 * 탭별 뷰어(스크롤 컨테이너) 제어 핸들.
 * 명령(페이지 이동, 검색 결과로 스크롤)은 DOM을 아는 Viewport 컴포넌트가 등록한 핸들을 통해 실행한다.
 */
import type { TabId } from '../types/brand';
import type { PdfRect } from '../types/geometry';

export interface ViewerController {
  goToPage(index: number): void;
  /** 페이지의 PDF 영역이 보이도록 스크롤 */
  revealPdfRect(index: number, rect: PdfRect): void;
}

const controllers = new Map<TabId, ViewerController>();

export function registerViewer(tabId: TabId, controller: ViewerController): () => void {
  controllers.set(tabId, controller);
  return () => {
    if (controllers.get(tabId) === controller) controllers.delete(tabId);
  };
}

export function getViewer(tabId: TabId): ViewerController | undefined {
  return controllers.get(tabId);
}
