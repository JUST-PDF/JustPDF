/** 로컬 파일 경로 비교 — Windows 경로는 대소문자·구분자(\ /)·끝 구분자를 가리지 않는다 */
export function isSamePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  return norm(a) === norm(b);
}
