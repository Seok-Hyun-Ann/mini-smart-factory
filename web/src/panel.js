// panel.js - operator panel, fault injection buttons and I/O monitor (DOM).
// Buttons only set operator inputs / plant faults; every displayed value is
// read from the simulation snapshot (PLC inputs as written, PLC outputs, monitor values).
import { OPERATOR_DEFAULTS } from './sim.js';

const INPUT_ROWS = [
  ['PB_START_FWD', '%IX0.0', '정회전 기동'],
  ['PB_START_REV', '%IX0.1', '역회전 기동'],
  ['PB_STOP', '%IX0.2', '정지 (b접점)'],
  ['EMG_STOP', '%IX0.3', '비상정지 (b접점)'],
  ['OL_OK', '%IX0.4', '열동계전기 정상 (b접점)'],
  ['PB_RESET', '%IX0.5', '알람 리셋'],
  ['SEN_ENTRY', '%IX0.6', '입구 센서'],
  ['SEN_TYPE_B', '%IX0.7', 'B품 판별 센서'],
  ['SEN_DIVERT', '%IX1.0', '분기 센서'],
  ['LS_PUSH_EXT', '%IX1.1', '푸셔 전진 리밋'],
  ['LS_PUSH_RET', '%IX1.2', '푸셔 후진 리밋'],
  ['SS_AUTO', '%IX1.3', '자동 선택'],
  ['PB_JOG_FWD', '%IX1.4', '조그 정회전'],
  ['PB_JOG_REV', '%IX1.5', '조그 역회전'],
  ['PB_PUSH_MAN', '%IX1.6', '수동 푸셔'],
];

const OUTPUT_ROWS = [
  ['MC_FWD', '%QX0.0', '정회전 접촉기'],
  ['MC_REV', '%QX0.1', '역회전 접촉기'],
  ['SOL_PUSH', '%QX0.2', '푸셔 솔레노이드'],
  ['LAMP_RUN', '%QX0.3', '운전 램프'],
  ['LAMP_ALARM', '%QX0.4', '알람 램프'],
  ['BUZZER', '%QX0.5', '부저'],
  ['LAMP_AUTO', '%QX0.6', '자동 램프'],
];

const STATE_NAMES = { 0: '정지', 1: '정회전 운전', 2: '역회전 운전', 3: '수동', 9: '알람' };

const ALARM_BITS = [
  [0, '비상정지'],
  [1, '과부하'],
  [2, '입구 걸림'],
  [3, '푸셔 타임아웃'],
];

// A short click is held for at least this many scans so the PLC sees it
// (inputs are read as levels once per scan, see plc/io-contract.md).
const MIN_PRESS_SCANS = 5;

function ioRows(tbody, rows) {
  for (const [name, addr, label] of rows) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="addr">${addr}</td><td>${label}<div class="tag">${name}</div></td><td class="bit" data-io="${name}">-</td>`;
    tbody.appendChild(tr);
  }
}

export function createPanel(sim) {
  ioRows(document.getElementById('io-inputs'), INPUT_ROWS);
  ioRows(document.getElementById('io-outputs'), OUTPUT_ROWS);

  const alarmList = document.getElementById('alarm-bits');
  for (const [bit, label] of ALARM_BITS) {
    const li = document.createElement('li');
    li.dataset.alarmBit = String(bit);
    li.textContent = `bit${bit} ${label}`;
    alarmList.appendChild(li);
  }

  // Press timing counts PLC scans; a remote view without the scan count supplies its own clock.
  const scans = sim.pressClock ?? (() => sim.snapshot().state.scans);
  const pendingRelease = new Map(); // operator input -> scan count from which it may be released

  // Momentary push button: pressed while the pointer is held down.
  // a contact pressed = TRUE, b contact (PB_STOP) pressed = FALSE.
  function momentary(id, name) {
    const el = document.getElementById(id);
    const pressed = !OPERATOR_DEFAULTS[name];
    let pressedAt = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      el.setPointerCapture(e.pointerId);
      pressedAt = scans();
      pendingRelease.delete(name);
      sim.setOperator(name, pressed);
    });
    const release = () => {
      if (pressedAt === null) return;
      pendingRelease.set(name, pressedAt + MIN_PRESS_SCANS);
      pressedAt = null;
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
    el.dataset.input = name;
  }

  // Latching control: each click toggles between the two positions.
  function latching(id, name) {
    const el = document.getElementById(id);
    el.addEventListener('click', () => sim.setOperator(name, !sim.getOperator()[name]));
    el.dataset.input = name;
  }

  momentary('btn-start', 'PB_START_FWD');
  momentary('btn-start-rev', 'PB_START_REV');
  momentary('btn-stop', 'PB_STOP');
  momentary('btn-reset', 'PB_RESET');
  momentary('btn-jog-fwd', 'PB_JOG_FWD');
  momentary('btn-jog-rev', 'PB_JOG_REV');
  momentary('btn-push-man', 'PB_PUSH_MAN');
  latching('btn-emg', 'EMG_STOP'); //  mushroom head: stays pressed until released (turn to release)
  latching('btn-auto', 'SS_AUTO'); //  selector switch

  document.getElementById('btn-box-a').addEventListener('click', () => sim.plant.spawnBox('A'));
  document.getElementById('btn-box-b').addEventListener('click', () => sim.plant.spawnBox('B'));

  const faults = sim.plant.faults;
  const faultButtons = [
    ['fault-overload', () => faults.overload, (v) => { faults.overload = v; }],
    ['fault-sensor-entry', () => faults.sensor.SEN_ENTRY === true, (v) => { faults.sensor.SEN_ENTRY = v ? true : null; }],
    ['fault-cylinder', () => faults.cylinderStuck, (v) => { faults.cylinderStuck = v; }],
  ];
  for (const [id, get, set] of faultButtons) {
    document.getElementById(id).addEventListener('click', () => set(!get()));
  }

  const ioEls = [...document.querySelectorAll('[data-io]')];
  const lampEls = [...document.querySelectorAll('[data-lamp]')];
  const inputButtons = [...document.querySelectorAll('[data-input]')];
  const alarmEls = [...alarmList.children];

  function releaseDue() {
    const now = scans();
    for (const [name, at] of pendingRelease) {
      if (now >= at) {
        sim.setOperator(name, OPERATOR_DEFAULTS[name]);
        pendingRelease.delete(name);
      }
    }
  }

  function update(s) {
    const vals = { ...s.inputs, ...s.outputs, ...s.state };
    for (const el of ioEls) {
      const k = el.dataset.io;
      const v = vals[k];
      el.dataset.value = typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
      if (typeof v === 'boolean') {
        el.textContent = v ? '1' : '0';
        el.classList.toggle('on', v);
      } else if (k === 'STATE') {
        el.textContent = `${v} ${STATE_NAMES[v] ?? ''}`;
      } else if (k === 'ALARM_CODE') {
        el.textContent = `16#${v.toString(16).toUpperCase().padStart(4, '0')}`;
        el.classList.toggle('alarm', v !== 0);
      } else {
        el.textContent = String(v);
      }
    }
    for (const li of alarmEls) li.classList.toggle('active', (s.outputs.ALARM_CODE >> Number(li.dataset.alarmBit)) & 1);

    for (const el of lampEls) {
      const on = !!s.outputs[el.dataset.lamp];
      el.classList.toggle('on', on);
      el.dataset.value = on ? '1' : '0';
    }

    // Button shows its contact position (pressed / not pressed), from the operator inputs.
    const op = sim.getOperator();
    for (const el of inputButtons) {
      const name = el.dataset.input;
      const active = op[name] !== OPERATOR_DEFAULTS[name];
      el.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const auto = document.getElementById('btn-auto');
    auto.textContent = op.SS_AUTO ? '자동' : '수동';
    auto.dataset.value = op.SS_AUTO ? '1' : '0';
    const emg = document.getElementById('btn-emg');
    emg.textContent = op.EMG_STOP ? '비상정지' : '비상정지 해제';

    for (const [id, get] of faultButtons) {
      document.getElementById(id).setAttribute('aria-pressed', get() ? 'true' : 'false');
    }
  }

  return { update, releaseDue };
}
