/**
 * Optional Vercel Serverless proxy to forward /api/* and /healthz requests
 * to your Docker backend (BACKEND_ORIGIN), eliminating Mixed-Content & CORS issues.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const backendOrigin = (process.env.BACKEND_ORIGIN || '').trim().replace(/\/+$/, '');
  if (!backendOrigin) {
    res.statusCode = 501;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        error: 'Vercel 代理未配置 BACKEND_ORIGIN 环境变量。若使用直连模式，请在前端配置后端地址。',
      }),
    );
    return;
  }

  const rawUrl = req.url || '/';
  const incomingUrl = rawUrl === '/api/__healthz' || rawUrl.startsWith('/api/__healthz?')
    ? rawUrl.replace('/api/__healthz', '/healthz')
    : rawUrl;
  const targetUrl = `${backendOrigin}${incomingUrl}`;
  const forwardHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase()) && value !== undefined) {
      forwardHeaders[key] = Array.isArray(value) ? value.join(', ') : value;
    }
  }

  try {
    const body = await readBody(req);
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: forwardHeaders,
      body: body ? new Uint8Array(body) : undefined,
      redirect: 'manual',
    });

    res.statusCode = upstream.status;
    upstream.headers.forEach((value, key) => {
      if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
        res.setHeader(key, value);
      }
    });
    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.end(buffer);
  } catch {
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: '无法连接到后端服务器，请检查 BACKEND_ORIGIN 配置与服务状态' }));
  }
}
