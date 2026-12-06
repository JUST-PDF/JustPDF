/**
 * 수동 검증용 PDF 픽스처 생성 → public/fixtures/ (git 제외)
 *   npm run fixtures
 *
 * large-300p.pdf : 300쪽, A4 세로/가로·/Rotate 90 혼합, 검색어 "needle" (7·150·299쪽), 한글 목차(책갈피)
 * 브라우저에서 URL 열기에 http://localhost:5173/fixtures/large-300p.pdf 를 넣으면 열린다.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { degrees, PDFDocument, PDFHexString, PDFName, PDFNull, rgb, StandardFonts } from 'pdf-lib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'fixtures');

async function makeLarge() {
  const doc = await PDFDocument.create();
  doc.setTitle('PDF Studio 300 page fixture');
  doc.setAuthor('pdf-studio fixtures');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages = [];

  for (let i = 1; i <= 300; i++) {
    const landscape = i % 25 === 0;
    const page = doc.addPage(landscape ? [842, 595] : [595, 842]);
    if (i % 40 === 0) page.setRotation(degrees(90));
    const { width, height } = page.getSize();

    page.drawRectangle({ x: 24, y: 24, width: width - 48, height: height - 48, borderColor: rgb(0.85, 0.35, 0.05), borderWidth: 1.5 });
    page.drawText(`Page ${i}`, { x: 48, y: height - 96, size: 40, font: bold, color: rgb(0.15, 0.15, 0.2) });
    page.drawText(landscape ? 'Landscape page' : i % 40 === 0 ? 'Rotated page (/Rotate 90)' : 'Portrait page', {
      x: 48,
      y: height - 130,
      size: 16,
      font,
      color: rgb(0.4, 0.4, 0.45),
    });
    for (let line = 0; line < 18; line++) {
      const text =
        (i === 7 || i === 150 || i === 299) && line === 5
          ? `This line hides the search keyword needle on page ${i}.`
          : `Line ${line + 1}: The quick brown fox jumps over the lazy dog. Sample text for selection.`;
      page.drawText(text, { x: 48, y: height - 180 - line * 22, size: 12, font, color: rgb(0.1, 0.1, 0.1) });
    }
    pages.push(page);
  }

  // 한글 목차(책갈피) — Outline 트리를 저수준 객체로 직접 작성
  const entries = [
    { title: '1장 소개', pageIndex: 0 },
    { title: '2장 가로 페이지', pageIndex: 24 },
    { title: '3장 회전 페이지 (/Rotate 90)', pageIndex: 39 },
    { title: '4장 검색어가 있는 페이지', pageIndex: 149 },
    { title: '부록 마지막 페이지', pageIndex: 299 },
  ];
  const { context } = doc;
  const outlinesRef = context.nextRef();
  const itemRefs = entries.map(() => context.nextRef());
  entries.forEach((entry, index) => {
    const dict = context.obj({
      Title: PDFHexString.fromText(entry.title),
      Parent: outlinesRef,
      Dest: [pages[entry.pageIndex].ref, PDFName.of('XYZ'), PDFNull, PDFNull, PDFNull],
    });
    if (index > 0) dict.set(PDFName.of('Prev'), itemRefs[index - 1]);
    if (index < entries.length - 1) dict.set(PDFName.of('Next'), itemRefs[index + 1]);
    context.assign(itemRefs[index], dict);
  });
  context.assign(
    outlinesRef,
    context.obj({ Type: 'Outlines', First: itemRefs[0], Last: itemRefs[itemRefs.length - 1], Count: entries.length }),
  );
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);

  return doc.save();
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const large = await makeLarge();
  await writeFile(join(outDir, 'large-300p.pdf'), large);
  await writeFile(join(outDir, 'not-a-pdf.pdf'), '<!doctype html><title>Login required</title>');
  console.log(`[fixtures] ${outDir}\n  - large-300p.pdf (${(large.length / 1024).toFixed(0)} KB)\n  - not-a-pdf.pdf (오류 처리 확인용)`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
