/**
 * @pdf-lib/fontkit TrueType 서브셋 버그 우회 — 내보낸 PDF에서 한글·영문 글리프가 사라지던 문제.
 *
 * 원인: TTFSubset은 서브셋 글리프 합계가 64KB 이하면 짧은 loca 형식(오프셋 ÷ 2, uint16)을 고른다.
 *       그런데 나눔고딕처럼 원본이 긴 loca 형식이면 글리프 길이가 홀수일 수 있고, 홀수 오프셋을
 *       2로 나누면 1바이트가 잘려 그 뒤 글리프가 모두 어긋난다 → 뷰어가 윤곽을 못 읽어 빈칸으로 그림
 *       (텍스트 추출은 ToUnicode로 되므로 추출 테스트만으로는 드러나지 않았다).
 * 해결: 서브셋의 loca를 항상 긴 형식(uint32, 실제 바이트 오프셋)으로 고정한다. 글리프당 2바이트 늘 뿐이다.
 *       loca.preEncode는 version이 이미 정해져 있으면 건너뛰므로, 첫 글리프를 넣을 때 version=1을 박아 둔다.
 */
import fontkit from '@pdf-lib/fontkit';

interface TtfSubsetInternals {
  loca?: { version?: number; offsets: number[] };
  _addGlyph?: (gid: number) => number;
}

let patched = false;

/**
 * 이 폰트로 만든 서브셋의 클래스(TTFSubset) 프로토타입에 한 번만 적용한다.
 * @returns 적용됐으면(또는 이미 적용돼 있으면) true, TrueType 서브셋이 아니면 false
 */
export function forceLongLocaInTtfSubsets(fontBytes: Uint8Array): boolean {
  if (patched) return true;
  const proto = Object.getPrototypeOf(fontkit.create(fontBytes).createSubset()) as TtfSubsetInternals;
  const original = proto._addGlyph;
  if (typeof original !== 'function') return false; // CFF 서브셋 등 loca가 없는 형식
  proto._addGlyph = function patchedAddGlyph(this: TtfSubsetInternals, gid: number): number {
    if (this.loca && this.loca.version == null) this.loca.version = 1;
    return original.call(this, gid);
  };
  patched = true;
  return true;
}
