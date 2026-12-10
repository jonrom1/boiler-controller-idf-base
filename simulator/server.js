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

const initial={boiler:55,supply:35,returning:30,slab_temperature:22,indoor_temperature:21,floor_transfer_kw:0,slab_charge_kw:0,floor_to_room_kw:0,building_loss_kw:0,floor_energy_kwh:0,floor_to_room_energy_kwh:0,building_loss_kwh:0,electric_energy_kwh:0,oil_energy_kwh:0,setpoint:30,setpoint_target:30,outdoor:0,forecast:1.5,valve_percent:55,manual_offset:0,auto_offset:0,offset:0,oil_start_c:40,oil_stop_c:75,electric_start_margin_c:5,electric_stop_margin_c:10,floor_room_loss_kw_per_c:0.45,building_heat_loss_kw_per_c:0.1544,slab_capacity_kj_per_c:23073.6,oil_override:'auto',electric_override:'auto',oil_boiler_enable:false,electric_enable:false,boost_active:false,boost_remaining_sec:0,heating_mode:'electric',mode:'normal',source:'outdoor',transfer_period:1,spot_price:8,transfer_price:4.65,oil_price:19.85,electricity_price:12.65,stepper_position:-341,steps:-341,max_steps:-620,stepper_calibrated:true,stepper_moving:false,limit:false,fw_version:'Interactive HMI simulator'};
const state={...initial};
let paused=false,speed=60,sensorFault=false,networkFault=false,calibrationRemaining=0,calibrationStartPosition=0,calibrationStartValve=0,history=[];
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const STEPPER_CLOSED_POSITION=0,STEPPER_OPEN_POSITION=-620,STEPPER_STEP_PERIOD_SEC=0.2;
function syncValveState(){state.stepper_position=clamp(Math.round(state.stepper_position),STEPPER_OPEN_POSITION,STEPPER_CLOSED_POSITION);state.steps=state.stepper_position;state.max_steps=STEPPER_OPEN_POSITION;state.valve_percent=clamp(state.stepper_position/STEPPER_OPEN_POSITION*100,0,100);state.limit=state.stepper_position===STEPPER_CLOSED_POSITION;}
// Thermal model: 180 litres of water, using the specific heat capacity of water.
// 1 kW = 1 kJ/s, so the resulting temperature change is physically scaled.
const BOILER_VOLUME_L=180;
const WATER_HEAT_CAPACITY_KJ_PER_C=BOILER_VOLUME_L*4.186;
const ELECTRIC_HEATER_KW=6;
const OIL_BURNER_KW=20;
const FLOOR_AREA_M2=190;
const SLAB_THICKNESS_M=0.06;
const SLAB_CAPACITY_KJ_PER_C=FLOOR_AREA_M2*SLAB_THICKNESS_M*2300*0.88;
const FLOOR_WATER_CAPACITY_KW_PER_C=1.2;
// Effective heat-exchanger effectiveness for the continuously circulating
// floor loop. This is independent of the three-way valve position: the valve
// changes the hot-water mixing ratio, while the pump and floor heat exchange
// continue even when the hot-water path is closed.
const FLOOR_RETURN_EFFECTIVENESS=0.45;
const FLOOR_ROOM_LOSS_KW_PER_C=0.45;
// 190 m² baseline house built under the 2003 Finnish C3 requirements.
// U-values: wall 0.25, roof 0.16, ground floor 0.25, windows/doors 1.4 W/m²K.
// Geometry, ventilation and heat recovery are explicit assumptions so they can
// be replaced with the house's measured/design values later.
const HOUSE_FLOOR_AREA_M2=190;
const HOUSE_STOREY_HEIGHT_M=2.5;
const HOUSE_WALL_AREA_M2=4*Math.sqrt(HOUSE_FLOOR_AREA_M2)*HOUSE_STOREY_HEIGHT_M;
const HOUSE_WINDOW_AREA_M2=HOUSE_FLOOR_AREA_M2*0.12;
const HOUSE_DOOR_AREA_M2=4;
const HOUSE_VOLUME_M3=HOUSE_FLOOR_AREA_M2*HOUSE_STOREY_HEIGHT_M;
const HOUSE_AIR_CHANGE_PER_H=0.35;
const HOUSE_HRV_EFFICIENCY=0.50;
const BUILDING_HEAT_LOSS_KW_PER_C=(
  HOUSE_WALL_AREA_M2*0.25+
  HOUSE_FLOOR_AREA_M2*0.16+
  HOUSE_FLOOR_AREA_M2*0.25*0.50+
  HOUSE_WINDOW_AREA_M2*1.4+
  HOUSE_DOOR_AREA_M2*1.4+
  0.34*HOUSE_AIR_CHANGE_PER_H*HOUSE_VOLUME_M3*(1-HOUSE_HRV_EFFICIENCY)
)/1000;
const INDOOR_THERMAL_CAPACITY_KJ_PER_C=6000;
const heatingLimitKeys=['oil_start_c','oil_stop_c','electric_start_margin_c','electric_stop_margin_c'];
function validateHeatingLimits(input){
  const next={};
  for(const key of heatingLimitKeys){
    const value=Number(input[key]);
    if(!Number.isFinite(value))return {error:key+' must be a finite number'};
    next[key]=Math.round(value*10)/10;
  }
  if(next.oil_start_c<20||next.oil_start_c>70)return {error:'oil start must be 20–70 °C'};
  if(next.oil_stop_c<=next.oil_start_c||next.oil_stop_c>90)return {error:'oil stop must be above oil start and at most 90 °C'};
  if(next.electric_start_margin_c<1||next.electric_start_margin_c>15)return {error:'electric start margin must be 1–15 °C'};
  if(next.electric_stop_margin_c<=next.electric_start_margin_c||next.electric_stop_margin_c>20)return {error:'electric stop margin must be above electric start and at most 20 °C'};
  return {value:next};
}
function applyHeatingLimits(input){
  const result=validateHeatingLimits(input);
  if(result.error)return result;
  Object.assign(state,result.value);
  return {value:result.value};
}
const physicsKeys=['floor_room_loss_kw_per_c','building_heat_loss_kw_per_c','slab_capacity_kj_per_c'];
function applyPhysics(input){
  const next={};
  for(const key of physicsKeys){
    const value=Number(input[key]);
    if(!Number.isFinite(value))return {error:key+' must be a finite number'};
    next[key]=value;
  }
  if(next.floor_room_loss_kw_per_c<0.05||next.floor_room_loss_kw_per_c>2)return {error:'floor-to-room transfer must be 0.05–2.00 kW/K'};
  if(next.building_heat_loss_kw_per_c<0.02||next.building_heat_loss_kw_per_c>1)return {error:'building heat loss must be 0.02–1.00 kW/K'};
  if(next.slab_capacity_kj_per_c<5000||next.slab_capacity_kj_per_c>60000)return {error:'slab capacity must be 5000–60000 kJ/K'};
  Object.assign(state,next);
  return {value:next};
}
function tick(seconds){
  if(paused&&state.mode!=='calibration')return;
  if(state.mode==='calibration'){
    const movedSteps=Math.min(calibrationRemaining,Math.max(1,Math.floor(seconds/STEPPER_STEP_PERIOD_SEC)));
    calibrationRemaining=Math.max(0,calibrationRemaining-movedSteps);
    state.stepper_moving=true;state.stepper_calibrated=false;state.limit=false;
    state.stepper_position=Math.min(STEPPER_CLOSED_POSITION,state.stepper_position+movedSteps);
    if(calibrationRemaining===0){state.mode='normal';state.stepper_moving=false;state.stepper_calibrated=true;state.stepper_position=STEPPER_CLOSED_POSITION}
    syncValveState();
    history.push({boiler:state.boiler,outgoing:state.supply,returning:state.returning,setpoint:state.setpoint,timestamp:Date.now()});
    return;
  }
  const error=sensorFault?0:state.setpoint_target-state.supply;
  const pricesValid=Number.isFinite(Number(state.spot_price))&&Number.isFinite(Number(state.transfer_price))&&Number.isFinite(Number(state.oil_price));
  state.electricity_price=Number(state.spot_price)+Number(state.transfer_price);
  state.heating_mode=pricesValid?(state.electricity_price<=Number(state.oil_price)?'electric':'oil'):'unknown';
  if(state.electric_override==='on')state.electric_enable=state.boiler<75;
  else if(state.electric_override==='off')state.electric_enable=false;
  else if(state.boost_active&&state.heating_mode==='electric')state.electric_enable=state.boiler<state.oil_stop_c;
  else if(state.heating_mode==='electric'){
    if(state.electric_enable)state.electric_enable=state.boiler<state.setpoint+state.electric_stop_margin_c;
    else state.electric_enable=state.boiler<=state.setpoint+state.electric_start_margin_c;
  }else state.electric_enable=false;
  if(state.oil_override==='on'){
    if(state.oil_boiler_enable)state.oil_boiler_enable=state.boiler<state.oil_stop_c;
    else if(state.boiler<=state.oil_start_c)state.oil_boiler_enable=true;
  }
  else if(state.oil_override==='off')state.oil_boiler_enable=false;
  else if(state.boost_active&&state.heating_mode==='oil')state.oil_boiler_enable=state.boiler<state.oil_stop_c;
  else if(state.heating_mode==='oil'){
    if(state.oil_boiler_enable)state.oil_boiler_enable=state.boiler<state.oil_stop_c;
    else state.oil_boiler_enable=state.boiler<=state.oil_start_c;
  }else state.oil_boiler_enable=false;
  const heatKw=(state.electric_enable?ELECTRIC_HEATER_KW:0)+(state.oil_boiler_enable?OIL_BURNER_KW:0),ambient=12+state.outdoor*.08;
  const boilerLossKw=Math.max(0,(state.boiler-ambient)*0.03);
  // Positive power means water heats the slab; negative power means a warmer
  // slab gives heat back to the loop. This keeps supply/return and slab
  // temperatures physically consistent instead of hiding reverse transfer.
  // The slab and the circulating water exchange heat in either direction.
  // Positive floorTransferKw means water -> slab; negative means slab -> water.
  // A 31 C slab and 20 C supply with 0.45 effectiveness therefore produces a
  // return target near 25 C instead of forcing the return below the supply.
  const returnTarget=state.supply+FLOOR_RETURN_EFFECTIVENESS*(state.slab_temperature-state.supply);
  const floorTransferKw=clamp((state.supply-returnTarget)*FLOOR_WATER_CAPACITY_KW_PER_C,-12,12);
  const floorToRoomKw=Math.max(0,(state.slab_temperature-state.indoor_temperature)*state.floor_room_loss_kw_per_c);
  const buildingLossKw=Math.max(0,(state.indoor_temperature-state.outdoor)*state.building_heat_loss_kw_per_c);
  state.indoor_temperature+=(floorToRoomKw-buildingLossKw)/INDOOR_THERMAL_CAPACITY_KJ_PER_C*seconds;
  state.slab_temperature+=(floorTransferKw-floorToRoomKw)/state.slab_capacity_kj_per_c*seconds;
  const energyHours=seconds/3600;
  state.floor_transfer_kw=floorTransferKw;
  state.slab_charge_kw=floorTransferKw-floorToRoomKw;
  state.floor_to_room_kw=floorToRoomKw;
  state.building_loss_kw=buildingLossKw;
  state.floor_energy_kwh+=floorTransferKw*energyHours;
  state.floor_to_room_energy_kwh+=floorToRoomKw*energyHours;
  state.building_loss_kwh+=buildingLossKw*energyHours;
  state.electric_energy_kwh+=(state.electric_enable?ELECTRIC_HEATER_KW:0)*energyHours;
  state.oil_energy_kwh+=(state.oil_boiler_enable?OIL_BURNER_KW:0)*energyHours;
  const circuitLoadKw=floorTransferKw;
  const netHeatKw=heatKw-boilerLossKw-circuitLoadKw;
  state.boiler+=netHeatKw/WATER_HEAT_CAPACITY_KJ_PER_C*seconds;
  const absError=Math.abs(error);let stepRate=0,direction=0;
  if(!sensorFault&&absError>0.125){stepRate=clamp((absError-0.125)*1.5,0.5,5);direction=error>0?-1:1;state.stepper_position+=direction*Math.max(1,Math.floor(stepRate*seconds));}
  state.stepper_speed=direction*stepRate;state.stepper_moving=direction!==0;syncValveState();
  // Three-way mixing: 0 % recirculates the floor-loop return, 100 % admits
  // hot boiler water. The pump keeps the loop moving at every valve position.
  const hotFraction=state.valve_percent/100;
  const target=state.returning+(state.boiler-state.returning)*hotFraction;
  state.supply+=(target-state.supply)*Math.min(.9,.035*seconds);
  state.returning+=(returnTarget-state.returning)*Math.min(.8,.012*seconds);
  state.boiler=clamp(state.boiler,ambient,95);state.supply=clamp(state.supply,ambient,95);state.returning=clamp(state.returning,ambient,95);
  syncValveState();
  state.offset=state.manual_offset+state.auto_offset;state.setpoint_target=state.setpoint+state.offset;
  if(state.boost_remaining_sec>0){state.boost_remaining_sec=Math.max(0,state.boost_remaining_sec-seconds);state.boost_active=state.boost_remaining_sec>0}
  history.push({boiler:state.boiler,outgoing:state.supply,returning:state.returning,setpoint:state.setpoint,timestamp:Date.now()});if(history.length>720)history.shift();
}
// Keep normal valve movement and calibration on the firmware's 200 ms cadence.
// The simulator speed scales elapsed simulated time, not the motor semantics.
setInterval(()=>tick(speed/5),200);
function json(res,value,status=200){const body=JSON.stringify(value);res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Content-Length':Buffer.byteLength(body)});res.end(body)}
function readBody(req){return new Promise(resolve=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{try{resolve(JSON.parse(body||'{}'))}catch{resolve({})}})})}
function stateSnapshot(){return {...state,outgoing:state.supply,returning:state.returning,delta:state.supply-state.returning,setpoint_target:state.setpoint+state.offset,steps:state.stepper_position,max_steps:STEPPER_OPEN_POSITION,stepper_speed:state.stepper_speed||0,stepper_speed_limit:5,stepper_moving:state.stepper_moving,stepper_calibrated:state.stepper_calibrated,stepper_enabled:true,stepper_fault:false,limit:state.limit,temperatures_valid:true,sensor_age_ms:100,sensor_errors:0,wifi:true,mqtt:false,mqtt_reconnects:0}}
const server=http.createServer(async(req,res)=>{
  if(req.method==='GET'&&req.url==='/')return res.end(baseHtml+localHmi);
  if(req.method==='GET'&&req.url==='/api/state')return json(res,stateSnapshot());
  if(req.method==='GET'&&req.url.startsWith('/api/history'))return json(res,{points:history});
  if(req.method==='POST'&&req.url==='/api/control'){
    const body=await readBody(req);
    if(typeof body.offset==='number')state.manual_offset=clamp(body.offset,-10,10);
    if(typeof body.boost==='boolean'){state.boost_active=body.boost;state.boost_remaining_sec=body.boost?1800:0}
    if(typeof body.oil==='string'){state.oil_override=body.oil;if(body.oil==='on')state.oil_boiler_enable=true;if(body.oil==='off')state.oil_boiler_enable=false;}
    if(typeof body.electric==='string')state.electric_override=body.electric;
    if(body.command==='calibrate'){state.mode='calibration';state.stepper_calibrated=false;state.stepper_moving=true;state.limit=false;calibrationRemaining=Math.abs(state.stepper_position)}
    return json(res,{ok:true,simulated:true});
  }
  if(req.method==='POST'&&req.url==='/api/command'){
    const body=await readBody(req);
    if(typeof body.offset==='number')state.manual_offset=clamp(body.offset,-10,10);
    if(typeof body.boost==='boolean'){state.boost_active=body.boost;state.boost_remaining_sec=body.boost?1800:0}
    if(typeof body.oil==='string'){state.oil_override=body.oil;if(body.oil==='on')state.oil_boiler_enable=true;if(body.oil==='off')state.oil_boiler_enable=false;}
    if(typeof body.electric==='string')state.electric_override=body.electric;
    if(body.command==='calibrate'){state.mode='calibration';state.stepper_calibrated=false;state.stepper_moving=true;state.limit=false;calibrationRemaining=Math.abs(state.stepper_position)}
    if(typeof body.outdoor==='number')state.outdoor=body.outdoor;
    if(typeof body.spot_price==='number'){state.spot_price=body.spot_price;state.electricity_price=state.spot_price+state.transfer_price}
    return json(res,{ok:true,simulated:true});
  }
  if(req.method==='POST'&&req.url==='/api/simulate'){
    const body=await readBody(req);
    if(body.reset){Object.assign(state,initial);paused=false;speed=60;sensorFault=false;networkFault=false;calibrationRemaining=0;calibrationStartPosition=0;calibrationStartValve=0;history=[]}
    if(typeof body.setpoint==='number')state.setpoint=clamp(body.setpoint,20,45);
    if(typeof body.outdoor==='number')state.outdoor=clamp(body.outdoor,-25,25);
    if(typeof body.price==='number'){state.spot_price=clamp(body.price,0,40);state.electricity_price=state.spot_price+state.transfer_price}
    if(typeof body.speed==='number')speed=clamp(body.speed,1,60);
    if(typeof body.paused==='boolean')paused=body.paused;
    if(typeof body.sensorFault==='boolean')sensorFault=body.sensorFault;
    if(typeof body.networkFault==='boolean')networkFault=body.networkFault;
    if(body.heating_limits){
      const result=applyHeatingLimits(body.heating_limits);
      if(result.error)return json(res,{ok:false,error:result.error},400);
    }
    if(body.physics){
      const result=applyPhysics(body.physics);
      if(result.error)return json(res,{ok:false,error:result.error},400);
    }
    return json(res,{ok:true,simulated:true});
  }
  if(req.method==='GET'&&req.url==='/health')return json(res,{ok:true,simulated:true});
  res.writeHead(404);res.end('Not found');
});
const port=Number(process.env.PORT||8093);
server.listen(port,'127.0.0.1',()=>console.log('Boiler simulation API: http://127.0.0.1:'+port+'/'));
