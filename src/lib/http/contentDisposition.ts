/** 파일명 추출 유틸 (순수 함수, 서버 프록시와 클라이언트가 공유) */

export function sanitizeFileName(name: string): string | null {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 200) : null;
}

/** Content-Disposition의 filename*=UTF-8''… (RFC 5987) 우선, 없으면 filename="…" */
export function filenameFromContentDisposition(header: string | null | undefined): string | null {
  if (!header) return null;
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
  if (extended?.[2]) {
    try {
      return sanitizeFileName(decodeURIComponent(extended[2].trim().replace(/^"|"$/g, '')));
    } catch {
      // 잘못된 퍼센트 인코딩 → 일반 filename으로 폴백
    }
  }
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header);
  if (plain) {
    const value = plain[1] !== undefined ? plain[1].replace(/\\(.)/g, '$1') : (plain[2] ?? '').trim();
    return sanitizeFileName(value);
  }
  return null;
}

export function filenameFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const segment = parsed.pathname.split('/').filter(Boolean).pop();
    if (!segment) return null;
    try {
      return sanitizeFileName(decodeURIComponent(segment));
    } catch {
      return sanitizeFileName(segment);
    }
  } catch {
    return null;
  }
}

export function ensurePdfExtension(name: string): string {
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}
