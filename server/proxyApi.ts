/**
 * ANY /api/proxy   (대상: X-Target-Url 헤더)
 * CORS 헤더를 주지 않는 AI/OCR API(Upstage 등)나 OLLAMA_ORIGINS 미설정 로컬 서버를 위한 패스스루.
 *
 * SSE 실시간 전달 (버퍼링 없음):
 *  - 업스트림에 accept-encoding: identity → 압축 해제 단계에서 조각이 모이지 않고 바이트 그대로 흐른다
 *  - 응답 헤더를 먼저 내보내고(flushHeaders), 받은 조각마다 바로 write (모아서 보내지 않음)
 *  - TCP Nagle 끄기(setNoDelay) → 작은 SSE 이벤트도 즉시 전송
 *  - cache-control: no-transform · x-accel-buffering: no → 중간 압축 미들웨어·리버스 프록시(nginx)가 모으지 않게
 *  - 클라이언트가 끊으면(취소) 업스트림 요청도 즉시 끊는다
 *
 * API 키 격리:
 *  - 이 프록시는 아무것도 로그로 남기지 않는다 (console·Vite 로거 사용 안 함)
 *  - 프록시가 만드는 오류 메시지에서도 Authorization·x-api-key 값을 가린다
 *  - 쿠키·Origin·Referer·sec-* 헤더는 업스트림으로 보내지 않는다 (requestGuards)
 */
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { redactSecrets, secretsFromHeaders } from '../src/lib/security/redactSecrets.ts';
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

  const forwardHeaders = sanitizeForwardHeaders(req.headers);
  const secrets = secretsFromHeaders(Object.entries(forwardHeaders));
  const scrub = (text: string) => redactSecrets(text, secrets);
  const method = (req.method ?? 'GET').toUpperCase();
  let body: Buffer | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      body = await readRequestBody(req, MAX_REQUEST_BYTES);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendJsonError(res, 413, 'too_large', error.message);
      } else {
        sendJsonError(res, 400, 'network', scrub(`요청 본문을 읽지 못했습니다: ${messageOf(error)}`));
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
      // 압축하지 않은 원문을 받아 조각 그대로 넘긴다 (압축 해제 버퍼링 방지)
      headers: { ...forwardHeaders, 'accept-encoding': 'identity' },
      body: body ? new Uint8Array(body) : undefined,
      redirect: 'follow',
      signal: controller.signal,
    });

    res.statusCode = upstream.status;
    for (const [name, value] of filterResponseHeaders(upstream.headers.entries())) {
      res.setHeader(name, value);
    }
    res.setHeader('cache-control', 'no-store, no-transform');
    res.setHeader('x-accel-buffering', 'no');
    res.socket?.setNoDelay(true);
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
      timedOut ? 'API 응답 시간이 초과되었습니다.' : scrub(`API 서버에 연결할 수 없습니다: ${messageOf(error)}`),
    );
  } finally {
    clearTimeout(timer);
    res.off('close', onClientClose);
  }
}
