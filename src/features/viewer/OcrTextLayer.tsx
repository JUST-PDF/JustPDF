/**
 * OCR 글자 층 (화면): 스캔 페이지에서도 OCR 결과를 드래그로 선택·복사하고, 형광펜·밑줄·마스킹을 걸 수 있게 한다.
 *  - pdf.js 텍스트 레이어와 같은 `.textLayer` 규칙(투명 글자, 절대 위치)을 쓰므로 선택 메뉴·마킹 명령이 그대로 동작한다.
 *  - 단어마다 span 하나: 글자 크기 = 단어 상자 두께, 가로 늘림 = 상자 길이 / 잰 폭, 회전 = 지금 표시 회전 − OCR 당시 회전.
 *  - 입력은 effectiveOcr를 거친 글줄이라 지금 마스킹과 겹친 단어는 화면에도 없다.
 *  - showBoxes: 인식한 단어 상자를 보여 준다(신뢰도 낮은 단어는 주황).
 */
import { Fragment, memo, useMemo } from 'react';
import { pdfRectToViewport } from '../../lib/coords/viewport';
import type { ViewTransform } from '../../lib/coords/viewport';
import type { OcrLine } from '../../types/document';
import type { Rotation } from '../../types/geometry';

const FONT_FAMILY = 'sans-serif';
/** 이 값보다 낮은 신뢰도의 단어는 상자 보기에서 주황으로 */
const LOW_CONFIDENCE = 0.8;

let measureContext: CanvasRenderingContext2D | null = null;

function measureWidth(text: string, fontSize: number): number {
  measureContext ??= document.createElement('canvas').getContext('2d');
  if (!measureContext) return text.length * fontSize * 0.6;
  // 큰 기준 크기로 재서 비례 환산 (작은 크기의 힌팅 오차 방지)
  measureContext.font = `100px ${FONT_FAMILY}`;
  return (measureContext.measureText(text).width * fontSize) / 100;
}

interface WordSpan {
  readonly key: string;
  readonly text: string;
  readonly left: number;
  readonly top: number;
  readonly fontSize: number;
  readonly scaleX: number;
  readonly endOfLine: boolean;
}

interface WordBox {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly low: boolean;
}

/** 지금 화면 회전(Δ, 시계 방향)에 맞춰 회전 전 span의 왼쪽 위 기준점과 두께·길이 */
function placement(box: { x: number; y: number; width: number; height: number }, delta: Rotation) {
  switch (delta) {
    case 0:
      return { left: box.x, top: box.y, thickness: box.height, length: box.width };
    case 90:
      return { left: box.x + box.width, top: box.y, thickness: box.width, length: box.height };
    case 180:
      return { left: box.x + box.width, top: box.y + box.height, thickness: box.height, length: box.width };
    case 270:
      return { left: box.x, top: box.y + box.height, thickness: box.width, length: box.height };
  }
}

export const OcrTextLayer = memo(function OcrTextLayer({
  lines,
  ocrRotation,
  transform,
  showBoxes,
}: {
  lines: readonly OcrLine[];
  /** OCR 당시 표시 회전 (글자가 똑바로 보이던 방향) */
  ocrRotation: Rotation;
  transform: ViewTransform;
  showBoxes: boolean;
}) {
  const delta = ((((transform.rotation - ocrRotation) % 360) + 360) % 360) as Rotation;

  const spans = useMemo(() => {
    const out: WordSpan[] = [];
    lines.forEach((line, li) => {
      line.words.forEach((word, wi) => {
        const box = pdfRectToViewport(transform, word.rect);
        const { left, top, thickness, length } = placement(box, delta);
        if (thickness < 0.5 || length < 0.5 || word.text.length === 0) return;
        const measured = measureWidth(word.text, thickness);
        const last = wi === line.words.length - 1;
        out.push({
          key: `${li}-${wi}`,
          // 단어 사이 공백을 span에 넣어 선택 문자열에 띄어쓰기가 남게 한다
          text: last ? word.text : `${word.text} `,
          left,
          top,
          fontSize: thickness,
          scaleX: measured > 0 ? length / measured : 1,
          endOfLine: last,
        });
      });
    });
    return out;
  }, [lines, transform, delta]);

  const boxes = useMemo(() => {
    if (!showBoxes) return [];
    const out: WordBox[] = [];
    lines.forEach((line, li) => {
      line.words.forEach((word, wi) => {
        const box = pdfRectToViewport(transform, word.rect);
        out.push({ key: `${li}-${wi}`, x: box.x, y: box.y, width: box.width, height: box.height, low: word.confidence < LOW_CONFIDENCE });
      });
    });
    return out;
  }, [lines, transform, showBoxes]);

  return (
    <>
      {showBoxes && (
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          {boxes.map((b) => (
            <div
              key={b.key}
              className={b.low ? 'absolute border border-orange-500/80 bg-orange-400/15' : 'absolute border border-sky-600/70 bg-sky-500/10'}
              style={{ left: b.x, top: b.y, width: b.width, height: b.height }}
            />
          ))}
        </div>
      )}
      <div className="textLayer ocr-text-layer" data-ocr="true">
        {spans.map((s) => (
          <Fragment key={s.key}>
            <span
              style={{
                left: s.left,
                top: s.top,
                fontSize: s.fontSize,
                fontFamily: FONT_FAMILY,
                transform: `rotate(${delta}deg) scaleX(${s.scaleX})`,
              }}
            >
              {s.text}
            </span>
            {/* pdf.js 텍스트 레이어처럼 줄 끝 표시 → 선택 문자열에 줄바꿈 */}
            {s.endOfLine && <br />}
          </Fragment>
        ))}
      </div>
    </>
  );
});
