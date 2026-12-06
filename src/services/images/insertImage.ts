/**
 * 이미지 → 현재 보고 있는 페이지에 이미지 주석으로 삽입 (Ctrl+V · 파일 삽입 · 스냅샷 붙이기)
 */
import { getViewer } from '../../app/viewerRegistry';
import { clampRectInto, fitAspect } from '../../lib/coords/rect';
import { sumRotation, uprightObjectAngle } from '../../lib/coords/viewport';
import { rotatedBounds } from '../../lib/geometry/box';
import { annotationActions } from '../../store/documents/annotationActions';
import { currentPageIndex, getActiveTab, pageGeometryFrom } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { ImageAnnotation } from '../../types/annotations';
import type { PdfPoint } from '../../types/geometry';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { assetStore } from '../assets/AssetStore';
import { toAppError } from '../errors/toAppError';
import { normalizeImage } from './normalizeImage';

/** 화면 픽셀 → pt (96dpi 기준: 스크린샷이 100% 줌에서 원래 크기로 보이도록) */
const PX_TO_PT = 72 / 96;
/** 페이지 대비 최대 크기 */
const MAX_FRACTION = 0.6;

export async function insertImageIntoActivePage(blob: Blob, origin: ImageAnnotation['origin']): Promise<boolean> {
  const ui = useUiStore.getState();
  const tab = getActiveTab();
  if (!tab || tab.status.kind !== 'ready') {
    ui.pushToast({ level: 'info', message: '이미지를 넣을 PDF를 먼저 여세요.' });
    return false;
  }
  try {
    const image = await normalizeImage(blob);
    const assetId = assetStore.put(image);

    const target = getViewer(tab.id)?.visibleCenter() ?? null;
    const index = target?.index ?? currentPageIndex(tab);
    const page = tab.model.pages[index];
    if (!page) return false;
    const geom = pageGeometryFrom(tab.geometry, page);
    const [x0, y0, x1, y1] = geom.viewBox;
    const pageBox = pdfRect(x0, y0, x1 - x0, y1 - y0);
    const documentRotation = sumRotation(geom.intrinsicRotation, page.rotation);
    const quarterTurned = documentRotation % 180 !== 0;

    // 회전된 페이지에서도 화면상 똑바로 보이도록 문서 회전만큼 반시계로 돌려 넣는다
    const angle = uprightObjectAngle(documentRotation);
    const visibleWidth = (quarterTurned ? pageBox.height : pageBox.width) * MAX_FRACTION;
    const visibleHeight = (quarterTurned ? pageBox.width : pageBox.height) * MAX_FRACTION;
    const size = fitAspect(image.width * PX_TO_PT, image.height * PX_TO_PT, visibleWidth, visibleHeight);
    const center: PdfPoint = target?.point ?? pdfPoint(pageBox.x + pageBox.width / 2, pageBox.y + pageBox.height / 2);
    let rect = pdfRect(center.x - size.width / 2, center.y - size.height / 2, size.width, size.height);

    // 회전 후 경계가 페이지 밖으로 나가면 안쪽으로 밀어 넣는다
    const bounds = rotatedBounds(rect, angle);
    const clamped = clampRectInto(bounds, pageBox);
    rect = pdfRect(rect.x + clamped.x - bounds.x, rect.y + clamped.y - bounds.y, rect.width, rect.height);

    const id = annotationActions.add(tab.id, {
      type: 'image',
      pageId: page.id,
      opacity: 1,
      rect,
      rotation: angle,
      assetId,
      mime: image.mime,
      naturalWidth: image.width,
      naturalHeight: image.height,
      lockAspectRatio: true,
      origin,
    });
    useDocumentsStore.getState().setSelection(tab.id, { annotationIds: [id], pageIds: [] });
    ui.setTool('select');
    ui.pushToast({ level: 'success', message: `${index + 1}페이지에 이미지를 넣었습니다. 드래그로 이동·크기 조절, Delete로 삭제` });
    return true;
  } catch (error) {
    const appError = toAppError(error);
    ui.pushToast({ level: 'error', message: appError.kind === 'unknown' && error instanceof Error ? error.message : appError.message, error: appError });
    return false;
  }
}

/** 클립보드 이벤트 데이터에서 이미지 파일 추출 */
export function imageFilesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files;
}
