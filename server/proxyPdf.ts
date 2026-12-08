/**
 * GET /api/proxy-pdf?url=<인코딩된 URL>
 * 브라우저 대신 서버 측에서 PDF 바이트를 받아 같은 출처로 스트리밍한다 (CORS 원천 차단).
 */
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import packageJson from '../package.json' with { type: 'json' };
import { classifyHttpStatus } from '../src/services/platform/NetworkAdapter.ts';
import { messageOf, sendJsonError, trySetHeader } from './http.ts';
import { checkLocalSameOrigin, parseTargetUrl } from './requestGuards.ts';

export const PROXY_PDF_MAX_BYTES = 512 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 5;
// 앱 버전은 package.json 한 곳에서만 읽는다 (npm run release:check가 박힌 버전을 잡는다)
const UPSTREAM_HEADERS = {
  accept: 'application/pdf, application/octet-stream;q=0.9, */*;q=0.8',
  'user-agent': `Mozilla/5.0 (compatible; JustPDF-Proxy/${packageJson.version})`,
};

export async function handleProxyPdf(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJsonError(res, 405, 'http', 'GET 요청만 허용됩니다.');
    return;
  }
  const guard = checkLocalSameOrigin(req.headers);
  if (!guard.ok) {
    sendJsonError(res, guard.status, guard.kind, guard.message);
    return;
  }
  const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
  const target = parseTargetUrl(query.get('url'));
  if (!target.ok) {
    sendJsonError(res, target.status, target.kind, target.message);
    return;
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
    let current = target.url;
    let upstream: Response | null = null;

    // 리다이렉트를 직접 따라가며 매 단계 URL을 다시 검증한다
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: UPSTREAM_HEADERS,
      });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        const next = parseTargetUrl(new URL(location, current).toString());
        if (!next.ok) {
          sendJsonError(res, 502, 'bad_url', `리다이렉트 대상이 올바르지 않습니다: ${next.message}`);
          return;
        }
        current = next.url;
        continue;
      }
      upstream = response;
      break;
    }

    if (!upstream) {
      sendJsonError(res, 502, 'http', `리다이렉트가 ${MAX_REDIRECTS}회를 넘었습니다.`);
      return;
    }
    if (!upstream.ok) {
      await upstream.body?.cancel();
      const kind = classifyHttpStatus(upstream.status) ?? 'http';
      sendJsonError(res, 502, kind, `원격 서버가 HTTP ${upstream.status} 응답을 보냈습니다.`, upstream.status);
      return;
    }

    const lengthHeader = upstream.headers.get('content-length');
    const encoded = upstream.headers.has('content-encoding');
    const declared = lengthHeader !== null && !encoded ? Number(lengthHeader) : null;
    if (declared !== null && Number.isFinite(declared) && declared > PROXY_PDF_MAX_BYTES) {
      await upstream.body?.cancel();
      sendJsonError(res, 413, 'too_large', `파일이 너무 큽니다 (최대 ${PROXY_PDF_MAX_BYTES / 1024 / 1024}MB).`);
      return;
    }

    res.statusCode = 200;
    res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/octet-stream');
    if (declared !== null && Number.isFinite(declared)) res.setHeader('content-length', String(declared));
    res.setHeader('x-final-url', current.toString());
    const disposition = upstream.headers.get('content-disposition');
    if (disposition) trySetHeader(res, 'content-disposition', disposition);
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');

    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }

    let total = 0;
    for await (const chunk of upstream.body) {
      total += chunk.byteLength;
      if (total > PROXY_PDF_MAX_BYTES) {
        controller.abort();
        res.destroy(new Error('응답이 최대 크기를 초과했습니다.'));
        return;
      }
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
      // 클라이언트가 먼저 끊음 (다운로드 취소)
      res.destroy();
      return;
    }
    sendJsonError(
      res,
      502,
      timedOut ? 'timeout' : 'network',
      timedOut ? '원격 서버 응답 시간이 초과되었습니다.' : `원격 서버에 연결할 수 없습니다: ${messageOf(error)}`,
    );
  } finally {
    clearTimeout(timer);
    res.off('close', onClientClose);
  }
}
