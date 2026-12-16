// view.js - Modbus mode page: draws the plant and the PLC state reported by the
// bridge (npm run ot). The 3D view shows the field (remote I/O station: plant,
// sensors as wired, coils as driven); the I/O panel shows what the PLC reports
// to the HMI. No control logic: belt and pusher move only by PLC outputs, in
// the OT processes. The page only draws what it is told and forwards operator
// actions and attack buttons; it never decides when a coil moves.
import { createScene } from '../scene.js';
import { createPanel } from '../panel.js';
import { createRemoteFactory } from './remote.js';

const DEFAULT_WS = 'ws://127.0.0.1:8502';

// Boxes that have left the belt are kept for display; only the newest are drawn.
const KEEP_OFF_BELT = { pushed: 2, end: 8, start: 4 };

// Korean button labels by attack id (the bridge's attack list has English names).
const ATTACK_NAMES_KO = {
  A1: '정찰 (주소 스캔)',
  A2: '출력 강제',
  A3: '출력 빠른 토글',
  A4: 'I/O 국 서비스 거부',
  A5: 'HMI 화면 거부',
};

// Fallback list, shown only until the attacker node answers getAttackList.
const FALLBACK_ATTACKS = [
  { id: 'A1', technique: 'T0846', name: '정찰 (주소 스캔)', implemented: false },
  { id: 'A2', technique: 'T0855', name: '출력 강제', implemented: true },
  { id: 'A3', technique: 'T0806', name: '출력 토글', implemented: false },
  { id: 'A4', technique: 'T0814', name: '서비스 거부', implemented: false },
  { id: 'A5', technique: 'T0815', name: '화면 거부', implemented: false },
];

function visibleBoxes(boxes) {
  const count = { pushed: 0, end: 0, start: 0 };
  const keep = [];
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i];
    if (b.where in count && count[b.where]++ >= KEEP_OFF_BELT[b.where]) continue;
    keep.unshift(b);
  }
  return keep;
}

export function startModbusView() {
  document.body.dataset.mode = 'modbus';
  const url = new URLSearchParams(location.search).get('ws') || DEFAULT_WS;
  const remote = createRemoteFactory(url);
  const scene = createScene(document.getElementById('view'));
  const panel = createPanel(remote);
  const connEl = document.getElementById('ot-conn');
  const linkEl = document.getElementById('ot-link');
  const alertsEl = document.getElementById('ot-alerts');
  const attacksEl = document.getElementById('ot-attacks');
  const attackStatusEl = document.getElementById('ot-attack-status');

  // ---- attack buttons -----------------------------------------------------
  function renderAttacks(list) {
    attacksEl.innerHTML = '';
    for (const a of list) {
      const btn = document.createElement('button');
      btn.dataset.attack = a.id;
      btn.dataset.impl = a.implemented ? '1' : '0';
      btn.disabled = !a.implemented;
      const nameKo = ATTACK_NAMES_KO[a.id] ?? a.name ?? a.id;
      btn.title = `${a.technique}${a.name ? ` ${a.name}` : ''}`;
      const label = a.implemented ? nameKo : `${nameKo} (준비 중)`;
      btn.innerHTML = `<div>${a.id} ${label}</div><div class="tech">${a.technique}</div>`;
      btn.addEventListener('click', () => {
        if (!a.implemented) return;
        const running = btn.dataset.running === '1';
        remote.send(running ? { type: 'attack-stop', id: a.id } : { type: 'attack', id: a.id });
      });
      attacksEl.appendChild(btn);
    }
  }
  renderAttacks(FALLBACK_ATTACKS);

  // ---- alert / attack log -------------------------------------------------
  // tMs is epoch ms; shown as local clock time (receive time if absent).
  const fmtTime = (tMs) => {
    const d = new Date(typeof tMs === 'number' ? tMs : Date.now());
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  };
  function logLine(text, cls) {
    alertsEl.querySelector('li.empty')?.remove();
    const li = document.createElement('li');
    if (cls) li.className = cls;
    li.textContent = text;
    alertsEl.prepend(li);
    while (alertsEl.children.length > 100) alertsEl.lastChild.remove();
  }
  // One line per alert: which rule fired and what it saw (name/detail from the detector, Korean).
  function alertLine(a) {
    const tech = a.technique ? ` ${a.technique}` : '';
    return `${fmtTime(a.tMs)} [${a.rule}]${tech} ${a.name ?? ''} — ${a.detail ?? ''}`;
  }

  remote.onMessage((msg) => {
    if (msg.type === 'attackList' && Array.isArray(msg.attacks)) {
      renderAttacks(msg.attacks.map((a) => ({ id: a.id, technique: a.technique, name: a.name, implemented: !!a.implemented })));
    } else if (msg.rule) {
      logLine(alertLine(msg), msg.kind === 'proc' ? 'proc' : null);
      document.body.dataset.alerts = String(alertsEl.querySelectorAll('li:not(.attack):not(.empty)').length);
    } else if (msg.type === 'attack') {
      const btn = attacksEl.querySelector(`[data-attack="${msg.id}"]`);
      const running = msg.status === 'started' || msg.status === 'running';
      if (btn) btn.dataset.running = running ? '1' : '0';
      const word = { started: '시작', running: '실행 중', stopped: '끝', error: '오류' }[msg.status] ?? msg.status;
      attackStatusEl.textContent = running ? `공격 ${msg.id} 실행 중` : '';
      logLine(`${fmtTime(msg.tMs)} 공격 ${msg.id}${msg.technique ? ` ${msg.technique}` : ''} ${word}${msg.message ? `: ${msg.message}` : ''}`, 'attack');
    }
  });
  remote.onOpen(() => remote.send({ type: 'getAttackList' })); // the bridge may answer with the real list

  // ---- connection / HMI-freshness status ----------------------------------
  // The `plc` block is the HMI (:1502) poll result. In A5 (Denial of View) the
  // HMI is flooded: its scan counter stops advancing while the field/plant keep
  // moving. We read that straight from the data (no simulator ground truth).
  const startBtns = [document.getElementById('btn-start'), document.getElementById('btn-start-rev')];
  let lastScans = null;
  let lastScanChangeAt = performance.now();

  function updateStatus(m) {
    connEl.textContent = remote.status.connected ? '브리지 연결됨' : '브리지 연결 끊김';
    connEl.dataset.value = remote.status.connected ? '1' : '0';
    if (!remote.status.connected) {
      linkEl.textContent = '서버 응답 없음';
      linkEl.className = 'down';
      return;
    }
    if (!m) { linkEl.textContent = ''; return; }
    const now = performance.now();
    const scans = m.plc?.state?.scans;
    if (scans !== lastScans) { lastScans = scans; lastScanChangeAt = now; }
    const staleMs = now - lastScanChangeAt;
    const link = m.plc?.link; // optional metrics from the bridge
    if (staleMs > 600) {
      linkEl.textContent = `HMI 갱신 멈춤 ${(staleMs / 1000).toFixed(1)} s (현장은 계속 동작)`;
      linkEl.className = 'stale';
    } else if (link && typeof link.lastLatencyMs === 'number') {
      // PLC <-> I/O station (:502) link as the PLC reports it (A4 shows here).
      const delayed = link.staleMs > 100;
      linkEl.textContent = `PLC↔I/O 국 폴 ${link.lastLatencyMs.toFixed(0)} ms · 입력 지연 ${Math.round(link.staleMs)} ms (최대 ${Math.round(link.maxStaleMs ?? 0)}) · 실패 ${link.readFails ?? 0}`;
      linkEl.className = delayed ? 'stale' : '';
    } else {
      linkEl.textContent = 'HMI 폴링 정상';
      linkEl.className = '';
    }
  }

  // Start buttons: reflect the PLC state only. While the operator presses start
  // but the PLC has not reached a RUN state (e.g. the 0.5 s motor-restart delay
  // swallows the press), show the button as waiting. The page never re-sends the
  // press or decides anything - it only mirrors input + PLC STATE.
  function updateStartWait(m) {
    const inputs = m?.field?.inputs ?? {};
    const state = m?.plc?.state?.STATE;
    const running = state === 1 || state === 2;
    const pressing = { 'btn-start': inputs.PB_START_FWD, 'btn-start-rev': inputs.PB_START_REV };
    for (const btn of startBtns) {
      if (!btn) continue;
      btn.dataset.wait = !running && pressing[btn.id] ? '1' : '0';
    }
  }

  function draw() {
    const m = remote.snapshot();
    updateStatus(m);
    if (!m) return;
    // field view for the 3D scene (what is physically on the line)
    const field = {
      inputs: m.field.inputs,
      outputs: m.field.coils,
      plant: { ...m.plant, boxes: visibleBoxes(m.plant.boxes) },
    };
    scene.update(field, m.plant.beltTravel, m.plant.timeMs);
    // PLC view (HMI) for the I/O panel - may lag or freeze under A5
    panel.update({ inputs: m.plc.inputs, outputs: m.plc.outputs, state: m.plc.state });
    updateStartWait(m);
  }

  function frame() {
    panel.releaseDue();
    draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  document.body.dataset.ready = '1';
  window.factory = { remote, draw };
}
