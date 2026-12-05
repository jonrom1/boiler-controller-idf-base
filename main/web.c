#include "web.h"
#include "app_config.h"
#include "app_state.h"
#include "ota.h"
#include "cJSON.h"
#include "esp_http_server.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "nvs.h"
#include "stepper.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <math.h>
#include <string.h>

static const char *TAG="web";
static httpd_handle_t server;
static esp_err_t ota_error(httpd_req_t *req,const char *status,const char *message);

#define OTA_UPLOAD_BUFFER_SIZE 2048
#define OTA_MAX_CONSECUTIVE_TIMEOUTS 4
#define OTA_CONFIRM_HEADER "X-Boiler-OTA-Confirm"
#define OTA_CONFIRM_VALUE "install"
#define CONTROL_CONFIRM_HEADER "X-Boiler-Control-Confirm"
#define CONTROL_CONFIRM_VALUE "apply"

static const char HISTORY_HTML[] =
"<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><title>Boiler history</title>"
"<style>body{margin:0;background:#111820;color:#dce3e9;font:14px Arial,sans-serif}main{max-width:1100px;margin:20px auto;padding:0 18px}a{color:#8fc7ff}.card{background:#202830;border:1px solid #596773;border-radius:8px;padding:14px}svg{width:100%;height:auto;display:block;background:#151d24;border-radius:6px}.legend{display:flex;gap:18px;margin:12px 0 4px;flex-wrap:wrap}.legend span:before{content:'';display:inline-block;width:18px;border-top:3px solid var(--c);margin:0 6px 3px 0}.muted{color:#a8b4bf}</style>"
"<main><p><a href=/>&larr; Back to dashboard</a></p><h1>Boiler history · 24 h</h1><p class=muted>Outgoing, returning, setpoint and boiler temperature.</p><div class=card><div class=legend><span style='--c:#ff6b6b'>Outgoing</span><span style='--c:#63b3ed'>Returning</span><span style='--c:#f6c85f'>Setpoint</span><span style='--c:#9b8cff'>Boiler</span></div><svg id=chart viewBox='0 0 1000 500'></svg><p id=status class=muted>Loading...</p></div></main>"
"<script>(async function(){const chart=document.getElementById('chart'),status=document.getElementById('status');try{const r=await fetch('/api/history?hours=24',{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);const data=await r.json(),p=data.points||[];if(!p.length)throw Error('No history available');const keys=[['outgoing','#ff6b6b'],['returning','#63b3ed'],['setpoint','#f6c85f'],['boiler','#9b8cff']],W=1000,H=500,L=58,R=20,T=18,B=42,v=keys.flatMap(k=>p.map(x=>Number(x[k[0]])).filter(Number.isFinite)),lo=Math.floor(Math.min(...v)-1),hi=Math.ceil(Math.max(...v)+1),x=i=>L+i/Math.max(1,p.length-1)*(W-L-R),y=n=>T+(hi-n)/(hi-lo)*(H-T-B);let out='';for(let i=0;i<=5;i++){const n=lo+(hi-lo)*i/5,yy=y(n);out+='<line x1='+L+' x2='+(W-R)+' y1='+yy+' y2='+yy+' stroke=#34424d/><text x='+(L-8)+' y='+(yy+4)+' text-anchor=end fill=#a8b4bf font-size=12>'+n.toFixed(0)+'°</text>'}keys.forEach(k=>{const d=p.map((q,i)=>Number.isFinite(Number(q[k[0]]))?((i?'L':'M')+' '+x(i).toFixed(1)+' '+y(Number(q[k[0]])).toFixed(1)):'').filter(Boolean).join(' ');out+='<path d=\"'+d+'\" fill=none stroke='+k[1]+' stroke-width=2.5/>'});chart.innerHTML=out;status.textContent=p.length+' samples · updated '+new Date(p[p.length-1].timestamp).toLocaleString()}catch(e){status.textContent='History unavailable · '+e.message}})();</script>";

static cJSON *number_or_null(float value) { return isfinite(value)?cJSON_CreateNumber(value):cJSON_CreateNull(); }
static const char *control_mode_name(control_mode_t mode) { return mode==CONTROL_FALLBACK?"fallback":mode==CONTROL_CALIBRATION?"calibration":"normal"; }
static const char *override_name(heat_override_t mode) { return mode==HEAT_OVERRIDE_ON?"on":mode==HEAT_OVERRIDE_OFF?"off":"auto"; }

static esp_err_t health_get(httpd_req_t *req) {
    httpd_resp_set_type(req,"text/plain");
    return httpd_resp_sendstr(req,"ok\n");
}

static esp_err_t history_page_get(httpd_req_t *req) {
    httpd_resp_set_type(req,"text/html; charset=utf-8");
    httpd_resp_set_hdr(req,"Cache-Control","no-store");
    return httpd_resp_send(req,HISTORY_HTML,HTTPD_RESP_USE_STRLEN);
}

static esp_err_t history_api_get(httpd_req_t *req) {
    esp_http_client_config_t cfg={.url=CONFIG_BOILER_HISTORY_URL,.timeout_ms=15000,.keep_alive_enable=false};
    esp_http_client_handle_t client=esp_http_client_init(&cfg);
    if(!client)return ota_error(req,"502 Bad Gateway","History client initialization failed\n");
    esp_err_t err=esp_http_client_open(client,0);
    if(err!=ESP_OK){esp_http_client_cleanup(client);return ota_error(req,"502 Bad Gateway","History backend unavailable\n");}
    esp_http_client_fetch_headers(client);
    int status=esp_http_client_get_status_code(client);
    if(status!=200){esp_http_client_close(client);esp_http_client_cleanup(client);return ota_error(req,"502 Bad Gateway","History backend returned an error\n");}
    httpd_resp_set_type(req,"application/json");
    httpd_resp_set_hdr(req,"Cache-Control","no-store");
    char buffer[2048]; int read;
    do { read=esp_http_client_read(client,buffer,sizeof(buffer)); if(read>0 && httpd_resp_send_chunk(req,buffer,read)!=ESP_OK){esp_http_client_close(client);esp_http_client_cleanup(client);return ESP_FAIL;} } while(read>0);
    esp_http_client_close(client); esp_http_client_cleanup(client);
    return httpd_resp_send_chunk(req,NULL,0);
}

static esp_err_t state_get(httpd_req_t *req) {
    boiler_state_t s; app_state_get(&s);
    cJSON *j=cJSON_CreateObject();
    cJSON_AddStringToObject(j,"fw_version",BOILER_FW_VERSION);
    cJSON_AddItemToObject(j,"boiler",number_or_null(s.boiler));
    cJSON_AddItemToObject(j,"outgoing",number_or_null(s.outgoing));
    cJSON_AddItemToObject(j,"returning",number_or_null(s.returning));
    cJSON_AddItemToObject(j,"delta",number_or_null(s.outgoing-s.returning));
    cJSON_AddNumberToObject(j,"setpoint",s.setpoint);
    cJSON_AddItemToObject(j,"outdoor",number_or_null(s.outdoor));
    cJSON_AddNumberToObject(j,"setpoint_target",s.setpoint_target);
    cJSON_AddNumberToObject(j,"manual_offset",s.manual_offset);
    cJSON_AddNumberToObject(j,"auto_offset",s.auto_offset);
    cJSON_AddNumberToObject(j,"offset",s.offset);
    cJSON_AddNumberToObject(j,"steps",s.stepper_position);
    cJSON_AddNumberToObject(j,"max_steps",STEPPER_OPEN_POSITION);
    cJSON_AddNumberToObject(j,"stepper_speed",s.stepper_speed);
    cJSON_AddNumberToObject(j,"stepper_speed_limit",s.stepper_speed_limit);
    cJSON_AddNumberToObject(j,"outgoing_slope",s.outgoing_slope);
    cJSON_AddNumberToObject(j,"valve_percent",(s.stepper_position*100)/STEPPER_OPEN_POSITION);
    cJSON_AddBoolToObject(j,"stepper_moving",s.stepper_moving);
    cJSON_AddBoolToObject(j,"stepper_calibrated",s.stepper_calibrated);
    cJSON_AddBoolToObject(j,"stepper_enabled",s.stepper_control_enabled);
    cJSON_AddBoolToObject(j,"stepper_fault",s.stepper_fault);
    cJSON_AddStringToObject(j,"mode",control_mode_name(s.control_mode));
    cJSON_AddStringToObject(j,"source",s.control_mode==CONTROL_FALLBACK?"fallback":s.forecast_valid?"forecast":"outdoor");
    cJSON_AddBoolToObject(j,"limit",s.limit_active);
    cJSON_AddBoolToObject(j,"oil_boiler_enable",s.oil_enable);
    cJSON_AddBoolToObject(j,"electric_enable",s.electric_enable);
    cJSON_AddStringToObject(j,"oil_override",override_name(s.oil_override));
    cJSON_AddStringToObject(j,"electric_override",override_name(s.electric_override));
    cJSON_AddBoolToObject(j,"boost_active",s.boost_active);
    cJSON_AddNumberToObject(j,"boost_remaining_sec",s.boost_active&&s.boost_until_us>esp_timer_get_time()?(s.boost_until_us-esp_timer_get_time()+999999)/1000000:0);
    cJSON_AddStringToObject(j,"heating_mode",s.heating_mode==HEATING_OIL?"oil":s.heating_mode==HEATING_ELECTRIC?"electric":"unknown");
    cJSON_AddItemToObject(j,"spot_price",number_or_null(s.spot_price));
    cJSON_AddItemToObject(j,"transfer_price",number_or_null(s.transfer_price));
    cJSON_AddItemToObject(j,"oil_price",number_or_null(s.oil_price));
    cJSON_AddItemToObject(j,"electricity_price",number_or_null(s.spot_price+s.transfer_price));
    cJSON_AddNumberToObject(j,"control_input_valid",s.control_valid_mask);
    cJSON_AddNumberToObject(j,"transfer_period",s.transfer_period);
    cJSON_AddBoolToObject(j,"temperatures_valid",s.temperatures_valid);
    cJSON_AddNumberToObject(j,"sensor_age_ms",s.temperatures_at_us?(esp_timer_get_time()-s.temperatures_at_us)/1000:-1);
    cJSON_AddNumberToObject(j,"sensor_errors",s.sensor_errors);
    cJSON_AddBoolToObject(j,"wifi",s.wifi_connected);
    cJSON_AddBoolToObject(j,"mqtt",s.mqtt_connected);
    cJSON_AddNumberToObject(j,"mqtt_reconnects",s.mqtt_reconnects);
    char *body=cJSON_PrintUnformatted(j);
    httpd_resp_set_type(req,"application/json");
    httpd_resp_set_hdr(req,"Cache-Control","no-store");
    esp_err_t result=httpd_resp_sendstr(req,body);
    cJSON_free(body); cJSON_Delete(j); return result;
}

static const char INDEX_HTML[] =
"<!doctype html><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
"<title>Kattilan prosessikuva</title>"
"<style>html,body{width:100%;height:100%;margin:0;overflow:hidden;background:#151b21}svg{display:block;width:100%;height:100%}.top-link{position:fixed;z-index:5;top:12px;padding:8px 14px;border:1px solid #596773;border-radius:6px;background:#202830;color:#dce3e9;font:600 14px Arial,sans-serif;text-decoration:none}.top-link:hover{background:#2b3842}#history{right:160px}#ota{right:86px}#lang{right:12px;cursor:pointer}</style>"
"<button id=\"lang\" type=\"button\" aria-label=\"Change language\">EN</button>"
"<a id=\"history\" class=\"top-link\" href=\"/history\">History</a>"
"<a id=\"ota\" class=\"top-link\" href=\"/ota\">OTA</a>"
"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"100%\" height=\"100%\" viewBox=\"0 0 1000 680\" preserveAspectRatio=\"xMidYMid meet\" role=\"img\" aria-label=\"Kattilan prosessikuva\"><style>text{font-family:Arial,sans-serif;fill:#dce3e9}.label{font-size:15px;fill:#a8b4bf}.value{font-size:27px;font-weight:600}.panel{fill:#202830;stroke:#596773;stroke-width:1.5}.pipe{fill:none;stroke-width:6;stroke-linejoin:round;stroke-linecap:round}.symbol{fill:#202830;stroke:#b7c3cc;stroke-width:2}</style><rect width=\"1000\" height=\"680\" rx=\"12\" fill=\"#151b21\"/><text id=\"diagram-title\" x=\"36\" y=\"42\" font-size=\"24\" font-weight=\"600\">Kattilanohjaus / Prosessi</text><path d=\"M36 62 H964\" stroke=\"#39454f\"/><g id=\"supply-pipe\"><path class=\"pipe\" stroke=\"#ce665d\" d=\"M200 292 H112 Q98 292 98 278 V155 Q98 141 112 141 H650 Q664 141 664 155 V390 Q664 404 678 404 H900 Q914 404 914 418 V427 Q914 441 900 441 H706 Q692 441 692 455 V464 Q692 478 706 478 H900 Q914 478 914 492 V501 Q914 515 900 515 H706 Q692 515 692 529 V538 Q692 552 706 552 H900 Q914 552 914 566 V575 Q914 589 900 589 H664\"/><path d=\"M590 134 l12 7 -12 7\" fill=\"none\" stroke=\"#f1b3ad\" stroke-width=\"2\"/></g><g id=\"return-pipe\"><path class=\"pipe\" stroke=\"#599ac5\" d=\"M664 589 H620 Q606 589 606 575 V306 Q606 292 592 292 H300\"/><path d=\"M558 285 l-12 7 12 7\" fill=\"none\" stroke=\"#a8d1eb\" stroke-width=\"2\"/></g><path id=\"boiler-pipe\" class=\"pipe\" stroke=\"#ce665d\" d=\"M250 342 V374\"/><g id=\"boiler\"><rect class=\"panel\" x=\"130\" y=\"374\" width=\"240\" height=\"245\" rx=\"22\"/><text id=\"boiler-name\" x=\"250\" y=\"408\" text-anchor=\"middle\" class=\"label\">JÄSPI ECOLUX 17</text><text id=\"boiler-type\" x=\"250\" y=\"434\" text-anchor=\"middle\" class=\"label\">Kattila · 180 l</text><text id=\"boiler-temperature\" x=\"250\" y=\"479\" text-anchor=\"middle\" class=\"value\">— °C</text><path d=\"M150 500 H350\" stroke=\"#43515c\"/><g id=\"electric-heater\"><path d=\"M153 530 h8 l6 -8 12 16 12 -16 6 8 h8\" stroke=\"#a8b4bf\" stroke-width=\"2\" fill=\"none\"/><text id=\"electric-label\" x=\"218\" y=\"535\" font-size=\"15\">Sähkövastus</text><text id=\"electric-heater-state\" x=\"345\" y=\"535\" text-anchor=\"end\" font-size=\"15\">—</text></g><g id=\"oil-burner\"><circle cx=\"178\" cy=\"571\" r=\"9\" fill=\"#78838c\"/><text id=\"oil-label\" x=\"218\" y=\"576\" font-size=\"15\">Öljypoltin</text><text id=\"oil-burner-state\" x=\"345\" y=\"576\" text-anchor=\"end\" font-size=\"15\">—</text></g></g><g id=\"mixing-valve\"><path class=\"symbol\" d=\"M200 267 L250 292 L200 317 Z M300 267 L250 292 L300 317 Z M225 342 L250 292 L275 342 Z\"/><path d=\"M250 251 V279\" stroke=\"#b7c3cc\" stroke-width=\"3\"/><circle class=\"symbol\" cx=\"250\" cy=\"224\" r=\"27\"/><text x=\"250\" y=\"231\" text-anchor=\"middle\" font-size=\"20\">M</text></g><g id=\"limit-switch\"><rect class=\"panel\" x=\"145\" y=\"207\" width=\"61\" height=\"34\" rx=\"4\"/><circle id=\"limit-switch-indicator\" cx=\"157\" cy=\"224\" r=\"4\" fill=\"#78838c\"/><text x=\"181\" y=\"229\" font-size=\"13\" text-anchor=\"middle\">LS01</text><path d=\"M206 224 H223\" stroke=\"#78838c\" stroke-dasharray=\"3 3\"/></g><g id=\"valve-readout\"><rect class=\"panel\" x=\"177\" y=\"84\" width=\"146\" height=\"99\" rx=\"7\"/><text id=\"valve-label\" x=\"250\" y=\"111\" text-anchor=\"middle\" class=\"label\">Venttiilin asento</text><text id=\"valve-position\" x=\"250\" y=\"145\" text-anchor=\"middle\" class=\"value\">— %</text><rect x=\"195\" y=\"160\" width=\"110\" height=\"5\" rx=\"2\" fill=\"#39454f\"/><rect id=\"valve-position-bar\" x=\"195\" y=\"160\" width=\"0\" height=\"5\" rx=\"2\" fill=\"#a8b4bf\"/></g><g id=\"supply-readout\"><rect class=\"panel\" x=\"392\" y=\"94\" width=\"174\" height=\"88\" rx=\"7\"/><text id=\"supply-label\" x=\"410\" y=\"119\" class=\"label\">MENOVESI →</text><text id=\"supply-temperature\" x=\"410\" y=\"155\" class=\"value\">— °C</text></g><g id=\"delta-readout\"><rect class=\"panel\" x=\"392\" y=\"191\" width=\"174\" height=\"67\" rx=\"7\"/><text id=\"delta-label\" x=\"410\" y=\"215\" class=\"label\">ΔT</text><text id=\"delta-temperature\" x=\"548\" y=\"240\" text-anchor=\"end\" font-size=\"23\">— °C</text></g><g id=\"return-readout\"><rect class=\"panel\" x=\"392\" y=\"269\" width=\"174\" height=\"88\" rx=\"7\"/><text id=\"return-label\" x=\"410\" y=\"294\" class=\"label\">← PALUUVESI</text><text id=\"return-temperature\" x=\"410\" y=\"330\" class=\"value\">— °C</text></g><g id=\"floor-heating\"><rect class=\"panel\" x=\"698\" y=\"298\" width=\"236\" height=\"76\" rx=\"7\"/><text id=\"floor-label\" x=\"816\" y=\"330\" text-anchor=\"middle\" font-size=\"21\">Lattialämmitys</text><text x=\"816\" y=\"353\" text-anchor=\"middle\" class=\"label\">190 m²</text></g><text id=\"footer-label\" x=\"36\" y=\"652\" font-size=\"12\" fill=\"#8795a0\">Toiminnallinen prosessikuva · mittausarvot API-rajapinnasta</text></svg>"
"<style>#firmware-controls{position:fixed;right:18px;bottom:18px;width:365px;padding:12px;background:#202830;border:1px solid #596773;border-radius:8px;color:#dce3e9;font:13px Arial,sans-serif;z-index:4;box-sizing:border-box}#firmware-controls h3{margin:0 0 8px;font-size:16px}#firmware-controls .row{display:flex;align-items:center;gap:5px;margin:5px 0}#firmware-controls .row label{width:125px;color:#a8b4bf}#firmware-controls button{background:#202830;color:#dce3e9;border:1px solid #596773;border-radius:4px;padding:4px 8px;cursor:pointer}#firmware-controls button:hover{background:#2b3842}#firmware-controls button.active{background:#24538d;border-color:#70a7ff}#firmware-controls .value{margin-left:auto;font-size:12px}#firmware-control-status{color:#a8b4bf;margin-top:7px;min-height:16px}</style>"
"<style>#firmware-controls{left:calc(50% - 180px);right:auto;width:330px}</style>"
"<section id=\"firmware-controls\"><h3>Control / Ohjaus</h3><div class=\"row\"><label>Oil / Öljy</label><button data-oil=\"auto\">AUTO</button><button data-oil=\"on\">ON</button><button data-oil=\"off\">OFF</button></div><div class=\"row\"><label>Electric / Sähkö</label><button data-electric=\"auto\">AUTO</button><button data-electric=\"on\">ON</button><button data-electric=\"off\">OFF</button></div><div class=\"row\"><label>Käyttövesi / Boost</label><button data-boost=\"true\">ON</button><button data-boost=\"false\">OFF</button><span id=\"fw-boost-time\" class=\"value\">—</span></div><div class=\"row\"><label>Manual offset</label><button data-offset=\"-0.1\">−</button><span id=\"fw-manual-offset\" class=\"value\">—</span><button data-offset=\"0.1\">+</button></div><div class=\"row\"><label>Setpoint / Pyynti</label><span id=\"fw-setpoint\" class=\"value\">—</span></div><div class=\"row\"><label>Total offset</label><span id=\"fw-total-offset\" class=\"value\">—</span></div><div class=\"row\"><label>Outdoor / Ulko</label><span id=\"fw-outdoor\" class=\"value\">—</span></div><div class=\"row\"><label>Total electricity</label><span id=\"fw-electricity-price\" class=\"value\">—</span></div><div class=\"row\"><label>Oil price</label><span id=\"fw-oil-price\" class=\"value\">—</span></div><div class=\"row\"><label>Using / Käytössä</label><span id=\"fw-heating-mode\" class=\"value\">—</span></div><div class=\"row\"><label>Motor / Moottori</label><button data-calibrate=\"1\">CAL</button><span id=\"fw-motor-mode\" class=\"value\">—</span></div><div id=\"firmware-control-status\"></div></section>"
"<script>"
"const $=id=>document.getElementById(id);const f=(x,u=\" °C\")=>x==null?\"—\":Number(x).toFixed(2)+u;"
"const labels={fi:{title:\"Kattilanohjaus / Prosessi\",boilerType:\"Kattila · 180 l\",electric:\"Sähkövastus\",oil:\"Öljypoltin\",valve:\"Venttiilin asento\",supply:\"MENOVESI →\",delta:\"ΔT\",return:\"← PALUUVESI\",floor:\"Lattialämmitys\",footer:\"Toiminnallinen prosessikuva · mittausarvot API-rajapinnasta\"},en:{title:\"Boiler Control / Process\",boilerType:\"Boiler · 180 l\",electric:\"Electric heater\",oil:\"Oil burner\",valve:\"Valve position\",supply:\"SUPPLY WATER →\",delta:\"ΔT\",return:\"← RETURN WATER\",floor:\"Underfloor heating\",footer:\"Functional process diagram · values from API\"}};"
"let lang=localStorage.getItem(\"boiler-lang\")||\"fi\";"
"function setLang(){const t=labels[lang];$(\"diagram-title\").textContent=t.title;$(\"boiler-type\").textContent=t.boilerType;$(\"electric-label\").textContent=t.electric;$(\"oil-label\").textContent=t.oil;$(\"valve-label\").textContent=t.valve;$(\"supply-label\").textContent=t.supply;$(\"delta-label\").textContent=t.delta;$(\"return-label\").textContent=t.return;$(\"floor-label\").textContent=t.floor;$(\"footer-label\").textContent=t.footer;$(\"lang\").textContent=lang===\"fi\"?\"EN\":\"FI\";document.documentElement.lang=lang}$(\"lang\").onclick=()=>{lang=lang===\"fi\"?\"en\":\"fi\";localStorage.setItem(\"boiler-lang\",lang);setLang()};"
"async function update(){try{const d=await(await fetch(\"/api/state\",{cache:\"no-store\"})).json();$(\"boiler-temperature\").textContent=f(d.boiler);$(\"supply-temperature\").textContent=f(d.outgoing);$(\"return-temperature\").textContent=f(d.returning);$(\"delta-temperature\").textContent=f(d.delta);$(\"valve-position\").textContent=d.valve_percent==null?\"— %\":Number(d.valve_percent).toFixed(0)+\" %\";$(\"valve-position-bar\").setAttribute(\"width\",Math.max(0,Math.min(110,Number(d.valve_percent)||0)*1.1));$(\"electric-heater-state\").textContent=d.electric_enable?\"ON\":\"OFF\";$(\"oil-burner-state\").textContent=d.oil_boiler_enable?\"ON\":\"OFF\";$(\"limit-switch-indicator\").setAttribute(\"fill\",d.limit?\"#ff7070\":\"#72ff3d\")}catch(e){console.warn(\"state update failed\",e)}}setLang();"
"const cs=$(\"firmware-control-status\");let manualOffset=0;async function sendControl(body){try{const r=await fetch(\"/api/control\",{method:\"POST\",headers:{\"Content-Type\":\"application/json\",\"X-Boiler-Control-Confirm\":\"apply\"},body:JSON.stringify(body)});const t=await r.text();if(!r.ok)throw Error(t||\"HTTP \"+r.status);cs.textContent=\"Command sent\";update()}catch(e){cs.textContent=\"Command failed: \"+e.message}}document.querySelectorAll(\"[data-oil]\").forEach(b=>b.onclick=()=>sendControl({oil:b.dataset.oil}));document.querySelectorAll(\"[data-electric]\").forEach(b=>b.onclick=()=>sendControl({electric:b.dataset.electric}));document.querySelectorAll(\"[data-boost]\").forEach(b=>b.onclick=()=>sendControl({boost:b.dataset.boost===\"true\"}));document.querySelectorAll(\"[data-calibrate]\").forEach(b=>b.onclick=()=>sendControl({command:\"calibrate\"}));document.querySelectorAll(\"[data-offset]\").forEach(b=>b.onclick=()=>{manualOffset=Math.max(-10,Math.min(10,Math.round((manualOffset+Number(b.dataset.offset))*10)/10));sendControl({offset:manualOffset})});"
"const originalUpdate=update;update=async function(){try{const d=await(await fetch(\"/api/state\",{cache:\"no-store\"})).json();manualOffset=Number(d.manual_offset)||0;$(\"fw-manual-offset\").textContent=manualOffset.toFixed(1)+\" °C\";$(\"fw-setpoint\").textContent=Number(d.setpoint_target).toFixed(1)+\" °C\";$(\"fw-total-offset\").textContent=Number(d.offset).toFixed(1)+\" °C\";$(\"fw-outdoor\").textContent=Number(d.outdoor).toFixed(1)+\" °C\";$(\"fw-boost-time\").textContent=d.boost_active?Math.ceil((Number(d.boost_remaining_sec)||0)/60)+\" min\":\"—\";$(\"fw-electricity-price\").textContent=Number(d.electricity_price).toFixed(2)+\" c/kWh\";$(\"fw-oil-price\").textContent=Number(d.oil_price).toFixed(2)+\" c/kWh\";$(\"fw-heating-mode\").textContent=d.heating_mode||\"—\";$(\"fw-motor-mode\").textContent=d.mode||\"normal\";document.querySelectorAll(\"[data-oil]\").forEach(b=>b.classList.toggle(\"active\",b.dataset.oil===(d.oil_override||\"auto\")));document.querySelectorAll(\"[data-electric]\").forEach(b=>b.classList.toggle(\"active\",b.dataset.electric===(d.electric_override||\"auto\")));document.querySelectorAll(\"[data-boost]\").forEach(b=>b.classList.toggle(\"active\",b.dataset.boost===String(!!d.boost_active)));await originalUpdate()}catch(e){cs.textContent=\"State update failed\"}};update();setInterval(update,3000);"
"const autoRow=document.createElement('div');autoRow.className='row';autoRow.innerHTML='<label>Electricity tariff offset</label><span id=fw-auto-offset class=value>—</span>';$(\"firmware-controls\").insertBefore(autoRow,$(\"firmware-control-status\"));const syncDashboardFields=async()=>{try{const d=await(await fetch(\"/api/state\",{cache:\"no-store\"})).json();$(\"fw-setpoint\").textContent=Number(d.setpoint).toFixed(1)+\" °C\";$(\"fw-auto-offset\").textContent=Number(d.auto_offset).toFixed(1)+\" °C\";const electricIcon=document.querySelector(\"#electric-heater path\"),oilIcon=document.querySelector(\"#oil-burner circle\"),electricState=$(\"electric-heater-state\"),oilState=$(\"oil-burner-state\");if(electricIcon){electricIcon.setAttribute(\"stroke\",d.electric_enable?\"#72ff3d\":\"#a8b4bf\");electricIcon.setAttribute(\"stroke-width\",d.electric_enable?\"3\":\"2\")}if(oilIcon)oilIcon.setAttribute(\"fill\",d.oil_boiler_enable?\"#72ff3d\":\"#78838c\");if(electricState)electricState.setAttribute(\"fill\",d.electric_enable?\"#72ff3d\":\"#dce3e9\");if(oilState)oilState.setAttribute(\"fill\",d.oil_boiler_enable?\"#72ff3d\":\"#dce3e9\")}catch(e){}};syncDashboardFields();setInterval(syncDashboardFields,3000);"
"</script>";

static bool parse_override(cJSON *item,heat_override_t *value) {
    if(!cJSON_IsString(item))return false;
    if(strcmp(item->valuestring,"auto")==0)*value=HEAT_OVERRIDE_AUTO;
    else if(strcmp(item->valuestring,"off")==0)*value=HEAT_OVERRIDE_OFF;
    else if(strcmp(item->valuestring,"on")==0)*value=HEAT_OVERRIDE_ON;
    else return false;
    return true;
}

static esp_err_t control_post(httpd_req_t *req) {
    char confirm[sizeof(CONTROL_CONFIRM_VALUE)];
    if(httpd_req_get_hdr_value_str(req,CONTROL_CONFIRM_HEADER,confirm,sizeof(confirm))!=ESP_OK||strcmp(confirm,CONTROL_CONFIRM_VALUE)!=0)
        return ota_error(req,"403 Forbidden","Control confirmation missing\n");
    if(req->content_len<=0||req->content_len>128)return ota_error(req,"400 Bad Request","Invalid control request\n");
    char body[129];int received=0;
    while(received<req->content_len){int got=httpd_req_recv(req,body+received,req->content_len-received);if(got<=0)return ota_error(req,"400 Bad Request","Incomplete control request\n");received+=got;}
    body[received]=0;cJSON *j=cJSON_Parse(body);
    if(!j)return ota_error(req,"400 Bad Request","Invalid JSON\n");
    heat_override_t value;bool changed=false,valid=true,save_offset=false;float offset_value=0;
    cJSON *oil=cJSON_GetObjectItem(j,"oil"),*electric=cJSON_GetObjectItem(j,"electric");
    cJSON *offset=cJSON_GetObjectItem(j,"offset"),*boost=cJSON_GetObjectItem(j,"boost"),*command=cJSON_GetObjectItem(j,"command");
    xSemaphoreTake(app_state_mutex(),portMAX_DELAY);boiler_state_t *s=app_state_unsafe();
    if(oil){if(parse_override(oil,&value)){s->oil_override=value;changed=true;}else valid=false;}
    if(electric){if(parse_override(electric,&value)){s->electric_override=value;changed=true;}else valid=false;}
    if(offset){if(cJSON_IsNumber(offset)&&offset->valuedouble>=-10&&offset->valuedouble<=10){s->manual_offset=(float)offset->valuedouble;offset_value=s->manual_offset;save_offset=true;changed=true;}else valid=false;}
    if(boost){if(cJSON_IsBool(boost)){s->boost_active=cJSON_IsTrue(boost);s->boost_until_us=s->boost_active?esp_timer_get_time()+2LL*60*60*1000000:0;changed=true;}else valid=false;}
    xSemaphoreGive(app_state_mutex());
    if(valid&&command&&cJSON_IsString(command)&&strcmp(command->valuestring,"calibrate")==0){changed=stepper_request_calibration();}
    if(save_offset){nvs_handle_t nvs;if(nvs_open("boiler",NVS_READWRITE,&nvs)==ESP_OK){nvs_set_blob(nvs,"offset",&offset_value,sizeof(offset_value));nvs_commit(nvs);nvs_close(nvs);}}
    cJSON_Delete(j);
    if(!valid||!changed)return ota_error(req,"400 Bad Request","Invalid or unsupported control command\n");
    httpd_resp_set_type(req,"text/plain");return httpd_resp_sendstr(req,"Ohjaus päivitetty\n");
}

static const char LOCAL_HMI_SCRIPT[] =
"<script>(function(){const svg=document.querySelector('svg');if(!svg)return;const old=document.getElementById('firmware-controls');if(old)old.style.display='none';svg.insertAdjacentHTML('beforeend',\"\\n<a href=\\\"/history\\\" id=\\\"local-history-link\\\"><rect x=\\\"856\\\" y=\\\"18\\\" width=\\\"78\\\" height=\\\"26\\\" rx=\\\"5\\\" fill=\\\"#202830\\\" stroke=\\\"#596773\\\"/><text x=\\\"895\\\" y=\\\"35\\\" text-anchor=\\\"middle\\\" font-size=\\\"11\\\" fill=\\\"#dce3e9\\\">History</text></a>\\n<g id=\\\"local-boiler-icons\\\">\\n  <style>\\n    #local-boiler-icons .icon-cover{fill:#202830}\\n    #local-boiler-icons .heater-icon{fill:none;stroke:#f0c674;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}\\n    #local-boiler-icons .burner-body{fill:#39454f;stroke:#b7c3cc;stroke-width:1.5}\\n    #local-boiler-icons .flame{fill:#ff9f68;stroke:#ffd0a8;stroke-width:1}\\n    #local-boiler-icons .run-indicator{fill:#78838c;stroke:#151b21;stroke-width:1}\\n  </style>\\n  <rect class=\\\"icon-cover\\\" x=\\\"150\\\" y=\\\"515\\\" width=\\\"64\\\" height=\\\"29\\\" rx=\\\"3\\\"/>\\n  <path class=\\\"heater-icon\\\" d=\\\"M154 534 h7 l5 -8 10 16 10 -16 6 8 h8\\\"/>\\n  <circle id=\\\"local-electric-indicator\\\" class=\\\"run-indicator\\\" cx=\\\"207\\\" cy=\\\"534\\\" r=\\\"5\\\"/>\\n  <rect class=\\\"icon-cover\\\" x=\\\"150\\\" y=\\\"558\\\" width=\\\"64\\\" height=\\\"29\\\" rx=\\\"3\\\"/>\\n  <rect class=\\\"burner-body\\\" x=\\\"153\\\" y=\\\"566\\\" width=\\\"24\\\" height=\\\"12\\\" rx=\\\"2\\\"/>\\n  <circle class=\\\"burner-body\\\" cx=\\\"181\\\" cy=\\\"572\\\" r=\\\"5\\\"/>\\n  <path class=\\\"flame\\\" d=\\\"M190 578 C186 573 192 570 191 565 C198 570 198 574 195 578 Z\\\"/>\\n  <circle id=\\\"local-oil-indicator\\\" class=\\\"run-indicator\\\" cx=\\\"207\\\" cy=\\\"572\\\" r=\\\"5\\\"/>\\n  <circle id=\\\"local-boiler-boost-indicator\\\" class=\\\"run-indicator\\\" cx=\\\"207\\\" cy=\\\"604\\\" r=\\\"5\\\"/>\\n  <text x=\\\"218\\\" y=\\\"609\\\" font-size=\\\"13\\\">Käyttövesi</text>\\n  <text id=\\\"local-boiler-boost-state\\\" x=\\\"345\\\" y=\\\"609\\\" text-anchor=\\\"end\\\" font-size=\\\"13\\\">OFF</text>\\n</g>\\n<g id=\\\"local-motor\\\">\\n  <style>\\n    #local-motor .motor-box{fill:#202830;stroke:#596773;stroke-width:1.5}\\n    #local-motor .motor-button{fill:#202830;stroke:#596773;stroke-width:1.5;cursor:pointer}\\n    #local-motor .motor-button:hover{fill:#2b3842}\\n    #local-motor text{font-family:Arial,sans-serif;fill:#dce3e9}\\n  </style>\\n  <path d=\\\"M277 224 H320\\\" stroke=\\\"#8795a0\\\" stroke-width=\\\"1.5\\\" stroke-dasharray=\\\"4 4\\\"/>\\n  <rect class=\\\"motor-box\\\" x=\\\"320\\\" y=\\\"190\\\" width=\\\"62\\\" height=\\\"90\\\" rx=\\\"7\\\"/>\\n  <text x=\\\"351\\\" y=\\\"207\\\" text-anchor=\\\"middle\\\" font-size=\\\"10\\\" fill=\\\"#a8b4bf\\\">MOTOR</text>\\n  <rect class=\\\"motor-button\\\" data-calibrate=\\\"1\\\" x=\\\"328\\\" y=\\\"214\\\" width=\\\"46\\\" height=\\\"22\\\" rx=\\\"4\\\"/>\\n  <text data-calibrate=\\\"1\\\" x=\\\"351\\\" y=\\\"229\\\" text-anchor=\\\"middle\\\" font-size=\\\"10\\\">CAL</text>\\n  <text x=\\\"351\\\" y=\\\"250\\\" text-anchor=\\\"middle\\\" font-size=\\\"9\\\" fill=\\\"#a8b4bf\\\">Motor state:</text>\\n  <text id=\\\"local-motor-mode\\\" x=\\\"351\\\" y=\\\"266\\\" text-anchor=\\\"middle\\\" font-size=\\\"10\\\">normal</text>\\n</g>\\n<g id=\\\"local-controls\\\">\\n  <style>\\n    #local-controls .control-box{fill:#202830;stroke:#596773;stroke-width:1.5}\\n    #local-controls .control-button{fill:#202830;stroke:#596773;stroke-width:1.5;cursor:pointer}\\n    #local-controls .control-button:hover{fill:#2b3842}\\n    #local-controls .control-button.active{fill:#24538d;stroke:#70a7ff}\\n    #local-controls text{font-family:Arial,sans-serif;fill:#dce3e9}\\n  </style>\\n  <rect class=\\\"control-box\\\" x=\\\"392\\\" y=\\\"390\\\" width=\\\"205\\\" height=\\\"245\\\" rx=\\\"8\\\"/>\\n  <text x=\\\"405\\\" y=\\\"418\\\" font-size=\\\"16\\\" fill=\\\"#a8b4bf\\\">Ohjaus</text>\\n  <text x=\\\"405\\\" y=\\\"451\\\" font-size=\\\"15\\\">Öljy</text>\\n  <text x=\\\"405\\\" y=\\\"501\\\" font-size=\\\"15\\\">Sähkö</text>\\n  <g data-control-row=\\\"oil\\\">\\n    <rect class=\\\"control-button\\\" data-control=\\\"oil:auto\\\" x=\\\"440\\\" y=\\\"431\\\" width=\\\"40\\\" height=\\\"28\\\" rx=\\\"5\\\"/><text x=\\\"460\\\" y=\\\"450\\\" text-anchor=\\\"middle\\\" font-size=\\\"10\\\">AUTO</text>\\n    <rect class=\\\"control-button\\\" data-control=\\\"oil:on\\\" x=\\\"484\\\" y=\\\"431\\\" width=\\\"40\\\" height=\\\"28\\\" rx=\\\"5\\\"/><text x=\\\"504\\\" y=\\\"450\\\" text-anchor=\\\"middle\\\" font-size=\\\"11\\\">ON</text>\\n    <rect class=\\\"control-button\\\" data-control=\\\"oil:off\\\" x=\\\"528\\\" y=\\\"431\\\" width=\\\"40\\\" height=\\\"28\\\" rx=\\\"5\\\"/><text x=\\\"548\\\" y=\\\"450\\\" text-anchor=\\\"middle\\\" font-size=\\\"11\\\">OFF</text>\\n  </g>\\n  <g data-control-row=\\\"electric\\\">\\n    <rect class=\\\"control-button\\\" data-control=\\\"electric:auto\\\" x=\\\"440\\\" y=\\\"481\\\" width=\\\"40\\\" height=\\\"28\\\" rx=\\\"5\\\"/><text x=\\\"460\\\" y=\\\"500\\\" text-anchor=\\\"middle\\\" font-size=\\\"10\\\">AUTO</text>\\n    <rect class=\\\"control-button\\\" data-control=\\\"electric:on\\\" x=\\\"484\\\" y=\\\"481\\\" width=\\\"40\\\" height=\\\"28\\\" rx=\\\"5\\\"/><text x=\\\"504\\\" y=\\\"500\\\" text-anchor=\\\"middle\\\" font-size=\\\"11\\\">ON</text>\\n    <rect class=\\\"control-button\\\" data-control=\\\"electric:off\\\" x=\\\"528\\\" y=\\\"481\\\" width=\\\"40\\\" height=\\\"28\\\" rx=\\\"5\\\"/><text x=\\\"548\\\" y=\\\"500\\\" text-anchor=\\\"middle\\\" font-size=\\\"11\\\">OFF</text>\\n  </g>\\n  <text x=\\\"405\\\" y=\\\"536\\\" font-size=\\\"15\\\">Käyttövesi</text>\\n  <rect class=\\\"control-button\\\" data-boost-value=\\\"true\\\" x=\\\"484\\\" y=\\\"517\\\" width=\\\"40\\\" height=\\\"28\\\" rx=\\\"5\\\"/>\\n  <text data-boost-value=\\\"true\\\" x=\\\"504\\\" y=\\\"536\\\" text-anchor=\\\"middle\\\" font-size=\\\"11\\\">ON</text>\\n  <rect class=\\\"control-button\\\" data-boost-value=\\\"false\\\" x=\\\"528\\\" y=\\\"517\\\" width=\\\"40\\\" height=\\\"28\\\" rx=\\\"5\\\"/>\\n  <text data-boost-value=\\\"false\\\" x=\\\"548\\\" y=\\\"536\\\" text-anchor=\\\"middle\\\" font-size=\\\"11\\\">OFF</text>\\n  <text x=\\\"405\\\" y=\\\"560\\\" font-size=\\\"11\\\" fill=\\\"#a8b4bf\\\">Käyttövettä tehdään</text>\\n  <text id=\\\"local-boost-time\\\" x=\\\"584\\\" y=\\\"560\\\" text-anchor=\\\"end\\\" font-size=\\\"11\\\">—</text>\\n  <path d=\\\"M405 568 H584\\\" stroke=\\\"#43515c\\\"/>\\n  <text x=\\\"405\\\" y=\\\"581\\\" font-size=\\\"12\\\" fill=\\\"#a8b4bf\\\">Käytössä</text>\\n  <text id=\\\"local-heating-mode\\\" x=\\\"584\\\" y=\\\"581\\\" text-anchor=\\\"end\\\" font-size=\\\"12\\\">—</text>\\n  <text x=\\\"405\\\" y=\\\"604\\\" font-size=\\\"12\\\" fill=\\\"#a8b4bf\\\">Total electricity price</text>\\n  <text id=\\\"local-spot-price\\\" x=\\\"584\\\" y=\\\"604\\\" text-anchor=\\\"end\\\" font-size=\\\"12\\\">—</text>\\n  <text x=\\\"405\\\" y=\\\"627\\\" font-size=\\\"12\\\" fill=\\\"#a8b4bf\\\">Oil price</text>\\n  <text id=\\\"local-oil-price\\\" x=\\\"584\\\" y=\\\"627\\\" text-anchor=\\\"end\\\" font-size=\\\"12\\\">—</text>\\n  <g id=\\\"local-outdoor-box\\\">\\n    <rect class=\\\"control-box\\\" x=\\\"698\\\" y=\\\"94\\\" width=\\\"236\\\" height=\\\"88\\\" rx=\\\"7\\\"/>\\n    <text x=\\\"716\\\" y=\\\"120\\\" font-size=\\\"15\\\" fill=\\\"#a8b4bf\\\">Outdoor temperature</text>\\n    <text id=\\\"local-outdoor\\\" x=\\\"716\\\" y=\\\"158\\\" font-size=\\\"27\\\">—</text>\\n  </g>\\n  <text x=\\\"405\\\" y=\\\"175\\\" font-size=\\\"12\\\" fill=\\\"#a8b4bf\\\">Pyynti</text>\\n  <text id=\\\"local-setpoint\\\" x=\\\"548\\\" y=\\\"175\\\" text-anchor=\\\"end\\\" font-size=\\\"15\\\">—</text>\\n  <g id=\\\"local-offset-box\\\">\\n    <rect class=\\\"control-box\\\" x=\\\"698\\\" y=\\\"191\\\" width=\\\"236\\\" height=\\\"100\\\" rx=\\\"7\\\"/>\\n    <text x=\\\"716\\\" y=\\\"214\\\" font-size=\\\"14\\\" fill=\\\"#a8b4bf\\\">Offset / pyynti</text>\\n    <text x=\\\"716\\\" y=\\\"238\\\" font-size=\\\"12\\\" fill=\\\"#a8b4bf\\\">Kokonaisoffset</text>\\n    <text id=\\\"local-offset\\\" x=\\\"916\\\" y=\\\"238\\\" text-anchor=\\\"end\\\" font-size=\\\"15\\\">—</text>\\n    <text x=\\\"716\\\" y=\\\"259\\\" font-size=\\\"12\\\" fill=\\\"#a8b4bf\\\">Käsisäätö</text>\\n    <rect class=\\\"control-button\\\" data-offset-step=\\\"-0.1\\\" x=\\\"802\\\" y=\\\"246\\\" width=\\\"24\\\" height=\\\"20\\\" rx=\\\"4\\\"/>\\n    <text data-offset-step=\\\"-0.1\\\" x=\\\"814\\\" y=\\\"260\\\" text-anchor=\\\"middle\\\" font-size=\\\"14\\\">−</text>\\n    <text id=\\\"local-manual-offset\\\" x=\\\"850\\\" y=\\\"260\\\" text-anchor=\\\"middle\\\" font-size=\\\"12\\\">—</text>\\n    <rect class=\\\"control-button\\\" data-offset-step=\\\"0.1\\\" x=\\\"874\\\" y=\\\"246\\\" width=\\\"24\\\" height=\\\"20\\\" rx=\\\"4\\\"/>\\n    <text data-offset-step=\\\"0.1\\\" x=\\\"886\\\" y=\\\"260\\\" text-anchor=\\\"middle\\\" font-size=\\\"14\\\">+</text>\\n    <text x=\\\"716\\\" y=\\\"280\\\" font-size=\\\"12\\\" fill=\\\"#a8b4bf\\\">Electricity tariff offset</text>\\n    <text id=\\\"local-auto-offset\\\" x=\\\"916\\\" y=\\\"280\\\" text-anchor=\\\"end\\\" font-size=\\\"12\\\">—</text>\\n  </g>\\n</g>\");const root=document.getElementById('local-controls');if(!root)return;async function send(body){try{const r=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json','X-Boiler-Control-Confirm':'apply'},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());sync()}catch(e){console.warn('control failed',e)}}document.addEventListener('click',e=>{const c=e.target.closest('[data-control]');if(c){const [kind,value]=c.dataset.control.split(':');send({[kind]:value});return}const b=e.target.closest('[data-boost-value]');if(b){send({boost:b.dataset.boostValue==='true'});return}const o=e.target.closest('[data-offset-step]');if(o){const current=Number(window.__manualOffset)||0;const next=Math.max(-10,Math.min(10,Math.round((current+Number(o.dataset.offsetStep))*10)/10));send({offset:next});return}if(e.target.closest('[data-calibrate]'))send({command:'calibrate'})});async function sync(){try{const d=await(await fetch('/api/state',{cache:'no-store'})).json();window.__manualOffset=Number(d.manual_offset)||0;const temp=x=>x==null||!Number.isFinite(Number(x))?'—':Number(x).toFixed(1)+' °C';const price=x=>x==null||!Number.isFinite(Number(x))?'—':Number(x).toFixed(2)+' c/kWh';document.getElementById('local-electric-indicator').style.fill=d.electric_enable?'#55d68b':'#78838c';document.getElementById('local-oil-indicator').style.fill=d.oil_boiler_enable?'#55d68b':'#78838c';document.getElementById('local-boiler-boost-indicator').style.fill=d.boost_active?'#55d68b':'#78838c';document.getElementById('local-boiler-boost-state').textContent=d.boost_active?'ON':'OFF';document.getElementById('local-motor-mode').textContent=d.mode||'normal';document.getElementById('local-boost-time').textContent=d.boost_active?(Math.ceil((Number(d.boost_remaining_sec)||0)/60)+' min'):'—';document.getElementById('local-heating-mode').textContent=d.heating_mode==='electric'?'Electric':d.heating_mode==='oil'?'Oil':'—';document.getElementById('local-spot-price').textContent=price(d.electricity_price);document.getElementById('local-oil-price').textContent=price(d.oil_price);document.getElementById('local-setpoint').textContent=temp(d.setpoint);document.getElementById('local-offset').textContent=temp(d.offset);document.getElementById('local-manual-offset').textContent=temp(d.manual_offset);document.getElementById('local-auto-offset').textContent=temp(d.auto_offset);document.getElementById('local-outdoor').textContent=temp(d.outdoor);root.querySelectorAll('[data-boost-value]').forEach(x=>x.classList.toggle('active',x.dataset.boostValue===String(!!d.boost_active)));root.querySelectorAll('[data-control]').forEach(x=>{const [k,v]=x.dataset.control.split(':');x.classList.toggle('active',String(d[k+'_override']||'auto')===v)})}catch(e){console.warn('state sync failed',e)}}sync();setInterval(sync,3000)})();</script>";

static esp_err_t index_get(httpd_req_t *req) {
    httpd_resp_set_type(req,"text/html; charset=utf-8");
    httpd_resp_set_hdr(req,"Cache-Control","no-store");
    httpd_resp_send_chunk(req,INDEX_HTML,HTTPD_RESP_USE_STRLEN);
    httpd_resp_send_chunk(req,LOCAL_HMI_SCRIPT,HTTPD_RESP_USE_STRLEN);
    return httpd_resp_send_chunk(req,NULL,0);
}

static const char OTA_HTML[] =
"<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
"<title>Boiler OTA</title><style>body{font:16px system-ui;background:#111;color:#eee;max-width:680px;margin:30px auto;padding:0 16px}"
"button,input{font:inherit;margin:8px 0;padding:10px}button{display:block}button:disabled{opacity:.5}.warn{color:#ffb86c}#s{white-space:pre-wrap}</style>"
"<p><a href=/>&larr; Status</a></p><h1>Firmware update</h1>"
"<p class=warn>This replaces the running application. Keep power and Wi-Fi connected until the upload has completed.</p>"
"<input id=f type=file accept='.bin,application/octet-stream'><label><input id=c type=checkbox> I understand that the controller will restart</label>"
"<button id=b disabled>Upload and install</button><p id=s></p>"
"<script>const f=document.querySelector('#f'),c=document.querySelector('#c'),b=document.querySelector('#b'),s=document.querySelector('#s');"
"function ready(){b.disabled=!(f.files.length&&c.checked)}f.onchange=c.onchange=ready;"
"b.onclick=async()=>{const x=f.files[0];if(!x||!c.checked)return;if(!confirm('Install '+x.name+' ('+x.size+' bytes) and restart the boiler controller?'))return;"
"b.disabled=true;s.textContent='Uploading... Do not disconnect power.';try{const r=await fetch('/api/ota',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Boiler-OTA-Confirm':'install'},body:x});"
"const t=await r.text();if(!r.ok)throw Error(t);s.textContent=t+' The controller is restarting.'}catch(e){s.textContent='Update failed: '+e.message;b.disabled=false}};</script>";

static esp_err_t ota_get(httpd_req_t *req) {
    httpd_resp_set_type(req,"text/html; charset=utf-8");
    httpd_resp_set_hdr(req,"Cache-Control","no-store");
    return httpd_resp_send(req,OTA_HTML,HTTPD_RESP_USE_STRLEN);
}

static void restart_task(void *arg) {
    vTaskDelay(pdMS_TO_TICKS(2500));
    esp_restart();
}

static esp_err_t ota_error(httpd_req_t *req,const char *status,const char *message) {
    httpd_resp_set_status(req,status);
    httpd_resp_set_type(req,"text/plain");
    return httpd_resp_sendstr(req,message);
}

static esp_err_t ota_post(httpd_req_t *req) {
    char confirm[sizeof(OTA_CONFIRM_VALUE)];
    if(httpd_req_get_hdr_value_str(req,OTA_CONFIRM_HEADER,confirm,sizeof(confirm))!=ESP_OK||strcmp(confirm,OTA_CONFIRM_VALUE)!=0)
        return ota_error(req,"403 Forbidden","OTA confirmation missing\n");
    if(req->content_len<=0)
        return ota_error(req,"400 Bad Request","Firmware image is empty\n");
    if(!ota_update_begin())
        return ota_error(req,"409 Conflict","Another OTA update is already active\n");

    const esp_partition_t *target=esp_ota_get_next_update_partition(NULL);
    if(!target){
        ota_update_end();
        return ota_error(req,"500 Internal Server Error","No inactive OTA partition available\n");
    }
    if((size_t)req->content_len>target->size){
        ota_update_end();
        return ota_error(req,"413 Payload Too Large","Firmware image does not fit OTA partition\n");
    }

    esp_ota_handle_t update=0;
    esp_err_t err=esp_ota_begin(target,(size_t)req->content_len,&update);
    if(err!=ESP_OK){
        ESP_LOGE(TAG,"web OTA begin failed: %s",esp_err_to_name(err));
        ota_update_end();
        return ota_error(req,"500 Internal Server Error","Could not start OTA update\n");
    }

    uint8_t buffer[OTA_UPLOAD_BUFFER_SIZE];
    size_t received=0;
    unsigned consecutive_timeouts=0;
    while(received<(size_t)req->content_len){
        size_t remaining=(size_t)req->content_len-received;
        size_t wanted=remaining<sizeof(buffer)?remaining:sizeof(buffer);
        int got=httpd_req_recv(req,(char *)buffer,wanted);
        if(got==HTTPD_SOCK_ERR_TIMEOUT){
            consecutive_timeouts++;
            ESP_LOGW(TAG,"web OTA receive timeout %u/%u after %u/%u bytes",
                     consecutive_timeouts,OTA_MAX_CONSECUTIVE_TIMEOUTS,
                     (unsigned)received,(unsigned)req->content_len);
            if(consecutive_timeouts<OTA_MAX_CONSECUTIVE_TIMEOUTS)continue;
            err=ESP_ERR_TIMEOUT;
            break;
        }
        if(got<=0){err=ESP_FAIL;break;}
        consecutive_timeouts=0;
        err=esp_ota_write(update,buffer,(size_t)got);
        if(err!=ESP_OK)break;
        received+=(size_t)got;
    }

    if(err==ESP_OK&&received==(size_t)req->content_len)err=esp_ota_end(update);
    else esp_ota_abort(update);
    if(err!=ESP_OK){
        ESP_LOGE(TAG,"web OTA failed after %u/%u bytes: %s",(unsigned)received,(unsigned)req->content_len,esp_err_to_name(err));
        ota_update_end();
        return ota_error(req,"400 Bad Request","Firmware upload or image validation failed; current firmware remains active\n");
    }

    err=esp_ota_set_boot_partition(target);
    if(err!=ESP_OK){
        ESP_LOGE(TAG,"web OTA boot selection failed: %s",esp_err_to_name(err));
        ota_update_end();
        return ota_error(req,"500 Internal Server Error","Firmware was written but could not be activated\n");
    }

    ESP_LOGW(TAG,"web OTA accepted: %u bytes, restarting",(unsigned)received);
    ota_update_end();
    httpd_resp_set_type(req,"text/plain");
    httpd_resp_set_hdr(req,"Cache-Control","no-store");
    httpd_resp_set_hdr(req,"Connection","close");
    esp_err_t response=httpd_resp_sendstr(req,"Firmware verified and installed successfully.\n");
    xTaskCreate(restart_task,"ota_restart",2048,NULL,5,NULL);
    return response;
}

void web_start(void) {
    httpd_config_t cfg=HTTPD_DEFAULT_CONFIG();
    cfg.max_open_sockets=3; cfg.lru_purge_enable=true; cfg.stack_size=10240;
    cfg.recv_wait_timeout=15; cfg.send_wait_timeout=15;
    if (httpd_start(&server,&cfg)!=ESP_OK) { ESP_LOGE(TAG,"HTTP server start failed"); return; }
    const httpd_uri_t root={.uri="/",.method=HTTP_GET,.handler=index_get};
    const httpd_uri_t history={.uri="/history",.method=HTTP_GET,.handler=history_page_get};
    const httpd_uri_t history_api={.uri="/api/history",.method=HTTP_GET,.handler=history_api_get};
    const httpd_uri_t state={.uri="/api/state",.method=HTTP_GET,.handler=state_get};
    const httpd_uri_t health={.uri="/health",.method=HTTP_GET,.handler=health_get};
    const httpd_uri_t ota_page={.uri="/ota",.method=HTTP_GET,.handler=ota_get};
    const httpd_uri_t ota_upload={.uri="/api/ota",.method=HTTP_POST,.handler=ota_post};
    const httpd_uri_t control={.uri="/api/control",.method=HTTP_POST,.handler=control_post};
    httpd_register_uri_handler(server,&root); httpd_register_uri_handler(server,&history); httpd_register_uri_handler(server,&history_api); httpd_register_uri_handler(server,&state); httpd_register_uri_handler(server,&health);
    httpd_register_uri_handler(server,&ota_page); httpd_register_uri_handler(server,&ota_upload);
    httpd_register_uri_handler(server,&control);
    ESP_LOGI(TAG,"HTTP server started");
}
