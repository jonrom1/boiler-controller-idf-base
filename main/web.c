#include "web.h"
#include "app_config.h"
#include "app_state.h"
#include "ota.h"
#include "cJSON.h"
#include "esp_http_server.h"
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

static const char HISTORY_HTML[] __attribute__((unused)) =
"<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><title>Boiler history</title>"
"<style>body{margin:0;background:#111820;color:#dce3e9;font:14px Arial,sans-serif}main{max-width:1100px;margin:20px auto;padding:0 18px}a{color:#8fc7ff}.card{background:#202830;border:1px solid #596773;border-radius:8px;padding:14px}svg{width:100%;height:auto;display:block;background:#151d24;border-radius:6px}.legend{display:flex;gap:18px;margin:12px 0 4px;flex-wrap:wrap}.legend span:before{content:'';display:inline-block;width:18px;border-top:3px solid var(--c);margin:0 6px 3px 0}.muted{color:#a8b4bf}</style>"
"<main><p><a href=\"/\">&larr; Back to dashboard</a></p><h1>Boiler history · 24 h</h1><p class=muted>Outgoing, returning, setpoint and boiler temperature.</p><div class=card><div class=legend><span style=\"--c:#ff6b6b\">Outgoing</span><span style=\"--c:#63b3ed\">Returning</span><span style=\"--c:#f6c85f\">Setpoint</span><span style=\"--c:#9b8cff\">Boiler</span></div><svg id=\"chart\" viewBox=\"0 0 1000 500\" role=\"img\" aria-label=\"24 hour boiler temperature history\"></svg><p id=\"status\" class=muted>Loading...</p></div></main>"
"<script>(async function(){const chart=document.getElementById('chart'),status=document.getElementById('status');try{const r=await fetch('/api/history?hours=24',{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);const data=await r.json(),raw=data.points||[];if(!raw.length)throw Error('No history available');const step=Math.max(1,Math.ceil(raw.length/600)),p=raw.length>600?raw.filter((_,i)=>i===0||i===raw.length-1||i%step===0):raw,keys=[['outgoing','#ff6b6b'],['returning','#63b3ed'],['setpoint','#f6c85f'],['boiler','#9b8cff']],W=1000,H=500,L=58,R=20,T=18,B=42,v=keys.flatMap(k=>p.map(x=>Number(x[k[0]])).filter(Number.isFinite)),lo=Math.floor(Math.min(...v)-1),hi=Math.ceil(Math.max(...v)+1),x=i=>L+i/Math.max(1,p.length-1)*(W-L-R),y=n=>T+(hi-n)/(hi-lo)*(H-T-B);let out='';for(let i=0;i<=5;i++){const n=lo+(hi-lo)*i/5,yy=y(n);out+='<line x1=\"'+L+'\" x2=\"'+(W-R)+'\" y1=\"'+yy+'\" y2=\"'+yy+'\" stroke=\"#34424d\"></line><text x=\"'+(L-8)+'\" y=\"'+(yy+4)+'\" text-anchor=\"end\" fill=\"#a8b4bf\" font-size=\"12\">'+n.toFixed(0)+'°</text>'}keys.forEach(k=>{const d=p.map((q,i)=>Number.isFinite(Number(q[k[0]]))?((i?'L':'M')+' '+x(i).toFixed(1)+' '+y(Number(q[k[0]])).toFixed(1)):'').filter(Boolean).join(' ');out+='<path d=\"'+d+'\" fill=\"none\" stroke=\"'+k[1]+'\" stroke-width=\"2.5\"></path>'});chart.innerHTML=out;status.textContent=raw.length+' samples · updated '+new Date(raw[raw.length-1].timestamp).toLocaleString()}catch(e){status.textContent='History unavailable · '+e.message}})();</script>";

static const char HISTORY_HTML_V2[] __attribute__((unused)) =
"<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><title>Boiler history</title>"
"<style>body{margin:0;background:#111820;color:#dce3e9;font:14px Arial,sans-serif}main{max-width:1100px;margin:20px auto;padding:0 18px}a{color:#8fc7ff}.card{background:#202830;border:1px solid #596773;border-radius:8px;padding:14px}svg{width:100%;height:auto;display:block;background:#151d24;border-radius:6px}.legend,.ranges{display:flex;gap:12px;margin:12px 0 4px;flex-wrap:wrap}.legend span:before{content:'';display:inline-block;width:18px;border-top:3px solid var(--c);margin:0 6px 3px 0}.ranges button{border:1px solid #596773;border-radius:5px;background:#202830;color:#dce3e9;padding:5px 10px;cursor:pointer}.ranges button.active{background:#35648a;border-color:#8fc7ff}.muted{color:#a8b4bf}.tip{position:fixed;display:none;pointer-events:none;background:#172027;border:1px solid #71808c;border-radius:5px;padding:8px;line-height:1.45;white-space:nowrap;box-shadow:0 3px 12px #0008}</style>"
"<main><p><a href='/'>&larr; Back to dashboard</a></p><h1>Boiler history · 24 h</h1><p class='muted'>Outgoing, returning, setpoint and boiler temperature.</p><div class='card'><div class='ranges'><button data-hours='1'>1 h</button><button data-hours='6'>6 h</button><button data-hours='12'>12 h</button><button data-hours='24' class='active'>24 h</button></div><div class='legend'><span style='--c:#ff6b6b'>Outgoing</span><span style='--c:#63b3ed'>Returning</span><span style='--c:#f6c85f'>Setpoint</span><span style='--c:#9b8cff'>Boiler</span></div><svg id='chart' viewBox='0 0 1000 500' role='img' aria-label='24 hour boiler temperature history'></svg><p id='status' class='muted'>Loading...</p></div></main><div id='tip' class='tip'></div>"
"<script>(async function(){const chart=document.getElementById('chart'),status=document.getElementById('status'),tip=document.getElementById('tip'),buttons=[...document.querySelectorAll('[data-hours]')];let raw=[],hours=24;try{const r=await fetch('/api/history?hours=24',{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);raw=(await r.json()).points||[];if(!raw.length)throw Error('No history available')}catch(e){status.textContent='History unavailable · '+e.message;return}function render(){const end=new Date(raw[raw.length-1].timestamp).getTime(),start=end-hours*3600000,all=raw.filter(p=>new Date(p.timestamp).getTime()>=start),step=Math.max(1,Math.ceil(all.length/600)),p=all.length>600?all.filter((_,i)=>i===0||i===all.length-1||i%step===0):all,keys=[['outgoing','#ff6b6b'],['returning','#63b3ed'],['setpoint','#f6c85f'],['boiler','#9b8cff']],W=1000,H=500,L=58,R=20,T=18,B=42,v=keys.flatMap(k=>p.map(x=>Number(x[k[0]])).filter(Number.isFinite)),lo=Math.floor(Math.min(...v)-1),hi=Math.ceil(Math.max(...v)+1),x=i=>L+i/Math.max(1,p.length-1)*(W-L-R),y=n=>T+(hi-n)/(hi-lo)*(H-T-B);let out='';for(let i=0;i<=5;i++){const n=lo+(hi-lo)*i/5,yy=y(n);out+='<line x1=\"'+L+'\" x2=\"'+(W-R)+'\" y1=\"'+yy+'\" y2=\"'+yy+'\" stroke=\"#34424d\"></line><text x=\"'+(L-8)+'\" y=\"'+(yy+4)+'\" text-anchor=\"end\" fill=\"#a8b4bf\" font-size=\"12\">'+n.toFixed(0)+'°</text>'}keys.forEach(k=>{const d=p.map((q,i)=>Number.isFinite(Number(q[k[0]]))?((i?'L':'M')+' '+x(i).toFixed(1)+' '+y(Number(q[k[0]])).toFixed(1)):'').filter(Boolean).join(' ');out+='<path d=\"'+d+'\" fill=\"none\" stroke=\"'+k[1]+'\" stroke-width=\"2.5\"></path>'});out+='<line id=\"cursor\" x1=\"0\" x2=\"0\" y1=\"'+T+'\" y2=\"'+(H-B)+'\" stroke=\"#dce3e9\" stroke-dasharray=\"4 4\" opacity=\"0\"></line>';chart.innerHTML=out;status.textContent=all.length+' samples · updated '+new Date(raw[raw.length-1].timestamp).toLocaleString();chart.onmousemove=e=>{if(!p.length)return;const r=chart.getBoundingClientRect(),i=Math.max(0,Math.min(p.length-1,Math.round((e.clientX-r.left)/r.width*(p.length-1)))),q=p[i],cursor=document.getElementById('cursor');cursor.setAttribute('x1',x(i));cursor.setAttribute('x2',x(i));cursor.setAttribute('opacity','1');tip.style.display='block';tip.style.left=(e.clientX+14)+'px';tip.style.top=(e.clientY+14)+'px';tip.innerHTML=new Date(q.timestamp).toLocaleString()+'<br>Outgoing: '+Number(q.outgoing).toFixed(2)+' °C<br>Returning: '+Number(q.returning).toFixed(2)+' °C<br>Setpoint: '+Number(q.setpoint).toFixed(2)+' °C<br>Boiler: '+Number(q.boiler).toFixed(2)+' °C'};chart.onmouseleave=()=>{tip.style.display='none';const c=document.getElementById('cursor');if(c)c.setAttribute('opacity','0')}}buttons.forEach(b=>b.onclick=()=>{hours=Number(b.dataset.hours);buttons.forEach(x=>x.classList.toggle('active',x===b));render()});render()})();</script>";

static cJSON *number_or_null(float value) { return isfinite(value)?cJSON_CreateNumber(value):cJSON_CreateNull(); }
static const char *control_mode_name(control_mode_t mode) { return mode==CONTROL_FALLBACK?"fallback":mode==CONTROL_CALIBRATION?"calibration":"normal"; }
static const char *override_name(heat_override_t mode) { return mode==HEAT_OVERRIDE_ON?"on":mode==HEAT_OVERRIDE_OFF?"off":"auto"; }

static const char OIL_HISTORY_HTML[] __attribute__((unused)) =
"<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><title>Oil and energy history</title>"
"<style>body{margin:0;background:#111820;color:#dce3e9;font:14px Arial,sans-serif}main{max-width:1120px;margin:20px auto;padding:0 18px}a{color:#8fc7ff}.top{display:flex;justify-content:space-between;align-items:center}.card{background:#202830;border:1px solid #596773;border-radius:8px;padding:14px}.plot{margin:10px 0;background:#151d24;border-radius:6px;padding:7px}.plot h2{font-size:14px;margin:2px 8px 8px}.plot h2 span{color:#a8b4bf;font-weight:400}.plot svg{width:100%;height:auto;display:block}.legend{display:flex;gap:18px;flex-wrap:wrap;font-weight:600}.oil{color:#d28a54}.electricity{color:#55d68b}.outdoor{color:#63b3ed}.lang{background:#202830;color:#dce3e9;border:1px solid #596773;border-radius:5px;padding:7px 12px;cursor:pointer}.muted{color:#a8b4bf}.tip{position:fixed;display:none;pointer-events:none;background:#172027;border:1px solid #71808c;border-radius:5px;padding:8px;line-height:1.45;white-space:nowrap;box-shadow:0 3px 12px #0008}</style>"
"<main><div class=top><p><a href='/' id=back>← Back to dashboard</a></p><button class=lang id=lang>FI</button></div><h1 id=title>Oil and energy history</h1><p id=intro class=muted>The charts use the same date axis.</p><div class=card><div class=legend><span class=oil id=oilLegend>Oil · l/day</span><span class=electricity id=priceLegend>Electricity total · c/kWh</span><span class=outdoor id=outdoorLegend>Outdoor · °C</span></div><div class=plot><h2 id=oilTitle>Oil consumption <span>· l/day</span></h2><svg id=oilChart viewBox='0 0 1200 190'></svg></div><div class=plot><h2 id=priceTitle>Electricity total price <span>· c/kWh</span></h2><svg id=priceChart viewBox='0 0 1200 190'></svg></div><div class=plot><h2 id=outdoorTitle>Outdoor temperature <span>· °C</span></h2><svg id=outdoorChart viewBox='0 0 1200 210'></svg></div><p id=status class=muted>Loading…</p></div></main><div id=tip class=tip></div>"
"<script>(async function(){const langButton=document.getElementById('lang'),t={fi:{back:'← Takaisin dashboardille',title:'Öljy- ja energiahistoria',intro:'Kaavioissa on sama päivämääräakseli.',oil:'Öljy · l/päivä',price:'Sähkö yhteensä · snt/kWh',outdoor:'Ulkolämpötila · °C',oilTitle:'Öljynkulutus',priceTitle:'Sähkön kokonaishinta',outdoorTitle:'Ulkolämpötila',unavailable:'Historia ei ole saatavilla · '},en:{back:'← Back to dashboard',title:'Oil and energy history',intro:'The charts use the same date axis.',oil:'Oil · l/day',price:'Electricity total · c/kWh',outdoor:'Outdoor · °C',oilTitle:'Oil consumption',priceTitle:'Electricity total price',outdoorTitle:'Outdoor temperature',unavailable:'History unavailable · '}};let lang=localStorage.getItem('boiler-lang')==='en'?'en':'fi';function apply(){const x=t[lang];document.getElementById('back').textContent=x.back;document.getElementById('title').textContent=x.title;document.getElementById('intro').textContent=x.intro;document.getElementById('oilLegend').textContent=x.oil;document.getElementById('priceLegend').textContent=x.price;document.getElementById('outdoorLegend').textContent=x.outdoor;document.getElementById('oilTitle').textContent=x.oilTitle;document.getElementById('priceTitle').textContent=x.priceTitle;document.getElementById('outdoorTitle').textContent=x.outdoorTitle;langButton.textContent=lang==='fi'?'EN':'FI';document.documentElement.lang=lang}langButton.onclick=()=>{lang=lang==='fi'?'en':'fi';localStorage.setItem('boiler-lang',lang);apply()};apply();const charts=[document.getElementById('oilChart'),document.getElementById('priceChart'),document.getElementById('outdoorChart')],tip=document.getElementById('tip'),status=document.getElementById('status');try{const oil=(await (await fetch('/api/oil-history',{cache:'no-store'})).json()).days||[];if(!oil.length)throw Error('No oil history available');const prices=(await (await fetch('/api/oil-price-history',{cache:'no-store'})).json()).days||[],byDate=Object.fromEntries(prices.map(d=>[d.date,d])),dates=oil.map(d=>d.date).filter(d=>byDate[d]),od=dates.map(d=>oil.find(x=>x.date===d)),W=1200,L=58,R=72,P=W-L-R,x=i=>L+i/Math.max(1,dates.length-1)*P,scale=(a,h)=>{const v=a.filter(Number.isFinite),lo=Math.floor(Math.min(...v)-1),hi=Math.ceil(Math.max(...v)+1);return{lo,hi,y:n=>20+(hi-n)/(hi-lo)*(h-48)}},scales=[scale(od.map(d=>Number(d.liters)),190),scale(dates.map(d=>Number(byDate[d].total_avg)),190),scale(dates.map(d=>Number(byDate[d].outdoor_avg)),210)],keys=['liters','total_avg','outdoor_avg'],colors=['#d28a54','#55d68b','#63b3ed'];charts.forEach((chart,ci)=>{const s=scales[ci],h=ci===2?210:190;let out='';for(let j=0;j<=4;j++){const v=s.lo+(s.hi-s.lo)*j/4,y=s.y(v);out+='<line x1='+L+' x2='+(W-R)+' y1='+y+' y2='+y+' stroke=\"#34424d\"/><text x='+(L-8)+' y='+(y+4)+' text-anchor=\"end\" fill=\"'+colors[ci]+'\" font-size=\"12\">'+v.toFixed(1)+'</text>'}dates.forEach((date,i)=>{const v=Number(ci===0?od[i][keys[ci]]:byDate[date][keys[ci]]),xx=x(i),w=Math.max(4,P/dates.length*.72),y=s.y(v);if(Number.isFinite(v))out+='<rect x='+(xx-w/2)+' y='+y+' width='+w+' height='+Math.max(1,s.y(s.lo)-y)+' fill=\"'+colors[ci]+'\" data-i='+i+' />';if(i===0||i===dates.length-1||i%5===0)out+='<text x='+xx+' y=\"'+(h-8)+'\" text-anchor=\"middle\" fill=\"#a8b4bf\" font-size=\"11\">'+date.slice(5)+'</text>'});chart.innerHTML=out});function hover(e){const rect=e.currentTarget.getBoundingClientRect(),i=Math.max(0,Math.min(dates.length-1,Math.round((e.clientX-rect.left)/rect.width*(dates.length-1)))),p=byDate[dates[i]];tip.style.display='block';tip.style.left=(e.clientX+14)+'px';tip.style.top=(e.clientY+14)+'px';tip.innerHTML='<b>'+dates[i]+'</b><br>'+t[lang].oil+': '+Number(od[i].liters).toFixed(2)+'<br>'+t[lang].price+': '+Number(p.total_avg).toFixed(2)+'<br>'+t[lang].outdoor+': '+Number(p.outdoor_avg).toFixed(2)}charts.forEach(c=>{c.addEventListener('mousemove',hover);c.addEventListener('mouseleave',()=>tip.style.display='none')});status.textContent=dates.length+' aligned days · '+prices.length+' data days'}catch(e){status.textContent=t[lang].unavailable+e.message}})();</script>";

static esp_err_t health_get(httpd_req_t *req) {
    httpd_resp_set_type(req,"text/plain");
    return httpd_resp_sendstr(req,"ok\n");
}

static esp_err_t state_get(httpd_req_t *req) {
    boiler_state_t s; app_state_get(&s);
    cJSON *j=cJSON_CreateObject();
    cJSON_AddStringToObject(j,"fw_version",BOILER_FW_VERSION);
    cJSON_AddStringToObject(j,"build_id",BOILER_BUILD_ID);
    cJSON_AddItemToObject(j,"boiler",number_or_null(s.boiler));
    cJSON_AddItemToObject(j,"outgoing",number_or_null(s.outgoing));
    cJSON_AddItemToObject(j,"returning",number_or_null(s.returning));
    cJSON_AddItemToObject(j,"delta",number_or_null(s.outgoing-s.returning));
    cJSON_AddNumberToObject(j,"setpoint",s.setpoint);
    cJSON_AddItemToObject(j,"outdoor",number_or_null(s.outdoor));
    cJSON_AddItemToObject(j,"forecast",number_or_null(s.forecast));
    cJSON_AddBoolToObject(j,"forecast_valid",s.forecast_valid && isfinite(s.forecast));
    cJSON_AddNumberToObject(j,"setpoint_target",s.setpoint_target);
    cJSON_AddNumberToObject(j,"manual_offset",s.manual_offset);
    cJSON_AddNumberToObject(j,"auto_offset",s.auto_offset);
    cJSON_AddNumberToObject(j,"offset",s.offset);
    cJSON_AddNumberToObject(j,"base_curve_factor",s.base_curve_factor);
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
    cJSON_AddBoolToObject(j,"automation_override",s.automation_override);
    cJSON_AddNumberToObject(j,"oil_start_c",s.oil_start_c);
    cJSON_AddNumberToObject(j,"oil_stop_c",s.oil_stop_c);
    cJSON_AddNumberToObject(j,"electric_start_margin_c",s.electric_start_margin_c);
    cJSON_AddNumberToObject(j,"electric_stop_margin_c",s.electric_stop_margin_c);
    cJSON_AddNumberToObject(j,"last_calibration_epoch",(double)s.last_calibration_epoch);
    cJSON_AddBoolToObject(j,"last_calibration_automatic",s.last_calibration_automatic);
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
"<style>html,body{width:100%;height:100%;margin:0;overflow:hidden;background:#151b21}svg{display:block;width:100%;height:100%}.top-link{position:fixed;z-index:5;top:12px;padding:8px 14px;border:1px solid #596773;border-radius:6px;background:#202830;color:#dce3e9;font:600 14px Arial,sans-serif;text-decoration:none}.top-link:hover{background:#2b3842}#ota{right:86px}#lang{right:12px;cursor:pointer}</style>"
"<button id=\"lang\" type=\"button\" aria-label=\"Change language\">EN</button>"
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
"/* Legacy firmware-controls poller disabled; local_hmi owns state refresh. */"
"const autoRow=document.createElement('div');autoRow.className='row';autoRow.innerHTML='<label>Electricity tariff offset</label><span id=fw-auto-offset class=value>—</span>';$(\"firmware-controls\").insertBefore(autoRow,$(\"firmware-control-status\"));/* Legacy dashboard sync disabled; local_hmi owns state refresh. */"
"</script>"
;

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
    if(req->content_len<=0||req->content_len>512)return ota_error(req,"400 Bad Request","Invalid control request\n");
    char body[513];int received=0;
    while(received<req->content_len){int got=httpd_req_recv(req,body+received,req->content_len-received);if(got<=0)return ota_error(req,"400 Bad Request","Incomplete control request\n");received+=got;}
    body[received]=0;cJSON *j=cJSON_Parse(body);
    if(!j)return ota_error(req,"400 Bad Request","Invalid JSON\n");
    heat_override_t value;bool changed=false,valid=true,save_offset=false,save_curve=false;float offset_value=0,curve_factor=0;
    cJSON *oil=cJSON_GetObjectItem(j,"oil"),*electric=cJSON_GetObjectItem(j,"electric");
    cJSON *offset=cJSON_GetObjectItem(j,"offset"),*curve=cJSON_GetObjectItem(j,"base_curve_factor"),*boost=cJSON_GetObjectItem(j,"boost"),*command=cJSON_GetObjectItem(j,"command");
    cJSON *automation=cJSON_GetObjectItem(j,"automation_override"),*oil_start=cJSON_GetObjectItem(j,"oil_start_c"),*oil_stop=cJSON_GetObjectItem(j,"oil_stop_c");
    cJSON *electric_start=cJSON_GetObjectItem(j,"electric_start_margin_c"),*electric_stop=cJSON_GetObjectItem(j,"electric_stop_margin_c");
    boiler_heat_limits_t heat_limits;
    app_state_get_heat_limits(&heat_limits);
    bool heat_limits_requested = oil_start || oil_stop || electric_start || electric_stop;
    bool heat_limits_valid = true;
    if (oil_start) { if (cJSON_IsNumber(oil_start) && isfinite(oil_start->valuedouble)) heat_limits.oil_start_c=(float)oil_start->valuedouble; else heat_limits_valid=false; }
    if (oil_stop) { if (cJSON_IsNumber(oil_stop) && isfinite(oil_stop->valuedouble)) heat_limits.oil_stop_c=(float)oil_stop->valuedouble; else heat_limits_valid=false; }
    if (electric_start) { if (cJSON_IsNumber(electric_start) && isfinite(electric_start->valuedouble)) heat_limits.electric_start_margin_c=(float)electric_start->valuedouble; else heat_limits_valid=false; }
    if (electric_stop) { if (cJSON_IsNumber(electric_stop) && isfinite(electric_stop->valuedouble)) heat_limits.electric_stop_margin_c=(float)electric_stop->valuedouble; else heat_limits_valid=false; }
    if (heat_limits_requested && (!heat_limits_valid || !app_state_validate_heat_limits(&heat_limits))) {
        cJSON_Delete(j);
        return ota_error(req,"400 Bad Request","Invalid heating limits; no values changed\n");
    }
    if (heat_limits_requested && app_state_commit_heat_limits(&heat_limits) != ESP_OK) {
        cJSON_Delete(j);
        return ota_error(req,"500 Internal Server Error","Heating limits could not be saved; no values changed\n");
    }
    xSemaphoreTake(app_state_mutex(),portMAX_DELAY);boiler_state_t *s=app_state_unsafe();
    if(oil){if(parse_override(oil,&value)){s->oil_override=value;changed=true;}else valid=false;}
    if(electric){if(parse_override(electric,&value)){s->electric_override=value;changed=true;}else valid=false;}
    if(offset){if(cJSON_IsNumber(offset)&&offset->valuedouble>=-10&&offset->valuedouble<=10){s->manual_offset=(float)offset->valuedouble;offset_value=s->manual_offset;save_offset=true;changed=true;}else valid=false;}
    if(curve){if(cJSON_IsNumber(curve)&&curve->valuedouble>=0.4&&curve->valuedouble<=1.0){s->base_curve_factor=(float)curve->valuedouble;curve_factor=s->base_curve_factor;save_curve=true;changed=true;}else valid=false;}
    if(boost){if(cJSON_IsBool(boost)){s->boost_active=cJSON_IsTrue(boost);s->boost_until_us=s->boost_active?esp_timer_get_time()+2LL*60*60*1000000:0;changed=true;}else valid=false;}
    if(automation){if(cJSON_IsBool(automation)){s->automation_override=cJSON_IsTrue(automation);changed=true;}else valid=false;}
    if (heat_limits_requested) changed=true;
    xSemaphoreGive(app_state_mutex());
    if(valid&&command&&cJSON_IsString(command)&&strcmp(command->valuestring,"calibrate")==0){changed=stepper_request_calibration();}
    if(save_offset){nvs_handle_t nvs;if(nvs_open("boiler",NVS_READWRITE,&nvs)==ESP_OK){nvs_set_blob(nvs,"offset",&offset_value,sizeof(offset_value));nvs_commit(nvs);nvs_close(nvs);}}
    if(save_curve){nvs_handle_t nvs;if(nvs_open("boiler",NVS_READWRITE,&nvs)==ESP_OK){nvs_set_blob(nvs,"curve_factor",&curve_factor,sizeof(curve_factor));nvs_commit(nvs);nvs_close(nvs);}}
    cJSON_Delete(j);
    if(!valid||!changed)return ota_error(req,"400 Bad Request","Invalid or unsupported control command\n");
    httpd_resp_set_type(req,"text/plain");return httpd_resp_sendstr(req,"Ohjaus päivitetty\n");
}

static const char LOCAL_HMI_SCRIPT[] =
#include "local_hmi.inc"
;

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
    cfg.max_open_sockets=6; cfg.max_uri_handlers=32;
    cfg.lru_purge_enable=true; cfg.stack_size=10240;
    cfg.recv_wait_timeout=15; cfg.send_wait_timeout=15;
    if (httpd_start(&server,&cfg)!=ESP_OK) { ESP_LOGE(TAG,"HTTP server start failed"); return; }
    const httpd_uri_t root={.uri="/",.method=HTTP_GET,.handler=index_get};
    const httpd_uri_t state={.uri="/api/state",.method=HTTP_GET,.handler=state_get};
    const httpd_uri_t health={.uri="/health",.method=HTTP_GET,.handler=health_get};
    const httpd_uri_t ota_page={.uri="/ota",.method=HTTP_GET,.handler=ota_get};
    const httpd_uri_t ota_upload={.uri="/api/ota",.method=HTTP_POST,.handler=ota_post};
    const httpd_uri_t control={.uri="/api/control",.method=HTTP_POST,.handler=control_post};
    httpd_register_uri_handler(server,&root); httpd_register_uri_handler(server,&state); httpd_register_uri_handler(server,&health);
    httpd_register_uri_handler(server,&ota_page); httpd_register_uri_handler(server,&ota_upload);
    httpd_register_uri_handler(server,&control);
    ESP_LOGI(TAG,"HTTP server started");
}
