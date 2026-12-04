const fs = require('fs');
const http = require('http');

const root = __dirname.replace(/[\\/]tools$/, '');
const source = fs.readFileSync(root + '/main/web.c', 'utf8');
const match = source.match(/static const char INDEX_HTML\[\] =\n([\s\S]*?);\n\nstatic bool parse_override/);
if (!match) throw new Error('INDEX_HTML was not found in main/web.c');
const html = match[1].split(/\r?\n/).map(line => {
  line = line.trim();
  return line.startsWith('"') && line.endsWith('"') ? JSON.parse(line) : '';
}).join('');

function send(res, status, type, body) {
  const data = Buffer.from(body);
  res.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Length': data.length});
  res.end(data);
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') return send(res, 200, 'text/html; charset=utf-8', html);
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, 'text/plain; charset=utf-8', 'preview-ok\n');
  if (req.method === 'GET' && req.url === '/api/state') {
    // The existing Win11 SSH tunnel on port 8090 reaches the IoT device.
    http.get('http://127.0.0.1:8090/api/state', upstream => {
      let data = '';
      upstream.on('data', chunk => data += chunk);
      upstream.on('end', () => send(res, upstream.statusCode || 502, 'application/json', data));
    }).on('error', err => send(res, 502, 'application/json', JSON.stringify({error: String(err)})));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/control') return send(res, 403, 'text/plain; charset=utf-8', 'Preview mode: control commands are disabled.\n');
  send(res, 404, 'text/plain; charset=utf-8', 'Not found\n');
});

server.listen(8091, '0.0.0.0', () => console.log('Boiler HMI preview: http://127.0.0.1:8091/'));
