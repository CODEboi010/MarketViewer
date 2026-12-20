/*
 * run-local.mjs — OUR tiny adapter (not part of the original repo).
 * The original Indian-Stock-Market-API is a Cloudflare Worker (src/index.js
 * exports a fetch() handler). This adapter serves that exact handler over
 * plain Node http so it can run locally with zero installs (no wrangler):
 *
 *   node indian-stock-api/run-local.mjs     ->  http://127.0.0.1:8787
 *
 * Original code in src/ is untouched. Equivalent to `npm run dev` (wrangler).
 */
import http from 'node:http';
import worker from './src/index.js';

const PORT = process.env.ISM_PORT || 8787;
const server = http.createServer(async (req, res) => {
  try {
    const request = new Request(`http://127.0.0.1:${PORT}${req.url}`, { method: req.method, headers: req.headers });
    const response = await worker.fetch(request);
    const body = await response.text();
    res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') || 'application/json' });
    res.end(body);
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'error', message: String(e && e.message || e) }));
  }
});
server.listen(PORT, () => console.log(`Indian-Stock-Market-API (original) -> http://127.0.0.1:${PORT}`));
