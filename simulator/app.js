const $=id=>document.getElementById(id);
const initial={boiler:35,supply:28,returning:25,setpoint:30,valve:45,outdoor:0,price:8,heater:false,burner:false,mode:'auto',speed:60,paused:false,sensorFault:false,networkFault:false,simSeconds:0};
let s={...initial},history=[];
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const temp=v=>Number(v).toFixed(1)+' °C';

function reset(){s={...initial};history=[];['setpoint','valve','outdoor','price','speed'].forEach(id=>$(id).value=s[id]);$('mode').value=s.mode;$('pause').textContent='Pause';render()}
function controlStep(seconds){
  const measured= s.sensorFault ? NaN : s.supply;
  const error=s.setpoint-(Number.isFinite(measured)?measured:s.setpoint);
  const previous=history.length?history[history.length-1].supply:s.supply;
  const derivative=(Number.isFinite(measured)?measured:previous)-previous;
  if(s.mode==='auto'&&!s.networkFault)s.valve=clamp(s.valve+error*.9-derivative*1.6,0,100);
  const heat=(s.heater?6:0)+(s.burner?8:0), ambient=12+s.outdoor*.08;
  s.boiler+=((heat*.045)-(s.boiler-ambient)*.004)*seconds;
  const target=s.boiler-(s.boiler-(ambient+3))*((100-s.valve)/100);
  s.supply+=(target-s.supply)*Math.min(.9,.035*seconds);
  s.returning+=(s.supply-s.returning)*Math.min(.8,.012*seconds);
  s.boiler=clamp(s.boiler,ambient,95);s.supply=clamp(s.supply,ambient,90);s.returning=clamp(s.returning,ambient,85);s.simSeconds+=seconds;
  history.push({supply:s.supply,returning:s.returning,setpoint:s.setpoint,derivative:derivative});if(history.length>120)history.shift();
}
function tick(){if(!s.paused)controlStep(s.speed/10);render()}
function setRange(id,key,display,format){$(id).addEventListener('input',e=>{s[key]=Number(e.target.value);$(display).textContent=format(s[key]);render()})}
function points(key){return history.map((v,i)=>{const x=45+i*(935/Math.max(119,history.length-1));const y=235-(clamp(v[key],20,45)-20)*8.4;return x+','+y}).join(' ')}
function drawChart(){if(!history.length)return;$('chart-supply').setAttribute('points',points('supply'));$('chart-return').setAttribute('points',points('returning'));$('chart-setpoint').setAttribute('points',points('setpoint'))}
function render(){
  $('boiler-temp').textContent=temp(s.boiler);$('outgoing-temp').textContent=temp(s.supply);$('returning-temp').textContent=temp(s.returning);$('valve-value').textContent=s.valve.toFixed(0)+'%';
  $('setpoint-out').textContent=temp(s.setpoint);$('valve-out').textContent=s.valve.toFixed(0)+' %';$('outdoor-out').textContent=temp(s.outdoor);$('price-out').textContent=s.price.toFixed(1)+' c/kWh';$('speed-out').textContent=s.speed+'×';
  $('heater').textContent=s.heater?'ON':'OFF';$('burner').textContent=s.burner?'ON':'OFF';$('heater').classList.toggle('on',s.heater);$('burner').classList.toggle('on',s.burner);$('heater-light').classList.toggle('on',s.heater);$('burner-light').classList.toggle('on',s.burner);
  const error=s.setpoint-s.supply, last=history.length?history[history.length-1]:{derivative:0};$('pd-error').textContent=temp(error);$('p-term').textContent=(error*.5).toFixed(2);$('d-term').textContent=(last.derivative*-.1).toFixed(2);
  $('system-state').textContent=s.paused?'Paused':s.networkFault?'Fallback':(s.heater||s.burner?'Heating':'Cooling');$('fault-state').textContent=s.sensorFault?'Simulated sensor fault active':s.networkFault?'Simulated communication loss active':'All simulated sensors OK';$('fault-state').classList.toggle('fault',s.sensorFault||s.networkFault);
  $('clock').textContent=new Date(s.simSeconds*1000).toISOString().slice(11,19);drawChart()
}

$('heater').onclick=()=>{s.heater=!s.heater;render()};$('burner').onclick=()=>{s.burner=!s.burner;render()};$('reset').onclick=reset;
$('pause').onclick=()=>{s.paused=!s.paused;$('pause').textContent=s.paused?'Resume':'Pause';render()};$('step').onclick=()=>{controlStep(60);render()};
$('sensor-fault').onclick=()=>{s.sensorFault=!s.sensorFault;$('sensor-fault').classList.toggle('on',s.sensorFault);render()};$('network-fault').onclick=()=>{s.networkFault=!s.networkFault;$('network-fault').classList.toggle('on',s.networkFault);render()};$('mode').onchange=e=>{s.mode=e.target.value;render()};
setRange('setpoint','setpoint','setpoint-out',v=>v.toFixed(1)+' °C');setRange('valve','valve','valve-out',v=>v.toFixed(0)+' %');setRange('outdoor','outdoor','outdoor-out',v=>v.toFixed(1)+' °C');setRange('price','price','price-out',v=>v.toFixed(1)+' c/kWh');setRange('speed','speed','speed-out',v=>v+'×');
for(let i=0;i<30;i++)controlStep(1);render();setInterval(tick,1000);
