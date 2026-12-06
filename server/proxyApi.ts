/**
 * ANY /api/proxy   (대상: X-Target-Url 헤더)
 * CORS 헤더를 주지 않는 AI/OCR API(Upstage 등)나 OLLAMA_ORIGINS 미설정 로컬 서버를 위한 패스스루.
 * 응답은 버퍼링 없이 그대로 스트리밍한다 (SSE 지원).
 */
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { BodyTooLargeError, messageOf, readRequestBody, sendJsonError } from './http.ts';
import { checkLocalSameOrigin, filterResponseHeaders, parseTargetUrl, sanitizeForwardHeaders } from './requestGuards.ts';

const MAX_REQUEST_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 10 * 60_000;

export async function handleProxyApi(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const guard = checkLocalSameOrigin(req.headers);
  if (!guard.ok) {
    sendJsonError(res, guard.status, guard.kind, guard.message);
    return;
  }
  const rawTarget = req.headers['x-target-url'];
  const target = parseTargetUrl(Array.isArray(rawTarget) ? rawTarget[0] : rawTarget);
  if (!target.ok) {
    sendJsonError(res, target.status, target.kind, target.message);
    return;
  }

  const method = (req.method ?? 'GET').toUpperCase();
  let body: Buffer | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      body = await readRequestBody(req, MAX_REQUEST_BYTES);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendJsonError(res, 413, 'too_large', error.message);
      } else {
        sendJsonError(res, 400, 'network', `요청 본문을 읽지 못했습니다: ${messageOf(error)}`);
      }
      return;
    }
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);
  const onClientClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', onClientClose);

  try {
    const upstream = await fetch(target.url, {
      method,
      headers: sanitizeForwardHeaders(req.headers),
      body: body ? new Uint8Array(body) : undefined,
      redirect: 'follow',
      signal: controller.signal,
    });

    res.statusCode = upstream.status;
    for (const [name, value] of filterResponseHeaders(upstream.headers.entries())) {
      res.setHeader(name, value);
    }
    res.setHeader('cache-control', 'no-store');
    res.flushHeaders();

    if (!upstream.body) {
      res.end();
      return;
    }
    for await (const chunk of upstream.body) {
      if (!res.write(chunk)) {
        await once(res, 'drain', { signal: controller.signal });
      }
    }
    res.end();
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (controller.signal.aborted && !timedOut) {
      res.destroy();
      return;
    }
    sendJsonError(
      res,
      502,
      timedOut ? 'timeout' : 'network',
      timedOut ? 'API 응답 시간이 초과되었습니다.' : `API 서버에 연결할 수 없습니다: ${messageOf(error)}`,
    );
  } finally {
    clearTimeout(timer);
    res.off('close', onClientClose);
  }
}
