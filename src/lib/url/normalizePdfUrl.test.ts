import { describe, expect, it } from 'vitest';
import { normalizePdfUrl } from './normalizePdfUrl';

describe('normalizePdfUrl', () => {
  it.each([
    ['https://arxiv.org/abs/2401.12345', 'https://arxiv.org/pdf/2401.12345'],
    ['https://arxiv.org/abs/2401.12345v2', 'https://arxiv.org/pdf/2401.12345v2'],
    ['arxiv.org/abs/2401.12345/', 'https://arxiv.org/pdf/2401.12345'],
    ['https://www.arxiv.org/abs/hep-th/9901001', 'https://arxiv.org/pdf/hep-th/9901001'],
    ['https://arxiv.org/html/2401.12345v1', 'https://arxiv.org/pdf/2401.12345v1'],
    ['https://openreview.net/forum?id=abc_DEF', 'https://openreview.net/pdf?id=abc_DEF'],
    ['https://github.com/o/r/blob/main/docs/a.pdf', 'https://github.com/o/r/raw/main/docs/a.pdf'],
    ['https://www.dropbox.com/s/x/file.pdf?dl=0', 'https://www.dropbox.com/s/x/file.pdf?dl=1'],
    ['https://drive.google.com/file/d/1AbC/view?usp=sharing', 'https://drive.google.com/uc?export=download&id=1AbC'],
  ])('%s → %s (변환 설명 포함)', (input, expected) => {
    const result = normalizePdfUrl(input);
    expect(result?.url).toBe(expected);
    expect(result?.reason).toBeTruthy();
  });

  it('이미 PDF 주소면 그대로', () => {
    expect(normalizePdfUrl('https://arxiv.org/pdf/2401.12345')).toEqual({
      url: 'https://arxiv.org/pdf/2401.12345',
      reason: null,
    });
    expect(normalizePdfUrl('  https://example.com/a b.pdf ')?.url).toBe('https://example.com/a%20b.pdf');
  });

  it('스킴이 없으면 https, 로컬호스트는 http', () => {
    expect(normalizePdfUrl('example.com/x.pdf')?.url).toBe('https://example.com/x.pdf');
    expect(normalizePdfUrl('localhost:8080/x.pdf')?.url).toBe('http://localhost:8080/x.pdf');
  });

  it('지원하지 않는 주소는 null', () => {
    expect(normalizePdfUrl('')).toBeNull();
    expect(normalizePdfUrl('javascript:alert(1)')).toBeNull();
    expect(normalizePdfUrl('file:///C:/a.pdf')).toBeNull();
    expect(normalizePdfUrl('http://')).toBeNull();
  });
});
