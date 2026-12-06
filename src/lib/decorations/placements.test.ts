import { describe, expect, it } from 'vitest';
import type { HeaderFooterSpec, WatermarkSpec } from '../../types/document';
import type { PageGeometry } from '../../types/geometry';
import { expandTokens, headerFooterPlacements, hexToRgb01, watermarkPlacements } from './placements';

const A4: PageGeometry = { viewBox: [0, 0, 595, 842], userUnit: 1, intrinsicRotation: 0 };
/** 글자당 폰트 크기의 0.5배 폭 */
const measure = (text: string, size: number) => text.length * size * 0.5;

const watermark: WatermarkSpec = {
  id: 'w',
  text: 'CONFIDENTIAL',
  fontSize: 40,
  bold: true,
  color: '#ff0000',
  opacity: 0.3,
  angle: 0,
  layout: 'center',
  tileGap: 40,
  pages: { kind: 'all' },
};

const footer: HeaderFooterSpec = {
  header: { left: '', center: '', right: '' },
  footer: { left: '{title}', center: '{page} / {total}', right: '' },
  fontSize: 10,
  color: '#333333',
  margin: 20,
  startNumber: 1,
  pages: { kind: 'all' },
};

const ctx = { pageIndex: 2, pageCount: 10, title: '보고서', fileName: 'a.pdf', date: new Date(2026, 0, 5) };

describe('watermarkPlacements', () => {
  it('가운데 배치: 0° 페이지에서 텍스트 중심이 페이지 중심', () => {
    const [p] = watermarkPlacements(watermark, A4, 0, measure);
    const width = measure('CONFIDENTIAL', 40);
    expect(p?.angle).toBe(0);
    expect(p!.origin.x + width / 2).toBeCloseTo(595 / 2);
    expect(p!.origin.y + 0.35 * 40).toBeCloseTo(842 / 2);
  });

  it('회전된 페이지(/Rotate 90)에서는 사용자 공간 각도에 문서 회전을 더한다 (화면상 똑바로)', () => {
    const [p] = watermarkPlacements({ ...watermark, angle: 45 }, A4, 90, measure);
    expect(p?.angle).toBe(135);
  });

  it('바둑판 배치는 여러 개를 만들고 모두 페이지 근처에 있다', () => {
    const tiles = watermarkPlacements({ ...watermark, layout: 'tile', angle: 30 }, A4, 0, measure);
    expect(tiles.length).toBeGreaterThan(4);
    for (const t of tiles) {
      expect(t.origin.x).toBeGreaterThan(-800);
      expect(t.origin.x).toBeLessThan(595 + 800);
    }
  });

  it('빈 텍스트는 배치 없음', () => {
    expect(watermarkPlacements({ ...watermark, text: '  ' }, A4, 0, measure)).toEqual([]);
  });
});

describe('머리글/바닥글', () => {
  it('토큰 치환', () => {
    expect(expandTokens('{page}/{total} {date} {title} {filename}', { startNumber: 1 }, ctx)).toBe('3/10 2026-01-05 보고서 a.pdf');
    expect(expandTokens('{page}/{total}', { startNumber: 5 }, ctx)).toBe('7/14');
  });

  it('바닥글 가운데·왼쪽 배치 (0°)', () => {
    const placements = headerFooterPlacements(footer, A4, 0, ctx, measure);
    const center = placements.find((p) => p.text === '3 / 10');
    const left = placements.find((p) => p.text === '보고서');
    expect(center!.origin.x + measure('3 / 10', 10) / 2).toBeCloseTo(595 / 2);
    expect(center!.origin.y).toBeCloseTo(20 + 0.2 * 10);
    expect(left!.origin.x).toBeCloseTo(20);
  });

  it('90° 회전 페이지: 보이는 아래쪽에 배치되고 글자가 회전', () => {
    const [p] = headerFooterPlacements({ ...footer, footer: { left: '', center: 'X', right: '' } }, A4, 90, ctx, measure);
    expect(p?.angle).toBe(90);
    // 90°(시계) 회전 시 화면 아래쪽 가장자리는 PDF의 x 최대(595) 쪽
    expect(p!.origin.x).toBeCloseTo(595 - 20 - 0.2 * 10);
  });
});

describe('hexToRgb01', () => {
  it('변환', () => {
    expect(hexToRgb01('#ff8000')).toEqual({ r: 1, g: 128 / 255, b: 0 });
    expect(hexToRgb01('#fff')).toEqual({ r: 1, g: 1, b: 1 });
  });
});
