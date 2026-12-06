/**
 * 미리보기용 텍스트 측정. 내보내기와 같은 폰트를 써야 배치가 일치한다.
 *  - 라틴 전용 텍스트 → Helvetica(=Arial 메트릭 호환)
 *  - 그 외(한글 등) → 내보내기와 같은 나눔고딕 (@font-face "PDFStudio KR")
 */
import type { MeasureText } from '../../lib/decorations/placements';

export const PREVIEW_KR_FAMILY = '"PDFStudio KR", "Malgun Gothic", sans-serif';
export const PREVIEW_LATIN_FAMILY = 'Helvetica, Arial, sans-serif';

/** pdf-lib 표준 폰트(WinAnsi)로 그릴 수 있는 문자만 있는지 (근사) */
export function isLikelyWinAnsi(text: string): boolean {
  return /^[ -~ -ÿ–—‘’“”•…€™]*$/.test(text);
}

export function previewFontFamily(text: string): string {
  return isLikelyWinAnsi(text) ? PREVIEW_LATIN_FAMILY : PREVIEW_KR_FAMILY;
}

let context: CanvasRenderingContext2D | null = null;

export const measureInBrowser: MeasureText = (text, fontSize, bold) => {
  context ??= document.createElement('canvas').getContext('2d');
  if (!context) return text.length * fontSize * 0.55;
  // 큰 기준 크기로 재서 비례 환산 (작은 크기의 힌팅 오차 방지)
  context.font = `${bold ? 700 : 400} 100px ${previewFontFamily(text)}`;
  return (context.measureText(text).width * fontSize) / 100;
};

let fontsReady: Promise<void> | null = null;

/** 미리보기 한글 폰트 로드 (로드 후 다시 측정해야 하므로 Promise로 알림) */
export function ensurePreviewFonts(): Promise<void> {
  fontsReady ??= Promise.all([
    document.fonts.load(`400 16px ${PREVIEW_KR_FAMILY}`, '가'),
    document.fonts.load(`700 16px ${PREVIEW_KR_FAMILY}`, '가'),
  ]).then(
    () => undefined,
    () => undefined,
  );
  return fontsReady;
}
