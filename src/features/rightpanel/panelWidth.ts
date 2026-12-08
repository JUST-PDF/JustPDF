/**
 * 오른쪽 패널(AI 어시스턴트·OCR) 너비 규칙 — 순수 함수
 *
 *  - 최소 300px, 최대 min(창 너비의 55%, 720px). 창이 아주 좁으면 최소값이 이긴다.
 *  - 저장 값(useUiStore.rightPanel.width → localStorage 'justpdf.ui.v1')은 사용자가 고른 너비 그대로 두고,
 *    그릴 때마다 지금 창 너비에 맞춰 다시 자른다 (창을 줄였다 다시 키우면 원래 너비로 돌아온다).
 */

export const RIGHT_PANEL_MIN_WIDTH = 300;
export const RIGHT_PANEL_MAX_WIDTH = 720;
export const RIGHT_PANEL_MAX_RATIO = 0.55;
export const RIGHT_PANEL_DEFAULT_WIDTH = 360;
/** 키보드(←·→)로 조절할 때 한 번에 바꾸는 폭 */
export const RIGHT_PANEL_KEY_STEP = 16;

/** 지금 창 너비에서 허용하는 최대 너비 */
export function maxRightPanelWidth(viewportWidth: number): number {
  const byRatio = Number.isFinite(viewportWidth) && viewportWidth > 0 ? Math.floor(viewportWidth * RIGHT_PANEL_MAX_RATIO) : RIGHT_PANEL_MAX_WIDTH;
  return Math.max(RIGHT_PANEL_MIN_WIDTH, Math.min(byRatio, RIGHT_PANEL_MAX_WIDTH));
}

/** 그릴 너비: [최소, 지금 창에서의 최대]로 자른 정수 (숫자가 아니면 기본값) */
export function clampRightPanelWidth(width: number, viewportWidth: number): number {
  const max = maxRightPanelWidth(viewportWidth);
  const value = Number.isFinite(width) ? width : RIGHT_PANEL_DEFAULT_WIDTH;
  return Math.round(Math.min(Math.max(value, RIGHT_PANEL_MIN_WIDTH), max));
}

/** 저장할 너비: 창 너비와 무관한 절대 범위 [300, 720]만 (저장 값이 깨졌으면 기본값) */
export function sanitizeRightPanelWidth(width: unknown): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) return RIGHT_PANEL_DEFAULT_WIDTH;
  return Math.round(Math.min(Math.max(width, RIGHT_PANEL_MIN_WIDTH), RIGHT_PANEL_MAX_WIDTH));
}

/** 왼쪽 가장자리를 끄는 동안의 너비: 왼쪽으로 끌수록 넓어진다 */
export function dragRightPanelWidth(startWidth: number, startX: number, currentX: number, viewportWidth: number): number {
  return clampRightPanelWidth(startWidth + (startX - currentX), viewportWidth);
}
