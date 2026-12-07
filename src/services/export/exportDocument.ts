/**
 * 탭 → PDF 바이트. 저장·분할·스냅샷·이미지 변환이 모두 이 함수를 거친다 (화면과 결과 일치).
 */
import type { DocTab } from '../../store/contracts';
import { isPristine } from '../../store/documents/selectors';
import type { SourceId } from '../../types/brand';
import { assetStore } from '../assets/AssetStore';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { browserRedactionDeps } from './browserRedaction';
import type { CompileDeps, CompileOptions } from './compile';
import { compileDocument } from './compile';
import { loadBundledFont } from './fontLoader';

export const browserCompileDeps: CompileDeps = {
  sourceBytes: (id) => documentRegistry.getBytes(id),
  assetBytes: (id) => assetStore.bytes(id),
  loadFont: loadBundledFont,
  redaction: browserRedactionDeps,
};

export { isPristine };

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
