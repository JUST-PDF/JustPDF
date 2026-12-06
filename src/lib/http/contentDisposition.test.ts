import { describe, expect, it } from 'vitest';
import { ensurePdfExtension, filenameFromContentDisposition, filenameFromUrl } from './contentDisposition';

describe('filenameFromContentDisposition', () => {
  it('RFC 5987 UTF-8 파일명 우선', () => {
    expect(
      filenameFromContentDisposition(`attachment; filename="fallback.pdf"; filename*=UTF-8''%ED%95%9C%EA%B8%80.pdf`),
    ).toBe('한글.pdf');
  });

  it('따옴표 / 따옴표 없는 filename', () => {
    expect(filenameFromContentDisposition('inline; filename="a \\"b\\".pdf"')).toBe('a _b_.pdf');
    expect(filenameFromContentDisposition('attachment; filename=report.pdf')).toBe('report.pdf');
  });

  it('경로 문자 제거, 없으면 null', () => {
    expect(filenameFromContentDisposition('attachment; filename="../../etc/x.pdf"')).toBe('.._.._etc_x.pdf');
    expect(filenameFromContentDisposition('inline')).toBeNull();
    expect(filenameFromContentDisposition(null)).toBeNull();
  });
});

describe('filenameFromUrl / ensurePdfExtension', () => {
  it('마지막 경로 조각을 디코딩', () => {
    expect(filenameFromUrl('https://arxiv.org/pdf/2401.12345')).toBe('2401.12345');
    expect(filenameFromUrl('https://x.com/docs/%EB%B3%B4%EA%B3%A0%EC%84%9C.pdf?a=1')).toBe('보고서.pdf');
    expect(filenameFromUrl('https://x.com/')).toBeNull();
  });

  it('.pdf 확장자 보장', () => {
    expect(ensurePdfExtension('2401.12345')).toBe('2401.12345.pdf');
    expect(ensurePdfExtension('a.PDF')).toBe('a.PDF');
  });
});
