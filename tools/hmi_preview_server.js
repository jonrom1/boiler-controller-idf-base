const fs = require('fs');
const http = require('http');

const iotHost = process.env.BOILER_IOT_HOST || '127.0.0.1';
const iotPort = Number(process.env.BOILER_IOT_PORT || '8080');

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
<text id="local-controller-name" x="36" y="42" font-size="20" font-weight="600" fill="#dce3e9">Kattilanohjaus</text>
<path d="M382 22 V48 M548 22 V48 M682 22 V48" stroke="#596773" stroke-width="1"/>
<text id="local-date" x="400" y="39" font-size="13" fill="#dce3e9">—</text>
<text id="local-time" x="566" y="39" font-size="13" fill="#dce3e9">—</text>
<text id="local-version" x="700" y="39" font-size="10" fill="#a8b4bf">—</text>
<g id="local-boiler-icons">
  <style>
    #local-boiler-icons .icon-cover{fill:#202830}
    #local-boiler-icons .heater-icon{fill:none;stroke:#f0c674;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
    #local-boiler-icons .burner-body{fill:#39454f;stroke:#b7c3cc;stroke-width:1.5}
    #local-boiler-icons .flame{fill:#ff9f68;stroke:#ffd0a8;stroke-width:1}
    #local-boiler-icons .run-indicator{fill:#78838c;stroke:#151b21;stroke-width:1}
  </style>
  <rect class="icon-cover" x="150" y="515" width="64" height="29" rx="3"/>
  <path class="heater-icon" d="M154 534 h7 l5 -8 10 16 10 -16 6 8 h8"/>
  <circle id="local-electric-indicator" class="run-indicator" cx="207" cy="534" r="5"/>
  <rect class="icon-cover" x="150" y="558" width="64" height="29" rx="3"/>
  <rect class="burner-body" x="153" y="566" width="24" height="12" rx="2"/>
  <circle class="burner-body" cx="181" cy="572" r="5"/>
  <path class="flame" d="M190 578 C186 573 192 570 191 565 C198 570 198 574 195 578 Z"/>
  <circle id="local-oil-indicator" class="run-indicator" cx="207" cy="572" r="5"/>
  <circle id="local-boiler-boost-indicator" class="run-indicator" cx="207" cy="604" r="5"/>
  <text id="local-boost-label" x="218" y="609" font-size="13">Käyttövesi</text>
  <text id="local-boiler-boost-state" x="345" y="609" text-anchor="end" font-size="13">OFF</text>
</g>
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
    #local-curve-info{display:none}
    #local-outdoor-box.expanded #local-curve-info{display:block}
    #local-offset-details{display:none}
    #local-offset-box.expanded #local-offset-details{display:block}
    #local-price-details{display:block}
    #local-command-details{display:block}
  </style>
  <rect id="local-control-card" class="control-box" x="392" y="390" width="205" height="245" rx="8"/>
  <text id="local-control-label" x="405" y="418" font-size="16" fill="#a8b4bf">Ohjaus</text>
  <text id="local-control-status" x="405" y="632" font-size="9" fill="#a8b4bf" style="display:none">—</text>
  <g id="local-command-details">
  <text id="local-oil-label" x="405" y="451" font-size="15">Öljy</text>
  <text id="local-electric-label" x="405" y="501" font-size="15">Sähkö</text>
  <g data-control-row="oil">
    <rect class="control-button" data-control="oil:auto" x="468" y="431" width="40" height="28" rx="5"/><text x="488" y="450" text-anchor="middle" font-size="10">AUTO</text>
    <rect class="control-button" data-control="oil:on" x="512" y="431" width="40" height="28" rx="5"/><text x="532" y="450" text-anchor="middle" font-size="11">ON</text>
    <rect class="control-button" data-control="oil:off" x="556" y="431" width="40" height="28" rx="5"/><text x="576" y="450" text-anchor="middle" font-size="11">OFF</text>
  </g>
  <g data-control-row="electric">
    <rect class="control-button" data-control="electric:auto" x="468" y="481" width="40" height="28" rx="5"/><text x="488" y="500" text-anchor="middle" font-size="10">AUTO</text>
    <rect class="control-button" data-control="electric:on" x="512" y="481" width="40" height="28" rx="5"/><text x="532" y="500" text-anchor="middle" font-size="11">ON</text>
    <rect class="control-button" data-control="electric:off" x="556" y="481" width="40" height="28" rx="5"/><text x="576" y="500" text-anchor="middle" font-size="11">OFF</text>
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
const simulationUi = process.env.BOILER_SIMULATION_UI === '1';
const simulationControls = simulationUi ? [
  '<style>html,body{height:auto;min-height:100%;overflow:auto}svg{height:auto;min-height:680px}#simulation-controls{max-width:934px;margin:12px auto 24px;padding:14px 18px;background:#202830;border:1px solid #596773;border-radius:8px;color:#dce3e9;font:13px Arial,sans-serif}#simulation-controls h2{margin:0 0 10px;font-size:15px;font-weight:500}#simulation-controls .sim-grid{display:grid;grid-template-columns:repeat(4,minmax(150px,1fr));gap:10px 18px}#simulation-controls label{display:flex;flex-direction:column;gap:4px;color:#a8b4bf}#simulation-controls output{color:#dce3e9}#simulation-controls input{accent-color:#70a7ff;width:100%}#simulation-controls button{background:#202830;color:#dce3e9;border:1px solid #596773;border-radius:5px;padding:6px 9px;cursor:pointer}#simulation-controls button.active{background:#24538d;border-color:#70a7ff}.sim-actions{display:flex;gap:8px;align-items:end;flex-wrap:wrap}@media(max-width:720px){#simulation-controls .sim-grid{grid-template-columns:repeat(2,minmax(130px,1fr))}}</style>',
  '<section id="simulation-controls" aria-label="Simulation controls"><h2 data-sim-key="title">Simulation controls</h2><div class="sim-grid">',
  '<label><span data-sim-key="setpoint">Flow setpoint</span> <output id="sim-setpoint-value">30.0 °C</output><input id="sim-setpoint" type="range" min="20" max="45" step=".1" value="30"></label>',
  '<label><span data-sim-key="outdoor">Outdoor temperature</span> <output id="sim-outdoor-value">0.0 °C</output><input id="sim-outdoor" type="range" min="-25" max="25" step=".1" value="0"></label>',
  '<label><span data-sim-key="price">Spot price</span> <output id="sim-price-value">8.0 c/kWh</output><input id="sim-price" type="range" min="0" max="40" step=".1" value="8"></label>',
  '<label><span data-sim-key="speed">Time speed</span> <output id="sim-speed-value">60×</output><input id="sim-speed" type="range" min="1" max="60" step="1" value="60"></label>',
  '<div class="sim-actions"><button id="sim-pause" data-sim-key="pause">Pause</button><button id="sim-reset" data-sim-key="reset">Reset</button></div>',
  '<div class="sim-actions"><button id="sim-sensor-fault" data-sim-key="sensorFault">Sensor fault</button><button id="sim-network-fault" data-sim-key="networkFault">Network fault</button></div>',
  '</div></section>'
].join('') : '';
const simulationScript = simulationUi ? [
  '<script>(function(){',
  'const words={fi:{title:"Simulaation säätimet",setpoint:"Menoveden pyynti",outdoor:"Ulkolämpötila",price:"Pörssihinta",speed:"Aikakerroin",pause:"Tauko",resume:"Jatka",reset:"Palauta",sensorFault:"Anturivika",networkFault:"Yhteysvika"},en:{title:"Simulation controls",setpoint:"Flow setpoint",outdoor:"Outdoor temperature",price:"Spot price",speed:"Time speed",pause:"Pause",resume:"Resume",reset:"Reset",sensorFault:"Sensor fault",networkFault:"Network fault"}};',
  'const applyLanguage=()=>{const lang=localStorage.getItem("boiler-lang")==="en"?"en":"fi",t=words[lang];document.querySelectorAll("[data-sim-key]").forEach(el=>{const key=el.dataset.simKey;if(key!=="pause"||!document.getElementById("sim-pause").classList.contains("active"))el.textContent=t[key]});document.getElementById("sim-pause").textContent=document.getElementById("sim-pause").classList.contains("active")?t.resume:t.pause};',
  'const post=body=>fetch("/api/simulate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});',
  'const set=(id,key,format)=>{const el=document.getElementById(id),out=document.getElementById(id+"-value");el.addEventListener("input",()=>{const value=Number(el.value),text=format(value);out.textContent=text;if(key==="outdoor"){const hmi=document.getElementById("local-outdoor");if(hmi)hmi.textContent=text}post({[key]:value})})};',
  'set("sim-setpoint","setpoint",v=>v.toFixed(1)+" °C");set("sim-outdoor","outdoor",v=>v.toFixed(1)+" °C");set("sim-price","price",v=>v.toFixed(1)+" c/kWh");set("sim-speed","speed",v=>v+"×");',
  'document.getElementById("sim-pause").onclick=async function(){this.classList.toggle("active");applyLanguage();await post({paused:this.classList.contains("active")})};',
  'document.getElementById("sim-reset").onclick=()=>post({reset:true});',
  'for(const id of ["sim-sensor-fault","sim-network-fault"])document.getElementById(id).onclick=function(){this.classList.toggle("active");post({[id==="sim-sensor-fault"?"sensorFault":"networkFault"]:this.classList.contains("active")})};',
  'document.addEventListener("click",e=>{const b=e.target.closest("[data-control]");if(b){const [kind,value]=b.dataset.control.split(":");const body=JSON.stringify({[kind]:value});if(window.__pagesSimulation){post({control:{[kind]:value}})}else{fetch("/api/control",{method:"POST",headers:{"Content-Type":"application/json","X-Boiler-Control-Confirm":"apply"},body}).then(()=>setTimeout(()=>window.location.reload(),150))}}});',
  'const languageButton=document.getElementById("lang");if(languageButton)languageButton.addEventListener("click",()=>setTimeout(applyLanguage,0));applyLanguage();})();</script>'
].join('') : '';
const previewHtml = html.replace('</svg>', '<style>#firmware-controls{display:none}</style>' + localControls + '</svg>') + `<script>
(function(){
  const root=document.getElementById('local-controls');
  if(!root)return;
  const status=document.getElementById('local-control-status');
  const localText={
    fi:{controller:'Kattilanohjaus',history:'Historia',boost:'Käyttövesi',motor:'MOOTTORI',motorState:'Moottorin tila:',control:'Ohjaus',oil:'Öljy',electric:'Sähkö',hotWater:'Käyttövesi',boostRemaining:'Käyttövettä tehdään',heating:'Lämmönlähde',electricityPrice:'Sähkö yhteensä',oilPrice:'Öljyn hinta',outdoor:'Ulkolämpötila',outdoorShort:'Ulko',forecast:'Ennuste',sourceInUse:'Ohjauksessa käytetään',info:'INFO',close:'SULJE',curve:'Peruskäyrä: 25 − 0,4 × ulko °C',curveLimit:'Rajattu alueelle 25–40 °C',setpointFormula:'Pyynti = peruskäyrä + offset',offsetFormula:'Offset = käsisäätö + siirtomaksu',curveFactor:'Käyräkerroin',setpoint:'Pyynti',offsetTitle:'Offset / pyynti',totalOffset:'Kokonaisoffset',manualOffset:'Käsisäätö',tariffOffset:'Siirtomaksun vaikutus',transferPeriod:'Siirtojakso',electricMode:'Sähkö',oilMode:'Öljy',winterDay:'Talvipäivä',winterNight:'Talviyö',otherSeason:'Muu aika',normal:'normaali',calibration:'kalibrointi',fallback:'palautus'},
    en:{controller:'Boiler controller',history:'History',boost:'Hot water',motor:'MOTOR',motorState:'Motor state:',control:'Control',oil:'Oil',electric:'Electricity',hotWater:'Hot water',boostRemaining:'Hot water active',heating:'Heat source',electricityPrice:'Electricity total',oilPrice:'Oil price',outdoor:'Outdoor temperature',outdoorShort:'Outdoor',forecast:'Forecast',sourceInUse:'Active temperature source',info:'INFO',close:'CLOSE',curve:'Base curve: 25 − 0.4 × outdoor °C',curveLimit:'Limited to 25–40 °C',setpointFormula:'Setpoint = base curve + offset',offsetFormula:'Offset = manual + transfer charge',curveFactor:'Curve factor',setpoint:'Setpoint',offsetTitle:'Offset / setpoint',totalOffset:'Total offset',manualOffset:'Manual offset',tariffOffset:'Transfer charge impact',transferPeriod:'Transfer period',electricMode:'Electricity',oilMode:'Oil',winterDay:'Winter day',winterNight:'Winter night',otherSeason:'Other season',normal:'normal',calibration:'calibration',fallback:'fallback'}
  };
  const localTextIds={
    'local-controller-name':'controller','local-history-label':'history','local-boost-label':'boost','local-motor-label':'motor','local-motor-state-label':'motorState','local-control-label':'control','local-oil-label':'oil','local-electric-label':'electric','local-hot-water-label':'hotWater','local-boost-remaining-label':'boostRemaining','local-heating-label':'heating','local-electricity-price-label':'electricityPrice','local-oil-price-label':'oilPrice','local-outdoor-label':'outdoorShort','local-forecast-label':'forecast','local-source-label':'sourceInUse','local-curve-label':'curve','local-curve-limit-label':'curveLimit','local-setpoint-formula-label':'setpointFormula','local-offset-formula-label':'offsetFormula','local-curve-factor-label':'curveFactor','local-setpoint-label':'setpoint','local-offset-title':'offsetTitle','local-total-offset-label':'totalOffset','local-manual-offset-label':'manualOffset','local-auto-offset-label':'tariffOffset','local-transfer-period-label':'transferPeriod'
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
    versionEl.textContent=version;
  }
  const languageButton=document.getElementById('lang');
  if(languageButton)languageButton.addEventListener('click',()=>setTimeout(applyLocalLanguage,0));
  applyLocalLanguage();
  updateDateTime();
  setInterval(updateDateTime,1000);
  document.addEventListener('click',function(e){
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
    const b=e.target.closest('[data-control]');
    if(b)status.textContent='Esikatselu · komennot pois käytöstä';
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
      window.__localFwVersion=d.fw_version||window.__localFwVersion||'boiler-iot-idf v0.14-normal-control';
      updateDateTime();
      window.__boostActive=!!d.boost_active;
      const temperature=(value)=>value==null||!Number.isFinite(Number(value))?'—':Number(value).toFixed(1)+' °C';
      document.getElementById('local-electric-indicator').style.fill=d.electric_enable?'#55d68b':'#78838c';
      document.getElementById('local-oil-indicator').style.fill=d.oil_boiler_enable?'#55d68b':'#78838c';
      document.getElementById('local-boiler-boost-indicator').style.fill=d.boost_active?'#55d68b':'#78838c';
      document.getElementById('local-boiler-boost-state').textContent=d.boost_active?'ON':'OFF';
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
      document.getElementById('local-offset').textContent=temperature(d.offset);
      document.getElementById('local-manual-offset').textContent=temperature(d.manual_offset);
      document.getElementById('local-auto-offset').textContent=temperature(d.auto_offset);
      document.getElementById('local-outdoor').textContent=temperature(d.outdoor);
      document.getElementById('local-forecast').textContent=temperature(d.forecast);
      root.querySelectorAll('[data-control]').forEach(b=>{
        const [kind,value]=b.dataset.control.split(':');
        b.classList.toggle('active',String(d[kind+'_override']||'auto')===value);
      });
      applyLocalLanguage();
    }catch(e){status.textContent='Tilan haku epäonnistui';}
  }
  sync();setInterval(sync,3000);
})();
</script>` + simulationControls + simulationScript;

const historyHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Boiler history</title>
<style>body{margin:0;background:#111820;color:#dce3e9;font:14px Arial,sans-serif}main{max-width:1100px;margin:20px auto;padding:0 18px}a{color:#8fc7ff}.card{background:#202830;border:1px solid #596773;border-radius:8px;padding:14px}svg{width:100%;height:auto;display:block;background:#151d24;border-radius:6px}.legend{display:flex;gap:18px;margin:12px 0 4px;flex-wrap:wrap}.legend span:before{content:'';display:inline-block;width:18px;border-top:3px solid var(--c);margin:0 6px 3px 0}.muted{color:#a8b4bf}</style></head>
<body><main><p><a href="/">← Back to dashboard</a></p><h1>Boiler history · 24 h</h1><p class="muted">Outgoing, returning, setpoint and boiler temperature.</p><div class="card"><div class="legend"><span style="--c:#ff6b6b">Outgoing</span><span style="--c:#63b3ed">Returning</span><span style="--c:#f6c85f">Setpoint</span><span style="--c:#9b8cff">Boiler</span></div><svg id="chart" viewBox="0 0 1000 500" role="img" aria-label="24 hour boiler temperature history"></svg><p id="status" class="muted">Loading…</p></div></main>
<script>
(async function(){
  const chart=document.getElementById('chart'),status=document.getElementById('status');
  try{
    const r=await fetch('/api/history?hours=24',{cache:'no-store'}); if(!r.ok)throw new Error('HTTP '+r.status);
    const data=await r.json(), points=data.points||[]; if(!points.length)throw new Error('No history available');
    const keys=[['outgoing','#ff6b6b'],['returning','#63b3ed'],['setpoint','#f6c85f'],['boiler','#9b8cff']];
    const W=1000,H=500,L=58,R=20,T=18,B=42, values=keys.flatMap(k=>points.map(p=>Number(p[k[0]])).filter(Number.isFinite));
    const min=Math.floor(Math.min(...values)-1), max=Math.ceil(Math.max(...values)+1), x=i=>L+(i/(Math.max(1,points.length-1)))*(W-L-R), y=v=>T+(max-v)/(max-min)*(H-T-B);
    let out=''; for(let i=0;i<=5;i++){const v=min+(max-min)*i/5, yy=y(v);out+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+yy+'" y2="'+yy+'" stroke="#34424d"/><text x="'+(L-8)+'" y="'+(yy+4)+'" text-anchor="end" fill="#a8b4bf" font-size="12">'+v.toFixed(0)+'°</text>'}
    keys.forEach(([key,color])=>{const d=points.map((p,i)=>Number.isFinite(Number(p[key]))?((i?'L':'M')+' '+x(i).toFixed(1)+' '+y(Number(p[key])).toFixed(1)):'').filter(Boolean).join(' ');out+='<path d="'+d+'" fill="none" stroke="'+color+'" stroke-width="2.5"/>'});
    chart.innerHTML=out; status.textContent=points.length+' samples · updated '+new Date(points[points.length-1].timestamp).toLocaleString();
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
  for (const name of ['content-type', 'content-length', 'x-boiler-ota-confirm']) {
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

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') return send(res, 200, 'text/html; charset=utf-8', previewHtml);
  if (req.method === 'GET' && req.url === '/history') return send(res, 200, 'text/html; charset=utf-8', historyHtml);
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, 'text/plain; charset=utf-8', 'preview-ok\n');
  if (req.url === '/ota' || req.url === '/api/ota') return proxyDevice(req, res, req.url);
  if (req.method === 'POST' && req.url === '/api/control') return proxyDevice(req, res, '/api/command', iotHost, iotPort);
  if (req.method === 'POST' && req.url === '/api/simulate') return proxyDevice(req, res, '/api/simulate', iotHost, iotPort);
  if (req.method === 'GET' && req.url.startsWith('/api/history')) return proxyDevice(req, res, req.url, iotHost, iotPort);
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

const exportDir = process.env.BOILER_EXPORT_DIR;
if (exportDir) {
  fs.mkdirSync(exportDir, {recursive: true});
  const simulatorBadge = '<style>#pages-simulator-badge{position:fixed;z-index:10;left:12px;top:12px;padding:7px 11px;border:1px solid #55d68b;border-radius:6px;background:#172b22;color:#9fe0b8;font:600 11px Arial,sans-serif;letter-spacing:.08em}</style><div id="pages-simulator-badge">SIMULATOR · NO REAL HARDWARE</div>';
  const pageHtml = previewHtml.replace('<title>Kattilan prosessikuva</title>', '<title>Boiler Controller Interactive HMI Simulator</title>');
  fs.writeFileSync(exportDir + '/index.html', '<script>window.__pagesSimulation=true;</script>' + simulatorBadge + pageHtml + '<script src="pages-simulator.js"></script>');
  fs.writeFileSync(exportDir + '/history.html', historyHtml);
  process.exit(0);
}

const previewPort = Number(process.env.BOILER_PREVIEW_PORT || 8091);
server.listen(previewPort, '0.0.0.0', () => console.log('Boiler HMI preview: http://127.0.0.1:' + previewPort + '/'));
