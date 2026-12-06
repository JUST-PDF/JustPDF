/**
 * PDF 날짜 문자열(D:YYYYMMDDHHmmSSOHH'mm') → ISO 8601 (순수 함수).
 * 생략된 필드는 명세 기본값(월/일=1, 시분초=0, 시간대=UTC)으로 채운다.
 */
export function parsePdfDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?'?/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2] ?? '01');
  const day = Number(m[3] ?? '01');
  const hour = Number(m[4] ?? '00');
  const minute = Number(m[5] ?? '00');
  const second = Number(m[6] ?? '00');
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  const sign = m[7];
  if (sign === '+' || sign === '-') {
    offsetMinutes = (Number(m[8] ?? '0') * 60 + Number(m[9] ?? '0')) * (sign === '+' ? 1 : -1);
  }
  const utc = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000;
  return Number.isNaN(utc) ? null : new Date(utc).toISOString();
}
