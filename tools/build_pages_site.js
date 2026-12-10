const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'pages-site');
fs.rmSync(output, {recursive: true, force: true});
fs.mkdirSync(output, {recursive: true});

const result = childProcess.spawnSync(process.execPath, [path.join(__dirname, 'hmi_preview_server.js'), '--export'], {
  cwd: root,
  env: {...process.env, BOILER_SIMULATION_UI: '1', BOILER_EXPORT_DIR: output},
  encoding: 'utf8'
});
if (result.status !== 0) {
  process.stderr.write(result.stderr || result.stdout || 'Failed to build Pages site\n');
  process.exit(result.status || 1);
}
fs.copyFileSync(path.join(root, 'simulator', 'pages-simulator.js'), path.join(output, 'pages-simulator.js'));
