// main.js - browser page: runs the simulation tick in real time, draws the
// plant with three.js and shows the operator panel / I/O monitor.
// Control decisions come only from the PLC outputs inside the simulation.
import { createFactorySim } from './sim.js';
import { TICK_MS } from './plant/plant.js';
import { createScene } from './scene.js';
import { createPanel } from './panel.js';

// Boxes that have left the belt are kept for display; the oldest are removed past these counts.
const KEEP_OFF_BELT = { pushed: 2, end: 8, start: 4 };

// ?mode=modbus: the plant and the PLC run in the OT processes (npm run ot) and
// this page only draws what the bridge reports. Default: everything in the page.
if (new URLSearchParams(location.search).get('mode') === 'modbus') {
  import('./modbus/view.js').then((m) => m.startModbusView());
} else {
  createFactorySim().then(start);
}

function start(sim) {
  const scene = createScene(document.getElementById('view'));
  const panel = createPanel(sim);

  function tidy() {
    const groups = { pushed: [], end: [], start: [] };
    for (const b of sim.plant.boxes) if (groups[b.where]) groups[b.where].push(b.id);
    for (const [where, ids] of Object.entries(groups)) {
      for (const id of ids.slice(0, Math.max(0, ids.length - KEEP_OFF_BELT[where]))) sim.plant.removeBox(id);
    }
  }

  function draw() {
    tidy();
    const s = sim.snapshot();
    scene.update(s, sim.plant.belt.travel, s.state.timeMs);
    panel.update(s);
  }

  let running = true;
  let last = performance.now();
  let backlog = 0;
  function frame(now) {
    if (running) {
      backlog += Math.min(now - last, 100); // after a stall, do not try to catch up more than 100 ms
      const n = Math.floor(backlog / TICK_MS);
      backlog -= n * TICK_MS;
      sim.tick(n);
    }
    panel.releaseDue();
    last = now;
    draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  document.body.dataset.ready = '1';

  // Handle for automated checks (headless browser): pause the real-time loop,
  // step a known number of ticks and draw one frame.
  window.factory = {
    sim,
    pause() { running = false; },
    resume() { running = true; last = performance.now(); backlog = 0; },
    step(n = 1) { sim.tick(n); draw(); },
    draw,
  };
}
