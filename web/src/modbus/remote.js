// remote.js - Modbus mode: a view of the plant and the PLC that run in the OT
// processes (npm run ot). The page holds no PLC and no plant model; it keeps
// the latest state the bridge reports and forwards operator panel actions
// (field wiring inputs of the remote I/O station) back to it.
//
// It offers the same surface the stage-0 panel uses (snapshot, setOperator,
// getOperator, plant.spawnBox, plant.faults), so the panel is reused as is.
import { OPERATOR_DEFAULTS } from '../sim.js';
import { TICK_MS } from '../plant/plant.js';

export function createRemoteFactory(url) {
  const operator = { ...OPERATOR_DEFAULTS }; // as wired on the panel (this page is the panel)
  let latest = null; // last state message
  let ws = null;
  const status = { connected: false, lastMessageAt: 0, url };
  const handlers = new Set();
  const openHandlers = new Set();

  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  function connect() {
    ws = new WebSocket(url);
    ws.addEventListener('open', () => {
      status.connected = true;
      // the panel's wiring is the source of truth for the operator inputs
      for (const [name, value] of Object.entries(operator)) send({ type: 'setOperator', name, value });
      for (const h of openHandlers) h();
    });
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      status.lastMessageAt = performance.now();
      if (msg.type === 'state') latest = msg;
      for (const h of handlers) h(msg);
    });
    ws.addEventListener('close', () => {
      status.connected = false;
      setTimeout(connect, 1000);
    });
  }
  connect();

  const faultState = () => latest?.plant?.faults ?? { overload: false, cylinderStuck: false, sensor: {} };
  const sensorFaults = {};
  Object.defineProperty(sensorFaults, 'SEN_ENTRY', {
    get: () => faultState().sensor?.SEN_ENTRY ?? null,
    set: (v) => send({ type: 'setFault', name: 'sensorEntry', value: v === true }),
    enumerable: true,
  });
  const faults = {};
  for (const name of ['overload', 'cylinderStuck']) {
    Object.defineProperty(faults, name, {
      get: () => !!faultState()[name],
      set: (v) => send({ type: 'setFault', name, value: !!v }),
      enumerable: true,
    });
  }
  faults.sensor = sensorFaults;

  const t0 = performance.now();

  return {
    status,
    onMessage(h) {
      handlers.add(h);
    },
    /** Called every time the socket (re)connects. */
    onOpen(h) {
      openHandlers.add(h);
      if (status.connected) h();
    },
    send,
    /** Latest reported state, or null before the first message. */
    snapshot() {
      return latest;
    },
    setOperator(name, value) {
      if (!(name in OPERATOR_DEFAULTS)) throw new Error(`remote: '${name}' is not an operator input`);
      operator[name] = !!value;
      send({ type: 'setOperator', name, value: !!value });
    },
    getOperator() {
      return { ...operator };
    },
    // Momentary buttons are held for a few scan periods of wall time (the PLC
    // scan count arrives through the HMI path, which may be delayed or frozen).
    pressClock: () => Math.floor((performance.now() - t0) / TICK_MS),
    plant: {
      spawnBox(type) {
        send({ type: 'spawnBox', box: type });
      },
      faults,
    },
  };
}
