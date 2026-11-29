// Serves the demo build on a fixed port for a reviewer who wants to click
// through the pages: node scripts/ui-review/serve.mjs [port] [build dir]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const port = Number(process.argv[2] ?? 5300);
const site = path.resolve(process.argv[3] ?? path.join(repo, 'apps/web/dist-demo'));
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};
const files = () => {
  // A build in progress empties the folder for a moment; answer from nothing then.
  try {
    return new Map(
      fs
        .readdirSync(site, { recursive: true })
        .map((rel) => path.join(site, rel))
        .filter((file) => fs.statSync(file).isFile())
        .map((file) => ['/' + path.relative(site, file).split(path.sep).join('/'), file]),
    );
  } catch {
    return new Map();
  }
};
http
  .createServer((req, res) => {
    // Read the folder on every request, so a new build shows without a restart.
    const file = files().get((req.url ?? '/').split('?')[0]) ?? path.join(site, 'index.html');
    if (!fs.existsSync(file)) {
      res.writeHead(503).end('Build in progress');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, '127.0.0.1', () => console.log(`Demo on http://127.0.0.1:${port}`));
