import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NetworkErrorKind } from '../src/types/errors';

/** 프록시 오류 응답 형식: { error: { kind, status, message } } (클라이언트 WebNetworkAdapter가 해석) */
export function sendJsonError(
  res: ServerResponse,
  httpStatus: number,
  kind: NetworkErrorKind,
  message: string,
  upstreamStatus?: number,
): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify({ error: { kind, status: upstreamStatus ?? null, message } });
  res.statusCode = httpStatus;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(body);
}

export class BodyTooLargeError extends Error {
  constructor(limit: number) {
    super(`요청 본문이 ${limit}바이트를 초과했습니다.`);
    this.name = 'BodyTooLargeError';
  }
}

export async function readRequestBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buffer.byteLength;
    if (total > limit) {
      throw new BodyTooLargeError(limit);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? ` (${error.cause.message})` : '';
    return `${error.message}${cause}`;
  }
  return String(error);
}

/** 응답 헤더 값에 비ASCII가 있으면 Node가 예외를 던지므로 안전하게 설정 */
export function trySetHeader(res: ServerResponse, name: string, value: string): void {
  try {
    res.setHeader(name, value);
  } catch {
    // 잘못된 문자가 포함된 헤더는 전달하지 않는다
  }
}
