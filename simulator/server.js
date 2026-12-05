const fs=require('fs');
const http=require('http');
const path=require('path');

const root=path.resolve(__dirname,'..');
const webSource=fs.readFileSync(path.join(root,'main','web.c'),'utf8');
const hmiSource=fs.readFileSync(path.join(root,'main','local_hmi.inc'),'utf8');
const htmlMatch=webSource.match(/static const char INDEX_HTML\[\] =\r?\n([\s\S]*?);\r?\n\r?\nstatic bool parse_override/);
if(!htmlMatch)throw new Error('INDEX_HTML was not found in main/web.c');
const decodeCStrings=text=>text.split(/\r?\n/).map(line=>line.trim()).filter(line=>line.startsWith('"')&&line.endsWith('"')).map(line=>JSON.parse(line)).join('');
const baseHtml=decodeCStrings(htmlMatch[1]);
const localHmi=decodeCStrings(hmiSource);

const initial={boiler:55,supply:35,returning:30,setpoint:30,setpoint_target:30,outdoor:0,forecast:1.5,valve_percent:55,manual_offset:0,auto_offset:0,offset:0,oil_override:'auto',electric_override:'auto',oil_boiler_enable:false,electric_enable:false,boost_active:false,boost_remaining_sec:0,heating_mode:'electric',mode:'normal',source:'outdoor',transfer_period:1,spot_price:8,oil_price:19.85,electricity_price:8,stepper_position:342,stepper_calibrated:true,stepper_moving:false,limit:false,fw_version:'Interactive HMI simulator'};
const state={...initial};
let paused=false,speed=60,sensorFault=false,networkFault=false,calibrationRemaining=0,calibrationStartPosition=0,calibrationStartValve=0,history=[];
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
function tick(seconds){
  if(paused&&state.mode!=='calibration')return;
  if(state.mode==='calibration'){
    calibrationRemaining=Math.max(0,calibrationRemaining-seconds);
    const progress=calibrationRemaining/144;
    state.stepper_moving=true;state.stepper_calibrated=false;state.limit=false;
    state.stepper_position=Math.round(calibrationStartPosition*progress);
    state.valve_percent=calibrationStartValve*progress;
    if(calibrationRemaining===0){state.mode='normal';state.stepper_moving=false;state.stepper_calibrated=true;state.limit=true;state.stepper_position=0}
    history.push({boiler:state.boiler,outgoing:state.supply,returning:state.returning,setpoint:state.setpoint,timestamp:Date.now()});
    return;
  }
  const error=sensorFault?0:state.setpoint-state.supply;
  if(state.electric_override==='on')state.electric_enable=true;
  else if(state.electric_override==='off')state.electric_enable=false;
  else state.electric_enable=state.boost_active||error>0.5;
  if(state.oil_override==='on')state.oil_boiler_enable=true;
  else if(state.oil_override==='off')state.oil_boiler_enable=false;
  else state.oil_boiler_enable=false;
  const heat=(state.electric_enable?6:0)+(state.oil_boiler_enable?8:0),ambient=12+state.outdoor*.08;
  state.boiler+=((heat*.045)-(state.boiler-ambient)*.004)*seconds;
  state.valve_percent=clamp(state.valve_percent+error*.8,0,100);
  const target=ambient+3+(state.boiler-(ambient+3))*(state.valve_percent/100);
  state.supply+=(target-state.supply)*Math.min(.9,.035*seconds);
  state.returning+=(state.supply-state.returning)*Math.min(.8,.012*seconds);
  state.boiler=clamp(state.boiler,ambient,95);state.supply=clamp(state.supply,ambient,state.boiler-1.5);state.returning=clamp(state.returning,ambient,state.supply-1);
  state.stepper_position=Math.round(state.valve_percent*6.22);state.limit=state.valve_percent<=0.5;
  state.offset=state.manual_offset+state.auto_offset;state.setpoint_target=state.setpoint+state.offset;
  if(state.boost_remaining_sec>0){state.boost_remaining_sec=Math.max(0,state.boost_remaining_sec-seconds);state.boost_active=state.boost_remaining_sec>0}
  history.push({boiler:state.boiler,outgoing:state.supply,returning:state.returning,setpoint:state.setpoint,timestamp:Date.now()});if(history.length>720)history.shift();
}
setInterval(()=>tick(speed/10),1000);
function json(res,value,status=200){const body=JSON.stringify(value);res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Content-Length':Buffer.byteLength(body)});res.end(body)}
function readBody(req){return new Promise(resolve=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{try{resolve(JSON.parse(body||'{}'))}catch{resolve({})}})})}
function stateSnapshot(){return {...state,outgoing:state.supply,returning:state.returning,delta:state.supply-state.returning,setpoint_target:state.setpoint+state.offset,steps:state.stepper_position,max_steps:-620,stepper_speed:state.stepper_moving?1.4:0,stepper_speed_limit:5,stepper_moving:state.stepper_moving,stepper_calibrated:state.stepper_calibrated,stepper_enabled:true,stepper_fault:false,limit:state.limit,temperatures_valid:true,sensor_age_ms:100,sensor_errors:0,wifi:true,mqtt:false,mqtt_reconnects:0}}
const server=http.createServer(async(req,res)=>{
  if(req.method==='GET'&&req.url==='/')return res.end(baseHtml+localHmi);
  if(req.method==='GET'&&req.url==='/api/state')return json(res,stateSnapshot());
  if(req.method==='GET'&&req.url.startsWith('/api/history'))return json(res,{points:history});
  if(req.method==='POST'&&req.url==='/api/control'){
    const body=await readBody(req);
    if(typeof body.offset==='number')state.manual_offset=clamp(body.offset,-10,10);
    if(typeof body.boost==='boolean'){state.boost_active=body.boost;state.boost_remaining_sec=body.boost?1800:0}
    if(typeof body.oil==='string')state.oil_override=body.oil;
    if(typeof body.electric==='string')state.electric_override=body.electric;
    if(body.command==='calibrate'){state.mode='calibration';state.stepper_calibrated=false;state.stepper_moving=true;state.limit=false;calibrationRemaining=144;calibrationStartPosition=state.stepper_position;calibrationStartValve=state.valve_percent}
    return json(res,{ok:true,simulated:true});
  }
  if(req.method==='POST'&&req.url==='/api/command'){
    const body=await readBody(req);
    if(typeof body.offset==='number')state.manual_offset=clamp(body.offset,-10,10);
    if(typeof body.boost==='boolean'){state.boost_active=body.boost;state.boost_remaining_sec=body.boost?1800:0}
    if(typeof body.oil==='string')state.oil_override=body.oil;
    if(typeof body.electric==='string')state.electric_override=body.electric;
    if(body.command==='calibrate'){state.mode='calibration';state.stepper_calibrated=false;state.stepper_moving=true;state.limit=false;calibrationRemaining=144;calibrationStartPosition=state.stepper_position;calibrationStartValve=state.valve_percent}
    if(typeof body.outdoor==='number')state.outdoor=body.outdoor;
    if(typeof body.spot_price==='number')state.spot_price=body.spot_price;
    return json(res,{ok:true,simulated:true});
  }
  if(req.method==='POST'&&req.url==='/api/simulate'){
    const body=await readBody(req);
    if(body.reset){Object.assign(state,initial);paused=false;speed=60;sensorFault=false;networkFault=false;calibrationRemaining=0;calibrationStartPosition=0;calibrationStartValve=0;history=[]}
    if(typeof body.setpoint==='number')state.setpoint=clamp(body.setpoint,20,45);
    if(typeof body.outdoor==='number')state.outdoor=clamp(body.outdoor,-25,25);
    if(typeof body.price==='number'){state.spot_price=clamp(body.price,0,40);state.electricity_price=state.spot_price}
    if(typeof body.speed==='number')speed=clamp(body.speed,1,60);
    if(typeof body.paused==='boolean')paused=body.paused;
    if(typeof body.sensorFault==='boolean')sensorFault=body.sensorFault;
    if(typeof body.networkFault==='boolean')networkFault=body.networkFault;
    return json(res,{ok:true,simulated:true});
  }
  if(req.method==='GET'&&req.url==='/health')return json(res,{ok:true,simulated:true});
  res.writeHead(404);res.end('Not found');
});
const port=Number(process.env.PORT||8093);
server.listen(port,'127.0.0.1',()=>console.log('Boiler simulation API: http://127.0.0.1:'+port+'/'));
