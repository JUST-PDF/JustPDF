/**
 * 수동 검증용 PDF 픽스처 생성 → public/fixtures/ (git 제외)
 *   npm run fixtures
 *
 * large-300p.pdf : 300쪽, A4 세로/가로·/Rotate 90 혼합, 검색어 "needle" (7·150·299쪽), 한글 목차(책갈피)
 * char-split.pdf : 글자마다 따로 그린(pdf.js 텍스트 항목이 글자 단위로 쪼개지는) 문서 — 스마트 본문 수정 확인용
 *                  한글 줄은 public/fonts/NanumGothic-Regular.ttf가 있을 때만 (npm run fetch-assets)
 * form-ko.pdf    : AcroForm 신청서 (텍스트·여러 줄·체크박스·라디오·드롭다운·읽기 전용, 2쪽은 /Rotate 90) — 한글 값 입력·저장 확인용
 * scan-photo.pdf : 스캔 문서 흉내 (1쪽 200DPI 무손실 Flate 사진, 2쪽 300DPI 고화질 JPEG, 각 쪽에 글자) — 용량 줄이기 확인용
 * 브라우저에서 URL 열기에 http://localhost:5173/fixtures/large-300p.pdf 를 넣으면 열린다.
 */
import fontkit from '@pdf-lib/fontkit';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import {
  concatTransformationMatrix,
  degrees,
  drawObject,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  StandardFonts,
} from 'pdf-lib';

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

async function makeForm() {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle('AcroForm fixture');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const krPath = join(root, 'public', 'fonts', 'NanumGothic-Regular.ttf');
  const kr = existsSync(krPath) ? await doc.embedFont(await readFile(krPath), { subset: false }) : null;
  const label = kr ?? font;
  const form = doc.getForm();
  const text = (page, s, x, y, size = 11) => page.drawText(kr ? s : s.replace(/[^ -~]/g, '?'), { x, y, size, font: label, color: rgb(0.15, 0.15, 0.18) });

  const page = doc.addPage([595, 842]);
  text(page, kr ? '서비스 신청서 (Application Form)' : 'Application Form', 56, 770, 20);
  text(page, kr ? '이름 / Name' : 'Name', 56, 712);
  const name = form.createTextField('applicant.name');
  name.addToPage(page, { x: 160, y: 704, width: 260, height: 22, borderColor: rgb(0.55, 0.6, 0.7), borderWidth: 1 });
  name.setFontSize(12);
  text(page, kr ? '주소 / Address' : 'Address', 56, 664);
  const address = form.createTextField('applicant.address');
  address.enableMultiline();
  address.addToPage(page, { x: 160, y: 610, width: 360, height: 66, borderColor: rgb(0.55, 0.6, 0.7), borderWidth: 1 });
  address.setFontSize(11);
  text(page, kr ? '약관 동의' : 'Agree', 56, 572);
  const agree = form.createCheckBox('agree');
  agree.addToPage(page, { x: 160, y: 568, width: 16, height: 16, borderColor: rgb(0.4, 0.45, 0.55), borderWidth: 1 });
  text(page, kr ? '요금제' : 'Plan', 56, 532);
  const plan = form.createRadioGroup('plan');
  plan.addOptionToPage('basic', page, { x: 160, y: 528, width: 16, height: 16, borderColor: rgb(0.4, 0.45, 0.55), borderWidth: 1 });
  text(page, 'Basic', 182, 532);
  plan.addOptionToPage('pro', page, { x: 250, y: 528, width: 16, height: 16, borderColor: rgb(0.4, 0.45, 0.55), borderWidth: 1 });
  text(page, 'Pro', 272, 532);
  plan.select('basic');
  text(page, kr ? '지역 / City' : 'City', 56, 492);
  const city = form.createDropdown('city');
  city.addOptions(['Seoul', 'Busan', 'Incheon']);
  city.select('Seoul');
  city.addToPage(page, { x: 160, y: 486, width: 140, height: 20, borderColor: rgb(0.55, 0.6, 0.7), borderWidth: 1 });
  city.setFontSize(11);
  text(page, kr ? '접수 번호 (읽기 전용)' : 'Receipt (read-only)', 56, 452);
  const receipt = form.createTextField('receipt');
  receipt.setText('R-2026-0001');
  receipt.enableReadOnly();
  receipt.addToPage(page, { x: 200, y: 446, width: 140, height: 20 });
  receipt.setFontSize(11);

  // 2쪽: 가로 회전(/Rotate 90) 페이지의 필드 — 입력 상자가 페이지와 함께 돌아가는지
  const rotated = doc.addPage([595, 842]);
  rotated.setRotation(degrees(90));
  text(rotated, kr ? '회전된 페이지의 메모' : 'Memo on rotated page', 56, 770, 14);
  const memo = form.createTextField('memo');
  memo.addToPage(rotated, { x: 56, y: 720, width: 300, height: 24, borderColor: rgb(0.55, 0.6, 0.7), borderWidth: 1 });
  memo.setFontSize(12);
  return { bytes: await doc.save(), korean: kr !== null };
}

/** 사진 같은 그림 (그라데이션 + 원 + 약한 잡음) — 무손실로는 잘 줄지 않는 픽셀 */
function photoCanvas(width, height, seed) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const sky = ctx.createLinearGradient(0, 0, width, height);
  sky.addColorStop(0, '#5b8def');
  sky.addColorStop(0.5, '#f6d365');
  sky.addColorStop(1, '#2f6b3a');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  let s = seed;
  const rand = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32);
  for (let i = 0; i < 160; i++) {
    ctx.fillStyle = `hsla(${Math.floor(rand() * 360)}, 60%, ${30 + rand() * 40}%, 0.35)`;
    ctx.beginPath();
    ctx.arc(rand() * width, rand() * height, 20 + rand() * width * 0.12, 0, Math.PI * 2);
    ctx.fill();
  }
  const image = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < image.data.length; i += 4) {
    const n = (rand() - 0.5) * 18;
    image.data[i] += n;
    image.data[i + 1] += n;
    image.data[i + 2] += n;
  }
  ctx.putImageData(image, 0, 0);
  return { canvas, image };
}

async function makeScan() {
  const doc = await PDFDocument.create();
  doc.setTitle('PDF Studio scan fixture');
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // 1쪽: Letter 가득 200DPI 사진, 무손실 Flate (RGB)
  const p1 = doc.addPage([612, 792]);
  const w1 = 1700;
  const h1 = 2200;
  const { image } = photoCanvas(w1, h1, 3);
  const rgbBytes = new Uint8Array(w1 * h1 * 3);
  for (let p = 0; p < w1 * h1; p++) {
    rgbBytes[p * 3] = image.data[p * 4];
    rgbBytes[p * 3 + 1] = image.data[p * 4 + 1];
    rgbBytes[p * 3 + 2] = image.data[p * 4 + 2];
  }
  const flate = doc.context.register(
    doc.context.flateStream(rgbBytes, { Type: 'XObject', Subtype: 'Image', Width: w1, Height: h1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }),
  );
  p1.node.setXObject(PDFName.of('Photo'), flate);
  p1.pushOperators(pushGraphicsState(), concatTransformationMatrix(612, 0, 0, 792, 0, 0), drawObject('Photo'), popGraphicsState());
  p1.drawRectangle({ x: 40, y: 712, width: 360, height: 44, color: rgb(1, 1, 1), opacity: 0.85 });
  p1.drawText('Scanned page 1 - lossless 200 DPI photo', { x: 52, y: 728, size: 14, font, color: rgb(0.1, 0.1, 0.12) });

  // 2쪽: 300DPI 고화질 JPEG (품질 95)
  const p2 = doc.addPage([612, 792]);
  const { canvas } = photoCanvas(2550, 3300, 11);
  const jpeg = await doc.embedJpg(new Uint8Array(await canvas.encode('jpeg', 95)));
  p2.drawImage(jpeg, { x: 0, y: 0, width: 612, height: 792 });
  p2.drawRectangle({ x: 40, y: 712, width: 360, height: 44, color: rgb(1, 1, 1), opacity: 0.85 });
  p2.drawText('Scanned page 2 - 300 DPI JPEG (q95)', { x: 52, y: 728, size: 14, font, color: rgb(0.1, 0.1, 0.12) });
  return doc.save();
}

/* ── OCR 통합 시험용 스캔 (한글·영문·회전) ─────────────────────────
 * 글자를 200 DPI 비트맵으로 그려(2배 크기로 그린 뒤 축소 → 안티앨리어싱) 종이 색·잡티·미세 기울기·JPEG 압축을 더한
 * "이미지만 있는" PDF. 텍스트 층이 없으므로 pdf.js 검색은 0건이고, OCR 정답(글자·사용자 공간 상자)은 JSON으로 함께 쓴다.
 * 내용은 모두 시험용 가상 자료다.
 */
const OCR_DPI = 200;
const A4 = { width: 595.28, height: 841.89 };
const OCR_PAGES = [
  {
    lang: 'ko',
    rotate: 0,
    skewDeg: 0.35,
    title: '2026년 하반기 문서 관리 개선 계획',
    lines: [
      '1. 목적: 종이 문서를 스캔한 PDF에서도 검색과 복사가 가능하도록 한다.',
      '2. 대상: 계약서, 회의록, 견적서 등 약 3,500건 (2019~2025년 보관분)',
      '3. 방법: 로컬 OCR 엔진으로 글자를 인식한 뒤 투명 텍스트 층을 넣는다.',
      '4. 일정: 1단계 시범 적용 12월 15일, 2단계 전사 확대 2027년 2월',
      '5. 담당: 정보보호팀 김하늘 (내선 4127), 문서관리팀 이준서',
      '6. 비고: 개인정보가 들어 있는 페이지는 먼저 마스킹한 뒤 처리한다.',
      'PDF Studio 0.5 기준 목표 처리 속도는 쪽당 3초 이하이다.',
    ],
    note: '※ 이 문서는 OCR 통합 시험용으로 만든 가상의 자료입니다.',
  },
  {
    lang: 'en',
    rotate: 0,
    skewDeg: -0.3,
    title: 'Quarterly Archive Digitization Report',
    lines: [
      'Scanned pages processed: 12,480 (98.6% success rate)',
      'Average recognition time per page was 2.7 seconds.',
      'The invisible text layer keeps the original image intact.',
      'Contact the records team at extension 4127 for access.',
      'Next review meeting: Monday, January 12, 2027 at 10:30 AM.',
    ],
    note: 'Note: all figures in this report are fictional test data.',
  },
  {
    lang: 'ko',
    rotate: 90,
    skewDeg: 0.2,
    title: '회전된 스캔 페이지',
    lines: [
      '이 페이지는 가로로 스캔되어 90도 회전 정보가 붙어 있다.',
      '화면에서는 바로 서 보이며 OCR도 같은 방향으로 읽어야 한다.',
      '검색 결과 상자는 원래 글자 위치와 정확히 겹쳐야 한다.',
    ],
    note: null,
  },
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 표시(바로 선) 방향 스캔 이미지 + 표시 좌표(pt, 왼쪽 위 원점)의 글줄 정답 */
function renderScanPage(spec, seed, fonts) {
  const W = Math.round((A4.width / 72) * OCR_DPI);
  const H = Math.round((A4.height / 72) * OCR_DPI);
  const SS = 2;
  const big = createCanvas(W * SS, H * SS);
  const ctx = big.getContext('2d');
  ctx.fillStyle = '#f5f3ee';
  ctx.fillRect(0, 0, W * SS, H * SS);
  const skew = (spec.skewDeg * Math.PI) / 180;
  const cx = (W * SS) / 2;
  const cy = (H * SS) / 2;
  const rotatePoint = (x, y) => [cx + (x - cx) * Math.cos(skew) - (y - cy) * Math.sin(skew), cy + (x - cx) * Math.sin(skew) + (y - cy) * Math.cos(skew)];
  ctx.translate(cx, cy);
  ctx.rotate(skew);
  ctx.translate(-cx, -cy);
  const px = (pt) => (pt / 72) * OCR_DPI * SS;
  const truth = [];
  const draw = (text, xPt, baselinePt, sizePt, family, color) => {
    ctx.font = `${px(sizePt)}px ${family}`;
    ctx.fillStyle = color;
    ctx.fillText(text, px(xPt), px(baselinePt));
    const m = ctx.measureText(text);
    const left = px(xPt) - (m.actualBoundingBoxLeft ?? 0);
    const right = px(xPt) + (m.actualBoundingBoxRight ?? m.width);
    const top = px(baselinePt) - m.actualBoundingBoxAscent;
    const bottom = px(baselinePt) + m.actualBoundingBoxDescent;
    const corners = [rotatePoint(left, top), rotatePoint(right, top), rotatePoint(right, bottom), rotatePoint(left, bottom)];
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    const toPt = (v) => (v / SS / OCR_DPI) * 72;
    truth.push({
      text,
      // 표시 좌표 (pt, 왼쪽 위 원점)
      box: { x: toPt(Math.min(...xs)), y: toPt(Math.min(...ys)), width: toPt(Math.max(...xs) - Math.min(...xs)), height: toPt(Math.max(...ys) - Math.min(...ys)) },
      sizePt,
    });
  };
  draw(spec.title, 70, 110, 17, fonts.bold, '#111114');
  let baseline = 160;
  for (const line of spec.lines) {
    draw(line, 70, baseline, 11, fonts.regular, '#1d1d20');
    baseline += 24;
  }
  if (spec.note) draw(spec.note, 70, baseline + 14, 9, fonts.regular, '#3a3a40');

  // 2배 → 1배 축소 + 종이 잡티 + 점 얼룩
  const canvas = createCanvas(W, H);
  const small = canvas.getContext('2d');
  small.imageSmoothingEnabled = true;
  small.imageSmoothingQuality = 'high';
  small.drawImage(big, 0, 0, W, H);
  const rand = mulberry32(seed);
  const image = small.getImageData(0, 0, W, H);
  for (let i = 0; i < image.data.length; i += 4) {
    const n = (rand() - 0.5) * 22;
    image.data[i] += n;
    image.data[i + 1] += n;
    image.data[i + 2] += n;
  }
  for (let k = 0; k < 260; k++) {
    const x = Math.floor(rand() * W);
    const y = Math.floor(rand() * H);
    const v = 60 + rand() * 80;
    const i = (y * W + x) * 4;
    image.data[i] = v;
    image.data[i + 1] = v;
    image.data[i + 2] = v;
  }
  small.putImageData(image, 0, 0);
  return { canvas, truth, width: W, height: H };
}

async function makeOcrScan() {
  const regular = join(root, 'public', 'fonts', 'NanumGothic-Regular.ttf');
  const bold = join(root, 'public', 'fonts', 'NanumGothic-Bold.ttf');
  if (!existsSync(regular) || !existsSync(bold)) return null;
  GlobalFonts.registerFromPath(regular, 'FixtureNanum');
  GlobalFonts.registerFromPath(bold, 'FixtureNanumBold');
  const fonts = { regular: 'FixtureNanum', bold: 'FixtureNanumBold' };

  const doc = await PDFDocument.create();
  doc.setTitle('OCR 통합 시험 스캔');
  const pages = [];
  for (const [index, spec] of OCR_PAGES.entries()) {
    const { canvas, truth, width, height } = renderScanPage(spec, 101 + index, fonts);
    let source = canvas;
    if (spec.rotate === 90) {
      // 표시 이미지를 반시계 90° 돌려 사용자 공간(가로 페이지)에 넣는다 → /Rotate 90으로 바로 서 보인다
      source = createCanvas(height, width);
      const r = source.getContext('2d');
      r.translate(0, width);
      r.rotate(-Math.PI / 2);
      r.drawImage(canvas, 0, 0);
    }
    const jpeg = await doc.embedJpg(new Uint8Array(await source.encode('jpeg', 72)));
    const sizeUser = spec.rotate === 90 ? [A4.height, A4.width] : [A4.width, A4.height];
    const page = doc.addPage(sizeUser);
    page.drawImage(jpeg, { x: 0, y: 0, width: sizeUser[0], height: sizeUser[1] });
    if (spec.rotate) page.setRotation(degrees(spec.rotate));
    // 표시 좌표 → 사용자 공간 (rotate 0: y 뒤집기, rotate 90: x = 표시 Y, y = 표시 X)
    const lines = truth.map(({ text, box, sizePt }) => {
      const rect =
        spec.rotate === 90
          ? { x: box.y, y: box.x, width: box.height, height: box.width }
          : { x: box.x, y: A4.height - box.y - box.height, width: box.width, height: box.height };
      return { text, rect, sizePt };
    });
    pages.push({ pageIndex: index, rotation: spec.rotate, lang: spec.lang, lines });
  }
  return { bytes: await doc.save(), truth: { dpi: OCR_DPI, note: '사용자 공간(pt) 글자 잉크 상자. 시험용 가상 자료.', pages } };
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const large = await makeLarge();
  await writeFile(join(outDir, 'large-300p.pdf'), large);
  const split = await makeCharSplit();
  await writeFile(join(outDir, 'char-split.pdf'), split.bytes);
  const formFixture = await makeForm();
  await writeFile(join(outDir, 'form-ko.pdf'), formFixture.bytes);
  const scan = await makeScan();
  await writeFile(join(outDir, 'scan-photo.pdf'), scan);
  await writeFile(join(outDir, 'not-a-pdf.pdf'), '<!doctype html><title>Login required</title>');
  const ocrScan = await makeOcrScan();
  if (ocrScan) {
    await writeFile(join(outDir, 'scan-ko-en.pdf'), ocrScan.bytes);
    await writeFile(join(outDir, 'scan-ko-en.truth.json'), JSON.stringify(ocrScan.truth, null, 2));
  }
  console.log(
    `[fixtures] ${outDir}\n  - large-300p.pdf (${(large.length / 1024).toFixed(0)} KB)\n` +
      `  - char-split.pdf (글자 단위 텍스트${split.korean ? ', 한글 포함' : ', 한글 폰트 없음 → npm run fetch-assets 후 다시'})\n` +
      `  - form-ko.pdf (AcroForm${formFixture.korean ? ', 한글 라벨' : ''})
` +
      `  - scan-photo.pdf (${(scan.length / 1024 / 1024).toFixed(1)} MB, 용량 줄이기 확인용)
` +
      `  - scan-ko-en.pdf ${ocrScan ? `(${(ocrScan.bytes.length / 1024).toFixed(0)} KB, 한글·영문·90° 회전 스캔 3쪽 + 정답 scan-ko-en.truth.json — OCR 통합 검증)` : '(한글 폰트 없음 → npm run fetch-assets 후 다시)'}\n` +
      '  - not-a-pdf.pdf (오류 처리 확인용)',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
