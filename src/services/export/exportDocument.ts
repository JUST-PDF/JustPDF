/**
 * 탭 → PDF 바이트. 저장·분할·스냅샷·이미지 변환이 모두 이 함수를 거친다 (화면과 결과 일치).
 */
import type { DocTab } from '../../store/contracts';
import type { SourceId } from '../../types/brand';
import { assetStore } from '../assets/AssetStore';
import { documentRegistry } from '../pdf/DocumentRegistry';
import type { CompileDeps, CompileOptions } from './compile';
import { compileDocument } from './compile';
import { loadBundledFont } from './fontLoader';

export const browserCompileDeps: CompileDeps = {
  sourceBytes: (id) => documentRegistry.getBytes(id),
  assetBytes: (id) => assetStore.bytes(id),
  loadFont: loadBundledFont,
};

/** 편집 이력이 없고 소스가 하나면 원본 그대로 (재압축·재작성 없이 바이트 동일) */
export function isPristine(tab: DocTab): boolean {
  return tab.history.past.length === 0 && Object.keys(tab.model.sources).length === 1;
}

export async function exportTabPdf(tab: DocTab, options: CompileOptions = {}): Promise<Uint8Array> {
  if (!options.pageIds && isPristine(tab)) {
    const [primary] = Object.keys(tab.model.sources) as SourceId[];
    const bytes = primary ? documentRegistry.getBytes(primary) : undefined;
    if (bytes) return bytes;
  }
  return compileDocument(tab.model, browserCompileDeps, {
    info: { title: tab.model.metadata.title || tab.title.replace(/\.pdf$/i, ''), fileName: tab.title },
    ...options,
  });
}
