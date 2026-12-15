// plant.js - virtual equipment model of the sorting conveyor (no rendering, no control).
//
// The model only turns PLC outputs into motion and motion into sensor signals:
//   PLC outputs (MC_FWD, MC_REV, SOL_PUSH) -> belt / pusher motion -> boxes move
//   boxes, pusher position, faults -> SEN_ENTRY, SEN_TYPE_B, SEN_DIVERT,
//                                     LS_PUSH_EXT, LS_PUSH_RET, OL_OK
// Every decision (when the belt runs, when the pusher extends) comes from the PLC.
//
// Units: metres, one step() = one PLC scan period (10 ms, src/Config.st).
// Coordinates: x along the belt (flow direction of MC_FWD), y across the belt
// (pusher side is -y, discharge side is +y).
//
// Timing sources (PLC repository, read only):
//   - Pusher: test/lib/20_FB_CylinderSim.st - 20 steps per stroke, one step per
//     scan (200 ms), LS_EXT = fully extended, LS_RET = fully retracted.
//   - Belt speed, box length, sensor spacing: chosen so that a box blocks a
//     sensor for 300 ms and takes 1.0 s from the entry sensor to the divert
//     sensor, as in the input windows of test/test_01_normal_run.st.

export const TICK_MS = 10;

export const GEOMETRY = Object.freeze({
  beltStart: 0.0,
  beltEnd: 1.6,
  beltWidth: 0.3, //         belt surface y = -0.15 .. +0.15
  beltSpeed: 0.5, //         m/s (5 mm per scan)
  boxLength: 0.15, //        along x: 0.15 m / 0.5 m/s = 300 ms beam blocked
  boxWidth: 0.12, //         along y
  boxHeight: 0.12,
  spawnX: 0.15, //           box centre when placed (upstream of the entry sensor)
  entryX: 0.4, //            SEN_ENTRY and SEN_TYPE_B (same beam position)
  divertX: 0.9, //           SEN_DIVERT: 0.5 m / 0.5 m/s = 1.0 s after entry
  pusherX: 0.815, //         plate centre: the box stops at x 0.75..0.9 when SEN_DIVERT (x 0.9) turns on
  pusherPlateLength: 0.12, // plate size along x (clear of the SEN_DIVERT post)
  pusherSteps: 20, //        FB_CylinderSim: 0 = retracted .. 20 = extended
});

// Pusher face travels from the near belt edge to the far belt edge, so at full
// stroke the box has just left the belt (and the SEN_DIVERT beam).
const STROKE = GEOMETRY.beltWidth;
const HALF_W = GEOMETRY.beltWidth / 2;

export const SENSOR_NAMES = Object.freeze(['SEN_ENTRY', 'SEN_TYPE_B', 'SEN_DIVERT']);

/**
 * Create a plant in its power-up condition: belt empty, pusher retracted,
 * no faults.
 */
export function createPlant() {
  const G = GEOMETRY;
  let nextId = 1;
  let timeMs = 0;

  const boxes = []; // { id, type: 'A' | 'B', x, y, where: 'belt' | 'pushed' | 'end' | 'start' }
  const pusher = { pos: 0 };
  const belt = { velocity: 0, travel: 0 }; // travel: accumulated belt movement (for drawing the surface)

  const faults = {
    overload: false, //        thermal relay tripped -> OL_OK FALSE
    cylinderStuck: false, //   pusher does not move -> limit switch not reached
    sensor: { SEN_ENTRY: null, SEN_TYPE_B: null, SEN_DIVERT: null }, // null = healthy, true/false = output stuck at that value
  };

  const pusherFace = () => -HALF_W + (pusher.pos / G.pusherSteps) * STROKE;

  const onBelt = (b) => b.where === 'belt';

  // Beam across the belt at x = sx: blocked by a box on the belt that spans sx.
  const blocks = (b, sx) =>
    onBelt(b) && b.x - G.boxLength / 2 < sx && sx <= b.x + G.boxLength / 2;

  function rawSensors() {
    let entry = false;
    let typeB = false;
    let divert = false;
    for (const b of boxes) {
      if (blocks(b, G.entryX)) {
        entry = true;
        if (b.type === 'B') typeB = true;
      }
      if (blocks(b, G.divertX)) divert = true;
    }
    return { SEN_ENTRY: entry, SEN_TYPE_B: typeB, SEN_DIVERT: divert };
  }

  return {
    boxes,
    pusher,
    belt,
    faults,
    get timeMs() {
      return timeMs;
    },

    /** Put a box on the belt upstream of the entry sensor. */
    spawnBox(type = 'A') {
      if (type !== 'A' && type !== 'B') throw new Error(`plant: box type must be 'A' or 'B', got '${type}'`);
      const box = { id: nextId++, type, x: G.spawnX, y: 0, where: 'belt' };
      boxes.push(box);
      return box;
    },

    /** Remove one box by id (only boxes that have left the belt). Returns true if removed. */
    removeBox(id) {
      const i = boxes.findIndex((b) => b.id === id && !onBelt(b));
      if (i < 0) return false;
      boxes.splice(i, 1);
      return true;
    },

    /** Remove boxes that have left the belt (pushed off or fell off an end). */
    clearOffBelt() {
      for (let i = boxes.length - 1; i >= 0; i--) if (!onBelt(boxes[i])) boxes.splice(i, 1);
    },

    /** Pusher face position across the belt (y), metres. */
    pusherFace,

    /** Plant signals wired to PLC inputs, faults applied. */
    sensors() {
      const s = rawSensors();
      for (const name of SENSOR_NAMES) {
        const forced = faults.sensor[name];
        if (forced === true || forced === false) s[name] = forced;
      }
      s.LS_PUSH_EXT = pusher.pos >= G.pusherSteps;
      s.LS_PUSH_RET = pusher.pos === 0;
      s.OL_OK = !faults.overload;
      return s;
    },

    /** Advance one scan period using the PLC outputs { MC_FWD, MC_REV, SOL_PUSH }. */
    step(outputs) {
      // Belt: contactors drive the motor directly (both on is not a valid state; treat as stopped).
      const fwd = !!outputs.MC_FWD && !outputs.MC_REV;
      const rev = !!outputs.MC_REV && !outputs.MC_FWD;
      belt.velocity = fwd ? G.beltSpeed : rev ? -G.beltSpeed : 0;
      const dx = (belt.velocity * TICK_MS) / 1000;
      belt.travel += dx;

      for (const b of boxes) {
        if (!onBelt(b)) continue;
        b.x += dx;
        if (b.x - G.boxLength / 2 > G.beltEnd) b.where = 'end';
        else if (b.x + G.boxLength / 2 < G.beltStart) b.where = 'start';
      }

      // Pusher: single-acting cylinder, one step per scan (FB_CylinderSim).
      if (!faults.cylinderStuck) {
        if (outputs.SOL_PUSH) {
          if (pusher.pos < G.pusherSteps) pusher.pos += 1;
        } else if (pusher.pos > 0) {
          pusher.pos -= 1;
        }
      }

      // The plate only pushes (never pulls): a box in front of it is moved to stay ahead of the face.
      const face = pusherFace();
      const px0 = G.pusherX - G.pusherPlateLength / 2;
      const px1 = G.pusherX + G.pusherPlateLength / 2;
      for (const b of boxes) {
        if (!onBelt(b)) continue;
        const overlapX = b.x + G.boxLength / 2 > px0 && b.x - G.boxLength / 2 < px1;
        if (overlapX && b.y - G.boxWidth / 2 < face) b.y = face + G.boxWidth / 2;
        if (b.y - G.boxWidth / 2 >= HALF_W - 1e-9) b.where = 'pushed';
      }

      timeMs += TICK_MS;
    },

    /** Plain copy of the plant state (for display and tests). */
    snapshot() {
      return {
        timeMs,
        beltVelocity: belt.velocity,
        pusherPos: pusher.pos,
        pusherFace: pusherFace(),
        boxes: boxes.map((b) => ({ ...b })),
        faults: { ...faults, sensor: { ...faults.sensor } },
      };
    },
  };
}
