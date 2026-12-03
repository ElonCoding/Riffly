import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const PORT = parseInt(process.env.PORT || '3001', 10);
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const PUBLIC_ROOT = path.resolve(PUBLIC_DIR);
const INDEX_PATH = path.join(PUBLIC_ROOT, 'index.html');

/**
 * Safely opens, stats (via the open file descriptor to prevent TOCTOU races),
 * and serves a static file. Returns false if the path does not exist or is not a regular file.
 */
async function serveFile(res, targetPath, contentType) {
  let handle;
  try {
    handle = await fs.promises.open(targetPath, 'r');
    const stats = await handle.stat();
    if (!stats.isFile()) {
      return false;
    }
    const content = await handle.readFile();
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
    return true;
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR' || err.code === 'EISDIR')) {
      return false;
    }
    throw err;
  } finally {
    await handle?.close();
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');

  let reqPath;
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    reqPath = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('400 Bad Request');
    return;
  }

  if (reqPath === '/' || reqPath === '') reqPath = '/index.html';
  if (reqPath.includes('\0')) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('400 Bad Request');
    return;
  }

  const relativePath = reqPath.replace(/^[/\\]+/, '');
  const filePath = path.resolve(PUBLIC_ROOT, relativePath);
  if (filePath !== PUBLIC_ROOT && !filePath.startsWith(PUBLIC_ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('403 Forbidden');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  try {
    if (await serveFile(res, filePath, contentType)) {
      return;
    }
    // Fallback to index.html for SPA routing
    if (await serveFile(res, INDEX_PATH, 'text/html; charset=utf-8')) {
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('404 Not Found');
  } catch {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('500 Internal Server Error');
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[RifflyDashboardFrontend] UI running on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});

