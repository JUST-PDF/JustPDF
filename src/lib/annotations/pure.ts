/**
 * 주석 관련 순수 함수 모음 (DOM 무의존, 단위 테스트 대상)
 *  - 지우개, 펜 획 단순화, 선택 영역 줄 병합, 텍스트 줄바꿈, 배경/글자색 추정, 편집기 키 처리(IME)
 */
import type { MeasureText } from '../decorations/placements';
import type { InkStroke } from '../../types/annotations';
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';

/* ── 펜 획 단순화 (Ramer–Douglas–Peucker) ─────────────────────── */

export function simplifyPolyline(points: readonly number[], epsilon: number): number[] {
  const n = points.length / 2;
  if (n <= 2) return [...points];
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    const ax = points[start * 2]!;
    const ay = points[start * 2 + 1]!;
    const bx = points[end * 2]!;
    const by = points[end * 2 + 1]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let maxDist = -1;
    let index = -1;
    for (let i = start + 1; i < end; i++) {
      const px = points[i * 2]!;
      const py = points[i * 2 + 1]!;
      const dist = Math.abs(dy * px - dx * py + bx * ay - by * ax) / len;
      if (dist > maxDist) {
        maxDist = dist;
        index = i;
      }
    }
    if (maxDist > epsilon && index > 0) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i * 2]!, points[i * 2 + 1]!);
  return out;
}

/* ── 지우개: 원에 닿은 부분을 잘라 내고 획을 나눔 ─────────────────── */

/**
 * 획의 각 선분을 지우개 원과 교차시켜 원 안쪽 구간만 잘라 낸다.
 * 펜 획은 단순화(RDP)로 꼭짓점이 듬성하므로, 꼭짓점만 검사하면 긴 직선 구간 한가운데를 지울 수 없다.
 * 잘린 자리는 원 경계의 교점으로 끝나고, 필압은 선형 보간한다. 점 하나짜리 획(콕 찍은 점)은 원 안일 때만 지운다.
 */
export function eraseStrokes(strokes: readonly InkStroke[], cx: number, cy: number, radius: number): { strokes: InkStroke[]; changed: boolean } {
  const r2 = radius * radius;
  const inside = (x: number, y: number) => (x - cx) ** 2 + (y - cy) ** 2 <= r2;
  const out: InkStroke[] = [];
  let changed = false;

  for (const stroke of strokes) {
    const pts = stroke.points;
    const pressures = stroke.pressures;
    const n = pts.length / 2;
    if (n < 2) {
      if (n === 1 && inside(pts[0]!, pts[1]!)) changed = true;
      else out.push(stroke);
      continue;
    }

    const pieces: InkStroke[] = [];
    let current: number[] = [];
    let currentPressure: number[] = [];
    let cut = false;
    const add = (x: number, y: number, p: number | undefined) => {
      current.push(x, y);
      if (pressures && p !== undefined) currentPressure.push(p);
    };
    const flush = () => {
      if (current.length >= 4) pieces.push(pressures ? { points: current, pressures: currentPressure } : { points: current });
      current = [];
      currentPressure = [];
    };

    if (!inside(pts[0]!, pts[1]!)) add(pts[0]!, pts[1]!, pressures?.[0]);
    for (let i = 0; i < n - 1; i++) {
      const ax = pts[i * 2]!;
      const ay = pts[i * 2 + 1]!;
      const bx = pts[i * 2 + 2]!;
      const by = pts[i * 2 + 3]!;
      const pa = pressures?.[i];
      const pb = pressures?.[i + 1];
      // |A + t(B − A) − C|² = r² 의 해 t0 ≤ t1 (선분 위는 0 ≤ t ≤ 1)
      const dx = bx - ax;
      const dy = by - ay;
      const fx = ax - cx;
      const fy = ay - cy;
      const a = dx * dx + dy * dy;
      const b = 2 * (fx * dx + fy * dy);
      const c = fx * fx + fy * fy - r2;
      let t0 = Infinity;
      let t1 = -Infinity;
      if (a === 0) {
        if (c <= 0) [t0, t1] = [0, 1]; // 길이 0인 선분이 원 안
      } else {
        const disc = b * b - 4 * a * c;
        if (disc > 0) {
          const s = Math.sqrt(disc);
          t0 = (-b - s) / (2 * a);
          t1 = (-b + s) / (2 * a);
        }
      }
      if (t1 < 0 || t0 > 1) {
        add(bx, by, pb); // 이 선분은 원과 만나지 않음
        continue;
      }
      cut = true;
      const at = (t: number) => {
        const p = pa !== undefined && pb !== undefined ? pa + (pb - pa) * t : undefined;
        add(ax + dx * t, ay + dy * t, p);
      };
      if (t0 > 0) at(t0); // 원에 들어가는 지점까지 남기고 끊는다
      flush();
      if (t1 < 1) {
        at(t1); // 원에서 나오는 지점부터 새 조각
        add(bx, by, pb);
      }
    }
    flush();

    if (cut) {
      changed = true;
      out.push(...pieces);
    } else {
      out.push(stroke);
    }
  }
  return { strokes: out, changed };
}

/* ── 텍스트 선택 사각형 → 줄 단위 병합 ────────────────────────── */

/**
 * 1) 세로로 절반 이상 겹치는 조각을 한 줄로 묶고 2) 줄 안에서 왼쪽부터 가까운 조각끼리 합친다.
 * 글자 단위로 쪼개진 PDF는 조각마다 높이·중심이 미세하게 달라(예: 12pt/12.05pt) 중심 순 정렬만으로는
 * 같은 줄의 x 순서가 섞이므로, 줄 묶기를 먼저 한다. 표처럼 멀리 떨어진 열은 따로 남는다.
 */
export function mergeLineRects(rects: readonly PdfRect[]): PdfRect[] {
  const valid = rects.filter((r) => r.width > 0.3 && r.height > 0.3);
  const byCenter = [...valid].sort((a, b) => b.y + b.height / 2 - (a.y + a.height / 2));
  // 줄 기준은 처음 들어온 조각의 세로 범위 (합집합으로 넓히면 촘촘한 줄끼리 이어 붙을 수 있다)
  const lines: { seed: PdfRect; members: PdfRect[] }[] = [];
  for (const rect of byCenter) {
    const line = lines.find(({ seed }) => {
      const overlap = Math.min(seed.y + seed.height, rect.y + rect.height) - Math.max(seed.y, rect.y);
      return overlap > Math.min(seed.height, rect.height) * 0.5;
    });
    if (line) line.members.push(rect);
    else lines.push({ seed: rect, members: [rect] });
  }
  const out: PdfRect[] = [];
  for (const { members } of lines) {
    let current: PdfRect | null = null;
    for (const rect of [...members].sort((a, b) => a.x - b.x)) {
      if (current && rect.x - (current.x + current.width) < Math.max(current.height, rect.height) * 1.2) {
        const x = Math.min(current.x, rect.x);
        const y = Math.min(current.y, rect.y);
        current = pdfRect(x, y, Math.max(current.x + current.width, rect.x + rect.width) - x, Math.max(current.y + current.height, rect.y + rect.height) - y);
      } else {
        if (current) out.push(current);
        current = rect;
      }
    }
    if (current) out.push(current);
  }
  return out;
}

/* ── 텍스트 줄바꿈 (화면·내보내기 공용) ──────────────────────────── */

/** 명시적 줄바꿈 + 폭 기준 자동 줄바꿈. 띄어쓰기 단위로 끊고, 너무 긴 단어(한글 등)는 글자 단위로 끊는다 */
export function layoutLines(text: string, maxWidth: number, fontSize: number, bold: boolean, measure: MeasureText): string[] {
  const out: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (paragraph.length === 0) {
      out.push('');
      continue;
    }
    let line = '';
    for (const token of paragraph.split(/(\s+)/)) {
      if (token.length === 0) continue;
      const candidate = line + token;
      if (measure(candidate, fontSize, bold) <= maxWidth || line.length === 0 && measure(token, fontSize, bold) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line.trim().length > 0) out.push(line.trimEnd());
      line = /^\s+$/.test(token) ? '' : '';
      // 단어 하나가 한 줄보다 길면 글자 단위로
      for (const ch of token.trimStart()) {
        if (line.length > 0 && measure(line + ch, fontSize, bold) > maxWidth) {
          out.push(line);
          line = '';
        }
        line += ch;
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/* ── 배경·글자색 추정 (렌더된 캔버스 픽셀) ──────────────────────── */

export type Rgb = readonly [number, number, number];

function median(values: number[]): number {
  if (values.length === 0) return 255;
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)]!;
}

/** RGBA 픽셀 배열의 채널별 중앙값 (가장자리 링 → 배경색) */
export function medianColor(rgba: Uint8ClampedArray | readonly number[]): Rgb {
  const r: number[] = [];
  const g: number[] = [];
  const b: number[] = [];
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if ((rgba[i + 3] ?? 255) < 8) continue; // 투명 픽셀 무시
    r.push(rgba[i]!);
    g.push(rgba[i + 1]!);
    b.push(rgba[i + 2]!);
  }
  return [median(r), median(g), median(b)];
}

/** 상자 안 픽셀 중 배경과 가장 다른 쪽(글자)의 대표색 */
export function estimateTextColor(rgba: Uint8ClampedArray | readonly number[], background: Rgb): Rgb {
  const scored: { d: number; c: Rgb }[] = [];
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const c: Rgb = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!];
    scored.push({ d: Math.abs(c[0] - background[0]) + Math.abs(c[1] - background[1]) + Math.abs(c[2] - background[2]), c });
  }
  if (scored.length === 0) return [0, 0, 0];
  scored.sort((a, b) => b.d - a.d);
  const top = scored.slice(0, Math.max(1, Math.floor(scored.length * 0.15)));
  if ((top[0]?.d ?? 0) < 60) return [0, 0, 0]; // 대비가 거의 없으면 검정
  const flat = top.flatMap((s) => [...s.c, 255]);
  return medianColor(flat);
}

export function rgbToHex([r, g, b]: Rgb): `#${string}` {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

/* ── 인라인 편집기 키 처리 (Phase 3 조건 1: 한글 IME) ──────────── */

export interface EditorKey {
  readonly key: string;
  readonly isComposing: boolean;
  /** 일부 브라우저(Safari)는 조합 확정 Enter를 keyCode 229로 보낸다 */
  readonly keyCode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * 한글 조합 중(isComposing 또는 keyCode 229)에는 Enter·Backspace·Escape를 IME에 맡기고 아무것도 하지 않는다.
 * 그래야 조합 확정 Enter로 저장되거나, 마지막 글자가 중복되거나, Escape로 조합 글자가 사라지는 일이 없다.
 *  - single: Enter = 확정, Shift+Enter = 줄바꿈 금지(무시)
 *  - multi : Enter = 줄바꿈, Ctrl/⌘+Enter = 확정
 */
export function editorKeyAction(event: EditorKey, mode: 'single' | 'multi'): 'commit' | 'cancel' | 'none' {
  if (event.isComposing || event.keyCode === 229) return 'none';
  if (event.key === 'Escape') return 'cancel';
  if (event.key === 'Enter') {
    if (mode === 'single') return 'commit';
    return event.ctrlKey || event.metaKey ? 'commit' : 'none';
  }
  return 'none';
}

/* ── 서명 이미지 정리 (업로드한 사진·스캔의 흰 배경 제거, 여백 자르기) ── */

/**
 * 밝은 배경을 투명하게. 밝기 ≥ hi 는 완전 투명, lo~hi 사이는 부드럽게(안티에일리어싱 가장자리 보존).
 * rgba를 직접 바꾼다.
 */
export function removeLightBackground(rgba: Uint8ClampedArray, lo = 190, hi = 235): void {
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const luminance = 0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!;
    if (luminance >= hi) rgba[i + 3] = 0;
    else if (luminance > lo) rgba[i + 3] = Math.round(rgba[i + 3]! * ((hi - luminance) / (hi - lo)));
  }
}

/** 불투명 픽셀을 모두 포함하는 최소 사각형 (없으면 null) */
export function alphaBounds(rgba: Uint8ClampedArray, width: number, height: number, minAlpha = 8): { x: number; y: number; width: number; height: number } | null {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3]! < minAlpha) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** URL 입력 정리: 스킴이 없으면 https://, 허용 스킴(http·https·mailto) 외에는 null */
export function normalizeLinkUrl(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return null;
    if (url.protocol !== 'mailto:' && !url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    return url.href;
  } catch {
    return null;
  }
}
