(function () {
  const originalFetch = window.fetch.bind(window);
  const initial = {
    boiler: 55, outgoing: 35, returning: 30, setpoint_target: 30,
    offset: 0, manual_offset: 0, auto_offset: 0, outdoor: 0, forecast: -1,
    valve_percent: 55, electric_enable: false, oil_boiler_enable: false,
    electric_override: 'auto', oil_override: 'auto', boost_active: false,
    boost_remaining_sec: 0, electricity_price: 8, oil_price: 12,
    heating_mode: '', mode: 'normal', limit: false, source: 'outdoor',
    transfer_period: 3, fw_version: 'boiler-iot-idf v0.14-normal-control · SIMULATOR',
    stepper_position: 342, stepper_calibrated: true, stepper_moving: false
  };
  let state = {...initial};
  let speed = 60;
  let paused = false;
  let sensorFault = false;
  let networkFault = false;
  let calibration = 0;
  let calibrationStart = 342;
  let history = [];

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const response = value => new Response(JSON.stringify(value), {
    status: 200,
    headers: {'Content-Type': 'application/json'}
  });
  const textResponse = text => new Response(text, {status: 200});

  function step(seconds) {
    if (calibration > 0) {
      calibration -= seconds;
      state.stepper_moving = true;
      state.stepper_calibrated = false;
      state.limit = false;
      state.stepper_position = Math.max(0, Math.round(calibrationStart * Math.max(0, calibration / 144)));
      state.valve_percent = state.stepper_position / 6.22;
      if (calibration <= 0) {
        state.stepper_position = 0;
        state.valve_percent = 0;
        state.limit = true;
        state.stepper_moving = false;
        state.stepper_calibrated = true;
      }
    } else if (!networkFault && !sensorFault) {
      const error = state.setpoint_target - state.outgoing;
      state.valve_percent = clamp(state.valve_percent + error * 0.9, 0, 100);
      state.stepper_position = Math.round(state.valve_percent * 6.22);
      state.limit = state.valve_percent <= 0.5;
    }
    const heat = (state.electric_enable ? 6 : 0) + (state.oil_boiler_enable ? 8 : 0);
    const ambient = 12 + state.outdoor * 0.08;
    state.boiler += ((heat * 0.045) - (state.boiler - ambient) * 0.004) * seconds;
    const target = ambient + 3 + (state.boiler - (ambient + 3)) * (state.valve_percent / 100);
    state.outgoing += (target - state.outgoing) * Math.min(0.9, 0.035 * seconds);
    state.returning += (state.outgoing - state.returning) * Math.min(0.8, 0.012 * seconds);
    state.boiler = clamp(state.boiler, ambient, 95);
    state.outgoing = clamp(state.outgoing, ambient, state.boiler - 1.5);
    state.returning = clamp(state.returning, ambient, state.outgoing - 1);
    state.forecast = state.outdoor - 1.5;
    state.offset = state.manual_offset + state.auto_offset;
    state.setpoint_target = clamp(25 - 0.4 * state.outdoor + state.offset, 25, 40);
    state.delta = state.outgoing - state.returning;
    state.heating_mode = state.electric_enable ? 'electric' : state.oil_boiler_enable ? 'oil' : '';
    if (state.boost_active) state.boost_remaining_sec = Math.max(0, state.boost_remaining_sec - seconds);
    if (!state.boost_remaining_sec) state.boost_active = false;
    history.push({timestamp: new Date().toISOString(), outgoing: state.outgoing, returning: state.returning, setpoint: state.setpoint_target, boiler: state.boiler});
    if (history.length > 240) history.shift();
  }

  function control(body) {
    if (body.oil) state.oil_override = body.oil;
    if (body.electric) state.electric_override = body.electric;
    if (body.oil) state.oil_boiler_enable = body.oil === 'on' || (body.oil === 'auto' && state.boiler < state.setpoint_target - 2);
    if (body.electric) state.electric_enable = body.electric === 'on' || (body.electric === 'auto' && state.boiler < state.setpoint_target - 1);
    if (typeof body.offset === 'number') state.manual_offset = clamp(body.offset, -10, 10);
    if (typeof body.boost === 'boolean') { state.boost_active = body.boost; state.boost_remaining_sec = body.boost ? 7200 : 0; }
    if (body.command === 'calibrate') { calibration = 144; calibrationStart = state.stepper_position; state.mode = 'calibration'; }
    return textResponse('Simulation command accepted\n');
  }

  function simulate(body) {
    if (body.reset) { state = {...initial}; speed = 60; paused = false; sensorFault = false; networkFault = false; history = []; }
    if (typeof body.setpoint === 'number') state.setpoint_target = body.setpoint;
    if (typeof body.outdoor === 'number') state.outdoor = body.outdoor;
    if (typeof body.price === 'number') state.electricity_price = body.price;
    if (typeof body.speed === 'number') speed = clamp(body.speed, 1, 60);
    if (typeof body.paused === 'boolean') paused = body.paused;
    if (typeof body.sensorFault === 'boolean') sensorFault = body.sensorFault;
    if (typeof body.networkFault === 'boolean') networkFault = body.networkFault;
    if (body.control) return control(body.control);
    return textResponse('Simulation updated\n');
  }

  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api/')) return originalFetch(input, init);
    if (url === '/api/state') return Promise.resolve(response({...state, mode: calibration > 0 ? 'calibration' : 'normal'}));
    let body = {};
    try { body = JSON.parse((init && init.body) || '{}'); } catch (_) {}
    if (url === '/api/control' || url === '/api/command') return Promise.resolve(control(body));
    if (url === '/api/simulate') return Promise.resolve(simulate(body));
    if (url.startsWith('/api/history')) return Promise.resolve(response({points: history}));
    return Promise.resolve(new Response('Not found', {status: 404}));
  };

  for (let i = 0; i < 30; i++) step(1);
  setInterval(() => { if (!paused || calibration > 0) step(speed / 10); }, 1000);
})();
