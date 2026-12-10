(function () {
  const originalFetch = window.fetch.bind(window);
  const initial = {
    boiler: 55, outgoing: 35, returning: 30, supply: 35, slab_temperature: 22, indoor_temperature: 21, floor_transfer_kw: 0,
    floor_transfer_kw: 0, slab_charge_kw: 0, floor_to_room_kw: 0, building_loss_kw: 0, floor_energy_kwh: 0, floor_to_room_energy_kwh: 0,
    building_loss_kwh: 0, electric_energy_kwh: 0, oil_energy_kwh: 0, setpoint_target: 30,
    setpoint: 30, setpoint_target: 30, offset: 0, manual_offset: 0, auto_offset: 0, outdoor: 0, forecast: 1.5,
    valve_percent: 55, electric_enable: false, oil_boiler_enable: false,
    oil_start_c: 40, oil_stop_c: 75, electric_start_margin_c: 5, electric_stop_margin_c: 10,
    electric_override: 'auto', oil_override: 'auto', boost_active: false,
    boost_remaining_sec: 0, spot_price: 8, transfer_price: 4.65, electricity_price: 12.65, oil_price: 19.85,
    heating_mode: 'electric', mode: 'normal', limit: false, source: 'outdoor',
    transfer_period: 1, fw_version: 'Interactive HMI simulator',
    stepper_position: -341, steps: -341, max_steps: -620, stepper_calibrated: true, stepper_moving: false, limit: false
  };
  let state = {...initial};
  let speed = 60;
  let paused = false;
  let sensorFault = false;
  let networkFault = false;
  let calibrationStepsRemaining = 0;
  let history = [];

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const STEPPER_CLOSED_POSITION = 0;
  const STEPPER_OPEN_POSITION = -620;
  const STEPPER_STEP_PERIOD_SEC = 0.2;
  function syncValveState() {
    state.stepper_position = clamp(Math.round(state.stepper_position), STEPPER_OPEN_POSITION, STEPPER_CLOSED_POSITION);
    state.steps = state.stepper_position;
    state.max_steps = STEPPER_OPEN_POSITION;
    state.valve_percent = clamp((state.stepper_position / STEPPER_OPEN_POSITION) * 100, 0, 100);
    state.limit = state.stepper_position === STEPPER_CLOSED_POSITION;
  }
  // Thermal model: 180 litres of water, 6 kW electric heater and 20 kW oil burner.
  const BOILER_VOLUME_L = 180;
  const WATER_HEAT_CAPACITY_KJ_PER_C = BOILER_VOLUME_L * 4.186;
  const ELECTRIC_HEATER_KW = 6;
  const OIL_BURNER_KW = 20;
  const FLOOR_AREA_M2 = 190;
  const SLAB_THICKNESS_M = 0.06;
  const SLAB_CAPACITY_KJ_PER_C = FLOOR_AREA_M2 * SLAB_THICKNESS_M * 2300 * 0.88;
  const FLOOR_WATER_CAPACITY_KW_PER_C = 1.2;
  const FLOOR_ROOM_LOSS_KW_PER_C = 0.45;
  const FLOOR_RETURN_EFFECTIVENESS = 0.45;
  // 190 m² baseline house using the Finnish C3 2003 U-value assumptions.
  const HOUSE_FLOOR_AREA_M2 = 190;
  const HOUSE_STOREY_HEIGHT_M = 2.5;
  const HOUSE_WALL_AREA_M2 = 4 * Math.sqrt(HOUSE_FLOOR_AREA_M2) * HOUSE_STOREY_HEIGHT_M;
  const HOUSE_WINDOW_AREA_M2 = HOUSE_FLOOR_AREA_M2 * 0.12;
  const HOUSE_DOOR_AREA_M2 = 4;
  const HOUSE_VOLUME_M3 = HOUSE_FLOOR_AREA_M2 * HOUSE_STOREY_HEIGHT_M;
  const HOUSE_AIR_CHANGE_PER_H = 0.35;
  const HOUSE_HRV_EFFICIENCY = 0.50;
  const BUILDING_HEAT_LOSS_KW_PER_C = (
    HOUSE_WALL_AREA_M2 * 0.25 +
    HOUSE_FLOOR_AREA_M2 * 0.16 +
    HOUSE_FLOOR_AREA_M2 * 0.25 * 0.50 +
    HOUSE_WINDOW_AREA_M2 * 1.4 +
    HOUSE_DOOR_AREA_M2 * 1.4 +
    0.34 * HOUSE_AIR_CHANGE_PER_H * HOUSE_VOLUME_M3 * (1 - HOUSE_HRV_EFFICIENCY)
  ) / 1000;
  const INDOOR_THERMAL_CAPACITY_KJ_PER_C = 6000;
  const heatingLimitKeys = ['oil_start_c', 'oil_stop_c', 'electric_start_margin_c', 'electric_stop_margin_c'];
  function applyHeatingLimits(input) {
    const next = {};
    for (const key of heatingLimitKeys) {
      const value = Number(input[key]);
      if (!Number.isFinite(value)) return {error: key + ' must be a finite number'};
      next[key] = Math.round(value * 10) / 10;
    }
    if (next.oil_start_c < 20 || next.oil_start_c > 70) return {error: 'oil start must be 20–70 °C'};
    if (next.oil_stop_c <= next.oil_start_c || next.oil_stop_c > 90) return {error: 'oil stop must be above oil start and at most 90 °C'};
    if (next.electric_start_margin_c < 1 || next.electric_start_margin_c > 15) return {error: 'electric start margin must be 1–15 °C'};
    if (next.electric_stop_margin_c <= next.electric_start_margin_c || next.electric_stop_margin_c > 20) return {error: 'electric stop margin must be above electric start and at most 20 °C'};
    Object.assign(state, next);
    return {value: next};
  }
  const response = value => new Response(JSON.stringify(value), {
    status: 200,
    headers: {'Content-Type': 'application/json'}
  });
  const textResponse = text => new Response(text, {status: 200});

  function step(seconds) {
    if (calibrationStepsRemaining > 0) {
      const movedSteps = Math.min(calibrationStepsRemaining, Math.max(1, Math.floor(seconds / STEPPER_STEP_PERIOD_SEC)));
      calibrationStepsRemaining -= movedSteps;
      state.stepper_position = Math.min(STEPPER_CLOSED_POSITION, state.stepper_position + movedSteps);
      state.stepper_moving = true;
      state.stepper_calibrated = false;
      if (calibrationStepsRemaining <= 0) {
        state.stepper_position = STEPPER_CLOSED_POSITION;
        state.stepper_moving = false;
        state.stepper_calibrated = true;
      }
      syncValveState();
    } else {
      const error = sensorFault ? 0 : state.setpoint_target - state.outgoing;
      const pricesValid = Number.isFinite(Number(state.spot_price)) && Number.isFinite(Number(state.transfer_price)) && Number.isFinite(Number(state.oil_price));
      state.electricity_price = Number(state.spot_price) + Number(state.transfer_price);
      state.heating_mode = pricesValid ? (state.electricity_price <= Number(state.oil_price) ? 'electric' : 'oil') : 'unknown';
      if (state.electric_override === 'on') state.electric_enable = state.boiler < 75;
      else if (state.electric_override === 'off') state.electric_enable = false;
      else if (state.boost_active && state.heating_mode === 'electric') state.electric_enable = state.boiler < state.oil_stop_c;
      else if (state.heating_mode === 'electric') {
        if (state.electric_enable) state.electric_enable = state.boiler < state.setpoint + state.electric_stop_margin_c;
        else state.electric_enable = state.boiler <= state.setpoint + state.electric_start_margin_c;
      } else state.electric_enable = false;
      if (state.oil_override === 'on') {
        if (state.oil_boiler_enable) state.oil_boiler_enable = state.boiler < state.oil_stop_c;
        else if (state.boiler <= state.oil_start_c) state.oil_boiler_enable = true;
      } else if (state.oil_override === 'off') state.oil_boiler_enable = false;
      else if (state.boost_active && state.heating_mode === 'oil') state.oil_boiler_enable = state.boiler < state.oil_stop_c;
      else if (state.heating_mode === 'oil') {
        if (state.oil_boiler_enable) state.oil_boiler_enable = state.boiler < state.oil_stop_c;
        else state.oil_boiler_enable = state.boiler <= state.oil_start_c;
      } else state.oil_boiler_enable = false;
      const absError = Math.abs(error);
      let stepRate = 0;
      let direction = 0;
      if (!sensorFault && absError > 0.125) {
        stepRate = clamp((absError - 0.125) * 1.5, 0.5, 5);
        direction = error > 0 ? -1 : 1;
        const movedSteps = Math.max(1, Math.floor(stepRate * seconds));
        state.stepper_position += direction * movedSteps;
      }
      state.stepper_speed = direction * stepRate;
      state.stepper_moving = direction !== 0;
      syncValveState();
    }
    const heatKw = (state.electric_enable ? ELECTRIC_HEATER_KW : 0) + (state.oil_boiler_enable ? OIL_BURNER_KW : 0);
    const ambient = 12 + state.outdoor * 0.08;
    const boilerLossKw = Math.max(0, (state.boiler - ambient) * 0.03);
    const returnTarget = state.outgoing + FLOOR_RETURN_EFFECTIVENESS * (state.slab_temperature - state.outgoing);
    const floorTransferKw = clamp((state.outgoing - returnTarget) * FLOOR_WATER_CAPACITY_KW_PER_C, -12, 12);
    const floorToRoomKw = Math.max(0, (state.slab_temperature - state.indoor_temperature) * FLOOR_ROOM_LOSS_KW_PER_C);
    const buildingLossKw = Math.max(0, (state.indoor_temperature - state.outdoor) * BUILDING_HEAT_LOSS_KW_PER_C);
    state.indoor_temperature += (floorToRoomKw - buildingLossKw) / INDOOR_THERMAL_CAPACITY_KJ_PER_C * seconds;
    state.slab_temperature += (floorTransferKw - floorToRoomKw) / SLAB_CAPACITY_KJ_PER_C * seconds;
    const energyHours = seconds / 3600;
    state.floor_transfer_kw = floorTransferKw;
    state.slab_charge_kw = floorTransferKw - floorToRoomKw;
    state.floor_to_room_kw = floorToRoomKw;
    state.building_loss_kw = buildingLossKw;
    state.floor_energy_kwh += floorTransferKw * energyHours;
    state.floor_to_room_energy_kwh += floorToRoomKw * energyHours;
    state.building_loss_kwh += buildingLossKw * energyHours;
    state.electric_energy_kwh += (state.electric_enable ? ELECTRIC_HEATER_KW : 0) * energyHours;
    state.oil_energy_kwh += (state.oil_boiler_enable ? OIL_BURNER_KW : 0) * energyHours;
    const circuitLoadKw = floorTransferKw;
    const netHeatKw = heatKw - boilerLossKw - circuitLoadKw;
    state.boiler += netHeatKw / WATER_HEAT_CAPACITY_KJ_PER_C * seconds;
    const hotFraction = state.valve_percent / 100;
    const target = state.returning + (state.boiler - state.returning) * hotFraction;
    state.outgoing += (target - state.outgoing) * Math.min(0.9, 0.035 * seconds);
    state.returning += (returnTarget - state.returning) * Math.min(0.8, 0.012 * seconds);
    state.boiler = clamp(state.boiler, ambient, 95);
    state.outgoing = clamp(state.outgoing, ambient, 95);
    state.returning = clamp(state.returning, ambient, 95);
    state.offset = state.manual_offset + state.auto_offset;
    state.setpoint_target = state.setpoint + state.offset;
    state.delta = state.outgoing - state.returning;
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
    if (typeof body.boost === 'boolean') { state.boost_active = body.boost; state.boost_remaining_sec = body.boost ? 1800 : 0; }
    if (body.command === 'calibrate') { calibrationStepsRemaining = Math.abs(state.stepper_position); state.mode = 'calibration'; state.stepper_calibrated = false; state.stepper_moving = calibrationStepsRemaining > 0; }
    return textResponse('Simulation command accepted\n');
  }

  function simulate(body) {
    if (body.reset) { state = {...initial}; calibrationStepsRemaining = 0; speed = 60; paused = false; sensorFault = false; networkFault = false; history = []; syncValveState(); }
    if (typeof body.setpoint === 'number') state.setpoint = clamp(body.setpoint, 20, 45);
    if (typeof body.outdoor === 'number') state.outdoor = body.outdoor;
    if (typeof body.price === 'number') { state.spot_price = clamp(body.price, 0, 40); state.electricity_price = state.spot_price + state.transfer_price; }
    if (typeof body.speed === 'number') speed = clamp(body.speed, 1, 60);
    if (typeof body.paused === 'boolean') paused = body.paused;
    if (typeof body.sensorFault === 'boolean') sensorFault = body.sensorFault;
    if (typeof body.networkFault === 'boolean') networkFault = body.networkFault;
    if (body.heating_limits) {
      const result = applyHeatingLimits(body.heating_limits);
      if (result.error) return new Response(JSON.stringify({ok: false, error: result.error}), {status: 400, headers: {'Content-Type': 'application/json'}});
    }
    if (body.control) return control(body.control);
    return textResponse('Simulation updated\n');
  }

  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api/')) return originalFetch(input, init);
    if (url === '/api/state') return Promise.resolve(response({...state, mode: calibrationStepsRemaining > 0 ? 'calibration' : 'normal'}));
    let body = {};
    try { body = JSON.parse((init && init.body) || '{}'); } catch (_) {}
    if (url === '/api/control' || url === '/api/command') return Promise.resolve(control(body));
    if (url === '/api/simulate') return Promise.resolve(simulate(body));
    if (url.startsWith('/api/history')) return Promise.resolve(response({points: history}));
    return Promise.resolve(new Response('Not found', {status: 404}));
  };

  for (let i = 0; i < 30; i++) step(1);
  syncValveState();
  // Keep the motor animation at the same 200 ms cadence as the firmware.
  // `speed` scales simulated elapsed time; it must not turn calibration into
  // a single jump to the limit.
  setInterval(() => { if (!paused || calibrationStepsRemaining > 0) step(speed / 5); }, 200);
})();
