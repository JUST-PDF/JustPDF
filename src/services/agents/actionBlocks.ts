/**
 * 사이드 채팅의 편집 액션 블록 (순수)
 *
 *  - 편집 권한이 ask·auto이고 호출 1회(direct)로 답하는 요청에만 시스템 프롬프트에 도구 설명(editInstructions)을 넣는다.
 *  - 모델은 답 끝에 ```pdfstudio-actions JSON 배열``` 블록을 쓴다. 블록은 답에서 떼어 엔진으로 넘기고, 화면에는 설명 글만 남긴다.
 *  - 흘러 들어오는 중에는 아직 닫히지 않은 블록도 숨긴다 (JSON 조각이 깜빡이지 않게).
 *  - read-only 모드는 설명을 넣지 않고, 블록이 와도 실행하지 않는다 (떼어 내고 안내만 남긴다).
 */
import type { AiEditMode } from '../../store/contracts';
import type { EditAction } from './actions';
import { COORDINATE_NOTE, EditInputError, parseActionItem, writeToolSummary } from './actions';

export const ACTION_FENCE = 'pdfstudio-actions';

const COMPLETE_BLOCK = /```pdfstudio-actions[^\n]*\n([\s\S]*?)```[ \t]*\n?/g;
const OPEN_BLOCK = /```pdfstudio-actions[\s\S]*$/;

/** 닫힌 블록을 떼어 낸다 → 남은 글 + 블록 내용들 */
export function extractActionBlocks(text: string): { text: string; blocks: string[] } {
  const blocks: string[] = [];
  const rest = text.replace(COMPLETE_BLOCK, (_, body: string) => {
    blocks.push(body);
    return '';
  });
  // 닫히지 않은 블록(출력 한도 등)도 실행하지 않고 숨긴다
  const unfinished = OPEN_BLOCK.test(rest);
  return { text: (unfinished ? rest.replace(OPEN_BLOCK, '') : rest).trimEnd(), blocks };
}

/** 스트리밍 표시용: 블록(작성 중 포함)을 숨기고 자리 표시 */
export function hideActionBlocks(text: string): string {
  if (!text.includes('```pdfstudio-actions')) return text;
  const { text: rest } = extractActionBlocks(text);
  return `${rest}\n\n_(편집 제안 작성 중…)_`;
}

/** 블록 내용(JSON 배열 또는 객체 하나) → 액션들. 형식 오류는 errors로 (실행하지 않음) */
export function parseActionBlocks(blocks: readonly string[]): { actions: EditAction[]; errors: string[] } {
  const actions: EditAction[] = [];
  const errors: string[] = [];
  for (const block of blocks) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(block.trim());
    } catch {
      errors.push('편집 블록이 올바른 JSON이 아닙니다.');
      continue;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    if (items.length > 50) {
      errors.push('편집 액션이 너무 많습니다 (한 번에 50개까지).');
      continue;
    }
    for (const item of items) {
      try {
        actions.push(parseActionItem(item));
      } catch (error) {
        errors.push(error instanceof EditInputError ? error.message : '편집 액션을 읽지 못했습니다.');
      }
    }
  }
  return { actions, errors };
}

/** 시스템 프롬프트에 덧붙이는 편집 도구 설명 (read-only면 빈 문자열) */
export function editInstructions(mode: AiEditMode): string {
  if (mode === 'read-only') return '';
  return [
    '',
    '## 문서 편집 도구',
    '사용자가 문서를 고치거나 표시해 달라고 요청한 경우에만, 답의 맨 끝에 아래 형식의 블록 하나로 편집 액션을 적으세요. 질문·요약·번역 요청에는 블록을 쓰지 마세요.',
    '```pdfstudio-actions',
    '[{"tool":"edit_text","page":3,"targetText":"2024년","newText":"2025년"}]',
    '```',
    `- ${mode === 'ask' ? '블록의 편집은 사용자가 확인한 뒤에 적용됩니다.' : '블록의 편집은 바로 적용되고 사용자가 Ctrl+Z로 되돌릴 수 있습니다.'} 블록 밖에는 무엇을 바꾸는지 한두 문장으로 설명하세요.`,
    '- page는 [p.N]의 N(지금 문서의 쪽 번호)입니다. targetText는 문서에 보이는 글자 그대로 적으세요.',
    `- 좌표: ${COORDINATE_NOTE}`,
    "- '***'로 가린 내용은 대상으로 삼지 마세요.",
    '- 파일 저장과 영구 마스킹(확정)은 도구가 없습니다. 사용자가 직접 합니다. 가려야 할 곳은 mark_redaction으로 표시만 제안하세요.',
    '도구 (?는 생략 가능):',
    writeToolSummary(),
  ].join('\n');
}
