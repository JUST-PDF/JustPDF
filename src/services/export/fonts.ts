/**
 * 내보내기용 폰트 관리.
 * - 라틴(WinAnsi)만 있으면 표준 Helvetica (임베딩 불필요, 용량 0)
 * - 한글 등 그 외 문자가 있으면 나눔고딕을 fontkit으로 "서브셋" 임베딩 (사용한 글자만 → 용량 최소)
 */
import fontkit from '@pdf-lib/fontkit';
import type { PDFDocument, PDFFont } from 'pdf-lib';
import { StandardFonts } from 'pdf-lib';
import type { MeasureText } from '../../lib/decorations/placements';
import { forceLongLocaInTtfSubsets } from './fontkitPatch';

export type FontWeight = 'regular' | 'bold';
export type FontBytesLoader = (weight: FontWeight) => Promise<Uint8Array>;

export interface TextNeed {
  readonly text: string;
  readonly bold: boolean;
}

function canEncode(font: PDFFont, text: string): boolean {
  try {
    font.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

export class ExportFonts {
  readonly #doc: PDFDocument;
  readonly #loader: FontBytesLoader;
  readonly #standard = new Map<FontWeight, PDFFont>();
  readonly #unicode = new Map<FontWeight, PDFFont>();
  #fontkitRegistered = false;

  constructor(doc: PDFDocument, loader: FontBytesLoader) {
    this.#doc = doc;
    this.#loader = loader;
  }

  async #standardFont(weight: FontWeight): Promise<PDFFont> {
    let font = this.#standard.get(weight);
    if (!font) {
      font = await this.#doc.embedFont(weight === 'bold' ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
      this.#standard.set(weight, font);
    }
    return font;
  }

  async #unicodeFont(weight: FontWeight): Promise<PDFFont> {
    let font = this.#unicode.get(weight);
    if (!font) {
      if (!this.#fontkitRegistered) {
        this.#doc.registerFontkit(fontkit);
        this.#fontkitRegistered = true;
      }
      const bytes = await this.#loader(weight);
      forceLongLocaInTtfSubsets(bytes); // 서브셋 글리프가 빈칸이 되는 fontkit 버그 우회 (fontkitPatch.ts)
      font = await this.#doc.embedFont(bytes, { subset: true });
      this.#unicode.set(weight, font);
    }
    return font;
  }

  /** 그릴 텍스트를 미리 알려 필요한 폰트만 임베딩한다. 이후 font()/measure는 동기 */
  async prepare(needs: Iterable<TextNeed>): Promise<void> {
    for (const need of needs) {
      const weight: FontWeight = need.bold ? 'bold' : 'regular';
      const standard = await this.#standardFont(weight);
      if (!canEncode(standard, need.text)) await this.#unicodeFont(weight);
    }
  }

  font(text: string, bold: boolean): PDFFont {
    const weight: FontWeight = bold ? 'bold' : 'regular';
    const standard = this.#standard.get(weight);
    if (standard && canEncode(standard, text)) return standard;
    const unicode = this.#unicode.get(weight);
    if (!unicode) throw new Error(`폰트가 준비되지 않았습니다: "${text.slice(0, 20)}"`);
    return unicode;
  }

  readonly measure: MeasureText = (text, fontSize, bold) => this.font(text, bold).widthOfTextAtSize(text, fontSize);
}
