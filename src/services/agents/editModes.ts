/**
 * AI 편집 권한 모드 (Phase 7) — AI 패널 위쪽·설정 > 외부 연동(MCP)·단축키(Ctrl+Shift+.)가 같은 값(settings.ai.editMode)을 바꾼다
 */
import type { AiEditMode } from '../../store/contracts';

export const EDIT_MODE_ORDER: readonly AiEditMode[] = ['read-only', 'ask', 'auto'];

export const EDIT_MODE_INFO: Readonly<Record<AiEditMode, { readonly label: string; readonly description: string }>> = {
  'read-only': { label: '읽기 전용', description: 'AI는 문서를 읽기만 합니다. 편집 요청은 모두 거절합니다.' },
  ask: { label: '확인 후 적용', description: 'AI의 편집은 제안 카드로 보여 주고, [적용]을 눌러야 문서에 들어갑니다.' },
  auto: { label: '자동 적용', description: 'AI의 편집을 바로 적용합니다. 알림의 [방금 편집 되돌리기] 또는 Ctrl+Z로 되돌릴 수 있습니다.' },
};

export function nextEditMode(mode: AiEditMode): AiEditMode {
  return EDIT_MODE_ORDER[(EDIT_MODE_ORDER.indexOf(mode) + 1) % EDIT_MODE_ORDER.length]!;
}
