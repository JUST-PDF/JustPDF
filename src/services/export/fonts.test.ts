/**
 * 서브셋 임베딩한 한글 폰트의 "글리프 윤곽"이 실제로 살아 있는지 확인한다.
 * (텍스트 추출은 ToUnicode만으로 되므로, 윤곽이 깨져 화면에 빈칸으로 나와도 추출 테스트는 통과한다)
 */
import fontkit from '@pdf-lib/fontkit';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { ExportFonts } from './fonts';

const FONT_PATH = join(process.cwd(), 'public', 'fonts', 'NanumGothic-Regular.ttf');
const hasKoreanFont = existsSync(FONT_PATH);

/** 내보낸 PDF에 들어간 TrueType 폰트 파일(FontFile2) 모두 */
function embeddedTrueTypeFonts(doc: PDFDocument): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object.get(PDFName.of('Type')) !== PDFName.of('FontDescriptor')) continue;
    const file = doc.context.lookup(object.get(PDFName.of('FontFile2')));
    if (file instanceof PDFRawStream) out.push(decodePDFRawStream(file).decode());
  }
  return out;
}

describe('ExportFonts 서브셋 임베딩', () => {
  it.skipIf(!hasKoreanFont)('홀수 길이 글리프가 섞여도 서브셋의 모든 글리프 윤곽이 원본과 같다 (loca 형식 버그 회귀)', async () => {
    const original = readFileSync(FONT_PATH);
    const strings = ['Revenue grew by 15% vs 2025 증', '메모 첫 줄', '둘째 줄 확인', '분기 보고서 초안입니다'];

    const doc = await PDFDocument.create();
    const fonts = new ExportFonts(doc, async () => new Uint8Array(original));
    await fonts.prepare(strings.map((text) => ({ text, bold: false })));
    const page = doc.addPage([400, 300]);
    strings.forEach((text, i) => page.drawText(text, { x: 20, y: 260 - i * 30, size: 14, font: fonts.font(text, false) }));

    const saved = await PDFDocument.load(await doc.save());
    const [subsetBytes] = embeddedTrueTypeFonts(saved);
    expect(subsetBytes).toBeDefined();
    const subset = fontkit.create(subsetBytes!);
    const source = fontkit.create(new Uint8Array(original));
    // 서브셋이라 원본(2MB)보다 훨씬 작아야 한다
    expect(subsetBytes!.length).toBeLessThan(100_000);

    // 서브셋 글리프 번호 → 원본 글리프: 같은 글자를 원본에서 배치해 윤곽(SVG 경로)이 똑같은지 비교
    const expected = new Map<number, string>();
    for (const text of strings) {
      for (const glyph of source.layout(text).glyphs) expected.set(glyph.codePoints[0]!, glyph.path.toSVG());
    }
    // pdf-lib 서브셋은 0번(.notdef) 다음부터 처음 쓰인 순서대로 번호를 매긴다
    const order: number[] = [];
    for (const text of strings) {
      for (const glyph of source.layout(text).glyphs) {
        const cp = glyph.codePoints[0]!;
        if (!order.includes(cp)) order.push(cp);
      }
    }
    expect(subset.numGlyphs).toBe(order.length + 1);
    order.forEach((cp, index) => {
      const glyph = subset.getGlyph(index + 1);
      expect(glyph.path.toSVG(), `글리프 ${String.fromCodePoint(cp)}`).toBe(expected.get(cp));
    });
  });
});
