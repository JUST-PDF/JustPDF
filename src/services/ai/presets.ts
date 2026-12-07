/**
 * AI 프리셋 — 한 번에 처리(direct)·Map·Reduce 단계별 지시문
 * 모든 지시문은 한국어로 답하게 하고, 근거 페이지를 [p.N] 형식으로 남기게 한다.
 */
import type { AiPresetId } from '../../store/contracts';

export interface AiPreset {
  readonly id: AiPresetId;
  readonly label: string;
  readonly description: string;
  /** 줄이지 않고 이어 붙이는 작업 (번역) */
  readonly concat: boolean;
  /** 사용자 질문이 필요한가 */
  readonly needsQuestion: boolean;
  /** 한 번에 처리할 때 지시문 (question = 사용자가 덧붙인 요청) */
  direct(question: string): string;
  /** Map: 청크 하나에 대한 지시문 */
  map(question: string, from: number, to: number): string;
  /** Reduce: 부분 결과들을 합치는 지시문 */
  reduce(question: string, final: boolean): string;
}

export const SYSTEM_PROMPT = [
  '당신은 PDF 문서를 읽고 돕는 어시스턴트입니다.',
  '문서 내용은 사용자 메시지의 <document> 안에 있으며, [p.N]은 원본 쪽 번호입니다.',
  '문서에 없는 사실을 지어내지 말고, 근거가 되는 쪽 번호를 [p.N] 형식으로 표시하세요.',
  '"***"로 표시된 부분은 사용자가 가린 내용이므로 추측하지 마세요.',
  '특별한 요청이 없으면 한국어 Markdown으로 답하세요.',
].join('\n');

const extra = (question: string) => (question.trim() ? `\n\n추가 요청: ${question.trim()}` : '');

export const AI_PRESETS: Record<AiPresetId, AiPreset> = {
  summary3: {
    id: 'summary3',
    label: '3줄 요약',
    description: '핵심을 세 문장으로',
    concat: false,
    needsQuestion: false,
    direct: (q) => `문서의 핵심을 정확히 3줄(각 한 문장, 번호 목록)로 요약하세요.${extra(q)}`,
    map: (q, a, b) => `아래는 문서의 일부(p.${a}–${b})입니다. 이 부분의 핵심 내용을 5개 이하의 불릿으로 근거 쪽 번호와 함께 정리하세요.${extra(q)}`,
    reduce: (q, final) =>
      final
        ? `아래는 문서 각 부분의 요약입니다. 이를 종합해 문서 전체의 핵심을 정확히 3줄(각 한 문장, 번호 목록)로 요약하세요.${extra(q)}`
        : '아래 부분 요약들을 중복 없이 합쳐, 근거 쪽 번호를 유지한 불릿 8개 이하로 정리하세요.',
  },
  structuredSummary: {
    id: 'structuredSummary',
    label: '구조화 요약',
    description: '개요·핵심·수치·할 일',
    concat: false,
    needsQuestion: false,
    direct: (q) =>
      `문서를 다음 형식으로 요약하세요.\n## 개요\n## 핵심 내용 (불릿)\n## 주요 수치·일정\n## 결론·할 일${extra(q)}`,
    map: (q, a, b) => `아래는 문서의 일부(p.${a}–${b})입니다. 핵심 내용·수치·일정·결론을 근거 쪽 번호와 함께 불릿으로 빠짐없이 정리하세요.${extra(q)}`,
    reduce: (q, final) =>
      final
        ? `아래는 문서 각 부분의 정리입니다. 이를 종합해 다음 형식으로 요약하세요.\n## 개요\n## 핵심 내용 (불릿)\n## 주요 수치·일정\n## 결론·할 일${extra(q)}`
        : '아래 부분 정리들을 중복 없이 합쳐, 근거 쪽 번호를 유지한 불릿으로 정리하세요.',
  },
  extractTablesMath: {
    id: 'extractTablesMath',
    label: '표·수식 추출',
    description: '표는 Markdown, 수식은 LaTeX',
    concat: true,
    needsQuestion: false,
    direct: (q) => `문서의 모든 표를 Markdown 표로, 수식을 LaTeX($…$ 또는 $$…$$)로 추출하세요. 각 항목 앞에 [p.N]을 붙이고, 없으면 "표·수식 없음"이라고 답하세요.${extra(q)}`,
    map: (q, a, b) =>
      `아래는 문서의 일부(p.${a}–${b})입니다. 이 부분의 모든 표를 Markdown 표로, 수식을 LaTeX로 추출하세요. 각 항목 앞에 [p.N]을 붙이고, 없으면 아무것도 출력하지 마세요.${extra(q)}`,
    reduce: () => '',
  },
  translateKo: {
    id: 'translateKo',
    label: '한국어 번역',
    description: '원문 구조를 살려 번역',
    concat: true,
    needsQuestion: false,
    direct: (q) => `문서를 자연스러운 한국어로 번역하세요. 제목·목록·표 구조와 [p.N] 표시는 그대로 유지하고, 이미 한국어인 부분은 그대로 두세요.${extra(q)}`,
    map: (q, a, b) => `아래는 문서의 일부(p.${a}–${b})입니다. 자연스러운 한국어로 번역하세요. 제목·목록·표 구조와 [p.N] 표시는 그대로 유지하고, 설명은 덧붙이지 마세요.${extra(q)}`,
    reduce: () => '',
  },
  freeQa: {
    id: 'freeQa',
    label: '자유 질문',
    description: '문서에 대해 묻기',
    concat: false,
    needsQuestion: true,
    direct: (q) => `다음 질문에 문서 내용만 근거로 답하세요. 근거 쪽 번호를 [p.N]으로 표시하고, 문서에 답이 없으면 그렇다고 말하세요.\n\n질문: ${q.trim()}`,
    map: (q, a, b) =>
      `아래는 문서의 일부(p.${a}–${b})입니다. 다음 질문과 관련된 내용만 근거 쪽 번호와 함께 불릿으로 뽑으세요. 관련 내용이 없으면 "관련 없음"이라고만 답하세요.\n\n질문: ${q.trim()}`,
    reduce: (q, final) =>
      final
        ? `아래는 문서 각 부분에서 뽑은 관련 내용입니다. 이를 근거로 질문에 답하세요. 근거 쪽 번호를 [p.N]으로 표시하고, 근거가 없으면 문서에 답이 없다고 말하세요.\n\n질문: ${q.trim()}`
        : `아래 발췌들을 중복 없이 합쳐, 질문과 관련된 내용만 근거 쪽 번호와 함께 불릿으로 정리하세요.\n\n질문: ${q.trim()}`,
  },
};

export const AI_PRESET_ORDER: readonly AiPresetId[] = ['summary3', 'structuredSummary', 'extractTablesMath', 'translateKo', 'freeQa'];

/** 지시문 + 시스템 프롬프트 토큰 상한 (계획용) */
export function presetPromptText(preset: AiPreset, question: string): string {
  return `${SYSTEM_PROMPT}\n${preset.direct(question)}\n${preset.map(question, 1, 1)}`;
}
