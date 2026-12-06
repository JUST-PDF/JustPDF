/**
 * 워터마크 · 머리글/바닥글 미리보기. 내보내기와 같은 배치 함수(placements.ts)를 쓰므로 결과와 일치한다.
 */
import { memo, useEffect, useMemo, useState } from 'react';
import type { ViewTransform } from '../../lib/coords/viewport';
import type { HeaderFooterContext, TextPlacement } from '../../lib/decorations/placements';
import { headerFooterPlacements, watermarkPlacements } from '../../lib/decorations/placements';
import type { HeaderFooterSpec, WatermarkSpec } from '../../types/document';
import type { PageGeometry, Rotation } from '../../types/geometry';
import { ensurePreviewFonts, measureInBrowser, previewFontFamily } from './textMeasure';

export interface PageDecorations {
  readonly watermarks: readonly WatermarkSpec[];
  readonly headerFooter: HeaderFooterSpec | null;
  readonly context: HeaderFooterContext;
}

interface Props {
  readonly transform: ViewTransform;
  readonly geometry: PageGeometry;
  readonly documentRotation: Rotation;
  readonly decorations: PageDecorations;
}

export const DecorationLayer = memo(function DecorationLayer({ transform, geometry, documentRotation, decorations }: Props) {
  const [fontVersion, setFontVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    void ensurePreviewFonts().then(() => alive && setFontVersion((v) => v + 1));
    return () => {
      alive = false;
    };
  }, []);

  const placements = useMemo<TextPlacement[]>(() => {
    void fontVersion; // 폰트 로드 후 다시 측정
    const out: TextPlacement[] = [];
    for (const spec of decorations.watermarks) out.push(...watermarkPlacements(spec, geometry, documentRotation, measureInBrowser));
    if (decorations.headerFooter) {
      out.push(...headerFooterPlacements(decorations.headerFooter, geometry, documentRotation, decorations.context, measureInBrowser));
    }
    return out;
  }, [decorations, geometry, documentRotation, fontVersion]);

  if (placements.length === 0) return null;
  return (
    <svg className="pointer-events-none absolute inset-0 overflow-hidden" width={transform.width} height={transform.height} aria-hidden>
      <g transform={`matrix(${transform.matrix.join(' ')})`}>
        {placements.map((p, i) => (
          <text
            key={i}
            transform={`translate(${p.origin.x} ${p.origin.y}) rotate(${p.angle}) scale(1 -1)`}
            fontSize={p.fontSize}
            fontWeight={p.bold ? 700 : 400}
            fontFamily={previewFontFamily(p.text)}
            fill={p.color}
            fillOpacity={p.opacity}
            style={{ whiteSpace: 'pre' }}
          >
            {p.text}
          </text>
        ))}
      </g>
    </svg>
  );
});
