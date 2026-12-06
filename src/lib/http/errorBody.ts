/**
 * API 오류 응답 본문에서 사람이 읽을 메시지를 뽑는다 (OpenAI 호환·Gemini·Mistral 등 형식 대응).
 * 예: {"error":{"message":"..."}} / {"error":"..."} / {"message":"..."} / {"detail":"..."}
 */
export function extractApiErrorMessage(body: string): string | null {
  const trimmed = body.trim();
  if (trimmed.length === 0) return null;
  try {
    const json: unknown = JSON.parse(trimmed);
    const pick = (value: unknown): string | null => {
      if (typeof value === 'string' && value.trim().length > 0) return value.trim();
      if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        return pick(record.message) ?? pick(record.error) ?? pick(record.detail) ?? null;
      }
      if (Array.isArray(value) && value.length > 0) return pick(value[0]);
      return null;
    };
    const candidate = Array.isArray(json) ? pick(json[0]) : pick(json);
    return candidate ? candidate.slice(0, 500) : null;
  } catch {
    return trimmed.startsWith('<') ? null : trimmed.slice(0, 500);
  }
}
