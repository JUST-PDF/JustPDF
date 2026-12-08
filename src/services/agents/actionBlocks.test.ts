/**
 * 사이드 채팅 편집 액션 블록 (Phase 7)
 *  - ask·auto: 시스템 프롬프트에 편집 도구 설명을 넣는다 / read-only: 넣지 않는다
 *  - 답의 ```pdfstudio-actions``` 블록은 화면에서 떼고(작성 중에도 숨김), 내용은 검증해 액션으로 바꾼다
 */
import { describe, expect, it } from 'vitest';
import { editInstructions, extractActionBlocks, hideActionBlocks, parseActionBlocks } from './actionBlocks';

const ANSWER = ['2쪽의 연도를 2025년으로 바꾸겠습니다.', '', '```pdfstudio-actions', '[{"tool":"edit_text","page":2,"targetText":"2024년","newText":"2025년"}]', '```', ''].join('\n');

describe('extractActionBlocks', () => {
  it('닫힌 블록을 떼어 내고 내용을 돌려준다', () => {
    const { text, blocks } = extractActionBlocks(ANSWER);
    expect(text).toBe('2쪽의 연도를 2025년으로 바꾸겠습니다.');
    expect(blocks).toEqual(['[{"tool":"edit_text","page":2,"targetText":"2024년","newText":"2025년"}]\n']);
  });

  it('블록이 여러 개면 모두', () => {
    const { blocks } = extractActionBlocks(`${ANSWER}\n추가로\n\`\`\`pdfstudio-actions\n{"tool":"jump_to_page","page":2}\n\`\`\``);
    expect(blocks).toHaveLength(2);
  });

  it('닫히지 않은 블록(출력 한도 등)은 실행하지 않고 숨긴다', () => {
    const { text, blocks } = extractActionBlocks('설명\n```pdfstudio-actions\n[{"tool":"delete_pages","pa');
    expect(text).toBe('설명');
    expect(blocks).toEqual([]);
  });

  it('다른 코드 블록은 건드리지 않는다', () => {
    const answer = '예시:\n```json\n{"a":1}\n```\n끝';
    expect(extractActionBlocks(answer)).toEqual({ text: answer, blocks: [] });
  });
});

describe('hideActionBlocks (흘러 들어오는 중)', () => {
  it('작성 중인 블록은 자리 표시로 바꾼다', () => {
    expect(hideActionBlocks('바꾸겠습니다.\n```pdfstudio-actions\n[{"tool":"ed')).toBe('바꾸겠습니다.\n\n_(편집 제안 작성 중…)_');
  });

  it('블록이 없으면 그대로', () => {
    expect(hideActionBlocks('그냥 답')).toBe('그냥 답');
  });
});

describe('parseActionBlocks', () => {
  it('배열·객체 하나 모두 받는다', () => {
    const { actions, errors } = parseActionBlocks(['[{"tool":"rotate_pages","pages":[1],"degrees":90}]', '{"tool":"jump_to_page","page":1}']);
    expect(errors).toEqual([]);
    expect(actions.map((a) => a.tool)).toEqual(['rotate_pages', 'jump_to_page']);
  });

  it('JSON이 아니거나 형식이 틀리면 오류로 모은다', () => {
    const { actions, errors } = parseActionBlocks(['[{"tool":"rotate_pages"', '[{"tool":"rotate_pages","pages":[1],"degrees":45}]']);
    expect(actions).toEqual([]);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('JSON');
    expect(errors[1]).toContain('90·180·270');
  });

  it('한 블록에 50개를 넘으면 거절', () => {
    const many = JSON.stringify(Array.from({ length: 51 }, () => ({ tool: 'jump_to_page', page: 1 })));
    expect(parseActionBlocks([many]).errors[0]).toContain('50개');
  });
});

describe('editInstructions', () => {
  it('read-only는 편집 지시를 넣지 않는다', () => {
    expect(editInstructions('read-only')).toBe('');
  });

  it('ask·auto는 블록 형식·도구 목록·좌표 규칙과 저장·확정 불가 안내를 넣는다', () => {
    for (const mode of ['ask', 'auto'] as const) {
      const text = editInstructions(mode);
      expect(text).toContain('```pdfstudio-actions');
      expect(text).toContain('- edit_text(');
      expect(text).toContain('- mark_redaction(');
      expect(text).toContain('top-left');
      expect(text).toContain('영구 마스킹');
    }
    expect(editInstructions('ask')).toContain('확인한 뒤에 적용');
    expect(editInstructions('auto')).toContain('Ctrl+Z');
  });
});
