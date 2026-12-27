import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

// 공개 서버와 같은 Postgres를 이 PC 안에서 돌린다. 폴더를 주지 않으면 메모리에만 둔다.
export async function openLocalDb(dataDir) {
  const pg = await PGlite.create(dataDir);
  const wrap = (c) => ({ query: async (sql, params) => (await c.query(sql, params)).rows, exec: (sql) => c.exec(sql) });
  return { ...wrap(pg), tx: (work) => pg.transaction((t) => work(wrap(t))), close: () => pg.close() };
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml',
};

async function sendFile(res, siteDir, pathname) {
  const file = join(siteDir, normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname)));
  if (!file.startsWith(siteDir + sep) || !(await stat(file).catch(() => null))?.isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  createReadStream(file).pipe(res);
}

async function toRequest(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
  return new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, body: hasBody ? Buffer.concat(chunks) : undefined });
}

export async function startLocalServer({ api, siteDir, port, ip }) {
  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://local');
      if (!pathname.startsWith('/api/')) return await sendFile(res, siteDir.replace(/[\\/]+$/, ''), pathname);
      const reply = await api(await toRequest(req), { ip: ip?.() ?? req.socket.remoteAddress });
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      res.end(Buffer.from(await reply.arrayBuffer()));
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  const actual = server.address().port;
  return {
    port: actual,
    url: `http://127.0.0.1:${actual}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}
