/** 파일 이름 확장자로 MIME 추정 (열기·드롭에서 브라우저/OS가 형식을 알려 주지 않을 때) */
export function guessMime(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const map: Record<string, string> = {
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    zip: 'application/zip',
  };
  return map[ext] ?? 'application/octet-stream';
}
