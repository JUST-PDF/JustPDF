/**
 * 주석 관련 순수 함수 모음 (DOM 무의존, 단위 테스트 대상)
 *  - 지우개, 펜 획 단순화, 선택 영역 줄 병합, 텍스트 줄바꿈, 배경/글자색 추정, 편집기 키 처리(IME)
 */
import type { MeasureText } from '../decorations/placements';
import type { Annotation, InkStroke, SmartTextEditAnnotation } from '../../types/annotations';
import type { AnnotationId, PageId } from '../../types/brand';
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
  return groupLinePieces(rects.map((rect) => ({ rect, text: '' }))).map((piece) => piece.rect);
}

/** 선택 영역 조각: 텍스트 레이어에서 선택된 글자(또는 글자 묶음)와 그 PDF 사각형 */
export interface TextPiece {
  readonly rect: PdfRect;
  readonly text: string;
  /** 같은 값끼리만 한 줄 조각으로 합친다 (예: 이미 본문 수정이 덮은 글자는 그 수정 id) */
  readonly group?: string;
}

/**
 * mergeLineRects와 같은 규칙으로 줄을 묶되, 각 줄에서 실제로 선택된 글자도 함께 이어 붙인다.
 * (선택 → 굵게·기울임·글자색 변환은 줄마다 '선택한 부분의 글자'가 필요하다)
 *  - 공백 글자 조각은 글자에는 넣되 사각형에는 넣지 않는다 (줄 앞뒤 공백 때문에 위치가 밀리지 않도록)
 *  - 공백 문자가 없는 PDF 대응: 조각 사이 간격이 높이의 0.22배를 넘으면 공백 하나를 넣는다
 *  - group이 다르면 바로 옆이어도 나눈다
 */
export function groupLinePieces(pieces: readonly TextPiece[]): TextPiece[] {
  const valid = pieces.filter((p) => p.rect.width > 0.3 && p.rect.height > 0.3);
  const centerY = (r: PdfRect) => r.y + r.height / 2;
  const byCenter = [...valid].sort((a, b) => centerY(b.rect) - centerY(a.rect));
  // 줄 기준은 처음 들어온 조각의 세로 범위 (합집합으로 넓히면 촘촘한 줄끼리 이어 붙을 수 있다)
  const lines: { seed: PdfRect; members: TextPiece[] }[] = [];
  for (const piece of byCenter) {
    const rect = piece.rect;
    const line = lines.find(({ seed }) => {
      const overlap = Math.min(seed.y + seed.height, rect.y + rect.height) - Math.max(seed.y, rect.y);
      return overlap > Math.min(seed.height, rect.height) * 0.5;
    });
    if (line) line.members.push(piece);
    else lines.push({ seed: rect, members: [piece] });
  }
  const out: { rect: PdfRect; text: string; group: string }[] = [];
  for (const { members } of lines) {
    let current: { rect: PdfRect; text: string; group: string } | null = null;
    let pendingSpace = false;
    for (const piece of [...members].sort((a, b) => a.rect.x - b.rect.x)) {
      const rect = piece.rect;
      const group = piece.group ?? '';
      const isSpace = piece.text !== '' && piece.text.trim() === '';
      if (!current) {
        if (!isSpace) current = { rect, text: piece.text, group };
        continue;
      }
      const prev: PdfRect = current.rect;
      const gap = rect.x - (prev.x + prev.width);
      const height = Math.max(prev.height, rect.height);
      const joinable = gap < height * 1.2 && group === current.group;
      if (isSpace) {
        if (joinable) pendingSpace = true;
        else {
          out.push(current);
          current = null;
          pendingSpace = false;
        }
        continue;
      }
      if (joinable) {
        const x = Math.min(prev.x, rect.x);
        const y = Math.min(prev.y, rect.y);
        const merged = pdfRect(x, y, Math.max(prev.x + prev.width, rect.x + rect.width) - x, Math.max(prev.y + prev.height, rect.y + rect.height) - y);
        const needsSpace: boolean =
          pendingSpace || (gap > height * 0.22 && current.text !== '' && piece.text !== '' && !/\s$/.test(current.text) && !/^\s/.test(piece.text));
        current = { rect: merged, text: current.text + (needsSpace ? ' ' : '') + piece.text, group };
        pendingSpace = false;
        continue;
      }
      out.push(current);
      current = { rect, text: piece.text, group };
      pendingSpace = false;
    }
    if (current) out.push(current);
  }
  return out.map((piece) => ({ rect: piece.rect, text: piece.text.normalize('NFC').replace(/\s+/g, ' ').trim(), group: piece.group }));
}

/**
 * 선택 글자 조각 → 줄 목록. 이미 본문 수정이 덮은 글자(중심이 그 덮개 안)는 그 수정 id로 묶여 따로 나뉜다.
 * 예: "by 12 percent compared"에서 "12 percent"가 이미 수정본이면 → "by" / [수정본] / "compared"
 */
export function selectionLinesWithEdits(
  pages: readonly { pageId: PageId; pieces: readonly TextPiece[] }[],
  annotations: readonly Annotation[],
): { pageId: PageId; rect: PdfRect; text: string; editId: AnnotationId | null }[] {
  return pages.flatMap(({ pageId, pieces }) => {
    const edits = annotations.filter((a): a is SmartTextEditAnnotation => a.type === 'smartTextEdit' && a.pageId === pageId && !a.hidden);
    const tagged = pieces.map((piece) => {
      const cx = piece.rect.x + piece.rect.width / 2;
      const cy = piece.rect.y + piece.rect.height / 2;
      const edit = edits.find(({ originalRect: r }) => cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height);
      return edit ? { ...piece, group: edit.id } : piece;
    });
    return groupLinePieces(tagged)
      .filter((line) => line.text)
      .map((line) => ({ pageId, rect: line.rect, text: line.text, editId: line.group ? (line.group as AnnotationId) : null }));
  });
}

/* ── 합성 이탤릭 · 원문 폭 맞춤 (화면·내보내기 공용) ───────────────── */

/** 이탤릭 글꼴이 없는 한글 폰트를 위해 글자를 오른쪽으로 기울이는 각도 (deg) */
export const ITALIC_SKEW_DEG = 12;

/** 원문 폭 맞춤 가로 배율의 한계 (이보다 크게 늘이거나 줄이면 글자 모양이 무너진다) */
export const FIT_SCALE_RANGE = { min: 0.6, max: 1.4 } as const;

/**
 * 본문 수정 글자의 가로 배율.
 * 글자 내용이 원문과 같을 때만(서식만 바꾼 경우) 원문 폭에 맞춘다. 글자를 바꿨다면 1 (사용자가 쓴 그대로).
 */
export function smartEditScaleX(
  a: { readonly fit?: { readonly width: number; readonly fontSize: number }; readonly newText: string; readonly originalText: string; readonly style: { readonly fontSize: number; readonly bold: boolean } },
  measure: MeasureText,
): number {
  if (!a.fit || a.fit.width <= 0 || a.fit.fontSize <= 0 || a.newText !== a.originalText) return 1;
  const natural = measure(a.newText, a.style.fontSize, a.style.bold);
  if (!(natural > 0)) return 1;
  const target = a.fit.width * (a.style.fontSize / a.fit.fontSize);
  return Math.min(FIT_SCALE_RANGE.max, Math.max(FIT_SCALE_RANGE.min, target / natural));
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

/**
 * 상자 안 픽셀 중 배경과 가장 다른 쪽(글자)의 대표색.
 * 안티앨리어싱된 픽셀은 채널마다 '배경 + 덮인 비율 × (글자색 − 배경)'이라, 각 채널 값은 배경과 글자색 사이에만 있고
 * 글자색보다 배경에서 더 멀어지지 않는다. pdf.js 캔버스는 불투명이라 LCD 서브픽셀 렌더링으로 채널마다 덮인 비율이 달라
 * (가장자리 주황·청록 번짐) 픽셀 단위 중앙값은 색이 섞인다. 그래서
 *  1) 배경과 거리가 최댓값의 60% 이상인 픽셀(획 안쪽 후보)만 모으고
 *  2) 채널별로 배경에서 먼 순서의 상위 10% 지점 값을 고른다 (완전히 덮인 픽셀의 값, 잡음 몇 개는 무시)
 */
export function estimateTextColor(rgba: Uint8ClampedArray | readonly number[], background: Rgb): Rgb {
  const scored: { d: number; c: Rgb }[] = [];
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const c: Rgb = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!];
    scored.push({ d: Math.abs(c[0] - background[0]) + Math.abs(c[1] - background[1]) + Math.abs(c[2] - background[2]), c });
  }
  if (scored.length === 0) return [0, 0, 0];
  const maxD = Math.max(...scored.map((s) => s.d));
  if (maxD < 60) return [0, 0, 0]; // 대비가 거의 없으면 검정
  const core = scored.filter((s) => s.d >= maxD * 0.6);
  const channel = (ch: 0 | 1 | 2) => {
    const values = core.map((s) => s.c[ch]).sort((a, b) => Math.abs(b - background[ch]) - Math.abs(a - background[ch]));
    return values[Math.floor(values.length * 0.1)] ?? background[ch];
  };
  return [channel(0), channel(1), channel(2)];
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
