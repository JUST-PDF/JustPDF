/**
 * 영역 스냅샷: 페이지의 PDF 영역을 고해상도 PNG로.
 * 이미지 주석·워터마크까지 포함되도록 (편집이 있으면) 해당 페이지만 합성해 렌더한다.
 */
import { sumRotation } from '../../lib/coords/viewport';
import type { DocTab } from '../../store/contracts';
import type { PageId } from '../../types/brand';
import type { PdfRect } from '../../types/geometry';
import { createPageRasterizer, rasterizePage } from '../convert/pageRasterizer';

export const SNAPSHOT_DPI = 200;

export async function captureRegion(
  tab: DocTab,
  pageId: PageId,
  rect: PdfRect,
): Promise<{ blob: Blob; width: number; height: number }> {
  const rasterizer = await createPageRasterizer(tab, [pageId]);
  try {
    const page = await rasterizer.page(0);
    const result = await rasterizePage(page, {
      dpi: SNAPSHOT_DPI,
      mime: 'image/png',
      region: rect,
      // 화면에서 보던 방향 그대로 (보기 회전 포함)
      extraRotation: sumRotation(tab.view.viewRotation),
    });
    return { blob: result.blob, width: result.width, height: result.height };
  } finally {
    await rasterizer.dispose();
  }
}
