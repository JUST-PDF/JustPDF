import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { longPath, pathForms, samePath, shortPaths } from './windows-paths.mjs';

const isWindows = process.platform === 'win32';
const base = mkdtempSync(join(tmpdir(), 'windows-paths-'));
// 8글자가 넘는 이름이라야 8.3 짧은 이름(RUNNER~1 같은)이 따로 생긴다
const longDir = join(base, 'runneradmin-long-folder-name');
mkdirSync(longDir);
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('Windows 경로 표기 (8.3 짧은 이름 ↔ 긴 이름)', () => {
  it('samePath: 같은 폴더는 구분자 · 끝 구분자와 상관없이 같고, 다른 폴더는 다르다', () => {
    expect(samePath(longDir, `${longDir}${isWindows ? '\\' : '/'}`)).toBe(true);
    expect(samePath(longDir, base)).toBe(false);
    if (isWindows) expect(samePath(longDir, longDir.toUpperCase())).toBe(true);
  });

  it('없는 경로: longPath는 resolve 결과, shortPaths는 빈 값', () => {
    const missing = join(base, 'no-such-folder');
    expect(longPath(missing)).toBe(resolve(missing));
    expect(shortPaths([missing])).toEqual(['']);
    expect(shortPaths([])).toEqual([]);
    expect(shortPaths([longDir], 'linux')).toEqual(['']);
  }, 30_000); // PowerShell을 띄운다

  it('pathForms: 받은 표기 · 긴 이름 · 짧은 이름에서 빈 값과 똑같은 글자를 뺀다', () => {
    expect(pathForms(longDir)).toEqual([...new Set([resolve(longDir), realpathSync.native(longDir)])]);
    expect(pathForms(longDir, 'C:\\X\\RUNNER~1')).toContain('C:\\X\\RUNNER~1');
  });

  it.runIf(isWindows)('짧은 이름으로 받아도 긴 이름과 같은 폴더로 본다 (GitHub 러너의 TEMP = C:\\Users\\RUNNER~1\\…)', () => {
    const [short] = shortPaths([longDir]);
    expect(short).not.toBe('');
    // 볼륨에서 8.3 이름이 꺼져 있으면 짧은 이름이 긴 이름과 같다 — 그래도 아래는 성립해야 한다
    expect(samePath(short, longDir)).toBe(true);
    expect(longPath(short).toLowerCase()).toBe(realpathSync.native(longDir).toLowerCase());
    if (short.toLowerCase() !== resolve(longDir).toLowerCase()) {
      expect(short).toMatch(/~\d/);
      expect(pathForms(longDir, short)).toHaveLength(2 + (resolve(longDir) === realpathSync.native(longDir) ? 0 : 1));
    }
  }, 30_000);
});
