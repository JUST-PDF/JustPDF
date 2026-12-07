/**
 * 수동 검증용 PDF 픽스처 생성 → public/fixtures/ (git 제외)
 *   npm run fixtures
 *
 * large-300p.pdf : 300쪽, A4 세로/가로·/Rotate 90 혼합, 검색어 "needle" (7·150·299쪽), 한글 목차(책갈피)
 * char-split.pdf : 글자마다 따로 그린(pdf.js 텍스트 항목이 글자 단위로 쪼개지는) 문서 — 스마트 본문 수정 확인용
 *                  한글 줄은 public/fonts/NanumGothic-Regular.ttf가 있을 때만 (npm run fetch-assets)
 * 브라우저에서 URL 열기에 http://localhost:5173/fixtures/large-300p.pdf 를 넣으면 열린다.
 */
import fontkit from '@pdf-lib/fontkit';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

/**
 * 한 글자씩 drawText. 글자 크기를 눈에 띄지 않게(0.05pt) 번갈아 바꾸면 pdf.js가 글자마다 텍스트 항목을 끊는다
 * (워드·한글 등에서 내보낸 PDF처럼 글자 단위 항목 → 스마트 본문 수정의 줄 묶기 확인용)
 */
function drawCharByChar(page, text, { x, y, size, font, color = rgb(0.1, 0.1, 0.12) }) {
  let cursor = x;
  let i = 0;
  for (const ch of text) {
    const glyphSize = i++ % 2 === 0 ? size : size + 0.05;
    if (ch !== ' ') page.drawText(ch, { x: cursor, y, size: glyphSize, font, color });
    cursor += font.widthOfTextAtSize(ch, glyphSize);
  }
}

async function makeCharSplit() {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle('Char-split text fixture');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const krPath = join(root, 'public', 'fonts', 'NanumGothic-Regular.ttf');
  // 전체 임베딩: @pdf-lib/fontkit 서브셋은 짧은 loca 형식 버그로 글리프가 깨진다 (앱은 src/services/export/fontkitPatch.ts로 우회).
  // 픽스처는 실제 외부 PDF처럼 보이기만 하면 되므로 우회 없이 전체 임베딩 (로컬 파일이라 용량 무관)
  const kr = existsSync(krPath) ? await doc.embedFont(await readFile(krPath), { subset: false }) : null;
  const page = doc.addPage([595, 842]);

  // 연한 배경 띠 위의 글자 (덮개 색 추정 확인)
  page.drawRectangle({ x: 40, y: 640, width: 515, height: 40, color: rgb(1, 0.96, 0.8) });
  drawCharByChar(page, 'Quarterly Report 2026', { x: 56, y: 752, size: 28, font: bold });
  drawCharByChar(page, 'Revenue grew by 12 percent compared to last year.', { x: 56, y: 700, size: 14, font });
  drawCharByChar(page, 'Highlighted band: draft numbers', { x: 56, y: 654, size: 14, font, color: rgb(0.75, 0.1, 0.1) });
  // 표처럼 열 간격이 큰 줄 → 열마다 다른 문구로 나뉘어야 한다
  drawCharByChar(page, 'Item', { x: 56, y: 600, size: 12, font });
  drawCharByChar(page, 'Q1', { x: 260, y: 600, size: 12, font });
  drawCharByChar(page, 'Q2', { x: 400, y: 600, size: 12, font });
  if (kr) {
    drawCharByChar(page, '분기 보고서 초안입니다', { x: 56, y: 540, size: 18, font: kr });
    drawCharByChar(page, '담당자 확인 후 배포 예정', { x: 56, y: 510, size: 12, font: kr });
  }
  return { bytes: await doc.save(), korean: kr !== null };
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const large = await makeLarge();
  await writeFile(join(outDir, 'large-300p.pdf'), large);
  const split = await makeCharSplit();
  await writeFile(join(outDir, 'char-split.pdf'), split.bytes);
  await writeFile(join(outDir, 'not-a-pdf.pdf'), '<!doctype html><title>Login required</title>');
  console.log(
    `[fixtures] ${outDir}\n  - large-300p.pdf (${(large.length / 1024).toFixed(0)} KB)\n` +
      `  - char-split.pdf (글자 단위 텍스트${split.korean ? ', 한글 포함' : ', 한글 폰트 없음 → npm run fetch-assets 후 다시'})\n` +
      '  - not-a-pdf.pdf (오류 처리 확인용)',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
