/**
 * AI 편집 액션 검증 (Phase 7) — 외부(AI 모델·MCP 클라이언트) 입력은 형식·범위를 모두 검사한다
 */
import { describe, expect, it } from 'vitest';
import { EditInputError, parseActionItem, parseEditAction, READ_TOOLS, TOOL_DEFINITIONS, WRITE_TOOLS, writeToolSummary } from './actions';
import toolCatalog from './tools.json';

describe('tools.json ↔ 파서', () => {
  it('도구 정의와 엔진의 도구 목록이 같다', () => {
    const writes = TOOL_DEFINITIONS.filter((t) => t.kind === 'write').map((t) => t.name);
    const reads = TOOL_DEFINITIONS.filter((t) => t.kind === 'read').map((t) => t.name);
    expect([...writes].sort()).toEqual([...WRITE_TOOLS].sort());
    expect([...reads].sort()).toEqual([...READ_TOOLS].sort());
  });

  it('모든 입력 스키마는 object이고 정의 밖 항목을 막는다', () => {
    for (const def of TOOL_DEFINITIONS) {
      expect(def.inputSchema.type).toBe('object');
      expect(def.inputSchema.additionalProperties).toBe(false);
      expect(def.description.length).toBeGreaterThan(10);
    }
  });

  it('$ref는 $defs 안의 정의만 가리킨다 (Rust가 펼쳐서 보낸다)', () => {
    const refs = JSON.stringify(toolCatalog).match(/"\$ref":"#\/\$defs\/([a-zA-Z]+)"/g) ?? [];
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      const name = ref.split('/').pop()!.replace('"', '');
      expect(Object.keys(toolCatalog.$defs)).toContain(name);
    }
  });

  it('채팅용 도구 요약에는 쓰기 도구만, tabId 없이', () => {
    const summary = writeToolSummary();
    for (const name of WRITE_TOOLS) expect(summary).toContain(`- ${name}(`);
    for (const name of READ_TOOLS) expect(summary).not.toContain(`- ${name}(`);
    expect(summary).not.toContain('tabId');
  });
});

describe('parseEditAction', () => {
  it('정상 입력', () => {
    expect(parseEditAction('edit_text', { page: 2, targetText: '2024', newText: '2025' })).toEqual({ tool: 'edit_text', page: 2, targetText: '2024', newText: '2025' });
    expect(parseEditAction('rotate_pages', { pages: [1, 3], degrees: 270, tabId: 'tab_1' })).toEqual({ tool: 'rotate_pages', tabId: 'tab_1', pages: [1, 3], degrees: 270 });
    expect(parseEditAction('add_highlight', { page: 1, markup: 'underline', textOrRects: [{ x: 1, y: 2, width: 3, height: 4 }], color: '#AABBCC' })).toEqual({
      tool: 'add_highlight',
      page: 1,
      markup: 'underline',
      textOrRects: [{ x: 1, y: 2, width: 3, height: 4 }],
      color: '#aabbcc',
    });
    expect(parseEditAction('mark_redaction', { targets: [{ text: '홍길동' }, { pattern: '\\d{6}-\\d{7}' }] })).toEqual({
      tool: 'mark_redaction',
      targets: [{ text: '홍길동' }, { pattern: '\\d{6}-\\d{7}' }],
    });
    expect(parseEditAction('add_text_box', { page: 1, content: '메모', style: { fontSize: 14, background: null, bold: true } })).toEqual({
      tool: 'add_text_box',
      page: 1,
      content: '메모',
      style: { fontSize: 14, bold: true, background: null },
    });
  });

  it.each([
    ['알 수 없는 도구', 'format_disk', {}, '알 수 없는 편집 도구'],
    ['정의 밖 항목', 'edit_text', { page: 1, targetText: 'a', newText: 'b', path: 'C:/x.pdf' }, '알 수 없는 항목 "path"'],
    ['쪽 번호 0', 'jump_to_page', { page: 0 }, '1 이상의 정수'],
    ['소수 쪽 번호', 'jump_to_page', { page: 1.5 }, '1 이상의 정수'],
    ['문자열 쪽 번호', 'delete_pages', { pages: ['1'] }, '1 이상의 정수'],
    ['빈 대상 글자', 'edit_text', { page: 1, targetText: '', newText: 'b' }, '비어 있습니다'],
    ['회전 각도', 'rotate_pages', { pages: [1], degrees: 45 }, '90·180·270'],
    ['색 형식', 'add_highlight', { page: 1, markup: 'highlight', textOrRects: 'a', color: 'red' }, '#RRGGBB'],
    ['마크업 종류', 'add_highlight', { page: 1, markup: 'squiggly', textOrRects: 'a' }, 'markup'],
    ['사각형 크기 0', 'add_text_box', { page: 1, content: 'a', rect: { x: 0, y: 0, width: 0, height: 5 } }, '0보다 커야'],
    ['사각형 항목', 'add_text_box', { page: 1, content: 'a', rect: { x: 0, y: 0, w: 1, h: 1 } }, '알 수 없는 항목'],
    ['잘못된 정규식', 'mark_redaction', { targets: [{ pattern: '(' }] }, '올바른 정규식'],
    ['대상 종류 둘', 'mark_redaction', { targets: [{ text: 'a', pattern: 'b' }] }, '하나만'],
    ['rect 대상에 page 없음', 'mark_redaction', { targets: [{ rect: { x: 1, y: 1, width: 5, height: 5 } }] }, 'page가 필요'],
    ['글자 크기 범위', 'add_text_box', { page: 1, content: 'a', style: { fontSize: 1000 } }, '4~144'],
    ['배열이 아닌 입력', 'jump_to_page', [1], '객체여야'],
  ])('%s → EditInputError', (_name, tool, args, message) => {
    expect(() => parseEditAction(tool, args)).toThrow(EditInputError);
    expect(() => parseEditAction(tool, args)).toThrow(message);
  });
});

describe('parseActionItem', () => {
  it('{"tool": …, …인자} 형식', () => {
    expect(parseActionItem({ tool: 'jump_to_page', page: 4 })).toEqual({ tool: 'jump_to_page', page: 4 });
  });

  it('tool 이름이 없으면 거절', () => {
    expect(() => parseActionItem({ page: 4 })).toThrow('"tool" 이름이 필요합니다');
    expect(() => parseActionItem('jump_to_page')).toThrow(EditInputError);
  });
});
