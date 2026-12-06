import { describe, expect, it } from 'vitest';
import { pdfPoint, pdfRect } from '../../types/geometry';
import {
  angleFromCenter,
  containsRotated,
  normalizeAngle,
  resizeRotatedRect,
  rotatedBounds,
  rotatedCorners,
  rotatedOrigin,
  snapAngle,
} from './box';

const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);
const rect = pdfRect(100, 100, 200, 100); // 중심 (200, 150)

describe('회전 모서리 / 원점', () => {
  it('0°는 원래 모서리', () => {
    const [bl, br, tr, tl] = rotatedCorners(rect, 0);
    expect([bl.x, bl.y, br.x, tr.y, tl.x]).toEqual([100, 100, 300, 200, 100]);
  });

  it('90° 회전: 좌하단 모서리는 중심 기준 (+50, -100) 위치', () => {
    const origin = rotatedOrigin(rect, 90);
    close(origin.x, 250);
    close(origin.y, 50);
    const bounds = rotatedBounds(rect, 90);
    close(bounds.width, 100);
    close(bounds.height, 200);
  });

  it('회전된 사각형 내부 판정', () => {
    expect(containsRotated(rect, 90, pdfPoint(200, 240))).toBe(true); // 세로로 길어짐
    expect(containsRotated(rect, 90, pdfPoint(290, 150))).toBe(false);
  });
});

describe('resizeRotatedRect', () => {
  const free = { lockAspect: false, minSize: 10 };

  it('0°에서 se 핸들: 좌상단 고정, 우하단 이동', () => {
    const r = resizeRotatedRect(rect, 0, 'se', pdfPoint(400, 50), free);
    expect([r.x, r.y, r.width, r.height]).toEqual([100, 50, 300, 150]);
  });

  it('e 핸들은 너비만, 반대편 변 고정', () => {
    const r = resizeRotatedRect(rect, 0, 'e', pdfPoint(250, 999), free);
    expect([r.x, r.y, r.width, r.height]).toEqual([100, 100, 150, 100]);
  });

  it('최소 크기 아래로 줄어들거나 뒤집히지 않음', () => {
    const r = resizeRotatedRect(rect, 0, 'e', pdfPoint(0, 150), free);
    expect(r.width).toBe(10);
    expect(r.x).toBe(100);
  });

  it('비율 고정 모서리 핸들', () => {
    const r = resizeRotatedRect(rect, 0, 'ne', pdfPoint(500, 200), { lockAspect: true, minSize: 10 });
    close(r.width / r.height, 2);
    close(r.width, 400);
    expect(r.x).toBe(100); // 서쪽 고정
    expect(r.y).toBe(100); // 남쪽 고정
  });

  it('90° 회전된 사각형: 로컬 e 핸들(화면상 위쪽)을 끌면 위로 늘어난다', () => {
    // 90° 회전 시 로컬 +x는 PDF +y 방향. 로컬 서쪽 변(PDF y=50)이 고정되어야 함
    const r = resizeRotatedRect(rect, 90, 'e', pdfPoint(200, 300), free);
    close(r.width, 250); // 로컬 폭
    close(r.height, 100);
    const bounds = rotatedBounds(r, 90);
    close(bounds.y, 50);
    close(bounds.y + bounds.height, 300);
  });
});

describe('각도', () => {
  it('회전 핸들 각도와 스냅', () => {
    close(angleFromCenter(pdfPoint(0, 0), pdfPoint(0, 10)), 0);
    close(angleFromCenter(pdfPoint(0, 0), pdfPoint(-10, 0)), 90);
    expect(snapAngle(44)).toBe(45);
    expect(normalizeAngle(270)).toBe(-90);
    expect(normalizeAngle(-180)).toBe(180);
  });
});
