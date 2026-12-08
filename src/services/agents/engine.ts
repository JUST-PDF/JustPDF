/**
 * 통합 AI 편집 액션 엔진 (Phase 7) — 사이드 채팅(HTTP API·CLI)과 MCP가 함께 쓴다.
 *
 *  흐름: 해석(planActions) → 권한 모드(submitEdits) → 적용(applyPlan, commit 1회 = Ctrl+Z 1회)
 *   - 해석: 쪽 번호·글자를 지금 문서 기준으로 풀어 pageId 기반 작업 목록(EditPlan)을 만든다. 하나라도 틀리면 전체 거절.
 *   - read-only: 모든 쓰기(보기 이동 포함) 거절 / ask: 제안 카드(대기) / auto: 바로 적용 + 되돌리기 알림
 *   - 적용할 때 대상 쪽·주석이 그대로인지 다시 확인한다 (그 사이 사용자가 편집했으면 'stale').
 *  영구 마스킹 확정(평탄화)·디스크 저장(Ctrl+S)은 이 엔진에 도구가 없다 — 사용자만 실행한다.
 *  글자 위치는 locate.ts로 "AI에게 보이는 글"에서만 찾는다 (가린 글자를 떠볼 수 없게).
 */
import type { Draft } from 'immer';
import { getViewer } from '../../app/viewerRegistry';
import { buildSearchRegExp } from '../../lib/text/search';
import { useAgentEditsStore } from '../../store/agentEdits';
import type { DocTab, HistoryEntry } from '../../store/contracts';
import { maxZIndex } from '../../store/documents/annotationActions';
import { removePages, rotatePages } from '../../store/documents/operations';
import { invalidateSearch } from '../../store/documents/pageActions';
import { pageGeometry } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import type { Annotation, HighlightAnnotation, NoteAnnotation, RedactionAnnotation, SmartTextEditAnnotation, TextBoxAnnotation } from '../../types/annotations';
import type { AnnotationId, HexColor, PageId, TabId } from '../../types/brand';
import type { DocModel, PageRef } from '../../types/document';
import type { PdfRect } from '../../types/geometry';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { newId } from '../../lib/id';
import { documentSecrets } from '../ai/context';
import { noteDraft, redactionDraft, textBoxDraft } from '../annotations/factory';
import { buildSmartEditDraft, runForLine, runsFor } from '../annotations/smartEdit';
import type { Secret } from '../export/redaction';
import { effectiveOcr, ocrTextItems } from '../ocr/ocrResult';
import { documentRegistry } from '../pdf/DocumentRegistry';
import type { DisplayRect, EditAction, RedactionTarget, WriteToolName } from './actions';
import { EditInputError } from './actions';
import { clampDisplayRect, displayPointToPdf, displayRectToPdf, displaySize, displayTransform, documentRotation } from './geometry';
import type { LocatedText } from './locate';
import { locateOnPage, MAX_MATCHES_PER_PAGE } from './locate';

/* ── 타입 ─────────────────────────────────────────────────────────── */

export interface EditSource {
  readonly kind: 'chat' | 'mcp';
  /** 사람이 읽는 출처 (예: "AI 채팅 · Claude Code", "외부 연동(MCP)") */
  readonly label: string;
}

export type EditOp =
  /** 새 주석 (id는 미리 정함, zIndex·시각은 적용할 때) */
  | { readonly kind: 'add'; readonly annotation: Annotation }
  /** 이미 있는 본문 수정의 새 글 바꾸기 (before = 해석할 때의 글 — 그 사이 바뀌었으면 무효) */
  | { readonly kind: 'patchText'; readonly id: AnnotationId; readonly before: string; readonly newText: string }
  | { readonly kind: 'rotate'; readonly pageIds: readonly PageId[]; readonly degrees: 90 | 180 | 270 }
  | { readonly kind: 'reorder'; readonly order: readonly PageId[] }
  | { readonly kind: 'delete'; readonly pageIds: readonly PageId[] };

export interface PlannedChange {
  readonly tool: WriteToolName;
  /** 해석할 때의 쪽 번호 */
  readonly pages: readonly number[];
  readonly text: string;
  /** 전후 비교 (글자 수정·쪽 순서) */
  readonly before?: string;
  readonly after?: string;
}

export interface EditPlan {
  readonly tabId: TabId;
  readonly ops: readonly EditOp[];
  readonly changes: readonly PlannedChange[];
  /** 바뀌는 쪽 (해석할 때 문서 순서, 삭제할 쪽 포함) */
  readonly pageIds: readonly PageId[];
  /** 해석할 때의 쪽 순서 (적용 전 확인용) */
  readonly basePageOrder: readonly PageId[];
  /** Undo 목록 표시 */
  readonly label: string;
  /** 한 줄 요약 (알림·MCP 응답) */
  readonly summary: string;
}

export type SubmitResult =
  | { readonly status: 'rejected'; readonly message: string }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'pending_approval'; readonly proposalId: string; readonly summary: string; readonly tabId: TabId }
  | { readonly status: 'applied'; readonly proposalId: string; readonly summary: string; readonly tabId: TabId; readonly pagesChanged: number }
  | { readonly status: 'done'; readonly message: string };

export const READ_ONLY_MESSAGE = '읽기 전용 모드라 편집할 수 없습니다. PDF Studio의 AI 패널 위쪽이나 설정 > 외부 연동(MCP)에서 권한을 바꿀 수 있습니다.';

/** 한 번에 만들 수 있는 사각형·주석 상한 (지나치게 넓은 패턴 방지) */
const MAX_TOTAL_RECTS = 2000;
const AI_NOTE_COLOR = '#b197fc' as HexColor;

/* ── 해석 ─────────────────────────────────────────────────────────── */

interface ResolveContext {
  readonly tab: DocTab;
  readonly pages: readonly PageRef[];
  secrets: Promise<Secret[]> | null;
  rects: number;
}

function pageAt(ctx: ResolveContext, n: number, tool: string): PageRef {
  const page = ctx.pages[n - 1];
  if (!page) throw new EditInputError(`${tool}: ${n}쪽이 없습니다 (문서는 ${ctx.pages.length}쪽).`);
  return page;
}

function pageAnnotations(ctx: ResolveContext, pageId: PageId): Annotation[] {
  return Object.values(ctx.tab.model.annotations).filter((a) => a.pageId === pageId);
}

function secretsOf(ctx: ResolveContext): Promise<Secret[]> {
  ctx.secrets ??= documentSecrets(ctx.tab.model);
  return ctx.secrets;
}

/** 한 페이지에서 보이는 일치 (원본 글자 + 필요하면 OCR) */
async function locate(ctx: ResolveContext, page: PageRef, regExp: RegExp, ocr: boolean): Promise<LocatedText[]> {
  const items = page.content.kind === 'pdf' ? (await documentRegistry.textIndex(page.content.sourceId, page.content.pageIndex)).items : [];
  const annotations = pageAnnotations(ctx, page.id);
  const ocrResult = ctx.tab.model.ocr[page.id];
  const ocrItems = ocr && ocrResult ? ocrTextItems(effectiveOcr(ocrResult, annotations).lines, ocrResult.rotation) : null;
  const found = locateOnPage({ items, ocrItems, annotations, secrets: await secretsOf(ctx) }, regExp, { ocr });
  return found.slice(0, MAX_MATCHES_PER_PAGE);
}

function countRects(ctx: ResolveContext, n: number, tool: string): void {
  ctx.rects += n;
  if (ctx.rects > MAX_TOTAL_RECTS) throw new EditInputError(`${tool}: 대상이 너무 많습니다 (한 번에 사각형 ${MAX_TOTAL_RECTS}개까지).`);
}

function uniquePages(ctx: ResolveContext, numbers: readonly number[], tool: string): PageRef[] {
  const seen = new Set<number>();
  const out: PageRef[] = [];
  for (const n of numbers) {
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(pageAt(ctx, n, tool));
  }
  return out;
}

function displayToPdf(tab: DocTab, page: PageRef, rect: DisplayRect, tool: string): PdfRect {
  const geom = pageGeometry(tab, page);
  const size = displaySize(geom, page.rotation);
  const clamped = clampDisplayRect(rect, size);
  if (!clamped) throw new EditInputError(`${tool}: 사각형이 페이지(${size.width}×${size.height}pt) 밖에 있습니다.`);
  return displayRectToPdf(displayTransform(geom, page.rotation), clamped);
}

function quote(text: string, max = 40): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return `'${flat.length > max ? `${flat.slice(0, max)}…` : flat}'`;
}

/** 읽는 순서 (위 → 아래, 왼쪽 → 오른쪽): PDF 공간은 y가 위로 클수록 위 */
function readingOrder(a: PdfRect, b: PdfRect): number {
  const sameLine = Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)) < Math.min(a.height, b.height) * 0.5;
  return sameLine ? a.x - b.x : b.y + b.height - (a.y + a.height);
}

function singleLine(rects: readonly PdfRect[]): PdfRect | null {
  const first = rects[0];
  if (!first) return null;
  const cy = first.y + first.height / 2;
  if (!rects.every((r) => Math.abs(r.y + r.height / 2 - cy) < Math.max(1, first.height * 0.4))) return null;
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  return pdfRect(x0, y0, x1 - x0, y1 - y0);
}

function nthIndexOf(text: string, needle: string, n: number): number {
  let from = 0;
  for (let i = 0; i < n; i++) {
    const at = text.indexOf(needle, from);
    if (at < 0) return -1;
    if (i === n - 1) return at;
    from = at + needle.length;
  }
  return -1;
}

type EditCandidate =
  | { readonly kind: 'native'; readonly rect: PdfRect; readonly match: LocatedText }
  | { readonly kind: 'edit'; readonly rect: PdfRect; readonly annotation: SmartTextEditAnnotation; readonly nth: number };

async function resolveEditText(ctx: ResolveContext, action: Extract<EditAction, { tool: 'edit_text' }>, ops: EditOp[], changes: PlannedChange[]): Promise<PageId> {
  const tool = action.tool;
  const page = pageAt(ctx, action.page, tool);
  if (page.content.kind !== 'pdf') throw new EditInputError(`${tool}: ${action.page}쪽은 빈 페이지라 바꿀 본문이 없습니다.`);
  const regExp = buildSearchRegExp(action.targetText, { caseSensitive: true, wholeWord: false });
  if (!regExp) throw new EditInputError(`${tool}: targetText가 비어 있습니다.`);

  const candidates: EditCandidate[] = [];
  for (const match of await locate(ctx, page, regExp, false)) {
    candidates.push({ kind: 'native', rect: match.rects[0]!, match });
  }
  // 이미 본문 수정한 글(화면에 보이는 새 글) 안에서도 찾는다
  const needle = action.targetText.normalize('NFC');
  for (const a of pageAnnotations(ctx, page.id)) {
    if (a.type !== 'smartTextEdit' || a.hidden) continue;
    const text = a.newText.normalize('NFC');
    for (let nth = 1, at = text.indexOf(needle); at >= 0; nth++, at = text.indexOf(needle, at + needle.length)) {
      candidates.push({ kind: 'edit', rect: a.originalRect, annotation: a, nth });
    }
  }
  candidates.sort((a, b) => readingOrder(a.rect, b.rect));
  const occurrence = action.occurrence ?? 1;
  const target = candidates[occurrence - 1];
  if (!target) {
    const found = candidates.length;
    throw new EditInputError(
      found === 0
        ? `${tool}: ${action.page}쪽에서 ${quote(action.targetText)}을(를) 찾지 못했습니다. 글자가 이미지(스캔)이거나 가린 자리면 바꿀 수 없습니다.`
        : `${tool}: ${action.page}쪽에 ${quote(action.targetText)}이(가) ${found}곳뿐입니다 (occurrence ${occurrence}).`,
    );
  }

  if (target.kind === 'edit') {
    const before = target.annotation.newText;
    const normalized = before.normalize('NFC');
    const at = nthIndexOf(normalized, needle, target.nth);
    const after = `${normalized.slice(0, at)}${action.newText}${normalized.slice(at + needle.length)}`;
    ops.push({ kind: 'patchText', id: target.annotation.id, before, newText: after });
    changes.push({ tool, pages: [action.page], text: `${action.page}쪽 본문 수정 (이미 수정한 글)`, before, after });
    return page.id;
  }

  const line = singleLine(target.match.rects);
  if (!line) throw new EditInputError(`${tool}: ${quote(action.targetText)}이(가) 여러 줄에 걸쳐 있습니다. 줄마다 나눠 요청하세요.`);
  const { sourceId, pageIndex } = page.content;
  const run = runForLine(await runsFor(sourceId, pageIndex), line);
  if (run && run.angle !== 0) throw new EditInputError(`${tool}: 기울어진 글자는 바꿀 수 없습니다. 편집 도구(본문 수정)로 직접 클릭해 바꿔 주세요.`);
  const draft = await buildSmartEditDraft({ tab: ctx.tab, page, run, span: line, text: target.match.text, newText: action.newText, maskPadding: 0.5 });
  countRects(ctx, 1, tool);
  ops.push({ kind: 'add', annotation: draft });
  changes.push({ tool, pages: [action.page], text: `${action.page}쪽 본문 수정`, before: target.match.text, after: action.newText });
  return page.id;
}

/** 내용에 맞는 텍스트 상자 높이 어림 (글자 폭 ≈ 0.55em, 한글은 1em) */
function estimateTextHeight(content: string, width: number, fontSize: number, padding: number): number {
  const usable = Math.max(fontSize, width - padding * 2);
  let lines = 0;
  for (const raw of content.split('\n')) {
    let w = 0;
    for (const ch of raw) w += /[ᄀ-ᇿ㄰-㆏가-힯一-鿿]/u.test(ch) ? fontSize : fontSize * 0.55;
    lines += Math.max(1, Math.ceil(w / usable));
  }
  return lines * fontSize * 1.3 + padding * 2;
}

function resolveTextBox(ctx: ResolveContext, action: Extract<EditAction, { tool: 'add_text_box' }>, ops: EditOp[], changes: PlannedChange[]): PageId {
  const tool = action.tool;
  const page = pageAt(ctx, action.page, tool);
  const geom = pageGeometry(ctx.tab, page);
  const size = displaySize(geom, page.rotation);
  const base = useUiStore.getState().toolOptions.addText;
  const style = action.style ?? {};
  const options = {
    ...base,
    fontSize: style.fontSize ?? base.fontSize,
    color: (style.color ?? base.color) as HexColor,
    fill: style.background === undefined ? base.fill : (style.background as HexColor | null),
  };
  const width = action.rect?.width ?? Math.min(240, Math.max(60, size.width - 72));
  const height = Math.max(action.rect?.height ?? 0, estimateTextHeight(action.content, width, options.fontSize, 4));
  const display: DisplayRect = action.rect ? { ...action.rect, height } : { x: 36, y: 36, width, height };
  const rect = displayToPdf(ctx.tab, page, display, tool);
  const draft: TextBoxAnnotation = textBoxDraft(page.id, pdfPoint(rect.x, rect.y + rect.height), options, documentRotation(geom, page.rotation), rect);
  const annotation: TextBoxAnnotation = {
    ...draft,
    content: action.content,
    style: { ...draft.style, bold: style.bold ?? false, italic: style.italic ?? false },
  };
  countRects(ctx, 1, tool);
  ops.push({ kind: 'add', annotation });
  changes.push({ tool, pages: [action.page], text: `${action.page}쪽 텍스트 상자 추가`, after: action.content });
  return page.id;
}

async function resolveHighlight(ctx: ResolveContext, action: Extract<EditAction, { tool: 'add_highlight' }>, ops: EditOp[], changes: PlannedChange[]): Promise<PageId> {
  const tool = action.tool;
  const page = pageAt(ctx, action.page, tool);
  const toolOptions = useUiStore.getState().toolOptions[action.markup];
  const color = (action.color ?? toolOptions.color) as HexColor;
  const label = action.markup === 'highlight' ? '형광펜' : action.markup === 'underline' ? '밑줄' : '취소선';
  const make = (rects: PdfRect[], selectedText: string): HighlightAnnotation => ({
    id: newId.annotation(),
    type: 'highlight',
    pageId: page.id,
    zIndex: 0,
    opacity: toolOptions.opacity,
    createdAt: 0,
    updatedAt: 0,
    markup: action.markup,
    rects,
    color,
    selectedText,
    comment: null,
  });
  if (typeof action.textOrRects === 'string') {
    const regExp = buildSearchRegExp(action.textOrRects, { caseSensitive: false, wholeWord: false });
    if (!regExp) throw new EditInputError(`${tool}: 문구가 비어 있습니다.`);
    let matches = await locate(ctx, page, regExp, true);
    if (action.occurrence !== undefined) {
      const one = matches[action.occurrence - 1];
      if (!one) throw new EditInputError(`${tool}: ${action.page}쪽에 ${quote(action.textOrRects)}이(가) ${matches.length}곳뿐입니다 (occurrence ${action.occurrence}).`);
      matches = [one];
    }
    if (matches.length === 0) throw new EditInputError(`${tool}: ${action.page}쪽에서 ${quote(action.textOrRects)}을(를) 찾지 못했습니다.`);
    for (const match of matches) {
      countRects(ctx, match.rects.length, tool);
      ops.push({ kind: 'add', annotation: make([...match.rects], match.text) });
    }
    changes.push({ tool, pages: [action.page], text: `${action.page}쪽 ${label} ${matches.length}곳 ${quote(action.textOrRects)}` });
  } else {
    const rects = action.textOrRects.map((r) => displayToPdf(ctx.tab, page, r, tool));
    countRects(ctx, rects.length, tool);
    ops.push({ kind: 'add', annotation: make(rects, '') });
    changes.push({ tool, pages: [action.page], text: `${action.page}쪽 ${label} (영역 ${rects.length}개)` });
  }
  return page.id;
}

function resolveNote(ctx: ResolveContext, action: Extract<EditAction, { tool: 'add_sticky_note' }>, ops: EditOp[], changes: PlannedChange[]): PageId {
  const tool = action.tool;
  const page = pageAt(ctx, action.page, tool);
  const geom = pageGeometry(ctx.tab, page);
  const size = displaySize(geom, page.rotation);
  const x = Math.min(size.width - 10, Math.max(10, action.x ?? size.width - 28));
  const y = Math.min(size.height - 10, Math.max(10, action.y ?? 28));
  const at = displayPointToPdf(displayTransform(geom, page.rotation), x, y);
  const draft = noteDraft(page.id, at, AI_NOTE_COLOR);
  const annotation: NoteAnnotation = { ...draft, content: action.content, origin: 'ai', popupSize: { width: 320, height: 240 } };
  countRects(ctx, 1, tool);
  ops.push({ kind: 'add', annotation });
  changes.push({ tool, pages: [action.page], text: `${action.page}쪽 메모 추가`, after: action.content });
  return page.id;
}

async function resolveRedaction(ctx: ResolveContext, action: Extract<EditAction, { tool: 'mark_redaction' }>, ops: EditOp[], changes: PlannedChange[]): Promise<PageId[]> {
  const tool = action.tool;
  const scope = action.page !== undefined ? [pageAt(ctx, action.page, tool)] : [...ctx.pages];
  const numberOf = (page: PageRef) => ctx.pages.indexOf(page) + 1;
  const touched = new Set<PageId>();
  let total = 0;
  const add = (page: PageRef, rects: PdfRect[], source: RedactionAnnotation['source'], matchedText: string | null) => {
    countRects(ctx, rects.length, tool);
    const draft = redactionDraft(page.id, rects, source, matchedText) as Omit<RedactionAnnotation, 'id' | 'zIndex' | 'createdAt' | 'updatedAt'>;
    ops.push({ kind: 'add', annotation: { ...draft, id: newId.annotation(), zIndex: 0, createdAt: 0, updatedAt: 0 } as RedactionAnnotation });
    touched.add(page.id);
  };
  for (const target of action.targets as readonly RedactionTarget[]) {
    if ('rect' in target) {
      const page = scope[0]!;
      add(page, [displayToPdf(ctx.tab, page, target.rect, tool)], 'area', null);
      total += 1;
      changes.push({ tool, pages: [numberOf(page)], text: `${numberOf(page)}쪽 마스킹 표시 (영역)` });
      continue;
    }
    const regExp = 'text' in target ? buildSearchRegExp(target.text, { caseSensitive: false, wholeWord: false }) : new RegExp(target.pattern, 'giu');
    if (!regExp) continue;
    const pagesHit: number[] = [];
    let count = 0;
    for (const page of scope) {
      const matches = await locate(ctx, page, regExp, true);
      if (matches.length === 0) continue;
      pagesHit.push(numberOf(page));
      count += matches.length;
      if ('text' in target) {
        add(page, matches.flatMap((m) => [...m.rects]), 'search', target.text);
      } else {
        // 패턴: 찾은 문구마다 따로 — 그 문구가 다른 곳에 남아도 AI 문맥·Leak Guard가 '***'로 다룬다
        const byText = new Map<string, PdfRect[]>();
        for (const m of matches) byText.set(m.text, [...(byText.get(m.text) ?? []), ...m.rects]);
        for (const [text, rects] of byText) add(page, rects, 'search', text);
      }
    }
    total += count;
    if (count > 0) {
      const what = 'text' in target ? quote(target.text) : `패턴 /${target.pattern.slice(0, 40)}/`;
      changes.push({ tool, pages: pagesHit, text: `${pagesHit.length === 1 ? `${pagesHit[0]}쪽` : `${pagesHit.length}개 쪽`} 마스킹 표시 ${count}곳 ${what}` });
    }
  }
  if (total === 0) throw new EditInputError(`${tool}: 가릴 대상을 찾지 못했습니다.`);
  return [...touched];
}

/**
 * 액션들 → 작업 목록 (한 탭). 하나라도 틀리면 EditInputError (아무것도 바꾸지 않는다).
 * 쪽 번호는 모두 "지금 문서" 기준이다 (같은 묶음 안에서 앞 액션이 쪽을 지워도 번호가 밀리지 않는다).
 */
export async function planActions(tab: DocTab, actions: readonly EditAction[]): Promise<EditPlan> {
  const ctx: ResolveContext = { tab, pages: tab.model.pages, secrets: null, rects: 0 };
  const ops: EditOp[] = [];
  const changes: PlannedChange[] = [];
  const touched = new Set<PageId>();
  const structure: EditOp[] = [];
  let reorder: EditOp | null = null;
  const deleted = new Set<PageId>();

  for (const action of actions) {
    switch (action.tool) {
      case 'edit_text':
        touched.add(await resolveEditText(ctx, action, ops, changes));
        break;
      case 'add_text_box':
        touched.add(resolveTextBox(ctx, action, ops, changes));
        break;
      case 'add_highlight':
        touched.add(await resolveHighlight(ctx, action, ops, changes));
        break;
      case 'add_sticky_note':
        touched.add(resolveNote(ctx, action, ops, changes));
        break;
      case 'mark_redaction':
        for (const id of await resolveRedaction(ctx, action, ops, changes)) touched.add(id);
        break;
      case 'rotate_pages': {
        const pages = uniquePages(ctx, action.pages, action.tool);
        structure.push({ kind: 'rotate', pageIds: pages.map((p) => p.id), degrees: action.degrees });
        for (const p of pages) touched.add(p.id);
        const numbers = pages.map((p) => ctx.pages.indexOf(p) + 1);
        changes.push({ tool: action.tool, pages: numbers, text: `${pageListLabel(numbers)} ${action.degrees}° 회전` });
        break;
      }
      case 'reorder_pages': {
        if (reorder) throw new EditInputError('reorder_pages: 한 번에 한 번만 순서를 바꿀 수 있습니다.');
        const n = ctx.pages.length;
        const seen = new Set(action.newOrder);
        if (action.newOrder.length !== n || seen.size !== n || action.newOrder.some((v) => v > n)) {
          throw new EditInputError(`reorder_pages: newOrder는 1~${n}을 한 번씩 모두 담아야 합니다.`);
        }
        const order = action.newOrder.map((v) => ctx.pages[v - 1]!.id);
        reorder = { kind: 'reorder', order };
        const moved = action.newOrder.filter((v, i) => v !== i + 1);
        for (const v of moved) touched.add(ctx.pages[v - 1]!.id);
        changes.push({
          tool: action.tool,
          pages: moved,
          text: moved.length === 0 ? '쪽 순서 그대로' : `쪽 순서 변경 (${moved.length}쪽 이동)`,
          before: ctx.pages.map((_, i) => i + 1).join(' '),
          after: action.newOrder.join(' '),
        });
        break;
      }
      case 'delete_pages': {
        const pages = uniquePages(ctx, action.pages, action.tool);
        for (const p of pages) deleted.add(p.id);
        if (deleted.size >= ctx.pages.length) throw new EditInputError('delete_pages: 모든 쪽을 지울 수는 없습니다. 최소 한 쪽은 남아야 합니다.');
        structure.push({ kind: 'delete', pageIds: pages.map((p) => p.id) });
        for (const p of pages) touched.add(p.id);
        const numbers = pages.map((p) => ctx.pages.indexOf(p) + 1);
        changes.push({ tool: action.tool, pages: numbers, text: `${pageListLabel(numbers)} 삭제` });
        break;
      }
      case 'jump_to_page':
        throw new EditInputError('jump_to_page는 편집 묶음에 넣을 수 없습니다.');
    }
  }

  // 같은 묶음에서 지울 쪽에 주석을 더하면 의미가 없다
  for (const op of ops) {
    const pageId = op.kind === 'add' ? op.annotation.pageId : null;
    if (pageId && deleted.has(pageId)) throw new EditInputError('같은 요청에서 지울 쪽에 주석·수정을 더할 수 없습니다.');
  }
  // 적용 순서: 주석 → 회전 → 순서 → 삭제 (번호는 이미 pageId로 풀었다)
  const ordered: EditOp[] = [
    ...ops,
    ...structure.filter((op) => op.kind === 'rotate'),
    ...(reorder ? [reorder] : []),
    ...structure.filter((op) => op.kind === 'delete'),
  ];
  if (ordered.length === 0) throw new EditInputError('바꿀 내용이 없습니다.');
  const pageIds = ctx.pages.filter((p) => touched.has(p.id)).map((p) => p.id);
  return {
    tabId: tab.id,
    ops: ordered,
    changes,
    pageIds,
    basePageOrder: ctx.pages.map((p) => p.id),
    label: `AI 편집: ${shortLabel(changes)}`,
    summary: changes.map((c) => c.text).join(', '),
  };
}

function pageListLabel(numbers: readonly number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b);
  const shown = sorted.slice(0, 6).join(', ');
  return sorted.length > 6 ? `${shown} 외 ${sorted.length - 6}쪽` : `${shown}쪽`;
}

const TOOL_LABEL: Record<WriteToolName, string> = {
  edit_text: '본문 수정',
  add_text_box: '텍스트 상자',
  add_highlight: '마크업',
  add_sticky_note: '메모',
  rotate_pages: '회전',
  reorder_pages: '순서',
  delete_pages: '쪽 삭제',
  mark_redaction: '마스킹 표시',
  jump_to_page: '이동',
};

function shortLabel(changes: readonly PlannedChange[]): string {
  const counts = new Map<WriteToolName, number>();
  for (const c of changes) counts.set(c.tool, (counts.get(c.tool) ?? 0) + 1);
  return [...counts].map(([tool, n]) => (n > 1 ? `${TOOL_LABEL[tool]} ${n}` : TOOL_LABEL[tool])).join(' · ');
}

/* ── 적용 ─────────────────────────────────────────────────────────── */

/** 작업 목록을 모델 초안에 적용 (commit 레시피·미리 보기 공용, 순수) */
export function applyOps(draft: Draft<DocModel>, ops: readonly EditOp[], now: number): void {
  for (const op of ops) {
    switch (op.kind) {
      case 'add': {
        const zIndex = maxZIndex(draft.annotations as Record<string, Annotation>, op.annotation.pageId) + 1;
        draft.annotations[op.annotation.id] = { ...op.annotation, zIndex, createdAt: now, updatedAt: now } as Draft<Annotation>;
        break;
      }
      case 'patchText': {
        const current = draft.annotations[op.id];
        if (current?.type === 'smartTextEdit') {
          current.newText = op.newText;
          current.updatedAt = now;
        }
        break;
      }
      case 'rotate':
        rotatePages(draft, op.pageIds, op.degrees);
        break;
      case 'reorder': {
        const byId = new Map(draft.pages.map((p) => [p.id, p] as const));
        const next = op.order.map((id) => byId.get(id)).filter((p): p is NonNullable<typeof p> => p !== undefined);
        if (next.length === draft.pages.length) draft.pages = next;
        break;
      }
      case 'delete':
        removePages(draft, op.pageIds);
        break;
    }
  }
}

/** 해석 이후 문서가 바뀌어 적용할 수 없으면 사유 (괜찮으면 null) */
export function staleReason(tab: DocTab, plan: EditPlan): string | null {
  const pageIds = new Set(tab.model.pages.map((p) => p.id));
  for (const op of plan.ops) {
    switch (op.kind) {
      case 'add':
        if (!pageIds.has(op.annotation.pageId)) return '대상 쪽이 이미 지워졌습니다.';
        break;
      case 'patchText': {
        const current = tab.model.annotations[op.id];
        if (current?.type !== 'smartTextEdit' || current.newText !== op.before) return '대상 본문 수정이 그 사이 바뀌었습니다.';
        break;
      }
      case 'rotate':
        if (op.pageIds.some((id) => !pageIds.has(id))) return '대상 쪽이 이미 지워졌습니다.';
        break;
      case 'reorder':
        if (op.order.length !== pageIds.size || op.order.some((id) => !pageIds.has(id))) return '그 사이 쪽이 추가·삭제되어 순서를 바꿀 수 없습니다.';
        break;
      case 'delete': {
        if (op.pageIds.some((id) => !pageIds.has(id))) return '대상 쪽이 이미 지워졌습니다.';
        if (op.pageIds.length >= pageIds.size) return '모든 쪽을 지울 수는 없습니다.';
        break;
      }
    }
  }
  return null;
}

export interface ApplyResult {
  readonly ok: boolean;
  readonly message: string | null;
  /** 이 편집의 히스토리 항목 (되돌리기 버튼이 맨 위인지 확인) */
  readonly entry: HistoryEntry | null;
  readonly pagesChanged: number;
}

/** 작업 목록 → commit 1회 (Undo 1회로 통째로 되돌아간다) */
export function applyPlan(plan: EditPlan): ApplyResult {
  const store = useDocumentsStore.getState();
  const tab = store.tabs[plan.tabId];
  if (!tab || tab.status.kind !== 'ready') return { ok: false, message: '문서 탭이 닫혔습니다.', entry: null, pagesChanged: 0 };
  const reason = staleReason(tab, plan);
  if (reason) return { ok: false, message: `문서가 바뀌어 적용할 수 없습니다: ${reason}`, entry: null, pagesChanged: 0 };

  const removed = new Set(plan.ops.flatMap((op) => (op.kind === 'delete' ? op.pageIds : [])));
  const structural = plan.ops.some((op) => op.kind === 'rotate' || op.kind === 'reorder' || op.kind === 'delete');
  const before = tab.history.past.length;
  store.commit(plan.tabId, plan.label, (draft) => applyOps(draft, plan.ops, Date.now()));
  const after = useDocumentsStore.getState().tabs[plan.tabId];
  const entry = after && after.history.past.length > before ? (after.history.past[after.history.past.length - 1] ?? null) : null;

  if (removed.size > 0 && after) {
    // 현재 쪽이 지워졌으면 가장 가까운 남은 쪽으로, 지운 쪽의 선택은 비운다
    const currentIndex = tab.model.pages.findIndex((p) => p.id === tab.view.currentPageId);
    const survivors = tab.model.pages.filter((p) => !removed.has(p.id));
    const nextCurrent =
      tab.view.currentPageId && !removed.has(tab.view.currentPageId)
        ? tab.view.currentPageId
        : ((tab.model.pages.slice(Math.max(0, currentIndex)).find((p) => !removed.has(p.id)) ?? survivors[survivors.length - 1])?.id ?? null);
    store.setSelection(plan.tabId, {
      pageIds: [],
      annotationIds: tab.selection.annotationIds.filter((id) => !removed.has(tab.model.annotations[id]?.pageId as PageId)),
    });
    store.setView(plan.tabId, { currentPageId: nextCurrent });
  }
  if (structural) invalidateSearch(plan.tabId);
  return { ok: true, message: null, entry, pagesChanged: plan.pageIds.length };
}

/** 자동 적용 알림의 [방금 편집 되돌리기]: 그 편집이 히스토리 맨 위일 때만 */
export function undoAiEdit(tabId: TabId, entry: HistoryEntry): void {
  const store = useDocumentsStore.getState();
  const tab = store.tabs[tabId];
  const ui = useUiStore.getState();
  if (!tab) return;
  if (tab.history.past[tab.history.past.length - 1] !== entry) {
    ui.pushToast({ level: 'warning', message: '그 뒤에 다른 편집이 있어 바로 되돌리지 않았습니다. Ctrl+Z로 차례로 되돌리세요.' });
    return;
  }
  store.undo(tabId);
  ui.pushToast({ level: 'info', message: 'AI 편집을 되돌렸습니다. (다시 실행: Ctrl+Y)' });
}

/* ── 권한 모드 · 제출 ─────────────────────────────────────────────── */

export function resolveTab(tabId: string | undefined, fallback: TabId | null): DocTab {
  const { tabs, activeTabId } = useDocumentsStore.getState();
  const id = (tabId ?? fallback ?? activeTabId) as TabId | null;
  const tab = id ? tabs[id] : undefined;
  if (!tab) throw new EditInputError(tabId ? `열려 있는 문서 탭이 아닙니다: ${tabId.slice(0, 60)}` : '열려 있는 문서가 없습니다.');
  if (tab.status.kind !== 'ready') throw new EditInputError('문서를 아직 여는 중입니다. 잠시 뒤 다시 시도하세요.');
  return tab;
}

function jumpTo(tab: DocTab, page: number): string {
  if (page < 1 || page > tab.model.pages.length) throw new EditInputError(`jump_to_page: ${page}쪽이 없습니다 (문서는 ${tab.model.pages.length}쪽).`);
  const store = useDocumentsStore.getState();
  if (store.activeTabId !== tab.id) store.setActiveTab(tab.id);
  const pageId = tab.model.pages[page - 1]!.id;
  store.setView(tab.id, { currentPageId: pageId });
  // 탭을 막 바꿨으면 뷰어가 붙은 뒤에 스크롤
  const go = () => getViewer(tab.id)?.goToPage(page - 1);
  go();
  window.setTimeout(go, 120);
  return `${page}쪽으로 이동했습니다.`;
}

function newProposalId(): string {
  return `prop_${crypto.randomUUID()}`;
}

/**
 * 편집 요청 제출 — 지금 권한 모드대로 거절·제안·적용한다.
 * jump_to_page는 문서를 바꾸지 않는 보기 이동이라 ask에서도 바로 실행한다 (read-only는 거절).
 */
export async function submitEdits(request: { readonly source: EditSource; readonly defaultTabId: TabId | null; readonly actions: readonly EditAction[] }): Promise<SubmitResult> {
  const mode = useSettingsStore.getState().ai.editMode;
  if (mode === 'read-only') return { status: 'rejected', message: READ_ONLY_MESSAGE };
  if (request.actions.length === 0) return { status: 'error', message: '편집할 내용이 없습니다.' };
  try {
    const jumps = request.actions.filter((a): a is Extract<EditAction, { tool: 'jump_to_page' }> => a.tool === 'jump_to_page');
    const edits = request.actions.filter((a) => a.tool !== 'jump_to_page');
    const messages: string[] = [];

    let result: SubmitResult | null = null;
    if (edits.length > 0) {
      const tabs = new Set(edits.map((a) => resolveTab(a.tabId, request.defaultTabId).id));
      if (tabs.size > 1) return { status: 'error', message: '한 번에 한 문서만 편집할 수 있습니다.' };
      const tab = resolveTab(edits[0]!.tabId, request.defaultTabId);
      const plan = await planActions(tab, edits);
      const id = newProposalId();
      const ui = useUiStore.getState();
      if (mode === 'ask') {
        useAgentEditsStore.getState().add({ id, tabId: tab.id, source: request.source, createdAt: Date.now(), plan, summary: plan.summary, pageCount: plan.pageIds.length, status: 'pending', message: null });
        if (request.source.kind === 'mcp') {
          ui.pushToast({
            level: 'info',
            message: `${request.source.label}이(가) 편집을 제안했습니다: ${plan.summary}`,
            durationMs: 10_000,
            action: { label: '검토', run: () => reviewProposals(tab.id) },
          });
        }
        result = { status: 'pending_approval', proposalId: id, summary: plan.summary, tabId: tab.id };
      } else {
        const applied = applyPlan(plan);
        if (!applied.ok) return { status: 'error', message: applied.message ?? '적용하지 못했습니다.' };
        useAgentEditsStore.getState().add({ id, tabId: tab.id, source: request.source, createdAt: Date.now(), plan: null, summary: plan.summary, pageCount: applied.pagesChanged, status: 'applied', message: null });
        notifyApplied(tab.id, applied);
        result = { status: 'applied', proposalId: id, summary: plan.summary, tabId: tab.id, pagesChanged: applied.pagesChanged };
      }
    }
    for (const jump of jumps) messages.push(jumpTo(resolveTab(jump.tabId, request.defaultTabId), jump.page));
    return result ?? { status: 'done', message: messages.join(' ') };
  } catch (error) {
    if (error instanceof EditInputError) return { status: 'error', message: error.message };
    return { status: 'error', message: error instanceof Error ? error.message : '편집 요청을 처리하지 못했습니다.' };
  }
}

function notifyApplied(tabId: TabId, applied: ApplyResult): void {
  const entry = applied.entry;
  useUiStore.getState().pushToast({
    level: 'success',
    message: `AI가 ${Math.max(1, applied.pagesChanged)}쪽을 수정했습니다.`,
    durationMs: 10_000,
    ...(entry ? { action: { label: '방금 편집 되돌리기 (Ctrl+Z)', run: () => undoAiEdit(tabId, entry) } } : {}),
  });
}

/** 제안 카드 [적용] */
export function acceptProposal(id: string): ApplyResult | null {
  const store = useAgentEditsStore.getState();
  const proposal = store.proposals[id];
  if (!proposal || proposal.status !== 'pending' || !proposal.plan) return null;
  const applied = applyPlan(proposal.plan);
  if (applied.ok) {
    store.settle(id, 'applied');
    useUiStore.getState().pushToast({ level: 'success', message: `AI 편집을 적용했습니다 (${Math.max(1, applied.pagesChanged)}쪽). Ctrl+Z로 한 번에 되돌릴 수 있습니다.` });
  } else {
    store.settle(id, 'stale', applied.message);
    useUiStore.getState().pushToast({ level: 'warning', message: applied.message ?? '적용하지 못했습니다.' });
  }
  return applied;
}

/** 제안 카드 [거절] */
export function rejectProposal(id: string): void {
  useAgentEditsStore.getState().settle(id, 'rejected');
}

/** 알림 [검토]: 그 탭으로 가서 AI 패널을 연다 */
export function reviewProposals(tabId: TabId): void {
  const docs = useDocumentsStore.getState();
  if (docs.tabs[tabId] && docs.activeTabId !== tabId) docs.setActiveTab(tabId);
  const ui = useUiStore.getState();
  if (!(ui.rightPanel.open && ui.rightPanel.panel === 'ai')) ui.toggleRightPanel('ai');
}
