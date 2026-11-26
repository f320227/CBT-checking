#!/usr/bin/env node
// =============================================================================
// 로컬 미리보기용 정적 서버 (외부 패키지 없음, GitHub Pages와 같은 방식으로 파일만 보내 줌)
// 사용법: node cli/serve.mjs            → http://localhost:8000/index.html?order=XY
//         node cli/serve.mjs --port 9000
// 같은 Wi-Fi의 아이패드에서 열려면: http://<노트북 IP>:8000/...
// =============================================================================
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ROOT, parseArgs } from './io.mjs';

const args = parseArgs(process.argv.slice(2));
const port = Number(args.port) || 8000;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.md': 'text/plain; charset=utf-8',
};

http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('404'); return;
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => {
  console.log(`미리보기: http://localhost:${port}/index.html?order=XY  |  감독관: http://localhost:${port}/supervisor.html`);
  const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  if (ips.length) console.log(`같은 Wi-Fi의 아이패드: ${ips.map((ip) => `http://${ip}:${port}/`).join(' 또는 ')}`);
  console.log('끄려면 Ctrl+C');
});
