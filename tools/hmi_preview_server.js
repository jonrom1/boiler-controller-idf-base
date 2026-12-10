const fs = require('fs');
const http = require('http');
const {spawn} = require('child_process');
const os = require('os');

const arg = name => { const prefix = '--' + name + '='; const value = process.argv.find(item => item.startsWith(prefix)); return value ? value.slice(prefix.length) : undefined; };
const simulationUi = process.argv.includes('--simulation') || process.env.BOILER_SIMULATION_UI === '1';
const deviceParity = process.argv.includes('--device-parity') || process.env.BOILER_DEVICE_PARITY === '1';
const iotHost = simulationUi ? '127.0.0.1' : (arg('iot-host') || process.env.BOILER_IOT_HOST || (deviceParity ? '127.0.0.1' : '192.168.2.140'));
const iotPort = simulationUi ? 8093 : Number(arg('iot-port') || process.env.BOILER_IOT_PORT || (deviceParity ? '8090' : '8080'));
const controlUpstreamPath = (deviceParity || simulationUi) ? '/api/control' : '/api/command';
const hanHost = arg('han-host') || process.env.BOILER_HAN_HOST || '127.0.0.1';
const hanPort = Number(arg('han-port') || process.env.BOILER_HAN_PORT || '8094');
const oilHost = arg('oil-host') || process.env.BOILER_OIL_HOST || '192.168.2.115';
const oilPort = Number(arg('oil-port') || process.env.BOILER_OIL_PORT || '80');
const historyDbHost = arg('history-db-host') || process.env.BOILER_HISTORY_DB_HOST || 'jonir@192.168.2.140';
const historyDbPath = arg('history-db-path') || process.env.BOILER_HISTORY_DB_PATH || '/srv/iot-stack/boiler-integration-data/boiler-history.sqlite3';
const historyDbKey = arg('history-db-key') || process.env.BOILER_HISTORY_DB_KEY || 'C:/Users/jonir/.ssh/boiler_iot_dashboard';
const historyProxyUrl = arg('history-proxy-url') || process.env.BOILER_HISTORY_PROXY_URL || '';

const simulationFloorMetrics = simulationUi ? `<g id="local-floor-metrics">
  <style>#local-floor-metrics .metric-card{fill:#202830;stroke:#596773;stroke-width:1.2}#local-floor-metrics text{font-family:Arial,sans-serif}</style>
  <text id="local-floor-charge-label" x="816" y="452" text-anchor="middle" font-size="10" fill="#a8b4bf">Varaus</text><text id="local-floor-charge" x="816" y="471" text-anchor="middle" font-size="19" font-weight="600">— % <tspan id="local-floor-charge-trend">→</tspan></text>
  <rect class="metric-card" x="650" y="598" width="90" height="40" rx="6"/><text id="local-floor-loop-label" x="695" y="612" text-anchor="middle" font-size="9.5" fill="#a8b4bf">Kiertoon</text><text id="local-floor-loop-value" x="695" y="631" text-anchor="middle" font-size="13">— kW</text>
  <rect class="metric-card" x="748" y="598" width="90" height="40" rx="6"/><text id="local-slab-charge-label" x="793" y="612" text-anchor="middle" font-size="9.5" fill="#a8b4bf">Lattiaan</text><text id="local-slab-charge-value" x="793" y="631" text-anchor="middle" font-size="13">— kW</text>
  <rect class="metric-card" x="846" y="598" width="88" height="40" rx="6"/><text id="local-floor-out-power-label" x="890" y="612" text-anchor="middle" font-size="7.8" fill="#a8b4bf">Lattiasta huoneeseen</text><text id="local-floor-out-power-value" x="890" y="631" text-anchor="middle" font-size="13">— kW</text>
  <rect class="metric-card" x="650" y="642" width="138" height="36" rx="6"/><text id="local-slab-temp-label" x="685" y="655" text-anchor="middle" font-size="9.5" fill="#a8b4bf">Laatta</text><text id="local-slab-temp" x="730" y="672" text-anchor="middle" font-size="13">— °C <tspan id="local-slab-trend">→</tspan></text>
  <rect class="metric-card" x="796" y="642" width="138" height="36" rx="6"/><text id="local-indoor-temp-label" x="831" y="655" text-anchor="middle" font-size="9.5" fill="#a8b4bf">Sisä</text><text id="local-indoor-temp" x="867" y="672" text-anchor="middle" font-size="13">— °C <tspan id="local-indoor-trend">→</tspan></text>
</g>` : '';

const root = __dirname.replace(/[\\/]tools$/, '');
const source = fs.readFileSync(root + '/main/web.c', 'utf8');
const match = source.match(/static const char INDEX_HTML\[\] =\r?\n([\s\S]*?);\r?\n\r?\nstatic bool parse_override/);
if (!match) throw new Error('INDEX_HTML was not found in main/web.c');
const html = match[1].split(/\r?\n/).map(line => {
  line = line.trim();
  return line.startsWith('"') && line.endsWith('"') ? JSON.parse(line) : '';
}).join('');

const localControls = `
<style>#diagram-title{display:none}</style>
<defs>
  <marker id="local-flow-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#f1b3ad"/></marker>
  <marker id="local-return-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#a8d1eb"/></marker>
  <mask id="local-flow-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="1000" height="680"><rect width="1000" height="680" fill="white"/><rect x="698" y="382" width="236" height="100" rx="7" fill="black"/></mask>
</defs>
<g id="local-flow-overlay" pointer-events="none">
  <style>
    #local-flow-overlay .flow-supply,#local-flow-overlay .flow-return{fill:none;stroke-width:3;stroke-linecap:round;stroke-dasharray:2 14;opacity:.95}
    #local-flow-overlay .flow-supply{stroke:#ffd0c9;animation:local-flow-forward 1.15s linear infinite}
    #local-flow-overlay .flow-return{stroke:#c7e8ff;animation:local-flow-forward 1.15s linear infinite}
    #local-flow-overlay .flow-arrow-supply{stroke:#f1b3ad;stroke-width:2;fill:none;marker-end:url(#local-flow-arrow)}
    #local-flow-overlay .flow-arrow-return{stroke:#a8d1eb;stroke-width:2;fill:none;marker-end:url(#local-return-arrow)}
    @keyframes local-flow-forward{to{stroke-dashoffset:-16}}
    @keyframes local-flow-back{to{stroke-dashoffset:16}}
    @media(prefers-reduced-motion:reduce){#local-flow-overlay .flow-supply,#local-flow-overlay .flow-return{animation:none}}
  </style>
  <path class="flow-supply" mask="url(#local-flow-mask)" d="M188 292 H112 Q98 292 98 278 V155 Q98 141 112 141 H177 M323 141 H392 M566 141 H650 Q664 141 664 155 V390 M692 464 Q692 478 706 478 H900 Q914 478 914 492 V501 Q914 515 900 515 H706 Q692 515 692 529 V538 Q692 552 706 552 H900 Q914 552 914 566 V575 Q914 589 900 589 H664"/>
  <path class="flow-return" mask="url(#local-flow-mask)" d="M664 589 H620 Q606 589 606 575 V306 Q606 292 592 292 H566 M392 292 H315"/>
  <path class="flow-arrow-supply" d="M340 141 H380"/>
  <path class="flow-arrow-return" d="M380 292 H340"/>
</g>
<text id="local-controller-name" x="36" y="42" font-size="20" font-weight="600" fill="#dce3e9">Kattilanohjaus</text>
<text id="local-limit-status" x="176" y="255" text-anchor="middle" font-size="10" fill="#a8b4bf">LS: —</text>
<path d="M382 22 V48 M548 22 V48 M682 22 V48" stroke="#596773" stroke-width="1"/>
<text id="local-date" x="400" y="39" font-size="13" fill="#dce3e9">—</text>
<text id="local-time" x="566" y="39" font-size="13" fill="#dce3e9">—</text>
<text id="local-version" x="700" y="39" font-size="10" fill="#a8b4bf">—</text>
<g id="local-boiler-icons">
  <style>
    #local-boiler-icons .front-card{fill:#202830;stroke:#596773;stroke-width:1.5}
    #local-boiler-icons .front-label{fill:#a8b4bf;font-size:11px}
    #local-boiler-icons .front-value{fill:#dce3e9;font-size:13px;font-weight:600}
    #local-boiler-icons .front-temp{fill:#dce3e9;font-size:13px;font-weight:600}
    #local-boiler-icons .front-rule{stroke:#43515c;stroke-width:1}
    #local-boiler-icons .source-indicator{stroke:#151b21;stroke-width:1}
  </style>
  <rect class="front-card" x="130" y="374" width="240" height="245" rx="22"/>
  <text id="local-boiler-card-title" x="250" y="393" text-anchor="middle" class="front-value">Boiler status</text>
  <text id="local-boiler-temp-label" x="180" y="420" text-anchor="middle" class="front-label">Boiler temp</text>
  <text id="local-boiler-temp-value" x="180" y="441" text-anchor="middle" class="front-temp">— °C</text>
  <text id="local-active-limit-label" x="250" y="420" text-anchor="middle" class="front-label">Active limit</text>
  <text id="local-active-limit-value" x="250" y="441" text-anchor="middle" class="front-value">—</text>
  <text id="local-heat-source-label" x="320" y="420" text-anchor="middle" class="front-label">Heat source</text>
  <text id="local-heat-source-value" x="320" y="441" text-anchor="middle" class="front-value">—</text>
  <path class="front-rule" d="M150 454 H350"/>
  <circle id="local-electric-source-indicator" class="source-indicator" cx="143" cy="473" r="4" fill="#ff7070"/>
  <text id="local-electric-summary" x="153" y="477" class="front-value">Electricity: —</text>
  <text id="local-electric-limits" x="151" y="491" class="front-label">Limits: —</text>
  <circle id="local-oil-source-indicator" class="source-indicator" cx="143" cy="514" r="4" fill="#ff7070"/>
  <text id="local-oil-summary" x="153" y="518" class="front-value">Oil: —</text>
  <text id="local-oil-limits" x="151" y="532" class="front-label">Limits: —</text>
  <circle id="local-hot-water-indicator" class="source-indicator" cx="143" cy="555" r="4" fill="#ff7070"/>
  <text id="local-hot-water-summary" x="153" y="559" class="front-value">Hot water: —</text>
  <text id="local-hot-water-limits" x="151" y="573" class="front-label">Remaining: —</text>
</g>
<g id="local-boiler-settings" style="display:none">
  <style>
    #local-boiler-settings .settings-card{fill:#202830;stroke:#596773;stroke-width:1.5}
    #local-boiler-settings .settings-button{fill:#202830;stroke:#596773;stroke-width:1.2;cursor:pointer}
    #local-boiler-settings .settings-button:hover{fill:#2b3842}
    #local-boiler-settings .settings-button.primary{fill:#24538d;stroke:#70a7ff}
    #local-boiler-settings text{font-family:Arial,sans-serif;fill:#dce3e9}
    #local-boiler-settings .settings-label{fill:#a8b4bf}
    #local-boiler-settings .settings-value{font-size:12px;font-weight:600}
  </style>
  <rect class="settings-card" x="137" y="380" width="226" height="232" rx="16"/>
  <text id="local-boiler-settings-title" x="250" y="407" text-anchor="middle" font-size="14" font-weight="600">Lämmönlähteiden asetukset</text>
  <text id="local-oil-settings-title" x="151" y="431" font-size="11" class="settings-label">Öljy</text>
  <text id="local-oil-start-settings-label" x="151" y="449" font-size="10" class="settings-label">Käynnistysraja</text>
  <rect class="settings-button" data-setting-step="oil_start_c:-0.5" x="260" y="436" width="19" height="18" rx="3"/><text data-setting-step="oil_start_c:-0.5" x="269.5" y="449" text-anchor="middle" font-size="13">−</text>
  <text id="local-oil-start-setting" x="304" y="449" text-anchor="middle" class="settings-value">40.0 °C</text>
  <rect class="settings-button" data-setting-step="oil_start_c:0.5" x="329" y="436" width="19" height="18" rx="3"/><text data-setting-step="oil_start_c:0.5" x="338.5" y="449" text-anchor="middle" font-size="13">+</text>
  <text id="local-oil-stop-settings-label" x="151" y="472" font-size="10" class="settings-label">Pysäytysraja</text>
  <rect class="settings-button" data-setting-step="oil_stop_c:-0.5" x="260" y="459" width="19" height="18" rx="3"/><text data-setting-step="oil_stop_c:-0.5" x="269.5" y="472" text-anchor="middle" font-size="13">−</text>
  <text id="local-oil-stop-setting" x="304" y="472" text-anchor="middle" class="settings-value">75.0 °C</text>
  <rect class="settings-button" data-setting-step="oil_stop_c:0.5" x="329" y="459" width="19" height="18" rx="3"/><text data-setting-step="oil_stop_c:0.5" x="338.5" y="472" text-anchor="middle" font-size="13">+</text>
  <text id="local-electric-settings-title" x="151" y="498" font-size="11" class="settings-label">Sähkövastus / pyynti</text>
  <text id="local-electric-settings-help-on" x="151" y="509" font-size="8.5" class="settings-label">ON = pyynti + käynnistys</text>
  <text id="local-electric-settings-help-off" x="151" y="519" font-size="8.5" class="settings-label">OFF = pyynti + pysäytys</text>
  <text id="local-electric-start-settings-label" x="151" y="535" font-size="10" class="settings-label">Käynnistysmarginaali</text>
  <rect class="settings-button" data-setting-step="electric_start_margin_c:-0.5" x="260" y="522" width="19" height="18" rx="3"/><text data-setting-step="electric_start_margin_c:-0.5" x="269.5" y="535" text-anchor="middle" font-size="13">−</text>
  <text id="local-electric-start-setting" x="304" y="535" text-anchor="middle" class="settings-value">+5.0 °C</text>
  <rect class="settings-button" data-setting-step="electric_start_margin_c:0.5" x="329" y="522" width="19" height="18" rx="3"/><text data-setting-step="electric_start_margin_c:0.5" x="338.5" y="535" text-anchor="middle" font-size="13">+</text>
  <text id="local-electric-stop-settings-label" x="151" y="558" font-size="10" class="settings-label">Pysäytysmarginaali</text>
  <rect class="settings-button" data-setting-step="electric_stop_margin_c:-0.5" x="260" y="545" width="19" height="18" rx="3"/><text data-setting-step="electric_stop_margin_c:-0.5" x="269.5" y="558" text-anchor="middle" font-size="13">−</text>
  <text id="local-electric-stop-setting" x="304" y="558" text-anchor="middle" class="settings-value">+10.0 °C</text>
  <rect class="settings-button" data-setting-step="electric_stop_margin_c:0.5" x="329" y="545" width="19" height="18" rx="3"/><text data-setting-step="electric_stop_margin_c:0.5" x="338.5" y="558" text-anchor="middle" font-size="13">+</text>
  <text id="local-boiler-settings-error" x="250" y="570" text-anchor="middle" font-size="9" fill="#ff7070"></text>
  <rect class="settings-button" data-boiler-settings-reset="1" x="145" y="572" width="64" height="25" rx="4"/><text id="local-boiler-settings-reset" data-boiler-settings-reset="1" x="177" y="588" text-anchor="middle" font-size="9">Oletukset</text>
  <rect class="settings-button" data-boiler-settings-cancel="1" x="213" y="572" width="64" height="25" rx="4"/><text id="local-boiler-settings-cancel" data-boiler-settings-cancel="1" x="245" y="588" text-anchor="middle" font-size="10">Peruuta</text>
  <rect class="settings-button primary" data-boiler-settings-save="1" x="281" y="572" width="64" height="25" rx="4"/><text id="local-boiler-settings-save" data-boiler-settings-save="1" x="313" y="588" text-anchor="middle" font-size="10">Tallenna</text>
</g>
<g id="local-han-box">
  <style>#local-han-box .han-card{fill:#202830;stroke:#596773;stroke-width:1.5}#local-han-box text{font-family:Arial,sans-serif}</style>
  <rect class="han-card" x="14" y="374" width="104" height="245" rx="8"/>
  <text id="local-han-total-label" x="66" y="396" text-anchor="middle" font-size="11" fill="#a8b4bf">Sähköverkko</text>
  <text id="local-han-total" x="66" y="417" text-anchor="middle" font-size="14">—</text>
  <path d="M24 427 H108" stroke="#43515c"/>
  <text x="24" y="448" font-size="11" fill="#a8b4bf">L1</text><text id="local-han-l1" x="108" y="448" text-anchor="end" font-size="11">—</text><text id="local-han-a1" x="108" y="461" text-anchor="end" font-size="9" fill="#a8b4bf">—</text>
  <text x="24" y="480" font-size="11" fill="#a8b4bf">L2</text><text id="local-han-l2" x="108" y="480" text-anchor="end" font-size="11">—</text><text id="local-han-a2" x="108" y="493" text-anchor="end" font-size="9" fill="#a8b4bf">—</text>
  <text x="24" y="512" font-size="11" fill="#a8b4bf">L3</text><text id="local-han-l3" x="108" y="512" text-anchor="end" font-size="11">—</text><text id="local-han-a3" x="108" y="525" text-anchor="end" font-size="9" fill="#a8b4bf">—</text>
  <text id="local-han-status" x="66" y="562" text-anchor="middle" font-size="9" fill="#a8b4bf">offline</text>
</g>
<g id="local-oil-tank-box">
  <style>#local-oil-tank-box{cursor:pointer}#local-oil-tank-box .oil-card{fill:#202830;stroke:#596773;stroke-width:1.5}#local-oil-tank-box text{font-family:Arial,sans-serif}</style>
  <rect class="oil-card" x="130" y="625" width="240" height="58" rx="8"/>
  <text id="local-oil-tank-label" x="250" y="644" text-anchor="middle" font-size="11" fill="#a8b4bf">Öljysäiliö</text>
  <text id="local-oil-tank-value" x="250" y="660" text-anchor="middle" font-size="10.5">—</text>
  <text id="local-oil-tank-today" x="250" y="676" text-anchor="middle" font-size="10.5">—</text>
</g>
${simulationFloorMetrics}
<g id="local-motor">
  <style>
    #local-motor .motor-box{fill:#202830;stroke:#596773;stroke-width:1.5}
    #local-motor .motor-button{fill:#202830;stroke:#596773;stroke-width:1.5;cursor:pointer}
    #local-motor .motor-button:hover{fill:#2b3842}
    #local-motor text{font-family:Arial,sans-serif;fill:#dce3e9}
  </style>
  <path d="M277 224 H320" stroke="#8795a0" stroke-width="1.5" stroke-dasharray="4 4"/>
  <rect class="motor-box" x="320" y="190" width="62" height="90" rx="7"/>
  <text id="local-motor-label" x="351" y="207" text-anchor="middle" font-size="10" fill="#a8b4bf">MOOTTORI</text>
  <rect class="motor-button" data-calibrate="1" x="328" y="214" width="46" height="22" rx="4"/>
  <text data-calibrate="1" x="351" y="229" text-anchor="middle" font-size="10">CAL</text>
  <text id="local-motor-state-label" x="351" y="250" text-anchor="middle" font-size="9" fill="#a8b4bf">Moottorin tila:</text>
  <text id="local-motor-mode" x="351" y="266" text-anchor="middle" font-size="10">normal</text>
</g>
<g id="local-controls">
  <style>
    #local-controls .control-box{fill:#202830;stroke:#596773;stroke-width:1.5}
    #local-controls .control-button{fill:#202830;stroke:#596773;stroke-width:1.5;cursor:pointer}
    #local-controls .control-button:hover{fill:#2b3842}
    #local-controls .control-button.active{fill:#24538d;stroke:#70a7ff}
    #local-controls text{font-family:Arial,sans-serif;fill:#dce3e9}
    #supply-pipe,#return-pipe{transform:none}
    #floor-heating{transform:translateY(84px)}
    #floor-heating .panel{height:100px}
    #local-curve-info{display:none}
    #local-outdoor-box.expanded #local-curve-info{display:block}
    #local-offset-details{display:none}
    #local-offset-box.expanded #local-offset-details{display:block}
    #local-price-details{display:block}
    #local-command-details{display:block}
    #local-boiler-settings-toggle{fill:#202830;stroke:#596773;stroke-width:1.2;cursor:pointer}
    #local-boiler-settings-toggle:hover{fill:#2b3842}
    ${simulationUi ? '#local-boiler-settings-toggle,#local-boiler-settings-icon{display:none}' : ''}
  </style>
  <rect id="local-boiler-settings-toggle" data-boiler-settings-toggle="1" x="331" y="389" width="24" height="24" rx="5"/>
  <g id="local-boiler-settings-icon" data-boiler-settings-toggle="1" stroke="#dce3e9" fill="none" stroke-width="1.7" cursor="pointer"><circle cx="343" cy="401" r="5"/><path d="M343 392 V395 M343 407 V410 M334 401 H337 M349 401 H352 M337 395 L339 397 M347 405 L349 407 M349 395 L347 397 M339 405 L337 407"/></g>
  <rect id="local-control-card" class="control-box" x="392" y="390" width="205" height="245" rx="8"/>
  <text id="local-control-label" x="405" y="418" font-size="16" fill="#a8b4bf">Ohjaus</text>
  <text id="local-control-status" x="405" y="632" font-size="9" fill="#a8b4bf" style="display:none">—</text>
  <g id="local-command-details">
  <text id="local-oil-label" x="405" y="451" font-size="15">Öljy</text>
  <text id="local-electric-label" x="405" y="501" font-size="15">Sähkö</text>
  <g data-control-row="oil">
    <rect class="control-button" data-control="oil:auto" x="468" y="431" width="40" height="28" rx="5"/><text data-control="oil:auto" x="488" y="450" text-anchor="middle" font-size="10">AUTO</text>
    <rect class="control-button" data-control="oil:on" x="512" y="431" width="40" height="28" rx="5"/><text data-control="oil:on" x="532" y="450" text-anchor="middle" font-size="11">ON</text>
    <rect class="control-button" data-control="oil:off" x="556" y="431" width="40" height="28" rx="5"/><text data-control="oil:off" x="576" y="450" text-anchor="middle" font-size="11">OFF</text>
  </g>
  <g data-control-row="electric">
    <rect class="control-button" data-control="electric:auto" x="468" y="481" width="40" height="28" rx="5"/><text data-control="electric:auto" x="488" y="500" text-anchor="middle" font-size="10">AUTO</text>
    <rect class="control-button" data-control="electric:on" x="512" y="481" width="40" height="28" rx="5"/><text data-control="electric:on" x="532" y="500" text-anchor="middle" font-size="11">ON</text>
    <rect class="control-button" data-control="electric:off" x="556" y="481" width="40" height="28" rx="5"/><text data-control="electric:off" x="576" y="500" text-anchor="middle" font-size="11">OFF</text>
  </g>
  <text id="local-hot-water-label" x="405" y="536" font-size="15">Käyttövesi</text>
  <rect class="control-button" data-boost-value="true" x="484" y="517" width="40" height="28" rx="5"/>
  <text data-boost-value="true" x="504" y="536" text-anchor="middle" font-size="11">ON</text>
  <rect class="control-button" data-boost-value="false" x="528" y="517" width="40" height="28" rx="5"/>
  <text data-boost-value="false" x="548" y="536" text-anchor="middle" font-size="11">OFF</text>
  </g>
  <text id="local-boost-remaining-label" x="405" y="560" font-size="11" fill="#a8b4bf">Käyttövettä tehdään</text>
  <text id="local-boost-time" x="584" y="560" text-anchor="end" font-size="11">—</text>
  <path d="M405 568 H584" stroke="#43515c"/>
  <text id="local-heating-label" x="405" y="581" font-size="12" fill="#a8b4bf">Käytössä</text>
  <text id="local-heating-mode" x="584" y="581" text-anchor="end" font-size="12">—</text>
  <g id="local-price-details">
    <text id="local-electricity-price-label" x="405" y="604" font-size="12" fill="#a8b4bf">Sähkön kokonaishinta</text>
    <text id="local-spot-price" x="584" y="604" text-anchor="end" font-size="12">—</text>
    <text id="local-oil-price-label" x="405" y="627" font-size="12" fill="#a8b4bf">Öljyn hinta</text>
    <text id="local-oil-price" x="584" y="627" text-anchor="end" font-size="12">—</text>
  </g>
  <g id="local-outdoor-box">
    <rect id="local-outdoor-card" class="control-box" x="698" y="67" width="236" height="100" rx="7"/>
    <text id="local-outdoor-label" x="716" y="91" font-size="13" fill="#a8b4bf">Ulko</text>
    <text id="local-forecast-label" x="830" y="91" font-size="13" fill="#a8b4bf">Ennuste</text>
    <rect class="control-button" data-curve-info="1" x="900" y="74" width="22" height="22" rx="4"/>
    <text id="local-curve-info-toggle" data-curve-info="1" x="911" y="90" text-anchor="middle" font-size="15" font-weight="600">ⓘ</text>
    <text id="local-outdoor" x="716" y="125" font-size="22">—</text>
    <text id="local-forecast" x="830" y="125" font-size="22">—</text>
    <text id="local-forecast-time" x="850" y="145" text-anchor="middle" font-size="11" fill="#a8b4bf">—</text>
    <text id="local-source-label" x="716" y="163" font-size="10" fill="#a8b4bf">Ohjauksessa käytetään</text>
    <text id="local-source" x="916" y="163" text-anchor="end" font-size="10">—</text>
    <g id="local-curve-info">
      <text id="local-curve-label" x="716" y="184" font-size="11" fill="#a8b4bf">Peruskäyrä: 25 − 0,4 × ulko °C</text>
      <text id="local-curve-limit-label" x="716" y="199" font-size="11" fill="#a8b4bf">Rajattu alueelle 25–40 °C</text>
      <text id="local-setpoint-formula-label" x="716" y="214" font-size="11" fill="#a8b4bf">Pyynti = peruskäyrä + offset</text>
      <text id="local-offset-formula-label" x="716" y="229" font-size="11" fill="#a8b4bf" style="display:none">Offset = käsisäätö + siirtomaksu</text>
      <text id="local-curve-factor-label" x="716" y="234" font-size="11" fill="#a8b4bf">Käyräkerroin</text>
      <rect class="control-button" data-base-curve-step="-0.1" x="808" y="221" width="20" height="18" rx="4"/>
      <text data-base-curve-step="-0.1" x="818" y="234" text-anchor="middle" font-size="13">−</text>
      <text id="local-curve-factor" x="850" y="234" text-anchor="middle" font-size="11">0,4</text>
      <rect class="control-button" data-base-curve-step="0.1" x="872" y="221" width="20" height="18" rx="4"/>
      <text data-base-curve-step="0.1" x="882" y="234" text-anchor="middle" font-size="13">+</text>
    </g>
  </g>
  <text id="local-setpoint-label" x="405" y="175" font-size="12" fill="#a8b4bf">Pyynti</text>
  <text id="local-setpoint" x="548" y="175" text-anchor="end" font-size="15">—</text>
  <g id="local-offset-box">
    <rect id="local-offset-card" class="control-box" x="698" y="247" width="236" height="72" rx="7"/>
    <text id="local-offset-title" x="716" y="270" font-size="14" fill="#a8b4bf">Offset / pyynti</text>
    <rect class="control-button" data-offset-info="1" x="900" y="254" width="22" height="22" rx="4"/>
    <text data-offset-info="1" x="911" y="270" text-anchor="middle" font-size="15" font-weight="600">ⓘ</text>
    <text id="local-total-offset-label" x="716" y="294" font-size="12" fill="#a8b4bf">Kokonaisoffset</text>
    <text id="local-offset" x="916" y="294" text-anchor="end" font-size="15">—</text>
    <g id="local-offset-details">
      <text id="local-manual-offset-label" x="716" y="318" font-size="12" fill="#a8b4bf">Käsisäätö</text>
      <rect class="control-button" data-offset-step="-0.1" x="802" y="305" width="24" height="20" rx="4"/>
      <text data-offset-step="-0.1" x="814" y="319" text-anchor="middle" font-size="14">−</text>
      <text id="local-manual-offset" x="850" y="319" text-anchor="middle" font-size="12">—</text>
      <rect class="control-button" data-offset-step="0.1" x="874" y="305" width="24" height="20" rx="4"/>
      <text data-offset-step="0.1" x="886" y="319" text-anchor="middle" font-size="14">+</text>
      <text id="local-auto-offset-label" x="716" y="342" font-size="11" fill="#a8b4bf">Siirtomaksun vaikutus</text>
      <text id="local-auto-offset" x="916" y="347" text-anchor="end" font-size="12">—</text>
      <text id="local-transfer-period-label" x="716" y="366" font-size="10" fill="#a8b4bf">Siirtojakso</text>
      <text id="local-transfer-period" x="916" y="366" text-anchor="end" font-size="10">—</text>
    </g>
  </g>
</g>`;
const simulationSvg = simulationUi ? '<g id="sim-heating-settings-trigger" data-boiler-settings-toggle="1" role="button" tabindex="0" aria-label="Heating source settings" style="cursor:pointer"><rect x="342" y="386" width="20" height="20" rx="4" fill="#202830" stroke="#dce3e9" stroke-width="1.2"/><g stroke="#ffffff" fill="none" stroke-width="1.8"><circle cx="352" cy="396" r="4.5"/><path d="M352 389 V392 M352 400 V403 M345 396 H348 M356 396 H359 M347 391 L349 393 M355 399 L357 401 M357 391 L355 393 M349 399 L347 401"/></g></g>' : '';
const simulationControls = simulationUi ? [
  '<style>html,body{height:100%;min-height:0;overflow:hidden}body{display:flex;flex-direction:column}body>svg{flex:1 1 auto;width:100%;height:auto;min-height:0;max-height:66vh}#simulation-controls{flex:0 0 auto;max-height:34vh;overflow:auto;max-width:934px;width:100%;box-sizing:border-box;margin:0 auto;padding:5px 10px;background:#202830;border:1px solid #596773;border-radius:8px;color:#dce3e9;font:12px Arial,sans-serif}#simulation-controls h2{margin:0 0 4px;font-size:13px;font-weight:500}#simulation-controls .sim-grid{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:4px 9px;align-items:end}#simulation-controls label{display:flex;flex-direction:column;gap:1px;min-width:0;color:#a8b4bf}#simulation-controls label span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#simulation-controls label small{display:none}#simulation-controls output{color:#dce3e9;font-size:11px}#simulation-controls input{accent-color:#70a7ff;width:100%;margin:0}#simulation-controls button{background:#202830;color:#dce3e9;border:1px solid #596773;border-radius:5px;padding:4px 6px;cursor:pointer;white-space:nowrap}#simulation-controls button.active{background:#24538d;border-color:#70a7ff}.sim-actions{display:flex;gap:4px;align-items:end;flex-wrap:wrap}.sim-physics-readout{grid-column:1/-1;white-space:nowrap;overflow-x:auto;color:#a8b4bf;border-top:1px solid #43515c;padding-top:3px;font-size:11px}#sim-heating-settings-trigger-button{display:none}#sim-heating-settings{display:grid}.sim-settings{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px 9px;grid-column:1/-1;border-top:1px solid #43515c;margin-top:1px;padding-top:5px}.sim-settings h3{grid-column:1/-1;margin:0;color:#dce3e9;font-size:12px;font-weight:500}.sim-settings .sim-settings-intro,.sim-settings .sim-settings-help{display:none}.sim-settings .sim-settings-actions{grid-column:1/-1;display:flex;gap:5px;align-items:center}.sim-settings .sim-settings-status{color:#a8b4bf;min-height:14px}.sim-settings input[type=number]{box-sizing:border-box;width:100%;padding:3px 5px;background:#151b21;color:#dce3e9;border:1px solid #596773;border-radius:4px}@media(max-width:900px){body>svg{max-height:58vh}#simulation-controls{max-height:42vh}#simulation-controls .sim-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}@media(max-width:560px){body>svg{max-height:48vh}#simulation-controls{max-height:52vh;margin:0 6px;width:calc(100% - 12px);padding:6px 8px}#simulation-controls .sim-grid,.sim-settings{grid-template-columns:repeat(2,minmax(0,1fr))}}</style>',
  '<section id="simulation-controls" aria-label="Simulation controls"><h2 data-sim-key="title">Simulation controls</h2><div class="sim-grid"><button id="sim-heating-settings-trigger-button" type="button" data-sim-key="heatingSettings">⚙ Lämmönlähteiden rajat</button>',
  '<label><span data-sim-key="setpoint">Flow setpoint</span> <output id="sim-setpoint-value">30.0 °C</output><input id="sim-setpoint" type="range" min="20" max="45" step=".1" value="30"></label>',
  '<label><span data-sim-key="outdoor">Outdoor temperature</span> <output id="sim-outdoor-value">0.0 °C</output><input id="sim-outdoor" type="range" min="-25" max="25" step=".1" value="0"></label>',
  '<label><span data-sim-key="price">Spot price</span> <output id="sim-price-value">8.0 c/kWh</output><input id="sim-price" type="range" min="0" max="40" step=".1" value="8"></label>',
  '<label><span data-sim-key="speed">Time speed</span> <output id="sim-speed-value">60×</output><input id="sim-speed" type="range" min="1" max="60" step="1" value="60"></label>',
  '<div class="sim-actions"><button id="sim-pause" data-sim-key="pause">Pause</button><button id="sim-reset" data-sim-key="reset">Reset</button></div>',
  '<div class="sim-actions"><button id="sim-sensor-fault" data-sim-key="sensorFault">Sensor fault</button><button id="sim-network-fault" data-sim-key="networkFault">Network fault</button></div>',
  '<div class="sim-physics-readout"><span data-sim-key="slab">Floor slab</span>: <output id="sim-slab-value">— °C</output> · <span data-sim-key="indoor">Indoor</span>: <output id="sim-indoor-value">— °C</output> · <span data-sim-key="floorPower">To floor</span>: <output id="sim-floor-power-value">— kW</output> · <span data-sim-key="floorEnergy">Floor energy</span>: <output id="sim-floor-energy-value">— kWh</output> · <span data-sim-key="buildingLoss">Building loss</span>: <output id="sim-building-loss-value">— kW</output> / <output id="sim-building-loss-energy-value">— kWh</output> · <span data-sim-key="electricEnergy">Electric energy</span>: <output id="sim-electric-energy-value">— kWh</output> · <span data-sim-key="oilEnergy">Oil energy</span>: <output id="sim-oil-energy-value">— kWh</output></div>',
  '<div id="sim-heating-settings" class="sim-settings" aria-live="polite"><h3 data-sim-key="heatingSettings">Lämmönlähteiden rajat</h3>',
  '<label><span data-sim-key="oilStart">Öljy päälle alle</span><input id="sim-oil-start" type="number" min="20" max="70" step="0.5" value="40"></label>',
  '<label><span data-sim-key="oilStop">Öljy pois vähintään</span><input id="sim-oil-stop" type="number" min="20.5" max="90" step="0.5" value="75"></label>',
  '<label><span data-sim-key="electricStart">Sähkö päälle: pyynti +</span><input id="sim-electric-start" type="number" min="1" max="15" step="0.5" value="5"></label>',
  '<label><span data-sim-key="electricStop">Sähkö pois: pyynti +</span><input id="sim-electric-stop" type="number" min="1.5" max="20" step="0.5" value="10"></label>',
  '<h3 data-sim-key="physicsSettings">Lämpömallin parametrit</h3>',
  '<p class="sim-settings-intro" data-sim-key="physicsIntro">Nämä säädöt vaikuttavat vain simulaattorin lämpömalliin. Muuta yhtä arvoa kerrallaan ja seuraa sisälämpöä, laatan lämpöä sekä energiavirtoja.</p>',
  '<label><span data-sim-key="floorRoomTransfer">Laatasta huoneeseen (kW/K)</span><small data-sim-key="floorRoomTransferHelp">Tehokas kokonaislämmönsiirto laatan ja huoneen välillä. 0,45 kW/K tarkoittaa 1 °C erolla 0,45 kW ja 5 °C erolla noin 2,25 kW. Sisältää säteilyn, konvektion ja lattiarakenteen vaikutuksen.</small><input id="sim-floor-room-loss" type="number" min="0.05" max="2" step="0.01" value="0.45"></label>',
  '<label><span data-sim-key="buildingHeatLoss">Rakennuksen lämpöhäviö (kW/K)</span><small data-sim-key="buildingHeatLossControlHelp">Suurempi arvo jäähdyttää sisätilaa nopeammin ja kasvattaa lämmitystarvetta.</small><small data-sim-key="buildingHeatLossHelp">Kokeilualue: 0,10 erittäin hyvä · 0,15 hyvä · 0,20 normaali · 0,25 heikohko · 0,30 huono · 0,40 erittäin huono</small><input id="sim-building-heat-loss" type="number" min="0.02" max="1" step="0.01" value="0.1544"></label>',
  '<label><span data-sim-key="slabCapacity">Laatan lämpökapasiteetti (kJ/K)</span><small data-sim-key="slabCapacityHelp">Suurempi arvo tekee laatasta hitaammin lämpenevän ja jäähtyvän lämpövaraston.</small><input id="sim-slab-capacity" type="number" min="5000" max="60000" step="100" value="23073.6"></label>',
  '<div class="sim-settings-actions"><button id="sim-heating-save" data-sim-key="save">Tallenna</button><button id="sim-heating-cancel" data-sim-key="cancel">Peruuta</button><span id="sim-heating-status" class="sim-settings-status"></span></div></div>',
  '</div></section>'
].join('') : '';
const simulationScript = simulationUi ? [
  '<script>(function(){',
  'const words={fi:{title:"Simulaation säätimet",setpoint:"Menoveden pyynti",outdoor:"Ulkolämpötila",price:"Pörssihinta",speed:"Aikakerroin",pause:"Tauko",resume:"Jatka",reset:"Palauta",sensorFault:"Anturivika",networkFault:"Yhteysvika",slab:"Lattialaatta",indoor:"Sisälämpötila",floorPower:"Laattaan",floorEnergy:"Laatan energia",buildingLoss:"Rakennuksen häviö",electricEnergy:"Sähköenergia, kum.",oilEnergy:"Öljyenergia, kum.",heatingSettings:"Lämmönlähteiden rajat",physicsSettings:"Lämpömallin parametrit",physicsIntro:"Nämä säädöt vaikuttavat vain simulaattorin lämpömalliin. Muuta yhtä arvoa kerrallaan ja seuraa sisälämpöä, laatan lämpöä sekä energiavirtoja.",floorRoomTransfer:"Laatasta huoneeseen (kW/K)",floorRoomTransferHelp:"Tehokas kokonaislämmönsiirto laatan ja huoneen välillä. 0,45 kW/K tarkoittaa 1 °C erolla 0,45 kW ja 5 °C erolla noin 2,25 kW. Sisältää säteilyn, konvektion ja lattiarakenteen vaikutuksen.",buildingHeatLoss:"Rakennuksen lämpöhäviö (kW/K)",buildingHeatLossControlHelp:"Suurempi arvo jäähdyttää sisätilaa nopeammin ja kasvattaa lämmitystarvetta.",buildingHeatLossHelp:"Kokeilualue: 0,10 erittäin hyvä · 0,15 hyvä · 0,20 normaali · 0,25 heikohko · 0,30 huono · 0,40 erittäin huono",slabCapacity:"Laatan lämpökapasiteetti (kJ/K)",slabCapacityHelp:"Suurempi arvo tekee laatasta hitaammin lämpenevän ja jäähtyvän lämpövaraston.",oilStart:"Öljy päälle alle (°C)",oilStop:"Öljy pois vähintään (°C)",electricStart:"Sähkö päälle: pyynti + (°C)",electricStop:"Sähkö pois: pyynti + (°C)",save:"Tallenna",cancel:"Peruuta",saved:"Asetukset tallennettu",invalid:"Asetukset hylättiin"},en:{title:"Simulation controls",setpoint:"Flow setpoint",outdoor:"Outdoor temperature",price:"Spot price",speed:"Time speed",pause:"Pause",resume:"Resume",reset:"Reset",sensorFault:"Sensor fault",networkFault:"Network fault",slab:"Floor slab",indoor:"Indoor temperature",floorPower:"To floor",floorEnergy:"Floor energy",buildingLoss:"Building loss",electricEnergy:"Electric energy, total",oilEnergy:"Oil energy, total",heatingSettings:"Heating source limits",physicsSettings:"Thermal model parameters",physicsIntro:"These settings affect only the simulator thermal model. Change one value at a time and observe indoor temperature, slab temperature and energy flows.",floorRoomTransfer:"Floor-to-room transfer (kW/K)",floorRoomTransferHelp:"Effective total heat transfer between slab and room. At 0.45 kW/K, a 1 °C difference gives 0.45 kW and a 5 °C difference about 2.25 kW. Includes radiation, convection and floor construction effects.",buildingHeatLoss:"Building heat loss (kW/K)",buildingHeatLossControlHelp:"A higher value cools the indoor space faster and increases heating demand.",buildingHeatLossHelp:"Try: 0.10 very good · 0.15 good · 0.20 normal · 0.25 below average · 0.30 poor · 0.40 very poor",slabCapacity:"Slab thermal capacity (kJ/K)",slabCapacityHelp:"A higher value makes the slab heat up and cool down more slowly.",oilStart:"Oil on below (°C)",oilStop:"Oil off at or above (°C)",electricStart:"Electric on: setpoint + (°C)",electricStop:"Electric off: setpoint + (°C)",save:"Save",cancel:"Cancel",saved:"Settings saved",invalid:"Settings rejected"}};',
  'const applyLanguage=()=>{const lang=localStorage.getItem("boiler-lang")==="en"?"en":"fi",t=words[lang];document.querySelectorAll("[data-sim-key]").forEach(el=>{const key=el.dataset.simKey;if(key!=="pause"||!document.getElementById("sim-pause").classList.contains("active"))el.textContent=t[key]});document.getElementById("sim-pause").textContent=document.getElementById("sim-pause").classList.contains("active")?t.resume:t.pause};',
  'const post=body=>fetch("/api/simulate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});',
  'const set=(id,key,format)=>{const el=document.getElementById(id),out=document.getElementById(id+"-value");el.addEventListener("input",()=>{const value=Number(el.value),text=format(value);out.textContent=text;if(key==="outdoor"){const hmi=document.getElementById("local-outdoor");if(hmi)hmi.textContent=text}post({[key]:value})})};',
  'set("sim-setpoint","setpoint",v=>v.toFixed(1)+" °C");set("sim-outdoor","outdoor",v=>v.toFixed(1)+" °C");set("sim-price","price",v=>v.toFixed(1)+" c/kWh");set("sim-speed","speed",v=>v+"×");const updatePhysics=()=>fetch("/api/state",{cache:"no-store"}).then(r=>r.json()).then(d=>{const f=(v,u)=>Number.isFinite(Number(v))?Number(v).toFixed(2)+" "+u:"—";document.getElementById("sim-slab-value").textContent=f(d.slab_temperature,"°C");document.getElementById("sim-indoor-value").textContent=f(d.indoor_temperature,"°C");document.getElementById("sim-floor-power-value").textContent=f(d.floor_transfer_kw,"kW");document.getElementById("sim-floor-energy-value").textContent=f(d.floor_energy_kwh,"kWh");document.getElementById("sim-building-loss-value").textContent=f(d.building_loss_kw,"kW");document.getElementById("sim-building-loss-energy-value").textContent=f(d.building_loss_kwh,"kWh");document.getElementById("sim-electric-energy-value").textContent=f(d.electric_energy_kwh,"kWh");document.getElementById("sim-oil-energy-value").textContent=f(d.oil_energy_kwh,"kWh")}).catch(()=>{});updatePhysics();setInterval(updatePhysics,1000);',
  'document.getElementById("sim-pause").onclick=async function(){this.classList.toggle("active");applyLanguage();await post({paused:this.classList.contains("active")})};',
  'document.getElementById("sim-reset").onclick=()=>post({reset:true});',
  'for(const id of ["sim-sensor-fault","sim-network-fault"])document.getElementById(id).onclick=function(){this.classList.toggle("active");post({[id==="sim-sensor-fault"?"sensorFault":"networkFault"]:this.classList.contains("active")})};',
  'document.addEventListener("click",e=>{const b=e.target.closest("[data-control]");if(b){const [kind,value]=b.dataset.control.split(":");if(window.__pagesSimulation)post({control:{[kind]:value}})}});',
  'const limitIds=["sim-oil-start","sim-oil-stop","sim-electric-start","sim-electric-stop","sim-floor-room-loss","sim-building-heat-loss","sim-slab-capacity"];let savedLimits={};const limitMap={"sim-oil-start":"oil_start_c","sim-oil-stop":"oil_stop_c","sim-electric-start":"electric_start_margin_c","sim-electric-stop":"electric_stop_margin_c","sim-floor-room-loss":"floor_room_loss_kw_per_c","sim-building-heat-loss":"building_heat_loss_kw_per_c","sim-slab-capacity":"slab_capacity_kj_per_c"};const readLimits=()=>Object.fromEntries(limitIds.map(id=>[limitMap[id],Number(document.getElementById(id).value)]));const writeLimits=d=>{savedLimits={};limitIds.forEach(id=>{const value=Number(d[limitMap[id]]);if(Number.isFinite(value)){savedLimits[id]=value;document.getElementById(id).value=value.toFixed(id==="sim-slab-capacity"?1:2)}})};const loadLimits=()=>fetch("/api/state",{cache:"no-store"}).then(r=>r.json()).then(writeLimits);const triggers=[...document.querySelectorAll("#sim-heating-settings-trigger,#sim-heating-settings-trigger-button")],settings=document.getElementById("sim-heating-settings");if(settings){const toggle=()=>settings.classList.toggle("open");triggers.forEach(trigger=>{trigger.addEventListener("click",toggle);trigger.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();toggle()}})})};document.getElementById("sim-heating-save").onclick=async()=>{const body=readLimits(),status=document.getElementById("sim-heating-status"),heating={oil_start_c:body.oil_start_c,oil_stop_c:body.oil_stop_c,electric_start_margin_c:body.electric_start_margin_c,electric_stop_margin_c:body.electric_stop_margin_c},physics={floor_room_loss_kw_per_c:body.floor_room_loss_kw_per_c,building_heat_loss_kw_per_c:body.building_heat_loss_kw_per_c,slab_capacity_kj_per_c:body.slab_capacity_kj_per_c};try{if(heating.oil_stop_c<=heating.oil_start_c||heating.electric_stop_margin_c<=heating.electric_start_margin_c)throw new Error("invalid");const r=await post({heating_limits:heating,physics});if(!r.ok)throw new Error((await r.json()).error||"HTTP "+r.status);writeLimits(body);status.textContent=words[localStorage.getItem("boiler-lang")==="en"?"en":"fi"].saved}catch(e){status.textContent=words[localStorage.getItem("boiler-lang")==="en"?"en":"fi"].invalid}};document.getElementById("sim-heating-cancel").onclick=()=>{writeLimits(savedLimits);settings.classList.remove("open");document.getElementById("sim-heating-status").textContent=""};const languageButton=document.getElementById("lang");if(languageButton)languageButton.addEventListener("click",()=>setTimeout(applyLanguage,0));loadLimits();applyLanguage();})();</script>'
].join('') : '';
const previewBaseHtml = html;
const previewHtml = previewBaseHtml.replace('</svg>', '<style>#firmware-controls{display:none}</style>' + localControls + simulationSvg + '</svg>') + `<script>
(function(){
  const simulationMode=${simulationUi ? 'true' : 'false'};
  const root=document.getElementById('local-controls');
  if(!root)return;
  const status=document.getElementById('local-control-status');
  function postControl(body){return fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json','X-Boiler-Control-Confirm':'apply'},body:JSON.stringify(body)}).then(async r=>{if(!r.ok)throw Error(await r.text());return r})}
  function markOverride(kind,value){root.querySelectorAll('[data-control]').forEach(button=>{const parts=button.dataset.control.split(':');button.classList.toggle('active',parts[0]===kind&&parts[1]===value)})}
  async function setOverride(kind,value){markOverride(kind,value);try{await postControl({[kind]:value});status.textContent='Control updated';await sync()}catch(e){status.textContent='Control update failed';sync()}}
  function addAdvancedControls(){
    if(document.getElementById('local-advanced-controls'))return;
    const ns='http://www.w3.org/2000/svg',g=document.createElementNS(ns,'g');g.id='local-advanced-controls';
    g.innerHTML='<rect class="control-box" x="392" y="642" width="205" height="46" rx="8"/><text id="local-automation-label" x="405" y="661" font-size="10" fill="#a8b4bf">Automation</text><rect class="control-button" data-automation="false" x="476" y="648" width="52" height="24" rx="4"/><text data-automation="false" x="502" y="664" text-anchor="middle" font-size="10">AUTO</text><rect class="control-button" data-automation="true" x="532" y="648" width="60" height="24" rx="4"/><text data-automation="true" x="562" y="664" text-anchor="middle" font-size="10">OVERRIDE</text>';
    root.appendChild(g);
  }
  addAdvancedControls();
  const localText={
    fi:{controller:'Kattilanohjaus',history:'Historia',boost:'Käyttövesi',motor:'MOOTTORI',motorState:'Moottorin tila:',control:'Ohjaus',oil:'Öljy',electric:'Sähkö',hotWater:'Käyttövesi',boiler:'Kattila',activeLimit:'Aktiivinen raja',limits:'Rajat',remaining:'Jäljellä',boostRemaining:'Käyttövettä tehdään',heating:'Lämmönlähde',on:'PÄÄLLÄ',off:'POIS',electricityPrice:'Sähkö yhteensä',oilPrice:'Öljyn hinta',outdoor:'Ulkolämpötila',outdoorShort:'Ulko',forecast:'Ennuste',sourceInUse:'Ohjauksessa käytetään',info:'INFO',close:'SULJE',curve:'Peruskäyrä: 25 − 0,4 × ulko °C',curveLimit:'Rajattu alueelle 25–40 °C',setpointFormula:'Pyynti = peruskäyrä + offset',offsetFormula:'Offset = käsisäätö + siirtomaksu',curveFactor:'Käyräkerroin',setpoint:'Pyynti',offsetTitle:'Offset / pyynti',totalOffset:'Kokonaisoffset',manualOffset:'Käsisäätö',tariffOffset:'Siirtomaksun vaikutus',transferPeriod:'Siirtojakso',electricMode:'Sähkö',oilMode:'Öljy',winterDay:'Talvipäivä',winterNight:'Talviyö',otherSeason:'Muu aika',normal:'normaali',calibration:'kalibrointi',fallback:'palautus',hanTotal:'Sähköverkko',oilTank:'Öljysäiliö',boilerSettings:'Lämmönlähteiden asetukset',oilSettings:'Öljy',oilStartLimit:'Käynnistysraja',oilStopLimit:'Pysäytysraja',electricSettings:'Sähkövastus / pyynti',electricHelpOn:'PÄÄLLE = pyynti + käynnistys',electricHelpOff:'POIS = pyynti + pysäytys',electricStartMargin:'Käynnistysmarginaali',electricStopMargin:'Pysäytysmarginaali',resetDefaults:'Oletukset',save:'Tallenna',cancel:'Peruuta',settingsError:'Tarkista rajojen järjestys ja arvot',settingsSaved:'Lämmönlähteiden asetukset tallennettu',settingsFailed:'Asetusten tallennus epäonnistui'},
    en:{controller:'Boiler controller',history:'History',boost:'Hot water',motor:'MOTOR',motorState:'Motor state:',control:'Control',oil:'Oil',electric:'Electricity',hotWater:'Hot water',boiler:'Boiler',activeLimit:'Active limit',limits:'Limits',remaining:'Remaining',boostRemaining:'Hot water active',heating:'Heat source',on:'ON',off:'OFF',electricityPrice:'Electricity total',oilPrice:'Oil price',outdoor:'Outdoor temperature',outdoorShort:'Outdoor',forecast:'Forecast',sourceInUse:'Active temperature source',info:'INFO',close:'CLOSE',curve:'Base curve: 25 − 0.4 × outdoor °C',curveLimit:'Limited to 25–40 °C',setpointFormula:'Setpoint = base curve + offset',offsetFormula:'Offset = manual + transfer charge',curveFactor:'Curve factor',setpoint:'Setpoint',offsetTitle:'Offset / setpoint',totalOffset:'Total offset',manualOffset:'Manual offset',tariffOffset:'Transfer charge impact',transferPeriod:'Transfer period',electricMode:'Electricity',oilMode:'Oil',winterDay:'Winter day',winterNight:'Winter night',otherSeason:'Other season',normal:'normal',calibration:'calibration',fallback:'fallback',hanTotal:'Total',oilTank:'Oil tank',boilerSettings:'Heat source settings',oilSettings:'Oil',oilStartLimit:'Start limit',oilStopLimit:'Stop limit',electricSettings:'Electric heater / setpoint',electricHelpOn:'ON = setpoint + start margin',electricHelpOff:'OFF = setpoint + stop margin',electricStartMargin:'Start margin',electricStopMargin:'Stop margin',resetDefaults:'Reset defaults',save:'Save',cancel:'Cancel',settingsError:'Check limits and values',settingsSaved:'Heat source settings saved',settingsFailed:'Could not save settings'}
  };
  localText.fi.boilerTemp='Kattilan lämpötila';
  localText.en.boilerTemp='Boiler temperature';
  localText.fi.boilerTemp='Kattila';
  localText.en.boilerTemp='Boiler';
  localText.fi.boilerStatus='Kattilan tila';
  localText.en.boilerStatus='Boiler status';
  localText.fi.activeLimit='Raja';
  localText.en.activeLimit='Limit';
  localText.fi.heating='Lähde';
  localText.en.heating='Source';
  localText.fi.floorLoop='Kiertoon';
  localText.en.floorLoop='To loop';
  localText.fi.slabCharge='Lattiaan';
  localText.en.slabCharge='Into slab';
  localText.fi.floorOutPower='Lattiasta huoneeseen';
  localText.en.floorOutPower='From floor to room';
  localText.fi.indoorTemp='Sisä';
  localText.en.indoorTemp='Indoor';
  localText.fi.slabTemp='Laatta';
  localText.en.slabTemp='Slab';
  localText.fi.floorCharge='Varaus';
  localText.en.floorCharge='Charge';
  const localTextIds={
    'local-controller-name':'controller','local-history-label':'history','local-boost-label':'boost','local-motor-label':'motor','local-motor-state-label':'motorState','local-control-label':'control','local-oil-label':'oil','local-electric-label':'electric','local-hot-water-label':'hotWater','local-boost-remaining-label':'boostRemaining','local-heating-label':'heating','local-electricity-price-label':'electricityPrice','local-oil-price-label':'oilPrice','local-outdoor-label':'outdoorShort','local-forecast-label':'forecast','local-source-label':'sourceInUse','local-curve-label':'curve','local-curve-limit-label':'curveLimit','local-setpoint-formula-label':'setpointFormula','local-offset-formula-label':'offsetFormula','local-curve-factor-label':'curveFactor','local-setpoint-label':'setpoint','local-offset-title':'offsetTitle','local-total-offset-label':'totalOffset','local-manual-offset-label':'manualOffset','local-auto-offset-label':'tariffOffset','local-transfer-period-label':'transferPeriod','local-han-total-label':'hanTotal','local-oil-tank-label':'oilTank','local-boiler-card-title':'boilerStatus','local-boiler-settings-title':'boilerSettings','local-oil-settings-title':'oilSettings','local-oil-start-settings-label':'oilStartLimit','local-oil-stop-settings-label':'oilStopLimit','local-electric-settings-title':'electricSettings','local-electric-settings-help-on':'electricHelpOn','local-electric-settings-help-off':'electricHelpOff','local-electric-start-settings-label':'electricStartMargin','local-electric-stop-settings-label':'electricStopMargin','local-boiler-temp-label':'boilerTemp','local-active-limit-label':'activeLimit','local-floor-loop-label':'floorLoop','local-slab-charge-label':'slabCharge','local-floor-out-power-label':'floorOutPower','local-indoor-temp-label':'indoorTemp','local-slab-temp-label':'slabTemp','local-floor-charge-label':'floorCharge','local-boiler-settings-reset':'resetDefaults','local-boiler-settings-save':'save','local-boiler-settings-cancel':'cancel'
  };
  function applyLocalLanguage(){
    const lang=localStorage.getItem('boiler-lang')||'fi';
    const t=localText[lang]||localText.fi;
    Object.entries(localTextIds).forEach(([id,key])=>{const el=document.getElementById(id);if(el)el.textContent=t[key]});
    const footer=document.getElementById('footer-label');
    if(footer)footer.style.display='none';
    const mode=document.getElementById('local-heating-mode');
    if(mode&&window.__localHeatingMode)mode.textContent=t[window.__localHeatingMode]||'—';
    const motor=document.getElementById('local-motor-mode');
    if(motor&&window.__localMotorMode)motor.textContent=t[window.__localMotorMode]||window.__localMotorMode;
    const period=document.getElementById('local-transfer-period');
    if(period&&window.__localTransferPeriod)period.textContent=t[window.__localTransferPeriod]||'—';
    const source=document.getElementById('local-source');
    if(source&&window.__localSource)source.textContent=t[window.__localSource]||'—';
    const factor=document.getElementById('local-curve-factor');
    if(factor){const value=Number(localStorage.getItem('boiler-base-curve-factor')||0.4);factor.textContent=value.toFixed(1).replace('.',lang==='fi'?',':'.');}
    updateDateTime();
  }
  const settingLimits={
    oil_start_c:{min:20,max:70},oil_stop_c:{min:21,max:90},
    electric_start_margin_c:{min:1,max:15},electric_stop_margin_c:{min:2,max:20}
  };
  const settingDefaults={oil_start_c:40,oil_stop_c:75,electric_start_margin_c:5,electric_stop_margin_c:10};
  const settingState={...settingDefaults};
  let settingsOpen=false;
  function formatSetting(key){const value=Number(settingState[key]);return (key.startsWith('electric_')&&value>=0?'+':'')+value.toFixed(1)+' °C';}
  function renderSettings(){
    const ids={oil_start_c:'local-oil-start-setting',oil_stop_c:'local-oil-stop-setting',electric_start_margin_c:'local-electric-start-setting',electric_stop_margin_c:'local-electric-stop-setting'};
    Object.keys(ids).forEach(key=>{
      const el=document.getElementById(ids[key]);
      if(el)el.textContent=formatSetting(key);
    });
  }
  function setSettingsOpen(open){
    settingsOpen=open;
    const settings=document.getElementById('local-boiler-settings'),normal=document.getElementById('local-boiler-icons');
    if(settings)settings.style.display=open?'inline':'none';
    if(normal)normal.style.display=open?'none':'inline';
    if(open){Object.keys(settingState).forEach(key=>{settingState[key]=Number(window['__'+key] ?? settingState[key])});renderSettings();}
    const error=document.getElementById('local-boiler-settings-error');if(error)error.textContent='';
  }
  function validateSettings(){
    const keys=Object.keys(settingLimits);
    if(keys.some(key=>!Number.isFinite(settingState[key])||settingState[key]<settingLimits[key].min||settingState[key]>settingLimits[key].max))return false;
    return settingState.oil_stop_c>settingState.oil_start_c&&settingState.electric_stop_margin_c>settingState.electric_start_margin_c;
  }
  async function saveSettings(){
    const lang=localStorage.getItem('boiler-lang')||'fi',t=localText[lang]||localText.fi,error=document.getElementById('local-boiler-settings-error');
    if(!validateSettings()){if(error)error.textContent=t.settingsError;return;}
    let response;
    try{
      response=simulationMode
        ? await fetch('/api/simulate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({heating_limits:{...settingState}})})
        : await postControl({...settingState});
    }catch(e){if(error)error.textContent=t.settingsFailed+' · '+e.message;status.textContent=t.settingsFailed;return;}
    if(!response.ok){const body=await response.text();if(error)error.textContent=t.settingsFailed+' · '+body;status.textContent=t.settingsFailed;return;}
    Object.entries(settingState).forEach(([key,value])=>{window['__'+key]=value});
    setSettingsOpen(false);
    status.textContent=t.settingsSaved;
    sync().catch(()=>{});
  }
  function updateDateTime(){
    const dateEl=document.getElementById('local-date');
    const timeEl=document.getElementById('local-time');
    const versionEl=document.getElementById('local-version');
    if(!dateEl||!timeEl||!versionEl)return;
    const lang=localStorage.getItem('boiler-lang')||'fi';
    const now=new Date();
    const date=new Intl.DateTimeFormat(lang==='fi'?'fi-FI':'en-GB',{weekday:'short',day:'numeric',month:lang==='fi'?'numeric':'short',year:'numeric'}).format(now);
    const time=now.toLocaleTimeString(lang==='fi'?'fi-FI':'en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    dateEl.textContent=date;
    timeEl.textContent=time;
    const version=window.__localFwVersion||'boiler-iot-idf v0.14-normal-control';
    versionEl.textContent=version+(window.__localBuildId?' · '+window.__localBuildId:'');
  }
  async function syncHan(){
    try{
      const d=await (await fetch('/api/han?x='+Date.now(),{cache:'no-store'})).json();
      const value=v=>v==null||v===''||!Number.isFinite(Number(v))?'—':Number(v).toFixed(2)+' kW';
      document.getElementById('local-han-total').textContent=value(d.total_kw);
      document.getElementById('local-han-l1').textContent=value(d.l1_kw);
      document.getElementById('local-han-l2').textContent=value(d.l2_kw);
      document.getElementById('local-han-l3').textContent=value(d.l3_kw);
      const current=v=>v==null||v===''||!Number.isFinite(Number(v))?'—':Number(v).toFixed(1)+' A';
      document.getElementById('local-han-a1').textContent=current(d.l1_a);
      document.getElementById('local-han-a2').textContent=current(d.l2_a);
      document.getElementById('local-han-a3').textContent=current(d.l3_a);
      const state=document.getElementById('local-han-status');
      state.textContent='online'; state.style.fill='#72ff3d';
    }catch(e){
      const state=document.getElementById('local-han-status');
      if(state){state.textContent='offline';state.style.fill='#ff7070';}
    }
  }
  async function syncOil(){
    try{
      const d=await (await fetch('/api/oil?x='+Date.now(),{cache:'no-store'})).json();
      const lang=localStorage.getItem('boiler-lang')||'fi';
      const liters=Number(d.liters),percent=Number(d.percent),today=Number(d.today_liters);
      const value=v=>Number.isFinite(v)?v.toFixed(1):'—';
      document.getElementById('local-oil-tank-value').textContent=(lang==='fi'?'Jäljellä':'Remaining')+': '+value(liters)+' l · '+(lang==='fi'?'Pinta':'Level')+': '+value(percent)+' %';
      document.getElementById('local-oil-tank-today').textContent=(lang==='fi'?'Kulutus tänään':'Used today')+': '+value(today)+' l';
    }catch(e){document.getElementById('local-oil-tank-value').textContent='—';document.getElementById('local-oil-tank-today').textContent='—';}
  }
  const languageButton=document.getElementById('lang');
  if(languageButton)languageButton.addEventListener('click',()=>setTimeout(applyLocalLanguage,0));
  applyLocalLanguage();
  updateDateTime();
  syncHan();
  setInterval(syncHan,3000);
  syncOil();
  setInterval(syncOil,60000);
  setInterval(updateDateTime,1000);
  document.addEventListener('click',function(e){
    const settingsToggle=e.target.closest('[data-boiler-settings-toggle]');
    if(settingsToggle){setSettingsOpen(!settingsOpen);return;}
    const settingButton=e.target.closest('[data-setting-step]');
    if(settingButton){const [key,step]=settingButton.dataset.settingStep.split(':');const next=Math.round((settingState[key]+Number(step))*2)/2;if(settingLimits[key]&&next>=settingLimits[key].min&&next<=settingLimits[key].max){settingState[key]=next;renderSettings();}return;}
    if(e.target.closest('[data-boiler-settings-reset]')){Object.assign(settingState,settingDefaults);renderSettings();return;}
    if(e.target.closest('[data-boiler-settings-cancel]')){setSettingsOpen(false);return;}
    if(e.target.closest('[data-boiler-settings-save]')){saveSettings();return;}
    if(e.target.closest('#local-oil-tank-box')){window.location.href='/oil-history';return;}
    const infoButton=e.target.closest('[data-curve-info]');
    if(infoButton){
      const card=document.getElementById('local-outdoor-box');
      const expanded=card.classList.toggle('expanded');
      document.getElementById('local-outdoor-card').setAttribute('height',expanded?'180':'100');
      applyLocalLanguage();
      return;
    }
    const offsetInfoButton=e.target.closest('[data-offset-info]');
    if(offsetInfoButton){
      const card=document.getElementById('local-offset-box');
      const expanded=card.classList.toggle('expanded');
      document.getElementById('local-offset-card').setAttribute('height',expanded?'130':'72');
      return;
    }
    const curveButton=e.target.closest('[data-base-curve-step]');
    if(curveButton){
      const current=Number(localStorage.getItem('boiler-base-curve-factor')||0.4);
      const next=Math.max(0.4,Math.min(1.0,Math.round((current+Number(curveButton.dataset.baseCurveStep))*10)/10));
      localStorage.setItem('boiler-base-curve-factor',String(next));
      status.textContent='Base curve factor saved locally · firmware support pending';
      applyLocalLanguage();
      return;
    }
    const legacyControl=e.target.closest('[data-oil],[data-electric]');
    if(legacyControl){
      const kind=legacyControl.hasAttribute('data-oil')?'oil':'electric';
      setOverride(kind,legacyControl.getAttribute('data-'+kind));
      return;
    }
    const legacyBoost=e.target.closest('[data-boost]');
    if(legacyBoost){setBoost(legacyBoost.getAttribute('data-boost')==='true');return;}
    const b=e.target.closest('[data-control]');
    if(b){const [kind,value]=b.dataset.control.split(':');setOverride(kind,value);return;}
    const automation=e.target.closest('[data-automation]');
    if(automation){postControl({automation_override:automation.dataset.automation==='true'}).then(()=>sync()).catch(()=>{status.textContent='Automation mode update failed'});return;}
    const stepButton=e.target.closest('[data-offset-step]');
    if(stepButton) setManualOffset(Number(stepButton.dataset.offsetStep));
    const boostButton=e.target.closest('[data-boost-value]');
    if(boostButton) setBoost(boostButton.dataset.boostValue==='true');
    const calibrateButton=e.target.closest('[data-calibrate]');
    if(calibrateButton) requestCalibration();
  });
  async function setManualOffset(step){
    const current=Number(window.__manualOffset);
    if(!Number.isFinite(current))return;
    const next=Math.max(-10,Math.min(10,Math.round((current+step)*10)/10));
    try{
      const response=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json','X-Boiler-Control-Confirm':'apply'},body:JSON.stringify({offset:next})});
      if(!response.ok)throw new Error(await response.text());
      status.textContent='Manual offset updated';
      sync();
    }catch(e){status.textContent='Offset update failed';}
  }
  async function setBoost(active){
    try{
      const response=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json','X-Boiler-Control-Confirm':'apply'},body:JSON.stringify({boost:active})});
      if(!response.ok)throw new Error(await response.text());
      status.textContent='Boost command sent';
      sync();
    }catch(e){status.textContent='Boost command unavailable';}
  }
  async function requestCalibration(){
    try{
      const response=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json','X-Boiler-Control-Confirm':'apply'},body:JSON.stringify({command:'calibrate'})});
      const body=(await response.text()).trim();
      if(!response.ok)throw new Error('HTTP '+response.status+': '+(body||'no response body'));
      status.textContent='Calibration requested'+(body?' · '+body:'');
      sync();
    }catch(e){status.textContent='Calibration failed · '+e.message; console.error('Calibration request failed',e);}
  }
  async function sync(){
    try{
      const d=await (await fetch('/api/state',{cache:'no-store'})).json();
      window.__manualOffset=Number(d.manual_offset);
      window.__localFwVersion=d.fw_version||window.__localFwVersion||'boiler-iot-idf v0.14-normal-control'; window.__localBuildId=d.build_id||window.__localBuildId;
      window.__oilStart=Number(d.oil_start_c);window.__oilStop=Number(d.oil_stop_c);window.__electricStart=Number(d.electric_start_margin_c);window.__electricStop=Number(d.electric_stop_margin_c);
      window.__oil_start_c=window.__oilStart;window.__oil_stop_c=window.__oilStop;window.__electric_start_margin_c=window.__electricStart;window.__electric_stop_margin_c=window.__electricStop;
      updateDateTime();
      window.__boostActive=!!d.boost_active;
      const temperature=(value)=>value==null||!Number.isFinite(Number(value))?'—':Number(value).toFixed(1)+' °C';
      const boilerTemperature=Number(d.boiler), boilerRatio=Math.max(0,Math.min(1,(boilerTemperature-20)/40)), boilerColor='rgb('+Math.round(246-(246-196)*boilerRatio)+','+Math.round(192-(192-90)*boilerRatio)+','+Math.round(138-(138-32)*boilerRatio)+')';
      const supplyTemperatureValue=document.getElementById('supply-temperature');
      const returnTemperatureValue=document.getElementById('return-temperature');
      const deltaTemperatureValue=document.getElementById('delta-temperature');
      const boilerTemperatureValue=document.getElementById('boiler-temperature');
      if(supplyTemperatureValue)supplyTemperatureValue.textContent=temperature(d.outgoing);
      if(returnTemperatureValue)returnTemperatureValue.textContent=temperature(d.returning);
      if(deltaTemperatureValue)deltaTemperatureValue.textContent=temperature(d.delta);
      if(boilerTemperatureValue)boilerTemperatureValue.textContent=temperature(d.boiler);
      const limitSwitchIndicator=document.getElementById('limit-switch-indicator');
      if(limitSwitchIndicator)limitSwitchIndicator.setAttribute('fill',d.limit?'#ff7070':'#72ff3d');
      const valvePosition=document.getElementById('valve-position');
      if(valvePosition)valvePosition.textContent=Number.isFinite(Number(d.valve_percent))?Number(d.valve_percent).toFixed(0)+' %':'— %';
      const valvePositionBar=document.getElementById('valve-position-bar');
      if(valvePositionBar)valvePositionBar.setAttribute('width',Math.max(0,Math.min(110,Number(d.valve_percent)||0)*1.1));
      const electricState=document.getElementById('electric-heater-state');
      if(electricState)electricState.textContent=d.electric_enable?'ON':'OFF';
      const oilState=document.getElementById('oil-burner-state');
      if(oilState)oilState.textContent=d.oil_boiler_enable?'ON':'OFF';
      const boilerTemperatureEl=document.getElementById('boiler-temperature'); if(boilerTemperatureEl)boilerTemperatureEl.style.fill=Number.isFinite(boilerTemperature)?boilerColor:'';
      const supplyTemperature=Number(d.outgoing), setpointTemperature=Number(d.setpoint_target), supplyDelta=supplyTemperature-setpointTemperature;
      const supplyTemperatureEl=document.getElementById('supply-temperature'); if(supplyTemperatureEl)supplyTemperatureEl.style.fill=Number.isFinite(supplyDelta)?(supplyDelta>1?'#ff7070':supplyDelta<-1?'#63b3ed':'#72ff3d'):'';
      const uiLang=localStorage.getItem('boiler-lang')||'fi',uiText=localText[uiLang]||localText.fi;
      const limitStatus=document.getElementById('local-limit-status');
      if(limitStatus)limitStatus.textContent=d.limit?(uiLang==='en'?'LS: CLOSED':'LS: KIINNI'):(uiLang==='en'?'LS: OPEN':'LS: AUKI');
      document.getElementById('local-boiler-card-title').textContent=uiText.boilerStatus;
      document.getElementById('local-boiler-temp-value').textContent=temperature(d.boiler);
      const electricSelected=d.heating_mode==='electric';
      const electricRunning=!!d.electric_enable;
      const oilRunning=!!d.oil_boiler_enable;
      const useElectric=electricRunning||(!oilRunning&&electricSelected);
      const activeLimit=useElectric
        ? Number(d.setpoint_target)+Number(d.electric_stop_margin_c)
        : (oilRunning?Number(d.oil_stop_c):Number(d.oil_start_c));
      document.getElementById('local-active-limit-label').textContent=uiText.activeLimit;
      const activeLimitValueEl=document.getElementById('local-active-limit-value');
      activeLimitValueEl.textContent=activeLimit.toFixed(1)+' °C';
      activeLimitValueEl.style.fill='#72ff3d';
      const boilerTempValueEl=document.getElementById('local-boiler-temp-value');
      if(boilerTempValueEl&&Number.isFinite(boilerTemperature)&&Number.isFinite(activeLimit)){
        const boilerDelta=boilerTemperature-activeLimit;
        boilerTempValueEl.style.fill=boilerDelta>5?'#ff7070':boilerDelta<-5?'#63b3ed':'#72ff3d';
      }
      if(boilerTemperatureEl&&Number.isFinite(boilerTemperature)&&Number.isFinite(activeLimit)){
        const boilerDelta=boilerTemperature-activeLimit;
        boilerTemperatureEl.style.fill=boilerDelta>5?'#ff7070':boilerDelta<-5?'#63b3ed':'#72ff3d';
      }
      document.getElementById('local-heat-source-label').textContent=uiText.heating;
      document.getElementById('local-heat-source-value').textContent=useElectric?uiText.electric:uiText.oil;
      document.getElementById('local-electric-summary').textContent=uiText.electric+': '+(d.electric_enable?uiText.on:uiText.off);
      document.getElementById('local-electric-source-indicator').setAttribute('fill',d.electric_enable?'#55d68b':'#ff7070');
      document.getElementById('local-electric-limits').textContent=uiText.setpoint+' + ('+uiText.on+' / '+uiText.off+'): +'+Number(d.electric_start_margin_c).toFixed(1)+' / +'+Number(d.electric_stop_margin_c).toFixed(1)+' °C';
      document.getElementById('local-oil-summary').textContent=uiText.oil+': '+(d.oil_boiler_enable?uiText.on:uiText.off);
      document.getElementById('local-oil-source-indicator').setAttribute('fill',d.oil_boiler_enable?'#55d68b':'#ff7070');
      document.getElementById('local-oil-limits').textContent=uiText.boiler+' ('+uiText.on+' / '+uiText.off+'): '+Number(d.oil_start_c).toFixed(1)+' / '+Number(d.oil_stop_c).toFixed(1)+' °C';
      document.getElementById('local-hot-water-summary').textContent=uiText.hotWater+': '+(d.boost_active?uiText.on:uiText.off);
      document.getElementById('local-hot-water-indicator').setAttribute('fill',d.boost_active?'#55d68b':'#ff7070');
      document.getElementById('local-hot-water-limits').textContent=uiText.remaining+': '+(d.boost_active?(Number(d.boost_remaining_sec)>=60?Math.ceil(Number(d.boost_remaining_sec)/60)+' min':Number(d.boost_remaining_sec)+' sec'):'—');
      const floorLoop=document.getElementById('local-floor-loop-value'),slabCharge=document.getElementById('local-slab-charge-value'),floorOut=document.getElementById('local-floor-out-power-value'),floorCharge=document.getElementById('local-floor-charge'),floorChargeTrend=document.getElementById('local-floor-charge-trend'),indoorTemp=document.getElementById('local-indoor-temp'),indoorTrend=document.getElementById('local-indoor-trend'),slabTemp=document.getElementById('local-slab-temp'),slabTrend=document.getElementById('local-slab-trend');
      if(floorLoop)floorLoop.textContent=Number.isFinite(Number(d.floor_transfer_kw))?Number(d.floor_transfer_kw).toFixed(2)+' kW':'— kW';
      if(slabCharge)slabCharge.textContent=Number.isFinite(Number(d.slab_charge_kw))?Number(d.slab_charge_kw).toFixed(2)+' kW':'— kW';
      if(floorOut)floorOut.textContent=Number.isFinite(Number(d.floor_to_room_kw))?Number(d.floor_to_room_kw).toFixed(2)+' kW':'— kW';
      if(indoorTemp)indoorTemp.firstChild.textContent=Number.isFinite(Number(d.indoor_temperature))?Number(d.indoor_temperature).toFixed(1)+' °C ':'— °C ';
      if(indoorTrend){const previous=Number(window.__previousIndoorTemperature),current=Number(d.indoor_temperature);indoorTrend.textContent=Number.isFinite(previous)&&Number.isFinite(current)?(current>previous+0.005?'↑':current<previous-0.005?'↓':'→'):'→';window.__previousIndoorTemperature=current;}
      if(floorCharge){const slabTemperature=Number(d.slab_temperature),slabPercent=Math.max(0,Math.min(100,(slabTemperature-20)*10));floorCharge.firstChild.textContent=Number.isFinite(slabTemperature)?slabPercent.toFixed(0)+' % ':'— % ';}
      if(floorChargeTrend){const previous=Number(window.__previousSlabTemperature),current=Number(d.slab_temperature);floorChargeTrend.textContent=Number.isFinite(previous)&&Number.isFinite(current)?(current>previous+0.005?'↑':current<previous-0.005?'↓':'→'):'→';}
      if(slabTemp)slabTemp.firstChild.textContent=Number.isFinite(Number(d.slab_temperature))?Number(d.slab_temperature).toFixed(1)+' °C ':'— °C ';
      if(slabTrend){const previous=Number(window.__previousSlabTemperature),current=Number(d.slab_temperature);slabTrend.textContent=Number.isFinite(previous)&&Number.isFinite(current)?(current>previous+0.005?'↑':current<previous-0.005?'↓':'→'):'→';window.__previousSlabTemperature=current;}
      window.__localMotorMode=d.mode||'normal';
      window.__localSource=d.source==='forecast'?'forecast':d.source==='outdoor'?'outdoor':'fallback';
      window.__localTransferPeriod={1:'winterDay',2:'winterNight',3:'otherSeason'}[Number(d.transfer_period)]||'';
      const boostSeconds=Number(d.boost_remaining_sec)||0;
      root.querySelectorAll('[data-boost-value]').forEach(b=>b.classList.toggle('active',b.dataset.boostValue===String(!!d.boost_active)));
      document.getElementById('local-boost-time').textContent=d.boost_active?(boostSeconds>=60?Math.ceil(boostSeconds/60)+' min':boostSeconds+' sec'):'—';
      window.__localHeatingMode=d.heating_mode==='electric'?'electricMode':d.heating_mode==='oil'?'oilMode':'';
      const price=(value)=>value==null||!Number.isFinite(Number(value))?'—':Number(value).toFixed(2)+' c/kWh';
      document.getElementById('local-spot-price').textContent=price(d.electricity_price);
      document.getElementById('local-oil-price').textContent=price(d.oil_price);
      document.getElementById('local-setpoint').textContent=temperature(d.setpoint_target);
      document.getElementById('local-setpoint').style.fill='#72ff3d';
      document.getElementById('local-offset').textContent=temperature(d.offset);
      document.getElementById('local-manual-offset').textContent=temperature(d.manual_offset);
      document.getElementById('local-auto-offset').textContent=temperature(d.auto_offset);
      document.getElementById('local-outdoor').textContent=temperature(d.outdoor);
      document.getElementById('local-forecast').textContent=temperature(d.forecast);
      const forecastTime=document.getElementById('local-forecast-time'); if(forecastTime){const t=new Date(Date.now()+9*60*60*1000),lang=localStorage.getItem('boiler-lang')||'fi';forecastTime.textContent=t.toLocaleString(lang==='fi'?'fi-FI':'en-GB',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});}
      root.querySelectorAll('[data-control]').forEach(b=>{
        const [kind,value]=b.dataset.control.split(':');
        b.classList.toggle('active',String(d[kind+'_override']||'auto')===value);
      });
      root.querySelectorAll('[data-automation]').forEach(b=>b.classList.toggle('active',String(d.automation_override)===b.dataset.automation));
      applyLocalLanguage();
    }catch(e){status.textContent='Tilan haku epäonnistui';}
  }
  sync();setInterval(sync,3000);
})();
</script>` + simulationControls + simulationScript;

const oilHistoryHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Oil consumption history</title>
<style>body{margin:0;background:#111820;color:#dce3e9;font:14px Arial,sans-serif}main{max-width:1180px;margin:20px auto;padding:0 18px}.card{background:#202830;border:1px solid #596773;border-radius:8px;padding:14px;margin:12px 0}.muted{color:#a8b4bf}.summary{display:flex;gap:28px;flex-wrap:wrap}.summary strong{display:block;color:#fff;font-size:22px;margin-top:3px}svg{width:100%;height:auto;display:block;background:#151d24;border-radius:6px}.bar{fill:#d28a54}.bar.current{fill:#70a7ff}.bar:hover{fill:#f4c27a}.axis{stroke:#46535e}.tip{position:fixed;display:none;pointer-events:none;background:#172027;border:1px solid #71808c;border-radius:5px;padding:8px;line-height:1.45;white-space:nowrap;box-shadow:0 3px 12px #0008}.price-summary{display:flex;gap:28px;flex-wrap:wrap}.price-summary strong{display:block;color:#fff;font-size:20px;margin-top:3px}.price-table{width:100%;border-collapse:collapse}.price-table th,.price-table td{text-align:right;padding:6px 8px;border-bottom:1px solid #35424c}.price-table th:first-child,.price-table td:first-child{text-align:left}.price-table th{color:#a8b4bf;font-weight:normal}</style></head>
<body><main><p><a href="/">← Back to dashboard</a></p><h1>Oil consumption history</h1><p class="muted">Daily measured consumption and electricity price averages from the existing local data.</p><div class="card summary"><div>Total consumption<strong id="total">—</strong></div><div>Days<strong id="days">—</strong></div><div>Average<strong id="average">—</strong></div></div><div class="card"><svg id="chart" viewBox="0 0 1200 520" role="img" aria-label="Daily oil consumption bar chart"></svg><p id="status" class="muted">Loading…</p></div><div class="card"><h2>Electricity price averages</h2><p id="price-status" class="muted">Loading…</p><div class="price-summary"><div>Spot average<strong id="spot-average">—</strong></div><div>Spot + transfer<strong id="total-price-average">—</strong></div></div><table class="price-table"><thead><tr><th>Date</th><th>Spot</th><th>Spot + transfer</th><th>Samples</th></tr></thead><tbody id="price-rows"></tbody></table></div></main><div id="tip" class="tip"></div>
<script>(async function(){const chart=document.getElementById('chart'),tip=document.getElementById('tip'),status=document.getElementById('status'),priceStatus=document.getElementById('price-status');try{const r=await fetch('/api/oil-history',{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);const data=await r.json(),days=data.days||[];if(!days.length)throw Error('No oil history available');const total=days.reduce((s,d)=>s+Number(d.liters||0),0),avg=total/days.length,max=Math.max(1,...days.map(d=>Number(d.liters||0))),W=1200,H=520,L=58,R=18,T=24,B=78,plotH=H-T-B,gap=4,bw=Math.max(8,(W-L-R-gap*(days.length-1))/days.length);document.getElementById('total').textContent=total.toFixed(2)+' l';document.getElementById('days').textContent=days.length;document.getElementById('average').textContent=avg.toFixed(2)+' l/day';let out='';[0,.25,.5,.75,1].forEach(q=>{const y=T+plotH*(1-q),v=max*q;out+='<line class="axis" x1="'+L+'" x2="'+(W-R)+'" y1="'+y+'" y2="'+y+'"/><text x="'+(L-8)+'" y="'+(y+4)+'" text-anchor="end" fill="#a8b4bf" font-size="12">'+v.toFixed(1)+' l</text>'});days.forEach((d,i)=>{const v=Math.max(0,Number(d.liters||0)),h=v/max*plotH,x=L+i*(bw+gap),y=T+plotH-h,short=d.date.slice(5);out+='<rect class="bar'+(d.complete?'':' current')+'" x="'+x.toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+Math.max(1,h).toFixed(1)+'" data-index="'+i+'"><title>'+d.date+' · '+v.toFixed(2)+' l'+(d.complete?'':' · current day')+'</title></rect>';if(i===0||i===days.length-1||i%5===0)out+='<text x="'+(x+bw/2).toFixed(1)+'" y="'+(H-48)+'" text-anchor="middle" fill="#a8b4bf" font-size="11">'+short+'</text>'});chart.innerHTML=out;status.textContent=days.length+' days · latest '+days[days.length-1].date;const pr=await fetch('/api/oil-price-history?start='+encodeURIComponent(days[0].date)+'&end='+encodeURIComponent(days[days.length-1].date),{cache:'no-store'});if(!pr.ok)throw Error('Price history HTTP '+pr.status);const prices=(await pr.json()).days||[];if(!prices.length)throw Error('No electricity price history available');const pricesByDate=Object.fromEntries(prices.map(d=>[d.date,d]));const pMin=Math.min(...prices.map(d=>Number(d.total_avg))),pMax=Math.max(...prices.map(d=>Number(d.total_avg))),pLo=Math.floor(pMin-1),pHi=Math.ceil(pMax+1),py=v=>T+(pHi-v)/(pHi-pLo)*plotH,pricePath=days.map((d,i)=>{const p=pricesByDate[d.date];return p?((i?'L':'M')+(L+i*(bw+gap)+bw/2).toFixed(1)+' '+py(Number(p.total_avg)).toFixed(1)):''}).filter(Boolean).join(' ');let priceOverlay='<line x1="'+(W-R)+'" x2="'+(W-R)+'" y1="'+T+'" y2="'+(T+plotH)+'" stroke="#e9b86a"/><path d="'+pricePath+'" fill="none" stroke="#e9b86a" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>';[0,.25,.5,.75,1].forEach(q=>{const v=pLo+(pHi-pLo)*q,y=py(v);priceOverlay+='<text x="'+(W-R+8)+'" y="'+(y+4)+'" fill="#e9b86a" font-size="12">'+v.toFixed(1)+' c</text>'});chart.insertAdjacentHTML('beforeend',priceOverlay);chart.addEventListener('mousemove',e=>{const b=e.target.closest('.bar');if(!b)return;const d=days[Number(b.dataset.index)],p=pricesByDate[d.date];tip.style.display='block';tip.style.left=(e.clientX+14)+'px';tip.style.top=(e.clientY+14)+'px';tip.innerHTML=d.date+' · '+Number(d.liters).toFixed(2)+' l'+(d.complete?'':' · current day')+(p?'<br>Electricity total: '+Number(p.total_avg).toFixed(2)+' c/kWh':'')});chart.addEventListener('mouseleave',()=>tip.style.display='none');const avgOf=k=>prices.reduce((s,d)=>s+Number(d[k]||0),0)/prices.length;document.getElementById('spot-average').textContent=avgOf('spot_avg').toFixed(2)+' c/kWh';document.getElementById('total-price-average').textContent=avgOf('total_avg').toFixed(2)+' c/kWh';document.getElementById('price-rows').innerHTML=prices.map(d=>'<tr><td>'+d.date+'</td><td>'+Number(d.spot_avg).toFixed(2)+' c/kWh</td><td>'+Number(d.total_avg).toFixed(2)+' c/kWh</td><td>'+d.samples+'</td></tr>').join('');priceStatus.textContent=prices.length+' days · dynamically matched to oil history';}catch(e){if(status.textContent==='Loading…')status.textContent='Oil history unavailable · '+e.message;priceStatus.textContent='Electricity price history unavailable · '+e.message}})();</script></body></html>`;

const oilHistoryEnhancedHtml = oilHistoryHtml.replaceAll('#e9b86a', '#ff6b6b').replace('</body></html>', `<script>(async function(){const chart=document.getElementById('chart'),tip=document.getElementById('tip');try{const oil=(await (await fetch('/api/oil-history',{cache:'no-store'})).json()).days||[],prices=(await (await fetch('/api/oil-price-history?start='+encodeURIComponent(oil[0].date)+'&end='+encodeURIComponent(oil[oil.length-1].date),{cache:'no-store'})).json()).days||[];const byDate=Object.fromEntries(prices.map(d=>[d.date,d])),values=prices.map(d=>Number(d.outdoor_avg)).filter(Number.isFinite);if(!values.length)return;const W=1200,H=520,L=58,R=18,T=24,B=78,plotH=H-T-B,lo=Math.floor(Math.min(...values)-1),hi=Math.ceil(Math.max(...values)+1),oy=v=>T+(hi-v)/(hi-lo)*plotH;let path='';oil.forEach((d,i)=>{const v=Number(byDate[d.date]?.outdoor_avg),bar=chart.querySelector('.bar[data-index="'+i+'"]');if(!bar||!Number.isFinite(v))return;const x=Number(bar.getAttribute('x'))+Number(bar.getAttribute('width'))/2;path+=(path?'L':'M')+x.toFixed(1)+' '+oy(v).toFixed(1)});let overlay='<line x1="22" x2="22" y1="'+T+'" y2="'+(T+plotH)+'" stroke="#63b3ed"/><path d="'+path+'" fill="none" stroke="#63b3ed" stroke-width="2.5" stroke-dasharray="7 5" stroke-linejoin="round"/>';[0,.25,.5,.75,1].forEach(q=>{const v=lo+(hi-lo)*q,y=oy(v);overlay+='<text x="38" y="'+(y+5)+'" fill="#63b3ed" font-size="14" font-weight="700" style="paint-order:stroke;stroke:#151d24;stroke-width:3px">'+v.toFixed(1)+' °C</text>'});chart.insertAdjacentHTML('beforeend',overlay);chart.querySelectorAll('[stroke="#ff6b6b"],[fill="#ff6b6b"]').forEach(el=>{if(el.tagName.toLowerCase()==='path')el.setAttribute('stroke-dasharray','7 5');if(el.hasAttribute('fill'))el.setAttribute('fill','#ff6b6b');if(el.hasAttribute('stroke'))el.setAttribute('stroke','#ff6b6b')});chart.addEventListener('mousemove',e=>{const bar=e.target.closest('.bar');if(!bar)return;const d=oil[Number(bar.dataset.index)],p=byDate[d.date];if(p&&Number.isFinite(Number(p.outdoor_avg))){tip.innerHTML=d.date+' · '+Number(d.liters).toFixed(2)+' l<br>Electricity total: '+Number(p.total_avg).toFixed(2)+' c/kWh<br>Outdoor average: '+Number(p.outdoor_avg).toFixed(2)+' °C'}})}catch(e){console.warn('Outdoor overlay unavailable',e)}})();</script></body></html>`);

const oilHistoryDisplayHtml = oilHistoryEnhancedHtml.replace('</svg>', '<g pointer-events="none"><rect x="72" y="6" width="560" height="18" rx="4" fill="#151d24" opacity=".92"/><line x1="84" y1="15" x2="104" y2="15" stroke="#d28a54" stroke-width="5"/><text x="110" y="19" fill="#dce3e9" font-size="11">Oil · l/day</text><line x1="210" y1="15" x2="230" y2="15" stroke="#ff6b6b" stroke-width="3" stroke-dasharray="6 4"/><text x="236" y="19" fill="#dce3e9" font-size="11">Electricity total · c/kWh</text><line x1="430" y1="15" x2="450" y2="15" stroke="#63b3ed" stroke-width="2.5" stroke-dasharray="6 4"/><text x="456" y="19" fill="#dce3e9" font-size="11">Outdoor · °C</text></g></svg>').replace('</body>', '<script>(function(){const timer=setInterval(function(){const chart=document.getElementById("chart");if(!chart)return;const paths=chart.querySelectorAll("path[stroke=\\"#ff6b6b\\"],path[stroke=\\"#e9b86a\\"]");if(paths.length){paths.forEach(function(path){path.setAttribute("stroke","#ff6b6b");path.setAttribute("stroke-dasharray","7 5")});clearInterval(timer)}},100);setTimeout(function(){clearInterval(timer)},5000)})();</script></body>');

const oilHistoryGreenHtml = oilHistoryDisplayHtml.replaceAll('#ff6b6b', '#55d68b').replaceAll('#e9b86a', '#55d68b');
const oilHistoryFinalHtml = oilHistoryGreenHtml.replace('</body>', `<script>(function(){setTimeout(async function(){try{const chart=document.getElementById('chart');if(!chart)return;const oil=(await (await fetch('/api/oil-history',{cache:'no-store'})).json()).days||[],prices=(await (await fetch('/api/oil-price-history?start='+encodeURIComponent(oil[0].date)+'&end='+encodeURIComponent(oil[oil.length-1].date),{cache:'no-store'})).json()).days||[],byDate=Object.fromEntries(prices.map(d=>[d.date,d]));chart.querySelectorAll('path[stroke="#55d68b"],line[stroke="#55d68b"],text[fill="#55d68b"]').forEach(function(el){el.remove()});const bars=chart.querySelectorAll('.bar[data-index]'),W=1200,H=520,L=58,R=18,T=24,B=78,plotH=H-T-B,values=prices.map(d=>Number(d.total_avg)).filter(Number.isFinite),lo=Math.floor(Math.min(...values)-1),hi=Math.ceil(Math.max(...values)+1),py=v=>T+(hi-v)/(hi-lo)*plotH;let path='';oil.forEach(function(d,i){const p=byDate[d.date],bar=bars[i];if(!p||!bar)return;const x=Number(bar.getAttribute('x'))+Number(bar.getAttribute('width'))/2;path+=(path?'L':'M')+x.toFixed(1)+' '+py(Number(p.total_avg)).toFixed(1)});let out='<line x1="'+(W-R)+'" x2="'+(W-R)+'" y1="'+T+'" y2="'+(T+plotH)+'" stroke="#55d68b"/><path class="price-line" d="'+path+'" fill="none" stroke="#55d68b" stroke-width="3" stroke-dasharray="7 5" stroke-linejoin="round" stroke-linecap="round"/>';[0,.25,.5,.75,1].forEach(function(q){const v=lo+(hi-lo)*q,y=py(v);out+='<text x="'+(W-24)+'" y="'+(y+5)+'" text-anchor="end" fill="#55d68b" font-size="14" font-weight="700" style="paint-order:stroke;stroke:#151d24;stroke-width:3px">'+v.toFixed(1)+' c/kWh</text>'});chart.insertAdjacentHTML('beforeend',out)}catch(e){console.warn('Clean electricity overlay unavailable',e)}},1200)})();</script></body>`);
const oilHistoryNoNativeTooltipHtml = oilHistoryFinalHtml.replace('</body>', '<script>setTimeout(function(){document.querySelectorAll("#chart .bar title").forEach(function(title){title.remove()})},1500);</script></body>');
const oilHistoryReadableHtml = oilHistoryNoNativeTooltipHtml
  .replace('</head>', '<style>.chart-legend{display:flex;gap:22px;flex-wrap:wrap;align-items:center;margin:0 0 12px;padding:9px 11px;background:#151d24;border:1px solid #46535e;border-radius:6px;color:#dce3e9;font-size:14px;font-weight:600}.chart-legend span{display:inline-flex;align-items:center;gap:7px}.chart-legend i{display:inline-block;width:11px;height:14px;border:0;border-radius:2px;background:currentColor}.chart-legend .oil{color:#d28a54}.chart-legend .electricity{color:#55d68b}.chart-legend .outdoor{color:#63b3ed}</style></head>')
  .replace('<div class="card"><svg id="chart"', '<div class="card"><div class="chart-legend"><span class="oil"><i></i>Öljy / Oil · l/päivä</span><span class="electricity"><i></i>Sähkö yhteensä / Electricity total · c/kWh</span><span class="outdoor"><i></i>Ulkolämpötila / Outdoor · °C</span></div><svg id="chart"');

const oilHistoryBarsHtml = oilHistoryReadableHtml.replace('</body>', `<script>(function(){setTimeout(async function(){try{const chart=document.getElementById('chart');if(!chart||chart.querySelector('[data-series-bars]'))return;const oil=(await (await fetch('/api/oil-history',{cache:'no-store'})).json()).days||[],prices=(await (await fetch('/api/oil-price-history?start='+encodeURIComponent(oil[0].date)+'&end='+encodeURIComponent(oil[oil.length-1].date),{cache:'no-store'})).json()).days||[],byDate=Object.fromEntries(prices.map(d=>[d.date,d]));chart.querySelectorAll('path[stroke="#55d68b"],line[stroke="#55d68b"],text[fill="#55d68b"],path[stroke="#63b3ed"],line[stroke="#63b3ed"],text[fill="#63b3ed"]').forEach(function(el){el.remove()});const bars=chart.querySelectorAll('.bar[data-index]'),W=1200,H=520,L=58,R=18,T=24,B=78,plotH=H-T-B,green=prices.map(d=>Number(d.total_avg)).filter(Number.isFinite),blue=prices.map(d=>Number(d.outdoor_avg)).filter(Number.isFinite),gLo=Math.floor(Math.min(...green)-1),gHi=Math.ceil(Math.max(...green)+1),bLo=Math.floor(Math.min(...blue)-1),bHi=Math.ceil(Math.max(...blue)+1),gy=v=>T+(gHi-v)/(gHi-gLo)*plotH,by=v=>T+(bHi-v)/(bHi-bLo)*plotH,bottom=T+plotH;let out='<g data-series-bars>';oil.forEach(function(d,i){const p=byDate[d.date],bar=bars[i];if(!p||!bar)return;const x=Number(bar.getAttribute('x')),w=Number(bar.getAttribute('width')),sw=Math.max(2,w*.27),ox=x+w*.04,gx=x+w*.365,bx=x+w*.69;bar.setAttribute('x',ox.toFixed(1));bar.setAttribute('width',sw.toFixed(1));const gv=Number(p.total_avg),bv=Number(p.outdoor_avg);if(Number.isFinite(gv))out+='<rect x="'+gx.toFixed(1)+'" y="'+gy(gv).toFixed(1)+'" width="'+sw.toFixed(1)+'" height="'+Math.max(1,bottom-gy(gv)).toFixed(1)+'" fill="#55d68b" opacity=".95" data-series="electricity"><title>'+d.date+' · electricity total '+gv.toFixed(2)+' c/kWh</title></rect>';if(Number.isFinite(bv))out+='<rect x="'+bx.toFixed(1)+'" y="'+by(bv).toFixed(1)+'" width="'+sw.toFixed(1)+'" height="'+Math.max(1,bottom-by(bv)).toFixed(1)+'" fill="#63b3ed" opacity=".95" data-series="outdoor"><title>'+d.date+' · outdoor '+bv.toFixed(2)+' °C</title></rect>'});[0,.25,.5,.75,1].forEach(function(q){const gv=gLo+(gHi-gLo)*q,gyy=gy(gv),bv=bLo+(bHi-bLo)*q,byy=by(bv);out+='<text x="'+(W-24)+'" y="'+(gyy+5)+'" text-anchor="end" fill="#55d68b" font-size="14" font-weight="700" style="paint-order:stroke;stroke:#151d24;stroke-width:3px">'+gv.toFixed(1)+' c/kWh</text><text x="38" y="'+(byy+5)+'" fill="#63b3ed" font-size="14" font-weight="700" style="paint-order:stroke;stroke:#151d24;stroke-width:3px">'+bv.toFixed(1)+' °C</text>'});out+='</g>';chart.insertAdjacentHTML('beforeend',out)}catch(e){console.warn('History bars unavailable',e)}},1400)})();</script></body>`);

const historyStackedHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Boiler history</title><style>
body{margin:0;background:#111820;color:#dce3e9;font:14px Arial,sans-serif}main{max-width:1120px;margin:20px auto;padding:0 18px}a{color:#8fc7ff}.card{background:#202830;border:1px solid #596773;border-radius:8px;padding:14px}.muted{color:#a8b4bf}.legend{display:flex;gap:18px;flex-wrap:wrap;margin:0 0 12px;padding:9px 11px;background:#151d24;border:1px solid #46535e;border-radius:6px;font-weight:600}.legend span{display:inline-flex;align-items:center;gap:7px}.swatch{width:11px;height:14px;border-radius:2px;display:inline-block}.oil{background:#d28a54}.electricity{background:#55d68b}.outdoor{background:#63b3ed}.plot{margin:8px 0;background:#151d24;border-radius:6px;padding:5px 0}.plot h2{font-size:13px;font-weight:600;margin:3px 12px;color:#dce3e9}.plot h2 span{font-weight:400;color:#a8b4bf}.plot svg{width:100%;height:auto;display:block}.tip{position:fixed;display:none;pointer-events:none;background:#172027;border:1px solid #71808c;border-radius:5px;padding:8px;line-height:1.45;white-space:nowrap;box-shadow:0 3px 12px #0008;z-index:5}.axis{stroke:#34424d}.grid{stroke:#283641}.oilbar{fill:#d28a54}.price-line{fill:none;stroke:#55d68b;stroke-width:3}.outdoor-line{fill:none;stroke:#63b3ed;stroke-width:3}.crosshair{stroke:#dce3e9;stroke-dasharray:4 4;opacity:.65}</style></head><body><main><p><a href="/">← Back to dashboard</a></p><h1>Boiler history</h1><p class="muted">The three charts share the same date axis. Hover any chart to compare all values for one day.</p><div class="card"><div class="legend"><span><i class="swatch oil"></i>Öljy / Oil · l/päivä</span><span><i class="swatch electricity"></i>Sähkö yhteensä / Electricity total · c/kWh</span><span><i class="swatch outdoor"></i>Ulkolämpötila / Outdoor · °C</span></div><div class="plot"><h2>Öljynkulutus <span>/ Oil consumption · l/day</span></h2><svg id="oil-chart" viewBox="0 0 1200 170"></svg></div><div class="plot"><h2>Sähkön kokonaishinta <span>/ Electricity total · c/kWh</span></h2><svg id="price-chart" viewBox="0 0 1200 170"></svg></div><div class="plot"><h2>Ulkolämpötila <span>/ Outdoor temperature · °C</span></h2><svg id="outdoor-chart" viewBox="0 0 1200 190"></svg></div><p id="status" class="muted">Loading…</p></div></main><div id="tip" class="tip"></div><script>
(async function(){
  const oilChart=document.getElementById('oil-chart'),priceChart=document.getElementById('price-chart'),outdoorChart=document.getElementById('outdoor-chart'),tip=document.getElementById('tip'),status=document.getElementById('status');
  try{
    const oil=(await (await fetch('/api/oil-history',{cache:'no-store'})).json()).days||[];if(!oil.length)throw Error('No oil history available');
    const prices=(await (await fetch('/api/oil-price-history?start='+encodeURIComponent(oil[0].date)+'&end='+encodeURIComponent(oil[oil.length-1].date),{cache:'no-store'})).json()).days||[];const byDate=Object.fromEntries(prices.map(d=>[d.date,d]));
    const dates=oil.map(d=>d.date).filter(date=>byDate[date]),alignedOil=dates.map(date=>oil.find(d=>d.date===date)),W=1200,L=58,R=72,plotW=W-L-R,rows=[{el:oilChart,color:'#d28a54',key:'liters',unit:'l',title:'oil'},{el:priceChart,color:'#55d68b',key:'total_avg',unit:'c/kWh',title:'electricity'},{el:outdoorChart,color:'#63b3ed',key:'outdoor_avg',unit:'°C',title:'outdoor'}];
    function scale(values,h){const finite=values.filter(Number.isFinite),lo=Math.floor(Math.min(...finite)-1),hi=Math.ceil(Math.max(...finite)+1);return {lo,hi,y:v=>20+(hi-v)/(hi-lo)*(h-42)};}
    const oilScale=scale(oil.map(d=>Number(d.liters)),170),priceScale=scale(prices.map(d=>Number(d.total_avg)),170),outdoorScale=scale(prices.map(d=>Number(d.outdoor_avg)),190),x=i=>L+(i/Math.max(1,oil.length-1))*plotW;
    function axis(el,s,h,color,showDates){let out='';for(let i=0;i<=4;i++){const v=s.lo+(s.hi-s.lo)*i/4,y=s.y(v);out+='<line class="grid" x1="'+L+'" x2="'+(W-R)+'" y1="'+y+'" y2="'+y+'"/><text x="'+(L-8)+'" y="'+(y+4)+'" text-anchor="end" fill="'+color+'" font-size="12" font-weight="700">'+v.toFixed(1)+'</text>'}if(showDates)dates.forEach(function(date,i){if(i===0||i===dates.length-1||i%5===0)out+='<text x="'+x(i)+'" y="178" text-anchor="middle" fill="#a8b4bf" font-size="11">'+date.slice(5)+'</text>'});el.innerHTML=out;}
    axis(oilChart,oilScale,170,'#d28a54',false);axis(priceChart,priceScale,170,'#55d68b',false);axis(outdoorChart,outdoorScale,190,'#63b3ed',true);
    let oilBars='',pricePath='',outdoorPath='';alignedOil.forEach(function(d,i){const date=dates[i],xx=x(i),p=byDate[date],ow=Math.max(4,plotW/dates.length*.72),ov=Number(d.liters);oilBars+='<rect class="oilbar" x="'+(xx-ow/2)+'" y="'+oilScale.y(ov)+'" width="'+ow+'" height="'+(oilScale.y(oilScale.lo)-oilScale.y(ov))+'" data-i="'+i+'"/>';if(p){const pv=Number(p.total_avg),bv=Number(p.outdoor_avg);if(Number.isFinite(pv))pricePath+=(pricePath?'L':'M')+xx+' '+priceScale.y(pv);if(Number.isFinite(bv))outdoorPath+=(outdoorPath?'L':'M')+xx+' '+outdoorScale.y(bv)}});oilChart.insertAdjacentHTML('beforeend',oilBars);priceChart.insertAdjacentHTML('beforeend','<path class="price-line" d="'+pricePath+'"/>');outdoorChart.insertAdjacentHTML('beforeend','<path class="outdoor-line" d="'+outdoorPath+'"/>');
    function hover(e){const rect=e.currentTarget.getBoundingClientRect(),i=Math.max(0,Math.min(dates.length-1,Math.round((e.clientX-rect.left)/rect.width*(dates.length-1)))),d=alignedOil[i],p=byDate[dates[i]];tip.style.display='block';tip.style.left=(e.clientX+14)+'px';tip.style.top=(e.clientY+14)+'px';tip.innerHTML='<b>'+dates[i]+'</b><br>Öljy / Oil: '+Number(d.liters).toFixed(2)+' l/day<br>Sähkö / Electricity: '+(p?Number(p.total_avg).toFixed(2)+' c/kWh':'—')+'<br>Ulko / Outdoor: '+(p?Number(p.outdoor_avg).toFixed(2)+' °C':'—')}[oilChart,priceChart,outdoorChart].forEach(function(el){el.addEventListener('mousemove',hover);el.addEventListener('mouseleave',function(){tip.style.display='none'})});status.textContent=dates.length+' aligned days · '+prices.length+' electricity and outdoor samples';
  }catch(e){status.textContent='History unavailable · '+e.message;console.warn(e)}
})();</script></body></html>`;

const historyBarOverlayHtml = historyStackedHtml.replace('</body>', `<script>(async function(){try{const oil=(await (await fetch('/api/oil-history',{cache:'no-store'})).json()).days||[],prices=(await (await fetch('/api/oil-price-history?start='+encodeURIComponent(oil[0].date)+'&end='+encodeURIComponent(oil[oil.length-1].date),{cache:'no-store'})).json()).days||[],byDate=Object.fromEntries(prices.map(d=>[d.date,d])),dates=oil.map(d=>d.date).filter(date=>byDate[date]),W=1200,L=58,R=72,plotW=W-L-R,x=i=>L+(i/Math.max(1,dates.length-1))*plotW,scale=(values,h)=>{const a=values.filter(Number.isFinite),lo=Math.floor(Math.min(...a)-1),hi=Math.ceil(Math.max(...a)+1);return {lo,hi,y:v=>20+(hi-v)/(hi-lo)*(h-42)}},ps=scale(prices.map(d=>Number(d.total_avg)),170),os=scale(prices.map(d=>Number(d.outdoor_avg)),190),pc=document.getElementById('price-chart'),oc=document.getElementById('outdoor-chart');pc.querySelectorAll('.price-line,.pricebar').forEach(e=>e.remove());oc.querySelectorAll('.outdoor-line,.outdoorbar').forEach(e=>e.remove());let phtml='',ohtml='';dates.forEach(function(date,i){const p=byDate[date],xx=x(i),w=Math.max(4,plotW/dates.length*.72),pv=Number(p.total_avg),ov=Number(p.outdoor_avg);if(Number.isFinite(pv))phtml+='<rect x="'+(xx-w/2)+'" y="'+ps.y(pv)+'" width="'+w+'" height="'+(ps.y(ps.lo)-ps.y(pv))+'" fill="#55d68b" data-i="'+i+'"><title>'+date+' · '+pv.toFixed(2)+' c/kWh</title></rect>';if(Number.isFinite(ov))ohtml+='<rect x="'+(xx-w/2)+'" y="'+os.y(ov)+'" width="'+w+'" height="'+(os.y(os.lo)-os.y(ov))+'" fill="#63b3ed" data-i="'+i+'"><title>'+date+' · '+ov.toFixed(2)+' °C</title></rect>'});pc.insertAdjacentHTML('beforeend',phtml);oc.insertAdjacentHTML('beforeend',ohtml)}catch(e){console.warn('History bar overlay unavailable',e)}})();</script></body>`);

const historyLocalizedHtml = historyBarOverlayHtml.replace('<p><a href="/">← Back to dashboard</a></p>', '<p><a href="/" id="history-back">← Back to dashboard</a> <button id="history-lang" style="float:right;background:#202830;color:#dce3e9;border:1px solid #596773;border-radius:5px;padding:6px 10px;cursor:pointer">FI</button></p>').replace('</body>', `<script>(function(){const labels={fi:{back:'← Takaisin dashboardille',title:'Kattilan historia',intro:'Kolmessa kaaviossa on sama päivämääräakseli.',oil:'Öljy / l/päivä',price:'Sähkö yhteensä / snt/kWh',outdoor:'Ulkolämpötila / °C',oilTitle:'Öljynkulutus',priceTitle:'Sähkön kokonaishinta',outdoorTitle:'Ulkolämpötila'},en:{back:'← Back to dashboard',title:'Boiler history',intro:'The three charts share the same date axis.',oil:'Oil / l/day',price:'Electricity total / c/kWh',outdoor:'Outdoor / °C',oilTitle:'Oil consumption',priceTitle:'Electricity total price',outdoorTitle:'Outdoor temperature'}};let lang=localStorage.getItem('boiler-lang')==='en'?'en':'fi';const button=document.getElementById('history-lang');function apply(){const t=labels[lang],main=document.querySelector('main'),legend=[...document.querySelectorAll('.legend span')],heads=[...document.querySelectorAll('.plot h2')];document.getElementById('history-back').textContent=t.back;main.querySelector('h1').textContent=t.title;main.querySelector('p.muted').textContent=t.intro;legend[0].innerHTML='<i class="swatch oil"></i>'+t.oil;legend[1].innerHTML='<i class="swatch electricity"></i>'+t.price;legend[2].innerHTML='<i class="swatch outdoor"></i>'+t.outdoor;heads[0].innerHTML=t.oilTitle+' <span>· l/day</span>';heads[1].innerHTML=t.priceTitle+' <span>· c/kWh</span>';heads[2].innerHTML=t.outdoorTitle+' <span>· °C</span>';button.textContent=lang==='fi'?'EN':'FI';document.documentElement.lang=lang}button.onclick=()=>{lang=lang==='fi'?'en':'fi';localStorage.setItem('boiler-lang',lang);apply()};apply()})();</script></body>`);

const historyHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Boiler history</title>
<style>body{margin:0;background:#111820;color:#dce3e9;font:14px Arial,sans-serif}main{max-width:1100px;margin:20px auto;padding:0 18px}a{color:#8fc7ff}.card{background:#202830;border:1px solid #596773;border-radius:8px;padding:14px}svg{width:100%;height:auto;display:block;background:#151d24;border-radius:6px}.legend,.ranges{display:flex;gap:12px;margin:12px 0 4px;flex-wrap:wrap}.legend span:before{content:'';display:inline-block;width:18px;border-top:3px solid var(--c);margin:0 6px 3px 0}.ranges button{border:1px solid #596773;border-radius:5px;background:#202830;color:#dce3e9;padding:5px 10px;cursor:pointer}.ranges button.active{background:#35648a;border-color:#8fc7ff}.muted{color:#a8b4bf}.tip{position:fixed;display:none;pointer-events:none;background:#172027;border:1px solid #71808c;border-radius:5px;padding:8px;line-height:1.45;white-space:nowrap;box-shadow:0 3px 12px #0008}</style></head>
<body><main><p><a href="/">← Back to dashboard</a></p><h1>Boiler history · 24 h</h1><p class="muted">Outgoing, returning, setpoint and boiler temperature.</p><div class="card"><div class="ranges"><button data-hours="1">1 h</button><button data-hours="6">6 h</button><button data-hours="12">12 h</button><button data-hours="24" class="active">24 h</button></div><div class="legend"><span style="--c:#ff6b6b">Outgoing</span><span style="--c:#63b3ed">Returning</span><span style="--c:#f6c85f">Setpoint</span><span style="--c:#9b8cff">Boiler</span></div><svg id="chart" viewBox="0 0 1000 500" role="img" aria-label="24 hour boiler temperature history"></svg><p id="status" class="muted">Loading…</p></div></main><div id="tip" class="tip"></div>
<script>
(async function(){
  const chart=document.getElementById('chart'),status=document.getElementById('status'),tip=document.getElementById('tip'),buttons=[...document.querySelectorAll('[data-hours]')];
  try{
    const r=await fetch('/api/history?hours=24',{cache:'no-store'}); if(!r.ok)throw new Error('HTTP '+r.status);
    const data=await r.json(), rawPoints=data.points||[]; if(!rawPoints.length)throw new Error('No history available');
    let hours=24; const keys=[['outgoing','#ff6b6b'],['returning','#63b3ed'],['setpoint','#f6c85f'],['boiler','#9b8cff']];
    function render(){const end=new Date(rawPoints[rawPoints.length-1].timestamp).getTime(),all=rawPoints.filter(p=>new Date(p.timestamp).getTime()>=end-hours*3600000),step=Math.max(1,Math.ceil(all.length/600)),points=all.length>600?all.filter((_,i)=>i===0||i===all.length-1||i%step===0):all,W=1000,H=500,L=58,R=20,T=18,B=42,values=keys.flatMap(k=>points.map(p=>Number(p[k[0]])).filter(Number.isFinite)),min=Math.floor(Math.min(...values)-1),max=Math.ceil(Math.max(...values)+1),x=i=>L+(i/Math.max(1,points.length-1))*(W-L-R),y=v=>T+(max-v)/(max-min)*(H-T-B);let out='';for(let i=0;i<=5;i++){const v=min+(max-min)*i/5,yy=y(v);out+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+yy+'" y2="'+yy+'" stroke="#34424d"/><text x="'+(L-8)+'" y="'+(yy+4)+'" text-anchor="end" fill="#a8b4bf" font-size="12">'+v.toFixed(0)+'°</text>'}keys.forEach(([key,color])=>{const d=points.map((p,i)=>Number.isFinite(Number(p[key]))?((i?'L':'M')+' '+x(i).toFixed(1)+' '+y(Number(p[key])).toFixed(1)):'').filter(Boolean).join(' ');out+='<path d="'+d+'" fill="none" stroke="'+color+'" stroke-width="2.5"/>'});chart.innerHTML=out;status.textContent=all.length+' samples · updated '+new Date(rawPoints[rawPoints.length-1].timestamp).toLocaleString();chart.onmousemove=e=>{const r=chart.getBoundingClientRect(),i=Math.max(0,Math.min(points.length-1,Math.round((e.clientX-r.left)/r.width*(points.length-1)))),q=points[i];tip.style.display='block';tip.style.left=(e.clientX+14)+'px';tip.style.top=(e.clientY+14)+'px';tip.innerHTML=new Date(q.timestamp).toLocaleString()+'<br>Outgoing: '+Number(q.outgoing).toFixed(2)+' °C<br>Returning: '+Number(q.returning).toFixed(2)+' °C<br>Setpoint: '+Number(q.setpoint).toFixed(2)+' °C<br>Boiler: '+Number(q.boiler).toFixed(2)+' °C'};chart.onmouseleave=()=>tip.style.display='none'}
    buttons.forEach(b=>b.onclick=()=>{hours=Number(b.dataset.hours);buttons.forEach(x=>x.classList.toggle('active',x===b));render()}); render();
  }catch(e){status.textContent='History unavailable · '+e.message;}
})();
</script></body></html>`;

function send(res, status, type, body) {
  const data = Buffer.from(body);
  res.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Length': data.length});
  res.end(data);
}

function proxyDevice(req, res, path, hostname = '127.0.0.1', port = 8090) {
  const headers = {};
  for (const name of ['content-type', 'content-length', 'x-boiler-control-confirm', 'x-boiler-ota-confirm']) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  const upstream = http.request({
    hostname, port, path, method: req.method, headers
  }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('end', () => send(
      res,
      response.statusCode || 502,
      response.headers['content-type'] || 'text/plain; charset=utf-8',
      Buffer.concat(chunks)
    ));
  });
  upstream.on('error', err => send(res, 502, 'text/plain; charset=utf-8', String(err)));
  if (req.method === 'POST') req.pipe(upstream); else upstream.end();
}

function readPriceHistory(start, end, callback) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    callback(new Error('Invalid date range'));
    return;
  }
  const script = [
    'import sqlite3, json, datetime as dt',
    'from collections import defaultdict',
    'from zoneinfo import ZoneInfo',
    `db = ${JSON.stringify(historyDbPath)}`,
    `start = ${JSON.stringify(start)}`,
    `end = ${JSON.stringify(end)}`,
    "tz = ZoneInfo('Europe/Helsinki')",
    'con = sqlite3.connect(db)',
    "start_bound = (dt.date.fromisoformat(start) - dt.timedelta(days=1)).isoformat() + 'T00:00:00.000Z'",
    "end_bound = (dt.date.fromisoformat(end) + dt.timedelta(days=2)).isoformat() + 'T00:00:00.000Z'",
    "rows = con.execute('SELECT start_at, price FROM price_forecast WHERE start_at >= ? AND start_at < ? ORDER BY id', (start_bound, end_bound))",
    'latest = {}',
    'for start_at, price in rows: latest[start_at] = float(price)',
    'days = defaultdict(list)',
    "for start_at, price in latest.items():\n    local = dt.datetime.fromisoformat(start_at.replace('Z', '+00:00')).astimezone(tz)\n    date = local.date().isoformat()\n    if start <= date <= end:\n        winter = local.month >= 11 or local.month <= 3\n        transfer = 6.55 if winter and 7 <= local.hour < 22 else 4.65\n        days[date].append((price, transfer))",
    "outdoor_rows = con.execute('SELECT timestamp, outdoor FROM boiler_state WHERE timestamp >= ? AND timestamp < ? AND outdoor IS NOT NULL', (start_bound.replace('Z', '+00:00'), end_bound.replace('Z', '+00:00'))) ",
    'outdoor_days = defaultdict(list)',
    "for timestamp, outdoor in outdoor_rows:\n    local = dt.datetime.fromisoformat(timestamp.replace('Z', '+00:00')).astimezone(tz)\n    date = local.date().isoformat()\n    if start <= date <= end: outdoor_days[date].append(float(outdoor))",
    "result = [{'date': date, 'spot_avg': sum(v[0] for v in values) / len(values), 'transfer_avg': sum(v[1] for v in values) / len(values), 'total_avg': sum(v[0] + v[1] for v in values) / len(values), 'outdoor_avg': (sum(outdoor_days[date]) / len(outdoor_days[date]) if outdoor_days.get(date) else None), 'samples': len(values)} for date, values in sorted(days.items())]",
    "print(json.dumps({'days': result}, separators=(',', ':')))"
  ].join('\n');
  const historyKnownHosts = process.platform === 'win32' ? 'C:/Users/jonir/.ssh/known_hosts' : '/tmp/codex_known_hosts';
  const sshCommand = process.platform === 'win32' ? 'C:/Windows/System32/OpenSSH/ssh.exe' : 'ssh';
  let child;
  let temporaryScript;
  if (process.platform === 'win32') {
    temporaryScript = `${os.tmpdir()}\\boiler-price-${process.pid}.py`;
    fs.writeFileSync(temporaryScript, script, 'utf8');
    const command = `${sshCommand} -T -i ${historyDbKey} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=${historyKnownHosts} ${historyDbHost} python3 - < ${temporaryScript}`;
    child = spawn('cmd.exe', ['/d', '/s', '/c', command]);
  } else {
    child = spawn(sshCommand, ['-T', '-i', historyDbKey, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', `UserKnownHostsFile=${historyKnownHosts}`, historyDbHost, 'python3', '-']);
  }
  let output = '';
  let error = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { error += chunk; });
  child.on('error', callback);
  child.on('close', code => {
    if (temporaryScript) fs.rmSync(temporaryScript, {force: true});
    if (code !== 0) return callback(new Error(error.trim() || `price query exited ${code}`));
    try { callback(null, JSON.parse(output)); } catch (err) { callback(new Error(`Invalid price response: ${err.message}`)); }
  });
  const timeout = setTimeout(() => child.kill(), 20000);
  child.on('close', () => clearTimeout(timeout));
  if (process.platform !== 'win32') child.stdin.end(script);
}

const priceHistoryCache = new Map();
const priceHistoryCacheTtlMs = 10 * 60 * 1000;
const priceHistorySnapshotPath = root + '/tools/price-history-snapshot.json';

function readPriceHistorySnapshot(start, end) {
  const snapshot = JSON.parse(fs.readFileSync(priceHistorySnapshotPath, 'utf8'));
  return {days: (snapshot.days || []).filter(day => day.date >= start && day.date <= end)};
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') return send(res, 200, 'text/html; charset=utf-8', previewHtml);
  if (req.method === 'GET' && req.url === '/history') return send(res, 200, 'text/html; charset=utf-8', historyHtml);
  if (req.method === 'GET' && req.url === '/oil-history') return send(res, 200, 'text/html; charset=utf-8', historyLocalizedHtml);
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, 'text/plain; charset=utf-8', 'preview-ok\n');
  if (req.url === '/ota' || req.url === '/api/ota') {
    if (simulationUi) return send(res, 403, 'text/plain; charset=utf-8', 'OTA is disabled in simulation mode\n');
    return proxyDevice(req, res, req.url);
  }
  if (req.method === 'POST' && req.url === '/api/control') return proxyDevice(req, res, controlUpstreamPath, iotHost, iotPort);
  if (req.method === 'POST' && req.url === '/api/simulate') return proxyDevice(req, res, '/api/simulate', iotHost, iotPort);
  if (req.method === 'GET' && req.url.startsWith('/api/history')) return proxyDevice(req, res, req.url, iotHost, iotPort);
  if (req.method === 'GET' && req.url.startsWith('/api/han')) return proxyDevice(req, res, '/api/status', hanHost, hanPort);
  if (req.method === 'GET' && req.url.startsWith('/api/oil-history')) return proxyDevice(req, res, '/api/history', oilHost, oilPort);
  if (req.method === 'GET' && req.url.startsWith('/api/oil-price-history')) {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const start = query.get('start') || '';
    const end = query.get('end') || '';
    const cacheKey = `${start}:${end}`;
    const cached = priceHistoryCache.get(cacheKey);
    if (cached && Date.now() - cached.createdAt < priceHistoryCacheTtlMs) {
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(cached.data));
    }
    if (historyProxyUrl) {
      const upstreamUrl = `${historyProxyUrl}/api/oil-price-history?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
      return http.get(upstreamUrl, upstream => {
        const chunks = [];
        upstream.on('data', chunk => chunks.push(chunk));
        upstream.on('end', () => send(res, upstream.statusCode || 502, 'application/json; charset=utf-8', Buffer.concat(chunks)));
      }).on('error', err => send(res, 502, 'application/json; charset=utf-8', JSON.stringify({error: String(err)})));
    }
    try {
      const snapshot = readPriceHistorySnapshot(start, end);
      if (snapshot.days.length) {
        priceHistoryCache.set(cacheKey, {createdAt: Date.now(), data: snapshot});
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(snapshot));
      }
    } catch (_) {
      // Fall through to the live read-only query when no local snapshot exists.
    }
    readPriceHistory(start, end, (err, data) => {
      if (err) return send(res, 502, 'application/json; charset=utf-8', JSON.stringify({error: err.message}));
      priceHistoryCache.set(cacheKey, {createdAt: Date.now(), data});
      send(res, 200, 'application/json; charset=utf-8', JSON.stringify(data));
    });
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/api/oil')) return proxyDevice(req, res, '/api/status', oilHost, oilPort);
  if (req.method === 'GET' && req.url === '/api/state') {
    // Read state from the configured IoT backend directly. This also works
    // when the boiler controller is reachable through the 10.x IoT network
    // and no local SSH tunnel is present.
    http.get(`http://${iotHost}:${iotPort}/api/state`, upstream => {
      let data = '';
      upstream.on('data', chunk => data += chunk);
      upstream.on('end', () => send(res, upstream.statusCode || 502, 'application/json', data));
    }).on('error', err => send(res, 502, 'application/json', JSON.stringify({error: String(err)})));
    return;
  }
  send(res, 404, 'text/plain; charset=utf-8', 'Not found\n');
});

const exportDir = process.argv.includes('--export') ? process.env.BOILER_EXPORT_DIR : undefined;
if (exportDir) {
  fs.mkdirSync(exportDir, {recursive: true});
  const simulatorBadge = '<style>#pages-simulator-badge{position:fixed;z-index:10;left:12px;top:12px;padding:7px 11px;border:1px solid #55d68b;border-radius:6px;background:#172b22;color:#9fe0b8;font:600 11px Arial,sans-serif;letter-spacing:.08em}</style><div id="pages-simulator-badge">SIMULATOR · NO REAL HARDWARE</div>';
  const pageHtml = previewHtml.replace('<title>Kattilan prosessikuva</title>', '<title>Boiler Controller Interactive HMI Simulator</title>');
  fs.writeFileSync(exportDir + '/index.html', '<script>window.__pagesSimulation=true;</script>' + simulatorBadge + pageHtml + '<script src="pages-simulator.js"></script>');
  fs.writeFileSync(exportDir + '/history.html', historyHtml);
  process.exit(0);
}

const previewPort = Number(arg('port') || process.env.BOILER_PREVIEW_PORT || 8091);
server.listen(previewPort, '0.0.0.0', () => console.log('Boiler HMI preview: http://127.0.0.1:' + previewPort + '/'));
