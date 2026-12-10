const fs = require('fs');

const source = fs.readFileSync(__dirname + '/hmi_preview_server.js', 'utf8');
const controlsMatch = source.match(/const localControls = `([\s\S]*?)`;/);
if (!controlsMatch) throw new Error('localControls not found');
const controls = controlsMatch[1]
  .replace('${simulationFloorMetrics}', '')
  .replace("${simulationUi ? '#local-boiler-settings-toggle,#local-boiler-settings-icon{display:none}' : ''}", '');
// Optional HAN, oil-tank and history data stay in the local dashboard. The
// device firmware does not proxy those services, so exclude their cards from
// the embedded device HMI and keep the device polling local state only.
const deviceControls = controls
  .replace(/<g id="local-han-box">[\s\S]*?<\/g>\n/g, '')
  .replace(/<g id="local-oil-tank-box">[\s\S]*?<\/g>\n/g, '');
const previewStart = source.indexOf('const previewHtml =');
const scriptStart = source.indexOf('`<script>', previewStart);
const scriptEnd = source.indexOf('</script>` + simulationControls', scriptStart);
if (previewStart < 0 || scriptStart < 0 || scriptEnd < 0) throw new Error('preview script not found');
const script = source.slice(scriptStart + 1, scriptEnd + '</script>'.length);
let safeScript = script.replace("${simulationUi ? 'true' : 'false'}", 'false');
const optionalPollingStart = safeScript.indexOf('  let hanInFlight=false;');
const optionalPollingEnd = safeScript.indexOf('  const languageButton', optionalPollingStart);
if (optionalPollingStart >= 0 && optionalPollingEnd > optionalPollingStart) {
  safeScript = safeScript.slice(0, optionalPollingStart) + safeScript.slice(optionalPollingEnd);
}
safeScript = safeScript
  .replace(/  syncHan\(\);\s*setInterval\(syncHan,\d+\);\s*syncOil\(\);\s*setInterval\(syncOil,\d+\);\s*/, '')
  .replace(/    if\(e\.target\.closest\('#local-oil-tank-box'\)\)\{window\.location\.href='\/oil-history';return;\}\s*/, '');
let injected = '<style>#firmware-controls{display:none}</style>' +
  '<script>(function(){const svg=document.querySelector(\'svg\');if(svg){svg.insertAdjacentHTML(\'beforeend\',`' +
  deviceControls + '`);}})();</script>' + safeScript;
// The parsed legacy page can still contain the optional-data pollers. Remove
// them from the final embedded asset as a second defensive boundary.
const finalPollingStart = injected.indexOf('  async function syncHan()');
const finalPollingEnd = injected.indexOf('  const languageButton', finalPollingStart);
if (finalPollingStart >= 0 && finalPollingEnd > finalPollingStart) {
  injected = injected.slice(0, finalPollingStart) + injected.slice(finalPollingEnd);
}
injected = injected
  .replace(/  syncHan\(\);\s*setInterval\(syncHan,\d+\);\s*syncOil\(\);\s*setInterval\(syncOil,\d+\);\s*/g, '')
  .replace(/    if\(e\.target\.closest\('#local-oil-tank-box'\)\)\{window\.location\.href='\/oil-history';return;\}\s*/g, '');
const lines = injected.split('\n').map(line => JSON.stringify(line + '\n')).join('\n');
fs.writeFileSync(__dirname + '/../main/local_hmi.inc', '/* Generated from tools/hmi_preview_server.js local HMI. */\n' + lines);
