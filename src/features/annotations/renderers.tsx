/**
 * 주석 타입별 SVG 렌더러. 모두 <g transform="matrix(뷰 변환)"> 안, 즉 PDF 좌표(y 위쪽)로 그린다.
 * 글자는 scale(1 -1)로 다시 뒤집어 바로 세운다. 내보내기(pdf-lib)와 같은 배치 함수를 써 결과가 일치한다.
 */
import type { ReactNode } from 'react';
import { ITALIC_SKEW_DEG, layoutLines, smartEditScaleX } from '../../lib/annotations/pure';
import { arrowHead, dashPattern, inkPathD, shortenTo } from '../../lib/annotations/shapes';
import { localToPdf, rectCenter } from '../../lib/geometry/box';
import { assetStore } from '../../services/assets/AssetStore';
import { NOTE_ICON_SIZE } from '../../services/annotations/factory';
import type { Annotation, TextStyle } from '../../types/annotations';
import { assertNever } from '../../types/brand';
import type { PdfRect } from '../../types/geometry';
import { measureInBrowser, previewFontFamily } from '../viewer/textMeasure';

/** 얇은 선도 잡기 쉽도록 보이지 않는 넓은 히트 영역 (화면 px → pt) */
function hitWidth(scale: number, base: number): number {
  return Math.max(base, 10 / scale);
}

function TextLines({ rect, rotation, text, style, padding }: { rect: PdfRect; rotation: number; text: string; style: TextStyle; padding: number }) {
  const lines = layoutLines(text, Math.max(10, rect.width - padding * 2), style.fontSize, style.bold, measureInBrowser);
  const lineHeight = style.fontSize * style.lineHeight;
  const hw = rect.width / 2;
  const hh = rect.height / 2;
  return (
    <>
      {lines.map((line, i) => {
        const width = measureInBrowser(line, style.fontSize, style.bold);
        const lx = style.align === 'left' ? -hw + padding : style.align === 'center' ? -width / 2 : hw - padding - width;
        const ly = hh - padding - style.fontSize * 0.82 - i * lineHeight;
        const p = localToPdf(rect, rotation, lx, ly);
        return (
          <text
            key={i}
            transform={`translate(${p.x} ${p.y}) rotate(${rotation}) scale(1 -1)${style.italic ? ` skewX(${-ITALIC_SKEW_DEG})` : ''}`}
            fontSize={style.fontSize}
            fontWeight={style.bold ? 700 : 400}
            fontFamily={previewFontFamily(line)}
            fill={style.color}
            style={{ whiteSpace: 'pre' }}
          >
            {line}
          </text>
        );
      })}
    </>
  );
}

export interface RenderContext {
  readonly scale: number;
  readonly interactive: boolean;
  readonly selected: boolean;
}

/** 주석 하나의 시각 요소 (히트 영역 포함) */
export function renderAnnotation(a: Annotation, ctx: RenderContext): ReactNode {
  switch (a.type) {
    case 'image':
    case 'signature': {
      const url = assetStore.objectUrl(a.assetId);
      const c = rectCenter(a.rect);
      return (
        <g transform={`rotate(${a.rotation} ${c.x} ${c.y})`} opacity={a.opacity}>
          {url ? (
            <image href={url} x={a.rect.x} y={-(a.rect.y + a.rect.height)} width={a.rect.width} height={a.rect.height} preserveAspectRatio="none" transform="scale(1 -1)" />
          ) : (
            <rect x={a.rect.x} y={a.rect.y} width={a.rect.width} height={a.rect.height} fill="#f1f3f5" stroke="#adb5bd" />
          )}
        </g>
      );
    }
    case 'text': {
      const c = rectCenter(a.rect);
      return (
        <g opacity={a.opacity}>
          <rect
            x={a.rect.x}
            y={a.rect.y}
            width={a.rect.width}
            height={a.rect.height}
            transform={`rotate(${a.rotation} ${c.x} ${c.y})`}
            fill={a.background ?? 'transparent'}
            stroke={a.border?.color ?? (ctx.interactive && !ctx.selected ? 'rgba(232,89,12,0.35)' : 'none')}
            strokeWidth={a.border?.width ?? 1 / ctx.scale}
            strokeDasharray={a.border ? undefined : `${4 / ctx.scale} ${3 / ctx.scale}`}
          />
          <TextLines rect={a.rect} rotation={a.rotation} text={a.content} style={a.style} padding={a.padding} />
        </g>
      );
    }
    case 'smartTextEdit': {
      const m = a.originalRect;
      const pad = a.maskPadding;
      // 내보내기(annotationWriters.drawStyledText)와 같은 순서: 가로 배율 → 기울임 → 위아래 뒤집기 → 회전·이동
      const scaleX = smartEditScaleX(a, measureInBrowser);
      const extra = `${a.style.italic ? ` skewX(${-ITALIC_SKEW_DEG})` : ''}${scaleX !== 1 ? ` scale(${scaleX} 1)` : ''}`;
      return (
        <g>
          <rect x={m.x - pad} y={m.y - pad} width={m.width + pad * 2} height={m.height + pad * 2} fill={a.maskColor} />
          <text
            transform={`translate(${a.baseline.x} ${a.baseline.y}) rotate(${a.textAngle}) scale(1 -1)${extra}`}
            fontSize={a.style.fontSize}
            fontWeight={a.style.bold ? 700 : 400}
            fontFamily={previewFontFamily(a.newText)}
            fill={a.style.color}
            style={{ whiteSpace: 'pre' }}
          >
            {a.newText}
          </text>
        </g>
      );
    }
    case 'highlight':
      return (
        <g opacity={a.markup === 'highlight' ? a.opacity : 1} style={a.markup === 'highlight' ? { mixBlendMode: 'multiply' } : undefined}>
          {a.rects.map((r, i) => {
            if (a.markup === 'highlight') return <rect key={i} x={r.x} y={r.y} width={r.width} height={r.height} fill={a.color} />;
            const thickness = Math.max(0.8, r.height * 0.07);
            const y = a.markup === 'underline' ? r.y + r.height * 0.06 : r.y + r.height * 0.42;
            return <rect key={i} x={r.x} y={y} width={r.width} height={thickness} fill={a.color} opacity={a.opacity} />;
          })}
          {/* 클릭 영역 */}
          {a.rects.map((r, i) => (
            <rect key={`hit${i}`} x={r.x} y={r.y} width={r.width} height={r.height} fill="transparent" />
          ))}
        </g>
      );
    case 'drawing': {
      const marker = a.tool === 'marker';
      return (
        <g opacity={a.opacity} style={marker ? { mixBlendMode: 'multiply' } : undefined}>
          {a.strokes.map((s, i) => (
            <g key={i}>
              <path d={inkPathD(s.points)} fill="none" stroke={a.color} strokeWidth={a.width} strokeLinecap="round" strokeLinejoin="round" />
              <path d={inkPathD(s.points)} fill="none" stroke="transparent" strokeWidth={hitWidth(ctx.scale, a.width)} strokeLinecap="round" />
            </g>
          ))}
        </g>
      );
    }
    case 'shape': {
      const dash = dashPattern(a.stroke.dash, a.stroke.width)?.join(' ');
      const common = {
        stroke: a.stroke.color,
        strokeWidth: a.stroke.width,
        strokeDasharray: dash,
        strokeLinecap: a.stroke.dash === 'dotted' ? ('round' as const) : ('butt' as const),
      };
      if (a.shape === 'rect' || a.shape === 'ellipse') {
        const c = rectCenter(a.rect);
        const fill = a.fill ?? 'transparent';
        return (
          <g opacity={a.opacity} transform={`rotate(${a.rotation} ${c.x} ${c.y})`}>
            {a.shape === 'rect' ? (
              <rect x={a.rect.x} y={a.rect.y} width={a.rect.width} height={a.rect.height} rx={a.cornerRadius} fill={fill} {...common} />
            ) : (
              <ellipse cx={c.x} cy={c.y} rx={a.rect.width / 2} ry={a.rect.height / 2} fill={fill} {...common} />
            )}
          </g>
        );
      }
      const lineEnd = a.shape === 'arrow' ? shortenTo(a.start, a.end, a.headSize * 0.8) : a.end;
      const lineStart = a.shape === 'arrow' && a.heads === 'both' ? shortenTo(a.end, a.start, a.headSize * 0.8) : a.start;
      return (
        <g opacity={a.opacity}>
          <line x1={lineStart.x} y1={lineStart.y} x2={lineEnd.x} y2={lineEnd.y} {...common} />
          <line x1={a.start.x} y1={a.start.y} x2={a.end.x} y2={a.end.y} stroke="transparent" strokeWidth={hitWidth(ctx.scale, a.stroke.width)} />
          {a.shape === 'arrow' && (
            <>
              <polygon points={arrowHead(a.start, a.end, a.headSize).map((p) => `${p.x},${p.y}`).join(' ')} fill={a.stroke.color} />
              {a.heads === 'both' && <polygon points={arrowHead(a.end, a.start, a.headSize).map((p) => `${p.x},${p.y}`).join(' ')} fill={a.stroke.color} />}
            </>
          )}
        </g>
      );
    }
    case 'redaction':
      // 표시만 (실제 제거는 내보내기 시 Phase 4 영구 마스킹)
      return (
        <g>
          {a.rects.map((r, i) => (
            <g key={i}>
              <rect x={r.x} y={r.y} width={r.width} height={r.height} fill={a.fillColor} fillOpacity={0.78} stroke="#e03131" strokeWidth={1.2 / ctx.scale} strokeDasharray={`${4 / ctx.scale} ${2 / ctx.scale}`} />
              {a.overlayText && i === 0 && (
                <text transform={`translate(${r.x + 2} ${r.y + r.height / 2 - 3}) scale(1 -1)`} fontSize={Math.min(10, r.height * 0.7)} fill="#fff" fontFamily={previewFontFamily(a.overlayText)}>
                  {a.overlayText}
                </text>
              )}
            </g>
          ))}
        </g>
      );
    case 'note': {
      const s = NOTE_ICON_SIZE;
      const x = a.anchor.x;
      const y = a.anchor.y - s;
      return (
        <g>
          <path d={`M${x} ${y} h${s} v${s * 0.72} l${-s * 0.28} ${s * 0.28} h${-s * 0.72} z`} fill={a.color} stroke="#5c4a00" strokeWidth={0.8} />
          <path d={`M${x + s} ${y + s * 0.72} h${-s * 0.28} v${s * 0.28}`} fill="none" stroke="#5c4a00" strokeWidth={0.8} />
          {[0.3, 0.5, 0.7].map((k) => (
            <line key={k} x1={x + s * 0.2} x2={x + s * 0.68} y1={y + s * k} y2={y + s * k} stroke="#5c4a00" strokeWidth={0.9} />
          ))}
        </g>
      );
    }
    case 'link':
      return (
        <rect
          x={a.rect.x}
          y={a.rect.y}
          width={a.rect.width}
          height={a.rect.height}
          fill="rgba(28,126,214,0.06)"
          stroke={a.showBorder ? '#1c7ed6' : ctx.interactive ? 'rgba(28,126,214,0.6)' : 'transparent'}
          strokeWidth={1 / ctx.scale}
          strokeDasharray={a.showBorder ? undefined : `${3 / ctx.scale} ${2 / ctx.scale}`}
        />
      );
    default:
      return assertNever(a);
  }
}
