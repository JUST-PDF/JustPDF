/**
 * 사용자가 붙여 넣은 주소를 "PDF를 직접 내려받는 주소"로 정규화한다 (순수 함수).
 * 흔한 논문·저장소 링크는 PDF 주소로 자동 변환을 시도한다.
 */
export interface NormalizedPdfUrl {
  readonly url: string;
  /** 의미 있는 변환이 일어났을 때 사용자에게 보여줄 설명 */
  readonly reason: string | null;
}

const LOCAL_HOST_PATTERN = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

function withScheme(raw: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /^(blob|data):/i.test(raw)) return raw;
  return LOCAL_HOST_PATTERN.test(raw) ? `http://${raw}` : `https://${raw}`;
}

export function normalizePdfUrl(input: string): NormalizedPdfUrl | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;

  let url: URL;
  try {
    url = new URL(withScheme(trimmed));
  } catch {
    return null;
  }
  if (!['http:', 'https:', 'blob:', 'data:'].includes(url.protocol)) return null;
  if (url.protocol === 'blob:' || url.protocol === 'data:') return { url: url.toString(), reason: null };

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname;

  // arXiv: /abs/<id> 또는 /html/<id> → /pdf/<id>
  if (host === 'arxiv.org' || host === 'export.arxiv.org') {
    const m = /^\/(abs|html)\/(.+?)\/?$/.exec(path);
    if (m?.[2]) {
      return { url: `https://arxiv.org/pdf/${m[2]}`, reason: 'arXiv 초록 페이지를 PDF 주소로 바꿨습니다.' };
    }
  }

  // OpenReview: /forum?id=X → /pdf?id=X
  if (host === 'openreview.net' && path === '/forum') {
    const id = url.searchParams.get('id');
    if (id) {
      return {
        url: `https://openreview.net/pdf?id=${encodeURIComponent(id)}`,
        reason: 'OpenReview 토론 페이지를 PDF 주소로 바꿨습니다.',
      };
    }
  }

  // GitHub: /owner/repo/blob/<ref>/<path> → /owner/repo/raw/<ref>/<path>
  if (host === 'github.com') {
    const m = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(path);
    if (m) {
      return {
        url: `https://github.com/${m[1]}/${m[2]}/raw/${m[3]}`,
        reason: 'GitHub 파일 보기 페이지를 원본(raw) 주소로 바꿨습니다.',
      };
    }
  }

  // Dropbox: ?dl=0 → ?dl=1
  if ((host === 'dropbox.com' || host.endsWith('.dropbox.com')) && url.searchParams.get('dl') === '0') {
    url.searchParams.set('dl', '1');
    return { url: url.toString(), reason: 'Dropbox 미리보기 링크를 직접 다운로드 링크로 바꿨습니다.' };
  }

  // Google Drive: /file/d/<id>/view → /uc?export=download&id=<id>
  if (host === 'drive.google.com') {
    const m = /^\/file\/d\/([^/]+)/.exec(path);
    if (m?.[1]) {
      return {
        url: `https://drive.google.com/uc?export=download&id=${encodeURIComponent(m[1])}`,
        reason: 'Google Drive 보기 링크를 다운로드 링크로 바꿨습니다. (큰 파일은 확인 페이지 때문에 실패할 수 있습니다)',
      };
    }
  }

  return { url: url.toString(), reason: null };
}
