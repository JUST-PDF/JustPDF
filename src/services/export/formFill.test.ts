/**
 * AcroForm 값 반영 — 한글 값은 한글 폰트(나눔고딕 서브셋)로 외관을 만든다.
 * 실제 pdf-lib 양식 → 앱 모델(formValues) → compileDocument → pdf-lib·pdf.js(렌더 포함)로 확인.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDict, PDFDocument, PDFName, PDFStream, PDFString, PDFHexString } from 'pdf-lib';
import type { PDFPageProxy } from 'pdfjs-dist';
import { describe, expect, it } from 'vitest';
import type { PdfjsWidgetData } from '../../lib/forms/formFields';
import { formValueKey, isEdited, parseFormValueKey, toFormWidget } from '../../lib/forms/formFields';
import { createEmptyModel } from '../../store/documents/model';
import type { PageId, SourceId } from '../../types/brand';
import type { DocModel, PageRef, PdfSource } from '../../types/document';
import type { CompileDeps, CompileReport } from './compile';
import { compileDocument } from './compile';
import type { FontWeight } from './fonts';
import { fullFieldName, withDaFont } from './formFill';
import { openNodePdf } from './testing/nodeRedaction';
import { openPdfium } from './testing/pdfium';

const FONT_DIR = join(process.cwd(), 'public', 'fonts');
const hasKoreanFont = existsSync(join(FONT_DIR, 'NanumGothic-Regular.ttf'));
const SRC = 'src_form' as SourceId;

const NAME_RECT = { x: 50, y: 400, width: 200, height: 24 };

async function makeFormPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 500]);
  const form = doc.getForm();
  const name = form.createTextField('applicant.name');
  name.addToPage(page, NAME_RECT);
  const memo = form.createTextField('memo');
  memo.enableMultiline();
  memo.addToPage(page, { x: 50, y: 300, width: 250, height: 60 });
  const agree = form.createCheckBox('agree');
  agree.addToPage(page, { x: 50, y: 250, width: 16, height: 16 });
  const plan = form.createRadioGroup('plan');
  plan.addOptionToPage('A', page, { x: 50, y: 200, width: 16, height: 16 });
  plan.addOptionToPage('B', page, { x: 90, y: 200, width: 16, height: 16 });
  const city = form.createDropdown('city');
  city.addOptions(['Seoul', 'Busan']);
  city.select('Seoul');
  city.addToPage(page, { x: 50, y: 150, width: 120, height: 20 });
  const locked = form.createTextField('locked');
  locked.setText('fixed');
  locked.enableReadOnly();
  locked.addToPage(page, { x: 50, y: 100, width: 120, height: 20 });
  return doc.save();
}

const source = (pageCount: number): PdfSource => ({
  id: SRC,
  name: 'form.pdf',
  byteLength: 0,
  sha256: '',
  pageCount,
  origin: { kind: 'generated' },
  encrypted: false,
});

function modelWith(pages: PageRef[], formValues: DocModel['formValues']): DocModel {
  const model = createEmptyModel();
  return { ...model, sources: { [SRC]: source(1) }, pages, formValues };
}

const pageRef = (id: string): PageRef => ({ id: id as PageId, content: { kind: 'pdf', sourceId: SRC, pageIndex: 0 }, rotation: 0 });

function deps(bytes: Uint8Array): CompileDeps {
  return {
    sourceBytes: (id) => (id === SRC ? bytes : undefined),
    assetBytes: async () => {
      throw new Error('no assets');
    },
    loadFont: async (weight: FontWeight) =>
      new Uint8Array(readFileSync(join(FONT_DIR, weight === 'bold' ? 'NanumGothic-Bold.ttf' : 'NanumGothic-Regular.ttf'))),
  };
}

async function widgetsOf(page: PDFPageProxy) {
  const annotations = (await page.getAnnotations({ intent: 'display' })) as (PdfjsWidgetData & { fieldName?: string; fieldValue?: unknown })[];
  return annotations;
}

/** 페이지를 pdf.js로 그려 사각형 안의 어두운 픽셀 수를 센다 (외관의 글리프가 실제로 그려졌는지) */
async function darkPixelsIn(page: PDFPageProxy, rect: { x: number; y: number; width: number; height: number }, scale = 2): Promise<number> {
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context, viewport, annotationMode: 1, background: '#ffffff' })
    .promise;
  const x0 = Math.floor(rect.x * scale);
  const y0 = Math.floor(viewport.height - (rect.y + rect.height) * scale);
  const w = Math.ceil(rect.width * scale);
  const h = Math.ceil(rect.height * scale);
  const data = context.getImageData(x0 + 2, y0 + 2, w - 4, h - 4).data;
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i]! < 110 && data[i + 1]! < 110 && data[i + 2]! < 110) dark++;
  return dark;
}

/** 같은 셈을 PDFium(Chrome의 PDF 엔진)으로 — 위젯 외관이 엔진에 상관없이 그려지는지 */
async function pdfiumDarkPixelsIn(bytes: Uint8Array, rect: { x: number; y: number; width: number; height: number }, scale = 2): Promise<number> {
  const pdfium = await openPdfium(bytes);
  try {
    const image = pdfium.renderPage(0, scale);
    const x0 = Math.floor(rect.x * scale);
    const y0 = Math.floor(image.height - (rect.y + rect.height) * scale);
    const w = Math.ceil(rect.width * scale);
    const h = Math.ceil(rect.height * scale);
    let dark = 0;
    for (let y = y0 + 2; y < y0 + h - 2; y++) {
      for (let x = x0 + 2; x < x0 + w - 2; x++) {
        const i = (y * image.width + x) * 4;
        if (image.data[i]! < 110 && image.data[i + 1]! < 110 && image.data[i + 2]! < 110) dark++;
      }
    }
    return dark;
  } finally {
    pdfium.close();
  }
}

function fontBaseNames(resources: unknown): string[] {
  if (!(resources instanceof PDFDict)) return [];
  const fonts = resources.lookup(PDFName.of('Font'));
  if (!(fonts instanceof PDFDict)) return [];
  return fonts.keys().map((key) => {
    const font = fonts.lookup(key);
    const base = font instanceof PDFDict ? font.lookup(PDFName.of('BaseFont')) : null;
    return base instanceof PDFName ? base.decodeText() : '';
  });
}

describe('양식 값 키·편집 판정 (순수 함수)', () => {
  it('키는 원본별로 나뉘고 첫 구분자 기준으로 되돌린다', () => {
    const key = formValueKey(SRC, 'a|b.c');
    expect(parseFormValueKey(key)).toEqual({ sourceId: SRC, fieldName: 'a|b.c' });
    expect(parseFormValueKey('nope')).toBeNull();
  });

  it('DA 글꼴만 바꾸고 크기·색은 유지', () => {
    expect(withDaFont('/Helv 12 Tf 0 0 1 rg', 'PDFStudioKR1')).toBe('/PDFStudioKR1 12 Tf 0 0 1 rg');
    expect(withDaFont('0 g /Helv 0 Tf', 'K')).toBe('0 g /K 0 Tf');
    expect(withDaFont(null, 'K')).toBe('/K 0 Tf 0 g');
    expect(withDaFont('1 0 0 rg', 'K')).toBe('/K 0 Tf 1 0 0 rg');
  });
});

describe.skipIf(!hasKoreanFont)('AcroForm 값 반영', () => {
  it('pdf.js 위젯 → 앱 위젯: 종류·전체 이름·현재 값 (읽기 전용은 뺀다)', async () => {
    const { doc, destroy } = await openNodePdf(await makeFormPdf());
    try {
      const widgets = (await widgetsOf(await doc.getPage(1))).map(toFormWidget).filter((w) => w !== null);
      const summary = widgets.map((w) => `${w.kind}:${w.fieldName}`);
      expect(summary).toEqual(['text:applicant.name', 'text:memo', 'checkbox:agree', 'radio:plan', 'radio:plan', 'choice:city']);
      const city = widgets.find((w) => w.kind === 'choice');
      expect(city && city.kind === 'choice' ? city.value : null).toEqual(['Seoul']);
      const radios = widgets.filter((w) => w.kind === 'radio');
      expect(radios.map((r) => (r.kind === 'radio' ? r.buttonValue : ''))).toEqual(['A', 'B']);
      const name = widgets[0]!;
      expect(isEdited(name, undefined)).toBe(false);
      expect(isEdited(name, '')).toBe(false);
      expect(isEdited(name, '홍길동')).toBe(true);
    } finally {
      await destroy();
    }
  });

  it('한글 값은 나눔고딕 서브셋으로 외관(/AP)을 만들고, DA·DR도 그 폰트를 가리킨다 — 렌더 결과에 글자가 보인다', async () => {
    const bytes = await makeFormPdf();
    const values: DocModel['formValues'] = {
      [formValueKey(SRC, 'applicant.name')]: '홍길동',
      [formValueKey(SRC, 'memo')]: 'First line\n둘째 줄 메모',
      [formValueKey(SRC, 'agree')]: true,
      [formValueKey(SRC, 'plan')]: 'B',
      [formValueKey(SRC, 'city')]: ['Busan'],
    };
    let report: CompileReport | null = null;
    const out = await compileDocument(modelWith([pageRef('p1')], values), deps(bytes), {
      onReport: (r) => {
        report = r;
      },
    });
    expect(report).toMatchObject({ filledFormFields: 5, failedFormFields: [] });

    // pdf-lib으로 다시 읽은 값
    const reread = await PDFDocument.load(out);
    const form = reread.getForm();
    expect(form.getTextField('applicant.name').getText()).toBe('홍길동');
    expect(form.getTextField('memo').getText()).toBe('First line\n둘째 줄 메모');
    expect(form.getCheckBox('agree').isChecked()).toBe(true);
    expect(form.getRadioGroup('plan').getSelected()).toBe('B');
    expect(form.getDropdown('city').getSelected()).toEqual(['Busan']);
    expect(form.getTextField('locked').getText()).toBe('fixed');

    // 외관 스트림의 폰트 = 나눔고딕, DA는 DR에 등록한 같은 폰트
    const nameField = form.getTextField('applicant.name');
    const widget = nameField.acroField.getWidgets()[0]!;
    const normal = widget.getNormalAppearance();
    expect(normal).toBeInstanceOf(Object);
    const apStream = reread.context.lookup(normal as never);
    expect(apStream).toBeInstanceOf(PDFStream);
    const apFonts = fontBaseNames((apStream as PDFStream).dict.lookup(PDFName.of('Resources')));
    expect(apFonts.some((n) => n.includes('NanumGothic'))).toBe(true);
    const daRaw = nameField.acroField.dict.lookup(PDFName.of('DA'));
    const da = daRaw instanceof PDFString || daRaw instanceof PDFHexString ? daRaw.decodeText() : '';
    expect(da).toMatch(/(^|\s)\/PDFStudioKR1 [\d.]+ Tf/);
    expect(da).not.toContain('/Helv');
    const dr = reread.catalog.getOrCreateAcroForm().dict.lookup(PDFName.of('DR'));
    expect(fontBaseNames(dr).some((n) => n.includes('NanumGothic'))).toBe(true);
    // 라틴 값만 있는 드롭다운은 표준 Helvetica 그대로 (DA 변경 없음)
    const cityDaRaw = form.getDropdown('city').acroField.dict.lookup(PDFName.of('DA'));
    expect(cityDaRaw instanceof PDFString ? cityDaRaw.decodeText() : '').not.toContain('PDFStudioKR');

    // pdf.js: 값을 읽고, 외관을 그리면 한글 글리프가 실제로 칠해진다
    const { doc, destroy } = await openNodePdf(out);
    try {
      const page = await doc.getPage(1);
      const annotations = await widgetsOf(page);
      expect(annotations.find((a) => a.fieldName === 'applicant.name')?.fieldValue).toBe('홍길동');
      expect(await darkPixelsIn(page, NAME_RECT)).toBeGreaterThan(40);
    } finally {
      await destroy();
    }
    // PDFium도 같은 외관을 그린다 (한글 글리프가 칠해짐)
    expect(await pdfiumDarkPixelsIn(out, NAME_RECT)).toBeGreaterThan(40);
  });

  it('복제한 페이지(복사된 필드)에도 같은 값과 한글 외관이 들어간다', async () => {
    const bytes = await makeFormPdf();
    const values = { [formValueKey(SRC, 'applicant.name')]: '김철수' };
    const out = await compileDocument(modelWith([pageRef('p1'), pageRef('p2')], values), deps(bytes));
    const { doc, destroy } = await openNodePdf(out);
    try {
      for (const n of [1, 2]) {
        const page = await doc.getPage(n);
        const annotations = await widgetsOf(page);
        expect(annotations.find((a) => a.fieldName === 'applicant.name')?.fieldValue).toBe('김철수');
        expect(await darkPixelsIn(page, NAME_RECT)).toBeGreaterThan(40);
      }
    } finally {
      await destroy();
    }
  });

  it('값을 바꾸지 않은 문서는 양식을 건드리지 않는다 (DR에 폰트를 더하지 않음)', async () => {
    const bytes = await makeFormPdf();
    const out = await compileDocument(modelWith([pageRef('p1')], {}), deps(bytes));
    const reread = await PDFDocument.load(out);
    const dr = reread.catalog.getOrCreateAcroForm().dict.lookup(PDFName.of('DR'));
    expect(fontBaseNames(dr).some((n) => n.includes('NanumGothic'))).toBe(false);
    expect(reread.getForm().getTextField('applicant.name').getText()).toBeUndefined();
  });

  it('필드 이름은 pdf.js와 같은 규칙 (부모 /T를 . 으로 잇는다)', async () => {
    const doc = await PDFDocument.load(await makeFormPdf());
    const names = doc
      .getPages()[0]!
      .node.Annots()!
      .asArray()
      .map((ref) => doc.context.lookup(ref))
      .filter((d): d is PDFDict => d instanceof PDFDict)
      .map((d) => fullFieldName(d));
    expect(names).toEqual(['applicant.name', 'memo', 'agree', 'plan', 'plan', 'city', 'locked']);
  });
});
