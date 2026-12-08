#!/usr/bin/env node
/**
 * 수동 검증용 모의 AI 서버 (OpenAI 호환 /v1/chat/completions, SSE)
 *
 *   npm run mock:ai           → http://localhost:8787/v1
 *   앱 [설정] → 공급자 추가 "직접 입력" → 서버 주소 http://localhost:8787/v1, 모델 mock-1, 키 mock-key-…(아무 값),
 *   연결 방식 "로컬 중계 서버 경유"로 두면 Vite 프록시(/api/proxy)를 거친 스트리밍을 확인할 수 있다.
 *
 *  - 글 조각을 일정 간격(기본 120ms)으로 하나씩 보낸다 → 화면에 한 조각씩 나타나면 버퍼링 없이 전달되는 것
 *  - 키가 'mock-key-'로 시작하지 않으면 401 (오류 본문에 받은 키를 그대로 되돌려 줌 → 앱이 가리는지 확인)
 *  - GET /__last : 마지막 요청 본문(헤더 제외) — 가린 글자가 보내지지 않았는지 확인용
 *  - GET /v1/models : 모델 목록 (대화 모델 + 임베딩·TTS 모델 — 설정 화면 드롭다운이 대화 모델만 보여 주는지 확인용)
 *      --no-models 로 켜면 404 → 설정 화면이 "직접 입력으로 바꿨습니다"를 보여 주는지 확인
 *  - 이 서버는 키·요청 헤더를 로그로 남기지 않는다 (조각 전송 시각만)
 *
 *  옵션: --port 8787 --interval 120 --no-models
 */
import { createServer } from 'node:http';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : fallback;
};
const PORT = option('port', 8787);
const NO_MODELS = args.includes('--no-models');
const MODELS = ['mock-1', 'mock-2-large', 'text-embedding-mock', 'mock-tts-1'];
const INTERVAL_MS = option('interval', 120);

let lastBody = null;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join('\n');
  return '';
}

function answerFor(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const user = textOf(messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
  const docMatch = /<document>\n([\s\S]*?)\n<\/document>/.exec(user);
  const doc = docMatch ? docMatch[1] : '';
  const pages = [...new Set([...doc.matchAll(/\[p\.(\d+)/g)].map((m) => m[1]))];
  const masks = (doc.match(/\*\*\*/g) ?? []).length;
  const images = Array.isArray(messages.at(-1)?.content) ? messages.at(-1).content.filter((p) => p.type === 'image_url').length : 0;
  const isTest = /연결 테스트/.test(user);
  if (isTest) return ['OK'];
  const preview = doc.replace(/\s+/g, ' ').slice(0, 60);
  const text = [
    `## 모의 응답 (${body.model})`,
    '',
    `- 받은 문서 글: ${Array.from(doc).length}자, 쪽 표시 ${pages.length ? pages.map((p) => `p.${p}`).join(', ') : '없음'}`,
    `- 가린 자리 표시(***): ${masks}개${images ? ` · 이미지 ${images}장` : ''}`,
    `- 지시문 앞부분: ${user.split('\n')[0].slice(0, 50)}`,
    `- 문서 앞부분: ${preview}…`,
    '',
    '이 글은 한 조각씩 일정 간격으로 전송됩니다. 화면에 조금씩 나타나면 스트리밍이 버퍼링 없이 전달되는 것입니다.',
  ].join('\n');
  // 2~4글자씩 조각
  const pieces = [];
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; ) {
    const size = 2 + (i % 3);
    pieces.push(chars.slice(i, i + size).join(''));
    i += size;
  }
  return pieces;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS).end();
    return;
  }
  if (req.method === 'GET' && url.pathname === '/__last') {
    res.writeHead(200, { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(lastBody));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(`JustPDF 모의 AI 서버\nPOST /v1/chat/completions (SSE, ${INTERVAL_MS}ms 간격)\nGET /__last`);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/v1/models' && !NO_MODELS) {
    const auth = String(req.headers.authorization ?? '');
    if (!auth.startsWith('Bearer mock-key-')) {
      res.writeHead(401, { ...CORS, 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'invalid api key' } }));
      return;
    }
    const data = MODELS.map((id, i) => ({ id, object: 'model', created: 1_760_000_000 + i, owned_by: 'mock' }));
    res.writeHead(200, { ...CORS, 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data }));
    return;
  }
  if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
    res.writeHead(404, { ...CORS, 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `not found: ${url.pathname}` } }));
    return;
  }

  const auth = String(req.headers.authorization ?? '');
  const key = auth.replace(/^Bearer\s+/i, '');
  const raw = await readBody(req);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    res.writeHead(400, { ...CORS, 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'invalid json' } }));
    return;
  }
  lastBody = body;
  if (!key.startsWith('mock-key-')) {
    // 실제 공급자처럼 받은 키를 오류 본문에 되돌려 준다 (앱이 가리는지 확인)
    res.writeHead(401, { ...CORS, 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `Incorrect API key provided: ${key}` } }));
    return;
  }

  res.writeHead(200, { ...CORS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
  res.flushHeaders();
  res.socket?.setNoDelay(true);
  const pieces = answerFor(body);
  const started = Date.now();
  let closed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
      process.stdout.write(`[mock-ai] 클라이언트가 끊음 (${Date.now() - started}ms, ${sent}/${pieces.length}조각)\n`);
    }
  });
  let sent = 0;
  for (const piece of pieces) {
    if (closed) return;
    res.write(`data: ${JSON.stringify({ id: 'mock', model: body.model, choices: [{ index: 0, delta: { content: piece } }] })}\n\n`);
    sent++;
    if (sent === 1 || sent % 20 === 0) process.stdout.write(`[mock-ai] 조각 ${sent}/${pieces.length} 보냄 +${Date.now() - started}ms\n`);
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
  if (closed) return;
  res.write(`data: ${JSON.stringify({ id: 'mock', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
  process.stdout.write(`[mock-ai] 완료 ${pieces.length}조각 +${Date.now() - started}ms\n`);
});

server.listen(PORT, () => {
  process.stdout.write(`[mock-ai] http://localhost:${PORT}/v1 (조각 간격 ${INTERVAL_MS}ms)\n`);
});
