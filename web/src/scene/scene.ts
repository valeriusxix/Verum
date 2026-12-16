/**
 * The WebGL scene (§7.4): one module, vanilla three.js, lazy. "Noise goes in, truth comes out."
 *
 *  1. The Sieve: a horizontal wireframe lattice mid-scene (thin ash lines).
 *  2. Recorded particles above it: one per new chain tx (explorer feed, polled by feed.ts). Txs
 *     from known system addresses or bot-flagged wallets hit the lattice, flash cinnabar and
 *     dissolve; the rest pass, turn verdigris and settle onto the Record.
 *  3. The Record below: PlaneGeometry(160, 60, 180, 60) displaced in the vertex shader by the last
 *     90 days of real chain txs/day (oracle bot subtracted); iso-lines via fract(height * k) in ash,
 *     peaks tinted verdigris.
 *  4. The Line: one thin wine line at the height of the organic share (landing: chain-wide
 *     real-activity share; project page: that project's Verum score / 100).
 *  5. Live pulse: each new Seal (on-chain snapshot) sends one slow wine ring across the Record.
 *     Rare by design, so it means something.
 *
 * Camera: slow drift (≤ 2 units, 40 s loop). On the landing page, `sceneBus.progress` (set by
 * ScrollTrigger) scrubs it through 3 keyframes. Performance: DPR ≤ 1.5, low-power GPU on mobile,
 * loop stops when hidden/offscreen (caller), and if 60 frames (after a 60-frame warm-up) average > 22 ms it drops to
 * 400 particles and halves the terrain segments.
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Line,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  Mesh,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  Scene,
  ShaderMaterial,
  Vector3,
  WebGLRenderer,
} from 'three';
import { sceneBus } from './bus';
import { TERRAIN, terrainHeights } from './terrain';

// §7.3 tokens (palette 27 Nov). Colour meaning is fixed: verdigris = real, ash = recorded, amber = noise, wine = proven.
const ASH = new Color('#8A8486');
const MARBLE = new Color('#F3ECEC');
const VERDIGRIS = new Color('#4FD6B0');
const AMBER = new Color('#F2A93B');
const WINE = new Color('#E0234E');

const BASE_Y = -8; // Record floor
const HEIGHT = 14; // Record max height
const SIEVE_Y = 9;
const FALL = 7; // units / s
const BURN_S = 0.6;

export interface SceneOptions {
  variant: 'landing' | 'project';
  mobile: boolean;
}

export interface SceneController {
  /** Daily real tx counts, oldest first. */
  setSeries(real: readonly number[]): void;
  /** 0–1, or null to hide the Line. */
  setLine(value: number | null): void;
  /** One new Seal: a slow ring across the Record. */
  pulse(): void;
  /** One recorded tx; `noise` = system address or bot-flagged wallet. */
  spawn(noise: boolean): void;
  pause(): void;
  resume(): void;
  dispose(): void;
}

// ---------------------------------------------------------------- shaders

const terrainVert = /* glsl */ `
  attribute float aHeight;
  uniform float uBase;
  uniform float uH;
  varying float vH;
  varying vec2 vUv;
  void main() {
    vH = aHeight;
    vUv = uv;
    vec3 p = position;
    p.y = uBase + aHeight * uH;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const terrainFrag = /* glsl */ `
  uniform vec3 uAsh;
  uniform vec3 uVerdigris;
  uniform float uK;
  uniform vec2 uGrid;
  varying float vH;
  varying vec2 vUv;
  void main() {
    float f = vH * uK;
    float iso = 1.0 - min(abs(fract(f - 0.5) - 0.5) / fwidth(f), 1.0);
    vec2 g = vUv * uGrid;
    vec2 gw = abs(fract(g - 0.5) - 0.5) / fwidth(g);
    float grid = 1.0 - min(min(gw.x, gw.y), 1.0);
    float peak = smoothstep(0.7, 0.95, vH);
    vec3 col = mix(uAsh, uVerdigris, peak);
    float edge = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x)
               * smoothstep(0.0, 0.2, vUv.y) * smoothstep(1.0, 0.8, vUv.y);
    float a = (iso * (0.6 + 0.35 * peak) + grid * 0.12) * edge;
    if (a < 0.01) discard;
    gl_FragColor = vec4(col, a);
  }
`;

const pointsVert = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aSize;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / max(1.0, -mv.z);
    gl_Position = projectionMatrix * mv;
  }
`;

const pointsFrag = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d) * vAlpha;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

// ---------------------------------------------------------------- camera keyframes

interface Pose {
  pos: Vector3;
  look: Vector3;
}
const KEYS: Pose[] = [
  // 1. wide: particles raining through the Sieve. Aimed up and left so the scene sits low and right
  //    of the hero copy, keeping the headline and omnibox readable.
  { pos: new Vector3(-6, 20, 86), look: new Vector3(-26, 16, 0) },
  { pos: new Vector3(14, 13, 30), look: new Vector3(0, SIEVE_Y - 1, 0) }, // 2. close to the Sieve
  { pos: new Vector3(0, 78, 10), look: new Vector3(0, BASE_Y, 0) }, // 3. top-down on the Record and the Line
];
const PROJECT_POSE: Pose = { pos: new Vector3(0, 16, 64), look: new Vector3(0, 0, 0) };

const smooth = (t: number) => t * t * (3 - 2 * t);

// ---------------------------------------------------------------- scene

export const createScene = async (container: HTMLElement, opts: SceneOptions): Promise<SceneController> => {
  const renderer = new WebGLRenderer({
    antialias: !opts.mobile,
    alpha: true,
    powerPreference: opts.mobile ? 'low-power' : 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');
  container.appendChild(canvas);

  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 1, 0.5, 400);

  // ---- the Record
  let cols: number = TERRAIN.cols;
  let rows: number = TERRAIN.rows;
  let series: readonly number[] = [];
  let heights = terrainHeights(series, cols, rows);
  const terrainMat = new ShaderMaterial({
    vertexShader: terrainVert,
    fragmentShader: terrainFrag,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uBase: { value: BASE_Y },
      uH: { value: HEIGHT },
      uK: { value: 9 },
      uGrid: { value: [45, 15] },
      uAsh: { value: ASH },
      uVerdigris: { value: VERDIGRIS },
    },
  });
  const buildTerrainGeometry = () => {
    const g = new PlaneGeometry(TERRAIN.width, TERRAIN.depth, cols, rows);
    g.rotateX(-Math.PI / 2);
    g.setAttribute('aHeight', new BufferAttribute(heights, 1));
    return g;
  };
  const terrain = new Mesh(buildTerrainGeometry(), terrainMat);
  terrain.frustumCulled = false;
  scene.add(terrain);

  const heightAt = (x: number, z: number) => {
    const u = Math.min(1, Math.max(0, (x + TERRAIN.width / 2) / TERRAIN.width)) * cols;
    const v = Math.min(1, Math.max(0, (z + TERRAIN.depth / 2) / TERRAIN.depth)) * rows;
    const i = Math.min(cols - 1, Math.floor(u));
    const j = Math.min(rows - 1, Math.floor(v));
    const fu = u - i;
    const fv = v - j;
    const at = (a: number, b: number) => heights[b * (cols + 1) + a]!;
    const h = (at(i, j) * (1 - fu) + at(i + 1, j) * fu) * (1 - fv) + (at(i, j + 1) * (1 - fu) + at(i + 1, j + 1) * fu) * fv;
    return BASE_Y + h * HEIGHT;
  };

  // ---- the Sieve
  const sievePts: number[] = [];
  const hw = TERRAIN.width / 2;
  const hd = TERRAIN.depth / 2 - 6;
  for (let x = -hw + 8; x <= hw - 8; x += 4) sievePts.push(x, SIEVE_Y, -hd, x, SIEVE_Y, hd);
  for (let z = -hd; z <= hd; z += 4) sievePts.push(-hw + 8, SIEVE_Y, z, hw - 8, SIEVE_Y, z);
  const sieveGeo = new BufferGeometry();
  sieveGeo.setAttribute('position', new Float32BufferAttribute(sievePts, 3));
  const sieveMat = new LineBasicMaterial({ color: ASH, transparent: true, opacity: 0.32, depthWrite: false });
  const sieve = new LineSegments(sieveGeo, sieveMat);
  scene.add(sieve);

  // ---- the Line
  const lineGeo = new BufferGeometry();
  lineGeo.setAttribute('position', new Float32BufferAttribute([-hw + 4, 0, 4, hw - 4, 0, 4], 3));
  const lineMat = new LineBasicMaterial({ color: WINE, transparent: true, opacity: 0.9, depthWrite: false });
  const line = new Line(lineGeo, lineMat);
  line.visible = false;
  scene.add(line);

  // ---- Seal pulses: up to 3 rings expanding over 9 s
  const RING_S = 9;
  const ringPts: number[] = [];
  for (let k = 0; k < 160; k++) {
    const a = (k / 160) * Math.PI * 2;
    ringPts.push(Math.cos(a), 0, Math.sin(a) * (TERRAIN.depth / TERRAIN.width));
  }
  const ringGeo = new BufferGeometry();
  ringGeo.setAttribute('position', new Float32BufferAttribute(ringPts, 3));
  const rings = Array.from({ length: 3 }, () => {
    const mat = new LineBasicMaterial({ color: WINE, transparent: true, opacity: 0, depthWrite: false });
    const ring = new LineLoop(ringGeo, mat);
    ring.visible = false;
    ring.position.y = BASE_Y + HEIGHT * 0.55;
    scene.add(ring);
    return { ring, mat, t: -1 };
  });
  const stepRings = (dt: number) => {
    for (const r of rings) {
      if (r.t < 0) continue;
      r.t += dt;
      const p = r.t / RING_S;
      if (p >= 1) {
        r.t = -1;
        r.ring.visible = false;
        continue;
      }
      const s = 2 + p * (TERRAIN.width / 2);
      r.ring.scale.set(s, 1, s);
      r.mat.opacity = 0.9 * (1 - p) * Math.min(1, p * 8);
    }
  };
  const pulse = () => {
    const free = rings.find((r) => r.t < 0) ?? rings[0]!;
    free.t = 0;
    free.ring.visible = true;
  };

  // ---- particles
  const MAX = opts.mobile ? 400 : 1500;
  let capacity = MAX;
  const pos = new Float32Array(MAX * 3).fill(-9999);
  const col = new Float32Array(MAX * 3);
  const alpha = new Float32Array(MAX);
  const size = new Float32Array(MAX);
  const state = new Uint8Array(MAX); // 0 free · 1 falling · 2 burning · 3 passed · 4 settled
  const noiseOf = new Uint8Array(MAX);
  const timer = new Float32Array(MAX);
  const target = new Float32Array(MAX);
  const order = new Float64Array(MAX); // spawn time, for recycling the oldest settled
  const ptsGeo = new BufferGeometry();
  const aPos = new BufferAttribute(pos, 3);
  const aCol = new BufferAttribute(col, 3);
  const aAlpha = new BufferAttribute(alpha, 1);
  const aSize = new BufferAttribute(size, 1);
  ptsGeo.setAttribute('position', aPos);
  ptsGeo.setAttribute('aColor', aCol);
  ptsGeo.setAttribute('aAlpha', aAlpha);
  ptsGeo.setAttribute('aSize', aSize);
  const ptsMat = new ShaderMaterial({
    vertexShader: pointsVert,
    fragmentShader: pointsFrag,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { uScale: { value: 300 } },
  });
  const points = new Points(ptsGeo, ptsMat);
  points.frustumCulled = false;
  scene.add(points);

  const setColor = (i: number, c: Color) => {
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  };

  let clock = 0;
  const spawn = (noise: boolean) => {
    let slot = -1;
    let oldest = Infinity;
    for (let i = 0; i < capacity; i++) {
      if (state[i] === 0) {
        slot = i;
        break;
      }
      if (state[i] === 4 && order[i]! < oldest) {
        oldest = order[i]!;
        slot = i;
      }
    }
    if (slot < 0) return;
    pos[slot * 3] = (Math.random() * 2 - 1) * 66;
    pos[slot * 3 + 1] = 22 + Math.random() * 10;
    pos[slot * 3 + 2] = (Math.random() * 2 - 1) * 20;
    setColor(slot, MARBLE.clone().lerp(ASH, 0.4));
    alpha[slot] = 0.85;
    size[slot] = 2.4;
    state[slot] = 1;
    noiseOf[slot] = noise ? 1 : 0;
    timer[slot] = 0;
    order[slot] = clock;
  };

  const step = (dt: number) => {
    for (let i = 0; i < capacity; i++) {
      const s = state[i];
      if (s === 0 || s === 4) continue;
      const y = i * 3 + 1;
      if (s === 1) {
        pos[y]! -= FALL * dt;
        if (pos[y]! <= SIEVE_Y) {
          pos[y] = SIEVE_Y;
          if (noiseOf[i]) {
            state[i] = 2;
            timer[i] = 0;
            setColor(i, AMBER);
          } else {
            state[i] = 3;
            setColor(i, VERDIGRIS);
            target[i] = heightAt(pos[i * 3]!, pos[i * 3 + 2]!) + 0.35;
          }
        }
      } else if (s === 2) {
        timer[i]! += dt;
        const t = timer[i]! / BURN_S;
        size[i] = 2.4 + 7 * t;
        alpha[i] = Math.max(0, 1 - t);
        if (t >= 1) {
          state[i] = 0;
          alpha[i] = 0;
          pos[y] = -9999;
        }
      } else if (s === 3) {
        pos[y]! -= FALL * 0.7 * dt;
        if (pos[y]! <= target[i]!) {
          pos[y] = target[i]!;
          state[i] = 4;
          alpha[i] = 0.5;
          size[i] = 2;
        }
      }
    }
    aPos.needsUpdate = true;
    aCol.needsUpdate = true;
    aAlpha.needsUpdate = true;
    aSize.needsUpdate = true;
  };

  // ---- camera
  const tmpPos = new Vector3();
  const tmpLook = new Vector3();
  const placeCamera = (t: number) => {
    let pose: Pose;
    if (opts.variant === 'project') {
      pose = PROJECT_POSE;
      tmpPos.copy(pose.pos);
      tmpLook.copy(pose.look);
    } else {
      const p = Math.min(2, Math.max(0, sceneBus.progress));
      const k = Math.min(1, Math.floor(p));
      const f = smooth(p - k);
      tmpPos.lerpVectors(KEYS[k]!.pos, KEYS[k + 1]!.pos, f);
      tmpLook.lerpVectors(KEYS[k]!.look, KEYS[k + 1]!.look, f);
    }
    // Slow drift: amplitude ≤ 2 units, 40 s loop.
    const w = (t / 40) * Math.PI * 2;
    tmpPos.x += Math.sin(w) * 2;
    tmpPos.y += Math.cos(w) * 0.8;
    camera.position.copy(tmpPos);
    camera.lookAt(tmpLook);
  };

  // ---- size
  const resize = () => {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    ptsMat.uniforms.uScale!.value = h * 0.9;
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  // ---- loop, with the 60-frame performance probe
  let raf = 0;
  let running = false;
  let last = 0;
  const frameTimes: number[] = [];
  let probed = false;
  /** Frames to skip before measuring: the first ones include shader warm-up and page-load work. */
  const WARMUP_FRAMES = 60;
  let warmup = WARMUP_FRAMES;
  const degrade = () => {
    capacity = Math.min(capacity, 400);
    for (let i = capacity; i < MAX; i++) {
      state[i] = 0;
      alpha[i] = 0;
      pos[i * 3 + 1] = -9999;
    }
    cols = Math.round(TERRAIN.cols / 2);
    rows = Math.round(TERRAIN.rows / 2);
    heights = terrainHeights(series, cols, rows);
    terrain.geometry.dispose();
    terrain.geometry = buildTerrainGeometry();
  };
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
    if (last && !probed && warmup > 0) warmup--;
    else if (last && !probed) {
      frameTimes.push(now - last);
      if (frameTimes.length >= 60) {
        probed = true;
        const avg = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
        if (avg > 22) degrade();
      }
    }
    last = now;
    clock += dt;
    step(dt);
    stepRings(dt);
    placeCamera(clock);
    renderer.render(scene, camera);
  };

  const controller: SceneController = {
    setSeries(real) {
      series = real;
      heights = terrainHeights(series, cols, rows);
      const attr = terrain.geometry.getAttribute('aHeight') as BufferAttribute;
      (attr.array as Float32Array).set(heights);
      attr.needsUpdate = true;
    },
    setLine(value) {
      if (value === null || !Number.isFinite(value)) {
        line.visible = false;
        return;
      }
      line.visible = true;
      line.position.y = BASE_Y + Math.min(1, Math.max(0, value)) * HEIGHT;
    },
    spawn,
    pulse,
    pause() {
      if (!running) return;
      running = false;
      cancelAnimationFrame(raf);
    },
    resume() {
      if (running) return;
      running = true;
      last = 0;
      // A pause (hidden tab, offscreen) breaks the timing run: measure afresh after a warm-up.
      if (!probed) {
        frameTimes.length = 0;
        warmup = WARMUP_FRAMES;
      }
      raf = requestAnimationFrame(frame);
    },
    dispose() {
      controller.pause();
      ro.disconnect();
      terrain.geometry.dispose();
      terrainMat.dispose();
      sieveGeo.dispose();
      sieveMat.dispose();
      lineGeo.dispose();
      lineMat.dispose();
      ptsGeo.dispose();
      ptsMat.dispose();
      ringGeo.dispose();
      rings.forEach((r) => r.mat.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };

  placeCamera(0);
  // Compile shaders without blocking the main thread where the driver allows it (no long task, §7.1).
  await renderer.compileAsync(scene, camera);
  return controller;
};
