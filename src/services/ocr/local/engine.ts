/**
 * PaddleOCR PP-OCRv5 추론 파이프라인 (순수 계산부) — 브라우저 워커·Node 통합 테스트 공용
 *
 *  1) det: 긴 변 ≤ maxSide, 32 배수로 맞춘 이미지 → DBNet 확률 맵
 *  2) DB 후처리: 이진화 → 연결 요소 → 볼록 껍질 → 최소 넓이 회전 사각형 → unclip 확장
 *  3) rec: 사각형을 높이 48로 펴서 잘라 가로세로 비율 순으로 배치 → CTC greedy 디코딩
 *
 * 전처리 규약은 PaddleOCR(cv2 BGR 입력)과 같다: det = (x/255 − mean)/std, rec = (x/255 − 0.5)/0.5, 채널 순서 B,G,R.
 * onnxruntime 모듈은 주입받는다 (브라우저: onnxruntime-web, 테스트: onnxruntime-web의 Node 빌드).
 */
import type { OcrRawLine, OcrRawWord, OcrRecognizeOptions, PixelBox } from './protocol';

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray | Uint8Array;
}

export interface TensorLike {
  readonly data: unknown;
  readonly dims: readonly number[];
}

export interface SessionLike {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, TensorLike>>;
}

export type TensorFactory = (data: Float32Array, dims: readonly number[]) => unknown;

export interface OcrModels {
  readonly det: SessionLike;
  readonly rec: SessionLike;
  /** 0 = CTC blank, 마지막 = 공백 */
  readonly charset: readonly string[];
  readonly tensor: TensorFactory;
}

export interface RecognizeHooks {
  readonly onProgress?: (stage: 'det' | 'rec', done: number, total: number) => void;
  /** 단계·배치 사이마다 확인한다. true면 OcrCancelledError */
  readonly isCancelled?: () => boolean;
}

export interface RecognizeResult {
  readonly lines: OcrRawLine[];
  readonly timingsMs: { readonly det: number; readonly rec: number };
}

export class OcrCancelledError extends Error {
  constructor() {
    super('OCR을 취소했습니다.');
    this.name = 'AbortError';
  }
}

/* ── 상수 ─────────────────────────────────────────────────────── */

const DET_MEAN = [0.485, 0.456, 0.406] as const;
const DET_STD = [0.229, 0.224, 0.225] as const;
const REC_HEIGHT = 48;
/** PaddleOCR rec 기본 입력 폭 320 → 최소 비율 */
const REC_MIN_RATIO = 320 / REC_HEIGHT;
/** 아주 긴 줄은 이 비율에서 가로로 눌러 담는다 (메모리 상한) */
const REC_MAX_RATIO = 80;
/** 세로가 가로의 1.5배 이상이면 세로쓰기로 보고 90° 돌려 읽는다 (PaddleOCR get_rotate_crop_image) */
const VERTICAL_RATIO = 1.5;
const MAX_CANDIDATES = 1000;
const MIN_BOX_SIDE = 3;

/**
 * PaddleOCR 사전 파일 → 인덱스별 문자.
 * 줄바꿈만 떼고(앞뒤 공백 문자 자체가 사전 항목일 수 있음) 0번에 CTC blank, 끝에 공백을 붙인다 (use_space_char).
 */
export function parseCharset(dictText: string): string[] {
  const lines = dictText.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return ['', ...lines, ' '];
}

/* ── 기하 ─────────────────────────────────────────────────────── */

type Pt = readonly [number, number];
/** 좌상 · 우상 · 우하 · 좌하 (이미지 좌표, y 아래) — "가로" 변이 글줄 방향 */
export type Quad = readonly [Pt, Pt, Pt, Pt];

interface RotatedRect {
  readonly cx: number;
  readonly cy: number;
  /** 가로(u) 반 길이 */
  readonly a: number;
  /** 세로(v) 반 길이 */
  readonly b: number;
  /** u 방향 (rad, (−π/4, π/4]) */
  readonly theta: number;
}

const dist = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]);

function cross(o: Pt, a: Pt, b: Pt): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/** Andrew monotone chain (반시계, 마지막 점 = 첫 점 아님) */
export function convexHull(points: readonly Pt[]): Pt[] {
  const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const unique: Pt[] = [];
  for (const p of sorted) {
    const last = unique[unique.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) unique.push(p);
  }
  if (unique.length < 3) return unique;
  const lower: Pt[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** 볼록 껍질의 각 변 방향으로 투영해 넓이가 가장 작은 회전 사각형 (rotating calipers와 같은 결과) */
export function minAreaRect(hull: readonly Pt[]): RotatedRect {
  if (hull.length === 0) return { cx: 0, cy: 0, a: 0, b: 0, theta: 0 };
  let best: { area: number; theta: number; minU: number; maxU: number; minV: number; maxV: number } | null = null;
  const edges = hull.length < 2 ? 1 : hull.length;
  for (let i = 0; i < edges; i++) {
    const p = hull[i]!;
    const q = hull[(i + 1) % hull.length]!;
    const theta = hull.length < 2 ? 0 : Math.atan2(q[1] - p[1], q[0] - p[0]);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const [x, y] of hull) {
      const u = x * cos + y * sin;
      const v = -x * sin + y * cos;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area - 1e-9) best = { area, theta, minU, maxU, minV, maxV };
  }
  const { theta, minU, maxU, minV, maxV } = best!;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const uc = (minU + maxU) / 2;
  const vc = (minV + maxV) / 2;
  let a = (maxU - minU) / 2;
  let b = (maxV - minV) / 2;
  let t = theta;
  // 같은 사각형을 글줄 방향이 (−45°, 45°]가 되게 다시 표현 (90° 돌리면 가로·세로가 바뀐다)
  while (t > Math.PI / 4) {
    t -= Math.PI / 2;
    [a, b] = [b, a];
  }
  while (t <= -Math.PI / 4) {
    t += Math.PI / 2;
    [a, b] = [b, a];
  }
  return { cx: uc * cos - vc * sin, cy: uc * sin + vc * cos, a, b, theta: t };
}

function rectToQuad(r: RotatedRect): Quad {
  const ux = Math.cos(r.theta);
  const uy = Math.sin(r.theta);
  // y 아래 좌표계: θ=0이면 v = (0, 1) = 아래쪽
  const vx = -uy;
  const vy = ux;
  const at = (su: number, sv: number): Pt => [r.cx + su * r.a * ux + sv * r.b * vx, r.cy + su * r.a * uy + sv * r.b * vy];
  return [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
}

function quadBox(points: readonly Pt[], width: number, height: number): PixelBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  x0 = Math.max(0, Math.min(width, x0));
  x1 = Math.max(0, Math.min(width, x1));
  y0 = Math.max(0, Math.min(height, y0));
  y1 = Math.max(0, Math.min(height, y1));
  return [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
}

/* ── 이미지 샘플링 ─────────────────────────────────────────────── */

/** 출력 픽셀 좌표(연속) → 원본 좌표(연속): sx = a·x + b·y + c, sy = d·x + e·y + f */
type Affine = readonly [number, number, number, number, number, number];

interface Normalizer {
  readonly mean: readonly [number, number, number];
  readonly std: readonly [number, number, number];
}

const DET_NORM: Normalizer = { mean: [...DET_MEAN], std: [...DET_STD] };
const REC_NORM: Normalizer = { mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] };

/**
 * 원본을 아핀 변환으로 샘플링해 CHW(B,G,R) 텐서 한 장에 쓴다.
 * 많이 줄일 때는 픽셀당 ss×ss 개를 평균해(슈퍼샘플링) 가는 획이 끊기지 않게 한다. 가장자리는 복제(BORDER_REPLICATE).
 */
function sampleInto(
  img: RgbaImage,
  out: Float32Array,
  offset: number,
  tensorW: number,
  tensorH: number,
  outW: number,
  map: Affine,
  norm: Normalizer,
  ss: number,
): void {
  const { width: w, height: h, data } = img;
  const plane = tensorW * tensorH;
  const [ma, mb, mc, md, me, mf] = map;
  const inv = 1 / (ss * ss);
  const k0 = 1 / (255 * norm.std[0]);
  const k1 = 1 / (255 * norm.std[1]);
  const k2 = 1 / (255 * norm.std[2]);
  const o0 = norm.mean[0] / norm.std[0];
  const o1 = norm.mean[1] / norm.std[1];
  const o2 = norm.mean[2] / norm.std[2];
  for (let oy = 0; oy < tensorH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let jy = 0; jy < ss; jy++) {
        const fy = oy + (jy + 0.5) / ss;
        for (let jx = 0; jx < ss; jx++) {
          const fx = ox + (jx + 0.5) / ss;
          // 연속 좌표 → 픽셀 중심 기준
          let px = ma * fx + mb * fy + mc - 0.5;
          let py = md * fx + me * fy + mf - 0.5;
          if (px < 0) px = 0;
          else if (px > w - 1) px = w - 1;
          if (py < 0) py = 0;
          else if (py > h - 1) py = h - 1;
          const x0 = px | 0;
          const y0 = py | 0;
          const x1 = x0 + 1 < w ? x0 + 1 : x0;
          const y1 = y0 + 1 < h ? y0 + 1 : y0;
          const tx = px - x0;
          const ty = py - y0;
          const i00 = (y0 * w + x0) * 4;
          const i10 = (y0 * w + x1) * 4;
          const i01 = (y1 * w + x0) * 4;
          const i11 = (y1 * w + x1) * 4;
          const w00 = (1 - tx) * (1 - ty);
          const w10 = tx * (1 - ty);
          const w01 = (1 - tx) * ty;
          const w11 = tx * ty;
          sr += data[i00]! * w00 + data[i10]! * w10 + data[i01]! * w01 + data[i11]! * w11;
          sg += data[i00 + 1]! * w00 + data[i10 + 1]! * w10 + data[i01 + 1]! * w01 + data[i11 + 1]! * w11;
          sb += data[i00 + 2]! * w00 + data[i10 + 2]! * w10 + data[i01 + 2]! * w01 + data[i11 + 2]! * w11;
        }
      }
      const index = offset + oy * tensorW + ox;
      // BGR 순서 (PaddleOCR은 cv2로 읽은 BGR 배열을 그대로 정규화한다)
      out[index] = sb * inv * k0 - o0;
      out[index + plane] = sg * inv * k1 - o1;
      out[index + 2 * plane] = sr * inv * k2 - o2;
    }
  }
}

function superSampling(scale: number): number {
  return scale > 1.25 ? Math.min(3, Math.ceil(scale)) : 1;
}

/* ── det ──────────────────────────────────────────────────────── */

export function detInputSize(width: number, height: number, maxSide: number): { width: number; height: number } {
  const ratio = Math.max(width, height) > maxSide ? maxSide / Math.max(width, height) : 1;
  return {
    width: Math.max(32, Math.round((width * ratio) / 32) * 32),
    height: Math.max(32, Math.round((height * ratio) / 32) * 32),
  };
}

export interface DetBox {
  readonly quad: Quad;
  readonly score: number;
}

/**
 * DB 후처리 (확률 맵 좌표).
 *  - 임계값으로 이진화한 뒤 8-연결 요소마다 볼록 껍질 → 최소 넓이 회전 사각형
 *  - 점수 = 요소 픽셀 확률 평균 (boxThreshold 미만 제거)
 *  - unclip: 사각형을 넓이×ratio/둘레 만큼 사방으로 넓힌다 (pyclipper 오프셋과 같은 결과)
 */
export function dbPostprocess(prob: Float32Array, w: number, h: number, opts: Pick<OcrRecognizeOptions, 'detThreshold' | 'boxThreshold' | 'unclipRatio'>): DetBox[] {
  const n = w * h;
  const label = new Uint8Array(n); // 0 = 미방문, 1 = 방문
  const queue = new Int32Array(n);
  const boxes: DetBox[] = [];
  for (let start = 0; start < n; start++) {
    if (label[start] || !(prob[start]! > opts.detThreshold)) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    label[start] = 1;
    let minY = h;
    let maxY = -1;
    let sum = 0;
    while (head < tail) {
      const p = queue[head++]!;
      const x = p % w;
      const y = (p - x) / w;
      sum += prob[p]!;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= w) continue;
          const q = ny * w + nx;
          if (!label[q] && prob[q]! > opts.detThreshold) {
            label[q] = 1;
            queue[tail++] = q;
          }
        }
      }
    }
    const count = tail;
    if (count < 4) continue;
    const score = sum / count;
    if (score < opts.boxThreshold) continue;

    // 행마다 양 끝 픽셀의 모서리만 모아 볼록 껍질 (내부 픽셀은 껍질에 영향 없음)
    const rows = maxY - minY + 1;
    const rowMin = new Int32Array(rows).fill(w);
    const rowMax = new Int32Array(rows).fill(-1);
    for (let k = 0; k < count; k++) {
      const p = queue[k]!;
      const x = p % w;
      const r = (p - x) / w - minY;
      if (x < rowMin[r]!) rowMin[r] = x;
      if (x > rowMax[r]!) rowMax[r] = x;
    }
    const points: Pt[] = [];
    for (let r = 0; r < rows; r++) {
      if (rowMax[r]! < 0) continue;
      const y = minY + r;
      points.push([rowMin[r]!, y], [rowMax[r]! + 1, y], [rowMin[r]!, y + 1], [rowMax[r]! + 1, y + 1]);
    }
    const rect = minAreaRect(convexHull(points));
    if (Math.min(rect.a, rect.b) * 2 < MIN_BOX_SIDE) continue;
    const width = rect.a * 2;
    const height = rect.b * 2;
    const d = (width * height * opts.unclipRatio) / (2 * (width + height));
    const expanded: RotatedRect = { ...rect, a: rect.a + d, b: rect.b + d };
    if (Math.min(expanded.a, expanded.b) * 2 < MIN_BOX_SIDE + 2) continue;
    boxes.push({ quad: rectToQuad(expanded), score });
    if (boxes.length >= MAX_CANDIDATES) break;
  }
  return boxes;
}

/** 읽기 순서: 세로 중심으로 정렬 → 줄 높이 절반 이내로 겹치는 상자는 같은 행으로 묶어 왼쪽부터 */
export function sortReadingOrder<T extends { readonly quad: Quad }>(items: readonly T[]): T[] {
  const meta = items.map((item) => {
    const ys = item.quad.map((p) => p[1]);
    const xs = item.quad.map((p) => p[0]);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    return { item, cy: (top + bottom) / 2, h: bottom - top, x: Math.min(...xs) };
  });
  meta.sort((p, q) => p.cy - q.cy);
  const out: T[] = [];
  let row: typeof meta = [];
  const flush = () => {
    row.sort((p, q) => p.x - q.x);
    for (const m of row) out.push(m.item);
    row = [];
  };
  for (const m of meta) {
    const anchor = row[0];
    if (anchor && Math.abs(m.cy - anchor.cy) >= 0.5 * Math.min(m.h, anchor.h)) flush();
    row.push(m);
  }
  flush();
  return out;
}

async function detect(models: OcrModels, img: RgbaImage, opts: OcrRecognizeOptions): Promise<DetBox[]> {
  const size = detInputSize(img.width, img.height, opts.maxSide);
  const sx = img.width / size.width;
  const sy = img.height / size.height;
  const input = new Float32Array(3 * size.width * size.height);
  sampleInto(img, input, 0, size.width, size.height, size.width, [sx, 0, 0, 0, sy, 0], DET_NORM, superSampling(Math.max(sx, sy)));
  const feeds = { [models.det.inputNames[0]!]: models.tensor(input, [1, 3, size.height, size.width]) };
  const output = (await models.det.run(feeds))[models.det.outputNames[0]!];
  if (!output) throw new Error('det 출력이 없습니다.');
  const [, , mh = size.height, mw = size.width] = output.dims;
  const boxes = dbPostprocess(output.data as Float32Array, mw, mh, opts);
  // 확률 맵 좌표 → 원본 이미지 좌표
  const kx = img.width / mw;
  const ky = img.height / mh;
  return boxes.map((box) => ({
    score: box.score,
    quad: box.quad.map(([x, y]) => [Math.max(0, Math.min(img.width, x * kx)), Math.max(0, Math.min(img.height, y * ky))] as Pt) as unknown as Quad,
  }));
}

/* ── rec ──────────────────────────────────────────────────────── */

interface CropPlan {
  /** 출력 x=0, y=0 에 해당하는 원본 점 */
  readonly origin: Pt;
  /** 출력 x 방향 단위 벡터 (원본) */
  readonly ax: Pt;
  /** 출력 y 방향 단위 벡터 (원본) */
  readonly ay: Pt;
  /** 원본에서 출력 x/y 축 길이 (px) */
  readonly lenX: number;
  readonly lenY: number;
  /** lenX / lenY */
  readonly ratio: number;
}

function unit(p: Pt, q: Pt): Pt {
  const d = dist(p, q) || 1;
  return [(q[0] - p[0]) / d, (q[1] - p[1]) / d];
}

export function cropPlan(quad: Quad): CropPlan {
  const [tl, tr, br, bl] = quad;
  const width = Math.max(dist(tl, tr), dist(bl, br), 1);
  const height = Math.max(dist(tl, bl), dist(tr, br), 1);
  const u = unit(tl, tr);
  const v = unit(tl, bl);
  if (height / width >= VERTICAL_RATIO) {
    // np.rot90 (반시계): 출력 x = 원본 아래쪽, 출력 y = 원본 왼쪽, 원점 = 우상
    return { origin: tr, ax: v, ay: [-u[0], -u[1]], lenX: height, lenY: width, ratio: height / width };
  }
  return { origin: tl, ax: u, ay: v, lenX: width, lenY: height, ratio: width / height };
}

function cropPoint(plan: CropPlan, fx: number, fy: number): Pt {
  return [
    plan.origin[0] + plan.ax[0] * fx * plan.lenX + plan.ay[0] * fy * plan.lenY,
    plan.origin[1] + plan.ax[1] * fx * plan.lenX + plan.ay[1] * fy * plan.lenY,
  ];
}

interface DecodedChar {
  readonly ch: string;
  /** 시간 축 위치 → 줄 시작부터의 비율 [0, 1] */
  readonly at: number;
  readonly p: number;
}

/** 한 행의 CTC greedy 디코딩: 연속 중복을 합치고 blank(0)를 뺀다 */
function ctcDecodeRow(data: Float32Array, rowOffset: number, steps: number, classes: number, logits: boolean, toFraction: (t: number) => number, charset: readonly string[]): DecodedChar[] {
  const out: DecodedChar[] = [];
  let prev = -1;
  for (let t = 0; t < steps; t++) {
    const base = rowOffset + t * classes;
    let best = 0;
    let bestValue = data[base]!;
    for (let c = 1; c < classes; c++) {
      const value = data[base + c]!;
      if (value > bestValue) {
        bestValue = value;
        best = c;
      }
    }
    if (best !== 0 && best !== prev) {
      let p = bestValue;
      if (logits) {
        let sum = 0;
        for (let c = 0; c < classes; c++) sum += Math.exp(data[base + c]! - bestValue);
        p = 1 / sum;
      }
      out.push({ ch: charset[best] ?? '', at: toFraction(t), p });
    }
    prev = best;
  }
  return out;
}

/**
 * 글줄 조각에서 잉크 사이 빈 세로 띠(띄어쓰기 후보)의 중심 위치 (출력 px).
 * PP-OCR rec는 좁은 띄어쓰기를 자주 빠뜨린다('1.목적:종이') → 잉크 간격이 줄 잉크 높이의 34% 이상이면 공백으로 본다.
 * 실측(scan-ko-en 픽스처): 낱말 안 간격(한글 음절 안 ㅇ|ㅣ 사이 포함)은 0.02~0.28, 띄어쓰기는 0.36~0.60로 둘로 갈린다.
 */
function inkGaps(input: Float32Array, offset: number, tensorW: number, outW: number): number[] {
  const plane = tensorW * REC_HEIGHT;
  const gray = new Float32Array(REC_HEIGHT * outW);
  const bins = new Uint32Array(64);
  for (let y = 0; y < REC_HEIGHT; y++) {
    for (let x = 0; x < outW; x++) {
      const i = offset + y * tensorW + x;
      const g = (input[i]! + input[i + plane]! + input[i + 2 * plane]!) / 3; // [-1, 1]
      gray[y * outW + x] = g;
      bins[Math.max(0, Math.min(63, Math.floor(((g + 1) / 2) * 64)))]!++;
    }
  }
  const percentile = (q: number) => {
    const target = q * gray.length;
    let acc = 0;
    for (let b = 0; b < 64; b++) {
      acc += bins[b]!;
      if (acc >= target) return (b + 0.5) / 32 - 1;
    }
    return 1;
  };
  const background = percentile(0.8);
  const ink = percentile(0.01);
  if (background - ink < 0.3) return []; // 대비가 너무 낮으면 판단하지 않는다
  const threshold = (background + ink) / 2;
  const colInk = new Uint16Array(outW);
  const rowInk = new Uint16Array(REC_HEIGHT);
  for (let y = 0; y < REC_HEIGHT; y++) {
    for (let x = 0; x < outW; x++) {
      if (gray[y * outW + x]! < threshold) {
        colInk[x]!++;
        rowInk[y]!++;
      }
    }
  }
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < REC_HEIGHT; y++) {
    if (rowInk[y]! >= 2) {
      if (top < 0) top = y;
      bottom = y;
    }
  }
  if (top < 0) return [];
  const minGap = 0.34 * (bottom - top + 1);
  const isInk = (x: number) => colInk[x]! >= 2; // 점 얼룩 하나는 잉크로 보지 않는다
  let first = 0;
  while (first < outW && !isInk(first)) first++;
  let last = outW - 1;
  while (last > first && !isInk(last)) last--;
  const gaps: number[] = [];
  let runStart = -1;
  for (let x = first; x <= last; x++) {
    if (!isInk(x)) {
      if (runStart < 0) runStart = x;
    } else if (runStart >= 0) {
      if (x - runStart >= minGap) gaps.push((runStart + x) / 2);
      runStart = -1;
    }
  }
  return gaps;
}

/** 앞에 공백을 두지 않는 문장 부호 · 뒤에 공백을 두지 않는 여는 괄호 */
const NO_SPACE_BEFORE = new Set([...'.,:;!?%)]}」』’”·…']);
const NO_SPACE_AFTER = new Set([...'([{「『‘“']);
const isDigit = (ch: string) => ch >= '0' && ch <= '9';

/**
 * 잉크 간격 위치에 공백이 없으면 끼워 넣는다 (양옆이 이미 공백이면 그대로).
 * 조판 규칙상 공백이 올 수 없는 자리(닫는 부호 앞, 여는 괄호 뒤, 숫자 사이 — 숫자 '1'은 옆 여백이 넓다)는 건너뛴다.
 */
function insertGapSpaces(chars: readonly DecodedChar[], gaps: readonly number[]): DecodedChar[] {
  if (gaps.length === 0 || chars.length < 2) return [...chars];
  const out: DecodedChar[] = [chars[0]!];
  let g = 0;
  for (let i = 1; i < chars.length; i++) {
    const prev = chars[i - 1]!;
    const next = chars[i]!;
    while (g < gaps.length && gaps[g]! <= prev.at) g++;
    const allowed = !NO_SPACE_BEFORE.has(next.ch) && !NO_SPACE_AFTER.has(prev.ch) && !(isDigit(prev.ch) && isDigit(next.ch));
    if (allowed && g < gaps.length && gaps[g]! < next.at && prev.ch !== ' ' && next.ch !== ' ') {
      out.push({ ch: ' ', at: gaps[g]!, p: 1 });
      while (g < gaps.length && gaps[g]! < next.at) g++;
    }
    out.push(next);
  }
  return out;
}

/** 확률(softmax 뒤)인지 로짓인지 앞부분 일부로 판단 */
function looksLikeLogits(data: Float32Array): boolean {
  const limit = Math.min(data.length, 50_000);
  for (let i = 0; i < limit; i++) {
    const v = data[i]!;
    if (v < -1e-4 || v > 1 + 1e-4) return true;
  }
  return false;
}

function buildLine(chars: readonly DecodedChar[], plan: CropPlan, img: RgbaImage, quad: Quad): OcrRawLine | null {
  // 앞뒤 공백 제거
  let first = 0;
  let last = chars.length - 1;
  while (first <= last && chars[first]!.ch.trim() === '') first++;
  while (last >= first && chars[last]!.ch.trim() === '') last--;
  if (first > last) return null;
  const kept = chars.slice(first, last + 1);
  const text = kept.map((c) => c.ch).join('').replace(/ {2,}/g, ' ');
  const score = kept.reduce((s, c) => s + c.p, 0) / kept.length;

  // 단어: 공백 문자의 시간 위치에서 줄을 나눈다 (첫 단어는 줄 시작부터, 마지막 단어는 줄 끝까지)
  const words: OcrRawWord[] = [];
  let current = '';
  let start = 0;
  const pushWord = (end: number) => {
    if (!current) return;
    const points = [cropPoint(plan, start, 0), cropPoint(plan, end, 0), cropPoint(plan, end, 1), cropPoint(plan, start, 1)];
    words.push({ text: current, box: quadBox(points, img.width, img.height) });
    current = '';
  };
  for (const c of kept) {
    if (c.ch === ' ') {
      if (current) {
        pushWord(c.at);
        start = c.at;
      }
      continue;
    }
    current += c.ch;
  }
  pushWord(1);
  return { text, score, box: quadBox(quad, img.width, img.height), words };
}

async function recognizeCrops(models: OcrModels, img: RgbaImage, quads: readonly Quad[], opts: OcrRecognizeOptions, hooks: RecognizeHooks): Promise<(OcrRawLine | null)[]> {
  const plans = quads.map(cropPlan);
  const order = plans.map((_, i) => i).sort((i, j) => plans[i]!.ratio - plans[j]!.ratio);
  const results: (OcrRawLine | null)[] = new Array(quads.length).fill(null);
  const batchSize = Math.max(1, opts.recBatchSize);
  hooks.onProgress?.('rec', 0, quads.length);
  for (let b = 0; b < order.length; b += batchSize) {
    if (hooks.isCancelled?.()) throw new OcrCancelledError();
    const ids = order.slice(b, b + batchSize);
    const maxRatio = Math.min(REC_MAX_RATIO, Math.max(REC_MIN_RATIO, ...ids.map((i) => plans[i]!.ratio)));
    const tensorW = Math.ceil(REC_HEIGHT * maxRatio);
    const itemSize = 3 * REC_HEIGHT * tensorW;
    const input = new Float32Array(ids.length * itemSize); // 0 = 정규화 뒤 회색 패딩 (PaddleOCR과 같음)
    const widths: number[] = [];
    const gapsOf: number[][] = [];
    ids.forEach((id, k) => {
      const plan = plans[id]!;
      const outW = Math.max(1, Math.min(tensorW, Math.ceil(REC_HEIGHT * plan.ratio)));
      widths.push(outW);
      const kx = plan.lenX / outW;
      const ky = plan.lenY / REC_HEIGHT;
      const map: Affine = [plan.ax[0] * kx, plan.ay[0] * ky, plan.origin[0], plan.ax[1] * kx, plan.ay[1] * ky, plan.origin[1]];
      sampleInto(img, input, k * itemSize, tensorW, REC_HEIGHT, outW, map, REC_NORM, superSampling(Math.max(kx, ky)));
      // 잉크 간격 (출력 px → 줄 시작부터의 비율)
      gapsOf.push(inkGaps(input, k * itemSize, tensorW, outW).map((x) => x / outW));
    });
    const feeds = { [models.rec.inputNames[0]!]: models.tensor(input, [ids.length, 3, REC_HEIGHT, tensorW]) };
    const output = (await models.rec.run(feeds))[models.rec.outputNames[0]!];
    if (!output) throw new Error('rec 출력이 없습니다.');
    const [, steps = 0, classes = 0] = output.dims;
    if (classes !== models.charset.length) {
      throw new Error(`문자 사전 크기(${models.charset.length})가 모델 출력(${classes})과 다릅니다. 모델·사전 파일을 다시 받으세요.`);
    }
    const data = output.data as Float32Array;
    const logits = looksLikeLogits(data);
    const stride = tensorW / steps;
    ids.forEach((id, k) => {
      const outW = widths[k]!;
      const decoded = ctcDecodeRow(data, k * steps * classes, steps, classes, logits, (t) => Math.min(1, ((t + 0.5) * stride) / outW), models.charset);
      const chars = insertGapSpaces(decoded, gapsOf[k]!);
      const line = buildLine(chars, plans[id]!, img, quads[id]!);
      results[id] = line && line.score >= opts.dropScore ? line : null;
    });
    hooks.onProgress?.('rec', Math.min(quads.length, b + ids.length), quads.length);
  }
  return results;
}

/* ── 진입점 ───────────────────────────────────────────────────── */

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export async function recognizeImage(models: OcrModels, img: RgbaImage, opts: OcrRecognizeOptions, hooks: RecognizeHooks = {}): Promise<RecognizeResult> {
  if (hooks.isCancelled?.()) throw new OcrCancelledError();
  const t0 = now();
  hooks.onProgress?.('det', 0, 1);
  const boxes = sortReadingOrder(await detect(models, img, opts));
  hooks.onProgress?.('det', 1, 1);
  const t1 = now();
  if (hooks.isCancelled?.()) throw new OcrCancelledError();
  const recognized = boxes.length > 0 ? await recognizeCrops(models, img, boxes.map((b) => b.quad), opts, hooks) : [];
  const lines = recognized.filter((line): line is OcrRawLine => line !== null);
  return { lines, timingsMs: { det: Math.round(t1 - t0), rec: Math.round(now() - t1) } };
}

/** 세션이 실제로 추론까지 되는지 아주 작은 입력으로 확인 (WebGPU는 생성은 되고 실행에서 실패하는 경우가 있다) */
export async function warmUp(models: OcrModels): Promise<void> {
  const det = models.tensor(new Float32Array(3 * 64 * 64), [1, 3, 64, 64]);
  await models.det.run({ [models.det.inputNames[0]!]: det });
  const rec = models.tensor(new Float32Array(3 * REC_HEIGHT * 64), [1, 3, REC_HEIGHT, 64]);
  const out = (await models.rec.run({ [models.rec.inputNames[0]!]: rec }))[models.rec.outputNames[0]!];
  const classes = out?.dims[2];
  if (classes !== models.charset.length) {
    throw new Error(`문자 사전 크기(${models.charset.length})가 모델 출력(${String(classes)})과 다릅니다.`);
  }
}
