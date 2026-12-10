#!/usr/bin/env node

const http = require('http');
const fs = require('fs');
const path = require('path');

function arg(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.find(item => item.startsWith(prefix));
  return value ? value.slice(prefix.length) : fallback;
}

const port = Number(arg('port', process.env.BOILER_FLOORPLAN_PORT || 8094));
const roomStateUrl = arg('room-state-url', process.env.BOILER_ROOM_STATE_URL || 'http://192.168.2.140:8080/api/state');
const roomSensorMap = {
  MJ: 'mh1',
  TKH: 'takkahuone',
  KHH: 'kodinhoitohuone',
  VRR: 'varasto',
  AUTO: 'autotalli',
  NeeaMH: 'mh2',
  EetuMH: 'mh3',
  Olohuone: 'olohuone',
  Keittio: 'keittio'
};
const roomRelayMap = {
  MJ: 'mj',
  TKH: 'tkh',
  KHH: 'khh',
  VRR: 'vrr',
  AUTO: 'att',
  NeeaMH: 'NeeaMH',
  EetuMH: 'EetuMH',
  Olohuone: 'Olohuone',
  Keittio: 'Keittio'
};
const svgPath = path.resolve(arg('svg', path.join(__dirname, '..', 'assets', 'talon_pohjapiirros_v5.svg')));
const svg = fs.readFileSync(svgPath, 'utf8')
  .replace(/^\s*<\?xml[^>]*>\s*/i, '')
  .replace(/<svg\b([^>]*)>/i, '<svg$1 preserveAspectRatio="xMidYMid meet" role="img" aria-label="Talon pohjapiirros">')
  .replace(/<\/svg>\s*$/i, `<a id="boiler-location-card" href="http://10.0.1.56/" aria-label="Avaa pannunohjaimen dashboard">
  <rect x="226" y="246" width="28" height="28" rx="6" fill="#202830" stroke="#70a7ff" stroke-width="2"/>
  <text x="240" y="266" text-anchor="middle" fill="#dce3e9" font-family="Arial,sans-serif" font-size="18" font-weight="600">ⓘ</text>
</a></svg>`);

const roomOverlay = `<g id="room-temperature-overlay" font-family="Arial,sans-serif" text-anchor="middle" pointer-events="none">
  <g data-room="varasto"><rect x="103" y="159" width="94" height="21" rx="5" fill="#17212b" stroke="#70a7ff" stroke-width="1.5"/><circle cx="114" cy="169.5" r="4" fill="#697783"/><text x="153" y="175" fill="#dce3e9" font-size="16" font-weight="600">--.- °C</text></g>
  <g data-room="takkahuone"><rect x="423" y="400" width="94" height="21" rx="5" fill="#17212b" stroke="#70a7ff" stroke-width="1.5"/><circle cx="434" cy="410.5" r="4" fill="#697783"/><text x="473" y="416" fill="#dce3e9" font-size="16" font-weight="600">--.- °C</text></g>
  <g data-room="kodinhoitohuone"><rect x="333" y="190" width="94" height="21" rx="5" fill="#17212b" stroke="#70a7ff" stroke-width="1.5"/><circle cx="344" cy="200.5" r="4" fill="#697783"/><text x="383" y="206" fill="#dce3e9" font-size="16" font-weight="600">--.- °C</text></g>
  <g data-room="autotalli"><rect x="158" y="505" width="94" height="21" rx="5" fill="#17212b" stroke="#70a7ff" stroke-width="1.5"/><circle cx="169" cy="515.5" r="4" fill="#697783"/><text x="208" y="521" fill="#dce3e9" font-size="16" font-weight="600">--.- °C</text></g>
  <g data-room="mh1"><rect x="418" y="805" width="94" height="21" rx="5" fill="#17212b" stroke="#70a7ff" stroke-width="1.5"/><circle cx="429" cy="815.5" r="4" fill="#697783"/><text x="468" y="821" fill="#dce3e9" font-size="16" font-weight="600">--.- °C</text></g>
  <g data-room="olohuone"><rect x="713" y="495" width="94" height="21" rx="5" fill="#17212b" stroke="#70a7ff" stroke-width="1.5"/><circle cx="724" cy="505.5" r="4" fill="#697783"/><text x="763" y="511" fill="#dce3e9" font-size="16" font-weight="600">--.- °C</text></g>
  <g data-room="mh2"><rect x="1073" y="465" width="94" height="21" rx="5" fill="#17212b" stroke="#70a7ff" stroke-width="1.5"/><circle cx="1084" cy="475.5" r="4" fill="#697783"/><text x="1123" y="481" fill="#dce3e9" font-size="16" font-weight="600">--.- °C</text></g>
  <g data-room="mh3"><rect x="1083" y="795" width="94" height="21" rx="5" fill="#17212b" stroke="#70a7ff" stroke-width="1.5"/><circle cx="1094" cy="805.5" r="4" fill="#697783"/><text x="1133" y="811" fill="#dce3e9" font-size="16" font-weight="600">--.- °C</text></g>
  <g data-room="keittio"><rect x="693" y="765" width="94" height="21" rx="5" fill="#17212b" stroke="#70a7ff" stroke-width="1.5"/><circle cx="704" cy="775.5" r="4" fill="#697783"/><text x="743" y="781" fill="#dce3e9" font-size="16" font-weight="600">--.- °C</text></g>
</g>`;

const svgWithOverlay = svg.replace('</svg>', `${roomOverlay}</svg>`);

const page = `<!doctype html>
<html lang="fi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>Talon pohjapiirros</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; }
    body { background: #111820; color: #dce3e9; font: 14px Arial, sans-serif; }
    main { width: 100vw; height: 100vh; display: grid; grid-template-rows: auto minmax(0, 1fr); padding: 10px 14px 14px; gap: 8px; }
    header { min-height: 28px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    h1 { margin: 0; font-size: clamp(15px, 2vw, 22px); font-weight: 600; }
    .meta { color: #a8b4bf; font-size: 12px; }
    .canvas { min-width: 0; min-height: 0; display: grid; place-items: center; overflow: hidden; background: #151b21; border: 1px solid #596773; border-radius: 8px; }
    .canvas svg { display: block; width: 100%; height: 100%; max-width: 100%; max-height: 100%; }
    .canvas svg > rect:first-child { fill: #151b21; }
    .canvas svg #huoneet polygon { fill: #202830; }
    .canvas svg #seinat path { stroke: #dce3e9; }
    .canvas svg #tekstit, .canvas svg #tekstit text { fill: #dce3e9; }
    .canvas svg #katokset path { stroke: #8795a0; }
    .canvas svg #boiler-location-card { cursor: pointer; }
    .canvas svg #boiler-location-card:hover rect, .canvas svg #boiler-location-card:focus rect { fill: #2b3842; stroke: #9ac5ff; }
    @media (max-width: 600px) {
      main { padding: 5px; gap: 5px; }
      header { min-height: 24px; }
      h1 { font-size: 16px; }
      .meta { display: none; }
      .canvas { display: block; overflow: auto; -webkit-overflow-scrolling: touch; padding: 6px; }
      .canvas svg { width: 760px; height: auto; max-width: none; max-height: none; }
    }
  </style>
</head>
<body>
  <main>
    <header><h1>Talon pohjapiirros</h1><span class="meta">talon_pohjapiirros_v5.svg · inline SVG</span></header>
    <section class="canvas">${svgWithOverlay}</section>
  </main>
  <script>
    async function updateRoomTemperatures() {
      try {
        const response = await fetch('/api/rooms', { cache: 'no-store' });
        if (!response.ok) return;
        const rooms = await response.json();
        document.querySelectorAll('#room-temperature-overlay [data-room]').forEach((group) => {
          const value = rooms[group.dataset.room];
          const text = group.querySelector('text');
          const indicator = group.querySelector('circle');
          if (text) text.textContent = value && Number.isFinite(value.temp) ? value.temp.toFixed(1) + ' °C' : '--.- °C';
          if (indicator) indicator.setAttribute('fill', value && value.active === true ? '#42d77d' : value && value.active === false ? '#ef6262' : '#697783');
        });
      } catch (_) {}
    }
    updateRoomTemperatures();
    setInterval(updateRoomTemperatures, 10000);
  </script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    const body = Buffer.from(page);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': body.length
    });
    return res.end(body);
  }
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
    return res.end('floorplan-preview-ok\n');
  }
  if (req.method === 'GET' && req.url === '/api/rooms') {
    return http.get(roomStateUrl, upstream => {
      let body = '';
      upstream.setEncoding('utf8');
      upstream.on('data', chunk => body += chunk);
      upstream.on('end', () => {
        const status = upstream.statusCode || 500;
        if (status < 200 || status >= 300) {
          res.writeHead(502, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
          return res.end(JSON.stringify({error: `Room state upstream HTTP ${status}`}));
        }
        try {
          const state = JSON.parse(body), rooms = {};
          const masterRelays = state.master?.relays || {};
          const neeaRelays = state.neea?.relays || {};
          for (const [key, value] of Object.entries({...state.master, ...state.neea})) {
            if (roomSensorMap[key] && value && typeof value === 'object' && Number.isFinite(Number(value.temp))) {
              const relayKey = roomRelayMap[key];
              const relays = state.master && Object.prototype.hasOwnProperty.call(masterRelays, relayKey) ? masterRelays : neeaRelays;
              const active = Object.prototype.hasOwnProperty.call(relays, relayKey) ? Boolean(relays[relayKey]) : null;
              rooms[roomSensorMap[key]] = {temp: Number(value.temp), active};
            }
          }
          res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
          res.end(JSON.stringify(rooms));
        } catch (error) {
          res.writeHead(502, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
          res.end(JSON.stringify({error: String(error)}));
        }
      });
    }).on('error', error => {
      res.writeHead(502, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify({error: String(error)}));
    });
  }
  res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'});
  res.end('Not found\n');
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Floorplan dashboard: http://127.0.0.1:${port}/`);
});
