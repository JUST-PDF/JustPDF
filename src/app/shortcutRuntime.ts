/**
 * 단축키 런타임: 레지스트리(shortcuts.ts) + 사용자 변경분(useSettingsStore.shortcuts) → 지금 유효한 키
 *
 * - 해석 결과는 변경분 객체가 바뀔 때만 다시 계산한다 (setShortcuts는 항상 새 객체로 교체).
 * - 디스패처·발표 화면은 키를 누를 때마다 getResolvedShortcuts()로 읽으므로 설정을 바꾸면 즉시 반영된다.
 * - 툴팁·라벨은 useShortcutLabel(id)로 구독 → 설정에서 키를 바꾸면 리본·빠른 실행·메뉴 툴팁이 바로 갱신된다.
 */
import { useMemo } from 'react';
import { detectPlatformKind } from '../services/platform';
import { useSettingsStore } from '../store/settings';
import type { CommandId, FormatOptions, PlatformKind, ResolvedShortcuts, ShortcutOverrides } from './shortcuts';
import { formatKeys, keysOf, resolveShortcuts } from './shortcuts';

export const SHORTCUT_PLATFORM: PlatformKind = detectPlatformKind();

/** macOS(웹)에서는 Ctrl 대신 ⌘로 표기 (comboOf는 Ctrl·⌘를 같은 mod로 읽는다) */
function detectMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

export const SHORTCUT_FORMAT: FormatOptions = { mac: detectMac() };

let cache: { overrides: ShortcutOverrides; resolved: ResolvedShortcuts } | null = null;

function resolvedFor(overrides: ShortcutOverrides): ResolvedShortcuts {
  if (cache?.overrides !== overrides) cache = { overrides, resolved: resolveShortcuts(SHORTCUT_PLATFORM, overrides) };
  return cache.resolved;
}

/** 지금 유효한 단축키 (스토어 밖: 디스패처·발표 화면) */
export function getResolvedShortcuts(): ResolvedShortcuts {
  return resolvedFor(useSettingsStore.getState().shortcuts);
}

export interface ShortcutLabelOptions {
  /** 대표 키(첫 키)만 */
  readonly primaryOnly?: boolean;
}

function labelOf(resolved: ResolvedShortcuts, id: CommandId, options: ShortcutLabelOptions): string {
  const keys = keysOf(resolved, id);
  return formatKeys(options.primaryOnly ? keys.slice(0, 1) : keys, SHORTCUT_FORMAT);
}

/** 툴팁·도움말 표기 ('F5 · Ctrl+L'). 키가 없으면(해제) 빈 문자열 */
export function formatShortcut(id: CommandId, options: ShortcutLabelOptions = {}): string {
  return labelOf(getResolvedShortcuts(), id, options);
}

/** React: 지금 유효한 단축키 (설정을 바꾸면 다시 그린다) */
export function useResolvedShortcuts(): ResolvedShortcuts {
  const overrides = useSettingsStore((s) => s.shortcuts);
  return resolvedFor(overrides);
}

/** 명령 하나 또는 여러 개 (예: 손 도구 = ['tool.hand', 'tool.spaceHand'] → 'H · Space') */
export type ShortcutCommandRef = CommandId | readonly CommandId[];

/** React: 툴팁 표기 (설정을 바꾸면 즉시 갱신). 해제된 명령은 빠진다 */
export function useShortcutLabel(ref: ShortcutCommandRef | undefined, options: ShortcutLabelOptions = {}): string {
  const resolved = useResolvedShortcuts();
  const primaryOnly = options.primaryOnly === true;
  const ids = ref === undefined ? '' : typeof ref === 'string' ? ref : ref.join(',');
  return useMemo(
    () =>
      ids
        .split(',')
        .filter(Boolean)
        .map((id) => labelOf(resolved, id as CommandId, { primaryOnly }))
        .filter(Boolean)
        .join(' · '),
    [resolved, ids, primaryOnly],
  );
}
