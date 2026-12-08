import { describe, expect, it } from 'vitest';
import { defaultNeedles, findForbiddenPaths, separatorVariants, withPathForms } from './check-binary-paths.mjs';

const pad = (n) => Buffer.alloc(n, 0x41);
const bin = (...parts) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)));

describe('실행 파일 경로 위생 검사', () => {
  it('빌드 PC 경로를 대소문자·구분자(\\ · / · \\\\)와 상관없이 UTF-8에서 찾는다', () => {
    const buffer = bin(
      pad(10),
      'c:\\users\\runneradmin\\.cargo\\registry\\src\\x.rs',
      pad(10),
      'C:/Users/RunnerAdmin/.rustup/toolchains',
      pad(10),
      'C:\\\\Users\\\\runneradmin\\\\a.json',
    );
    const hits = findForbiddenPaths(buffer, ['C:\\Users\\runneradmin'], { anyUserProfile: false });
    expect(hits.map((h) => [h.encoding, h.kind])).toEqual([
      ['utf8', 'forbidden'],
      ['utf8', 'forbidden'],
      ['utf8', 'forbidden'],
    ]);
    expect(hits[0]?.context).toContain('runneradmin\\.cargo\\registry');
  });

  it('UTF-16LE(Windows 와이드 문자열)에서도 찾는다', () => {
    const buffer = bin(pad(9), Buffer.from('D:\\a\\JustPDF\\JustPDF\\src-tauri\\src\\lib.rs', 'utf16le'), pad(9));
    const hits = findForbiddenPaths(buffer, ['D:\\a\\JustPDF\\JustPDF'], { anyUserProfile: false });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ encoding: 'utf16le', kind: 'forbidden' });
    expect(hits[0]?.context).toContain('JustPDF\\src-tauri');
  });

  it('바꿔 넣은 중립 경로(/cargo · /justpdf)는 통과', () => {
    const buffer = bin(pad(4), '/cargo/registry/src/index.crates.io-1/serde-1.0/src/lib.rs', pad(4), '/justpdf/src-tauri/src/lib.rs');
    expect(findForbiddenPaths(buffer, ['C:\\Users\\runneradmin\\.cargo', 'D:\\a\\JustPDF\\JustPDF'])).toEqual([]);
  });

  it('그 밖의 X:\\Users\\… 모양은 참고(profile)로만 표시하고, 빌드 PC 경로와 겹치면 실패 쪽으로 센다', () => {
    const buffer = bin(pad(4), '(예: C:\\Users\\name\\.local\\bin\\claude.exe)', pad(4), 'C:\\Users\\runneradmin\\x');
    const hits = findForbiddenPaths(buffer, ['C:\\Users\\runneradmin']);
    expect(hits.map((h) => h.kind)).toEqual(['profile', 'forbidden']);
  });

  it('기본 경로: 홈·CARGO_HOME·RUSTUP_HOME·프로젝트 루트·TEMP·TMP·러너 폴더 (빈 값·짧은 값 제외, 끝 구분자 제거, 중복 제거)', () => {
    const needles = defaultNeedles(
      {
        USERPROFILE: 'C:\\Users\\runneradmin',
        CARGO_HOME: 'C:\\Users\\runneradmin\\.cargo\\',
        RUSTUP_HOME: 'C:\\Users\\runneradmin\\.rustup',
        TEMP: 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp',
        TMP: 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp',
        GITHUB_WORKSPACE: 'D:\\a\\JustPDF\\JustPDF',
        RUNNER_TEMP: 'D:\\a\\_temp',
        RUNNER_TOOL_CACHE: '',
      },
      'C:\\Users\\runneradmin',
      'D:\\a\\JustPDF\\JustPDF',
    );
    expect(needles).toEqual([
      'C:\\Users\\runneradmin',
      'C:\\Users\\runneradmin\\.cargo',
      'C:\\Users\\runneradmin\\.rustup',
      'D:\\a\\JustPDF\\JustPDF',
      'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp',
      'D:\\a\\_temp',
    ]);
    expect(separatorVariants('C:/Users/a')).toEqual(['C:\\Users\\a', 'C:/Users/a', 'C:\\\\Users\\\\a']);
  });

  it('8.3 짧은 이름: 홈의 짧은 이름(C:\\Users\\RUNNER~1)도 찾는 경로에 넣어, 러너 TEMP 아래 경로가 참고가 아니라 실패로 잡힌다', () => {
    const shortOf = (paths) => paths.map((p) => (p === 'C:\\Users\\runneradmin' ? 'C:\\Users\\RUNNER~1' : ''));
    const needles = withPathForms(['C:\\Users\\runneradmin', 'runneradmin', 'C:\\Users\\RUNNER~1\\'], shortOf);
    expect(needles).toContain('C:\\Users\\RUNNER~1');
    expect(needles).toContain('runneradmin');
    // 대소문자만 다른 중복 · 끝 구분자는 하나로
    expect(needles.filter((n) => n.toLowerCase() === 'c:\\users\\runner~1')).toHaveLength(1);

    const buffer = bin(pad(8), 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\cargo-build\\x.rs', pad(8));
    expect(findForbiddenPaths(buffer, ['C:\\Users\\runneradmin', 'runneradmin']).map((h) => h.kind)).toEqual(['profile']);
    expect(findForbiddenPaths(buffer, needles).map((h) => h.kind)).toEqual(['forbidden']);
  });
});
