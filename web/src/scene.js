// scene.js - three.js drawing of the plant. Reads a simulation snapshot and
// draws it; nothing here changes the plant or the PLC.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GEOMETRY as G } from './plant/plant.js';

// Plant coordinates -> scene: x centred on the belt, plant y (pusher side -y) -> scene z = -y,
// so the pusher is on the near side and pushes boxes away from the viewer.
const BELT_TOP = 0.3;
const X_OFF = -(G.beltStart + G.beltEnd) / 2;
const sx = (x) => x + X_OFF;
const sz = (y) => -y;
const beltLen = G.beltEnd - G.beltStart;

const std = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, ...extra });

const BEAM_CLEAR = 0x40ff70;
const BEAM_BLOCKED = 0xff3030;

export function createScene(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.shadowMap.enabled = true;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1d232b);
  scene.fog = new THREE.Fog(0x1d232b, 4, 9);

  const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 50);
  camera.position.set(0.2, 2.2, 2.65);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0.2, 0.25, -0.1);
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.minDistance = 0.6;
  controls.maxDistance = 5;
  controls.update();

  scene.add(new THREE.HemisphereLight(0xdfe8f0, 0x2a2f36, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(1.2, 2.5, 1.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -1.8, right: 1.8, top: 1.8, bottom: -1.8 });
  scene.add(sun);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), std(0x3a434d));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const grid = new THREE.GridHelper(30, 120, 0x48525d, 0x434c56);
  grid.position.y = 0.001;
  scene.add(grid);

  const add = (mesh, { cast = true, receive = false } = {}) => {
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    scene.add(mesh);
    return mesh;
  };

  // ---------------------------------------------------------------- conveyor
  const frame = add(new THREE.Mesh(new THREE.BoxGeometry(beltLen + 0.06, 0.08, G.beltWidth + 0.06), std(0x6b7785, { metalness: 0.4, roughness: 0.5 })), { receive: true });
  frame.position.set(sx(G.beltStart + beltLen / 2), BELT_TOP - 0.05, 0);
  for (const lx of [G.beltStart + 0.05, G.beltEnd - 0.05]) {
    for (const lz of [-1, 1]) {
      const leg = add(new THREE.Mesh(new THREE.BoxGeometry(0.04, BELT_TOP - 0.09, 0.04), std(0x55606c)));
      leg.position.set(sx(lx), (BELT_TOP - 0.09) / 2, lz * (G.beltWidth / 2));
    }
  }
  for (const rx of [G.beltStart, G.beltEnd]) {
    const roller = add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, G.beltWidth + 0.02, 20), std(0x7d8994, { metalness: 0.6 })));
    roller.rotation.x = Math.PI / 2;
    roller.position.set(sx(rx), BELT_TOP - 0.03, 0);
  }
  const surface = add(new THREE.Mesh(new THREE.BoxGeometry(beltLen, 0.012, G.beltWidth), std(0x22272d, { roughness: 0.9 })), { cast: false, receive: true });
  surface.position.set(sx(G.beltStart + beltLen / 2), BELT_TOP - 0.006, 0);

  // Motor housing at the drive end
  const motor = add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.12, 20), std(0x2f6fa8, { metalness: 0.3 })));
  motor.rotation.x = Math.PI / 2;
  motor.position.set(sx(G.beltEnd), BELT_TOP - 0.08, G.beltWidth / 2 + 0.1);

  // Cleats, moved by belt travel so belt motion is visible
  const CLEAT_PITCH = 0.1;
  const cleats = [];
  const cleatMat = std(0x4a525c);
  for (let i = 0; i < Math.round(beltLen / CLEAT_PITCH); i++) {
    const c = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.004, G.beltWidth - 0.01), cleatMat);
    c.position.y = BELT_TOP + 0.001;
    scene.add(c);
    cleats.push(c);
  }

  // ---------------------------------------------------------------- sensors
  function makeSensor(x) {
    const postH = 0.14;
    for (const side of [-1, 1]) {
      const post = add(new THREE.Mesh(new THREE.BoxGeometry(0.025, postH, 0.025), std(0xd9b43b)));
      post.position.set(sx(x), BELT_TOP + postH / 2, side * (G.beltWidth / 2 + 0.03));
    }
    const mat = new THREE.MeshBasicMaterial({ color: BEAM_CLEAR, transparent: true, opacity: 0.85 });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, G.beltWidth + 0.06, 8), mat);
    beam.rotation.x = Math.PI / 2;
    beam.position.set(sx(x), BELT_TOP + 0.06, 0);
    scene.add(beam);
    return mat;
  }
  const entryBeam = makeSensor(G.entryX);
  const divertBeam = makeSensor(G.divertX);

  // ---------------------------------------------------------------- pusher
  const pusherBody = add(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.22, 20), std(0x8c99a6, { metalness: 0.6, roughness: 0.35 })));
  pusherBody.rotation.x = Math.PI / 2;
  pusherBody.position.set(sx(G.pusherX), BELT_TOP + 0.06, sz(-G.beltWidth / 2) + 0.17);
  const bracket = add(new THREE.Mesh(new THREE.BoxGeometry(0.08, BELT_TOP + 0.02, 0.06), std(0x55606c)));
  bracket.position.set(sx(G.pusherX), (BELT_TOP + 0.02) / 2, pusherBody.position.z + 0.06);
  const rod = add(new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 1, 12), std(0xcfd6dc, { metalness: 0.8, roughness: 0.2 })));
  rod.rotation.x = Math.PI / 2;
  const plate = add(new THREE.Mesh(new THREE.BoxGeometry(G.pusherPlateLength, 0.1, 0.02), std(0x2f7fd0)));
  const ROD_BASE_Z = pusherBody.position.z - 0.11;

  // ---------------------------------------------------------------- discharge: B chute, A bin
  const chute = add(new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.02, 0.32), std(0xb08a4a)), { receive: true });
  chute.position.set(sx(G.pusherX), BELT_TOP - 0.12, sz(G.beltWidth / 2) - 0.18);
  chute.rotation.x = -0.35;
  const chuteLeg = add(new THREE.Mesh(new THREE.BoxGeometry(0.03, BELT_TOP - 0.15, 0.03), std(0x55606c)));
  chuteLeg.position.set(sx(G.pusherX), (BELT_TOP - 0.15) / 2, chute.position.z - 0.08);

  const BIN = { x: sx(G.beltEnd) + 0.22, z: 0 };
  const binMat = std(0x5d6b52);
  for (const [w, d, x, z] of [[0.34, 0.02, 0, -0.16], [0.34, 0.02, 0, 0.16], [0.02, 0.34, -0.16, 0], [0.02, 0.34, 0.16, 0]]) {
    const wall = add(new THREE.Mesh(new THREE.BoxGeometry(w, 0.12, d), binMat));
    wall.position.set(BIN.x + x, 0.06, BIN.z + z);
  }

  // ---------------------------------------------------------------- stack light (LAMP_ALARM red, LAMP_RUN green, BUZZER on top)
  const TOWER = { x: sx(G.beltEnd) - 0.08, z: -(G.beltWidth / 2 + 0.08) };
  const towerBase = BELT_TOP + 0.45;
  const pole = add(new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, towerBase, 12), std(0x9aa5b0, { metalness: 0.6 })));
  pole.position.set(TOWER.x, towerBase / 2, TOWER.z);
  const poleFoot = add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.015, 20), std(0x55606c)));
  poleFoot.position.set(TOWER.x, 0.0075, TOWER.z);
  const lampGeo = new THREE.CylinderGeometry(0.035, 0.035, 0.06, 24);
  const makeLamp = (color, y) => {
    const mat = std(color, { emissive: color, emissiveIntensity: 0, transparent: true, opacity: 0.9, roughness: 0.3 });
    const m = add(new THREE.Mesh(lampGeo, mat));
    m.position.set(TOWER.x, y, TOWER.z);
    const light = new THREE.PointLight(color, 0, 0.8);
    light.position.copy(m.position);
    scene.add(light);
    return { mat, light, color: new THREE.Color(color) };
  };
  const lampGreen = makeLamp(0x22dd55, towerBase);
  const lampRed = makeLamp(0xff2a2a, towerBase + 0.062);
  const buzzerMat = std(0x30363d, { emissive: 0xffc030, emissiveIntensity: 0 });
  const buzzer = add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.035, 24), buzzerMat));
  buzzer.position.set(TOWER.x, towerBase + 0.11, TOWER.z);

  const setLamp = (lamp, on) => {
    lamp.mat.emissiveIntensity = on ? 1.6 : 0.02;
    lamp.mat.color.copy(on ? lamp.color : lamp.color.clone().multiplyScalar(0.3));
    lamp.light.intensity = on ? 0.8 : 0;
  };

  // ---------------------------------------------------------------- boxes
  const boxGeo = new THREE.BoxGeometry(G.boxLength, G.boxHeight, G.boxWidth);
  const boxMat = { A: std(0x3fae5a), B: std(0xe0782f) };
  const boxMeshes = new Map();

  function update(s, beltTravel, timeMs) {
    const p = s.plant;

    cleats.forEach((c, i) => {
      const u = (((i * CLEAT_PITCH + beltTravel) % beltLen) + beltLen) % beltLen;
      c.position.x = sx(G.beltStart + u);
    });

    entryBeam.color.set(s.inputs.SEN_ENTRY ? BEAM_BLOCKED : BEAM_CLEAR);
    divertBeam.color.set(s.inputs.SEN_DIVERT ? BEAM_BLOCKED : BEAM_CLEAR);

    const faceZ = sz(p.pusherFace);
    plate.position.set(sx(G.pusherX), BELT_TOP + 0.055, faceZ + 0.01);
    const rodLen = Math.max(0.001, ROD_BASE_Z - (faceZ + 0.02));
    rod.scale.set(1, rodLen, 1);
    rod.position.set(sx(G.pusherX), BELT_TOP + 0.06, faceZ + 0.02 + rodLen / 2);

    setLamp(lampGreen, s.outputs.LAMP_RUN);
    setLamp(lampRed, s.outputs.LAMP_ALARM);
    const beep = s.outputs.BUZZER && Math.floor(timeMs / 250) % 2 === 0;
    buzzerMat.emissiveIntensity = beep ? 1.5 : 0;

    // Boxes that left the belt are drawn resting in the chute (pushed), in the bin (end) or on the floor (start).
    const seen = new Set();
    let nPushed = 0;
    let nEnd = 0;
    for (const b of p.boxes) {
      seen.add(b.id);
      let m = boxMeshes.get(b.id);
      if (!m) {
        m = new THREE.Mesh(boxGeo, boxMat[b.type]);
        m.castShadow = true;
        scene.add(m);
        boxMeshes.set(b.id, m);
      }
      m.rotation.set(0, 0, 0);
      if (b.where === 'belt') {
        m.position.set(sx(b.x), BELT_TOP + G.boxHeight / 2, sz(b.y));
      } else if (b.where === 'pushed') {
        const k = nPushed++;
        m.position.set(sx(G.pusherX) + ((k % 2) - 0.5) * 0.12, chute.position.y + 0.07, chute.position.z - 0.04 + Math.floor(k / 2) * 0.0);
        m.rotation.x = -0.35;
      } else if (b.where === 'end') {
        const k = nEnd++;
        m.position.set(BIN.x + ((k % 2) - 0.5) * 0.16, G.boxHeight / 2 + Math.floor(k / 4) * G.boxHeight, BIN.z + ((Math.floor(k / 2) % 2) - 0.5) * 0.14);
      } else {
        m.position.set(sx(G.beltStart) - 0.1, G.boxHeight / 2, sz(b.y));
      }
    }
    for (const [id, m] of boxMeshes) {
      if (!seen.has(id)) {
        scene.remove(m);
        boxMeshes.delete(id);
      }
    }

    controls.update();
    renderer.render(scene, camera);
  }

  function resize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  return { update, resize };
}
