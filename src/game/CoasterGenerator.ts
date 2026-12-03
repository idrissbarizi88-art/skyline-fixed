import * as THREE from 'three';
import { rng, X_AXIS, Y_AXIS, Z_AXIS } from './config';

export type ArchetypeId =
  | 'hyper-twister'
  | 'inversion-blitz'
  | 'strata-launch'
  | 'alpine-serpent'
  | 'corkscrew-canyon'
  | 'zero-g-odyssey';

export type ElementKind =
  | 'launch'
  | 'curve'
  | 'helix'
  | 'scurve'
  | 'hills'
  | 'tophat'
  | 'loop'
  | 'corkscrew'
  | 'roll'
  | 'serpent';

export type GeneratedElement =
  | { kind: 'launch'; len: number; pitchTarget: number; noiseAmp: number; label: string }
  | { kind: 'curve'; len: number; yaw: number; pitchTarget: number; noiseAmp: number; label: string }
  | { kind: 'helix'; len: number; yaw: number; pitchTarget: number; label: string }
  | { kind: 'scurve'; len: number; yawAmp: number; cycles: number; pitchTarget: number; label: string }
  | { kind: 'hills'; len: number; cycles: number; ampPitch: number; noiseAmp: number; label: string }
  | { kind: 'tophat'; len: number; maxPitch: number; twistYaw: number; label: string }
  | { kind: 'loop'; len: number; lateralOffset: number; label: string }
  | { kind: 'corkscrew'; len: number; yaw: number; lateralDrift: number; label: string }
  | { kind: 'roll'; len: number; turns: number; archPitch: number; label: string }
  | { kind: 'serpent'; len: number; yawAmp: number; pitchAmp: number; driftYaw: number; freq: number; label: string };

export interface TrackPhysicsReport {
  seed: number;
  archetypeId: ArchetypeId;
  archetypeName: string;
  archetypeDesc: string;
  totalLength: number;
  segmentCount: number;
  elements: string[];
  minY: number;
  maxY: number;
  elevationSpan: number;
  minVerticalG: number;
  maxVerticalG: number;
  maxLateralG: number;
  maxJerk: number;
  maxBankDeg: number;
  inversionCount: number;
  hillCount: number;
  turnCount: number;
  minClearance: number;
  continuityMaxAngleDeg: number;
  valid: boolean;
}

export interface GeneratedTrackData {
  N: number;
  ds: number;
  P: Float32Array;
  Qa: Float32Array;
  Bank: Float32Array;
  SC: Uint16Array;
  length: number;
  minY: number;
  maxY: number;
  minClearance: number;
  center: THREE.Vector3;
  report: TrackPhysicsReport;
}

interface RawSample {
  p: THREE.Vector3;
  q: THREE.Quaternion;
  bank: number;
  sec: number;
  vPhys: number;
  isRoll: boolean;
}

interface ArchetypeSpec {
  id: ArchetypeId;
  name: string;
  desc: string;
  refSpeed: number;
  lengthScale: number;
  weights: Record<Exclude<ElementKind, 'launch'>, number>;
}

const ARCHETYPES: ArchetypeSpec[] = [
  {
    id: 'hyper-twister',
    name: 'Hyper Twister',
    desc: 'Tall camelback airtime hills, low S-carves & sweeping high-G helices',
    refSpeed: 29,
    lengthScale: 1.06,
    weights: {
      hills: 0.28,
      curve: 0.24,
      helix: 0.16,
      scurve: 0.16,
      serpent: 0.10,
      tophat: 0.04,
      loop: 0.02,
      corkscrew: 0.0,
      roll: 0.0,
    },
  },
  {
    id: 'inversion-blitz',
    name: 'Inversion Blitz',
    desc: 'Clothoid teardrop loops, zero-G heartline rolls & corkscrew combos',
    refSpeed: 28,
    lengthScale: 1.0,
    weights: {
      loop: 0.22,
      corkscrew: 0.18,
      roll: 0.16,
      curve: 0.20,
      scurve: 0.10,
      hills: 0.08,
      helix: 0.04,
      tophat: 0.02,
      serpent: 0.0,
    },
  },
  {
    id: 'strata-launch',
    name: 'Strata Launch',
    desc: 'Towering Top Hat launch spires, banked turnarounds & bunny hops',
    refSpeed: 31,
    lengthScale: 1.04,
    weights: {
      tophat: 0.24,
      curve: 0.24,
      hills: 0.20,
      helix: 0.12,
      scurve: 0.10,
      roll: 0.06,
      loop: 0.04,
      corkscrew: 0.0,
      serpent: 0.0,
    },
  },
  {
    id: 'alpine-serpent',
    name: 'Alpine Serpent',
    desc: 'Perlin-sculpted ridgelines, organic canyons & banked switchbacks',
    refSpeed: 27,
    lengthScale: 1.12,
    weights: {
      serpent: 0.34,
      curve: 0.22,
      hills: 0.18,
      scurve: 0.12,
      helix: 0.08,
      roll: 0.04,
      tophat: 0.02,
      loop: 0.0,
      corkscrew: 0.0,
    },
  },
  {
    id: 'corkscrew-canyon',
    name: 'Corkscrew Canyon',
    desc: 'Descending helices, interlocking loops & whip-banked corkscrews',
    refSpeed: 28,
    lengthScale: 1.04,
    weights: {
      corkscrew: 0.22,
      helix: 0.20,
      loop: 0.14,
      curve: 0.18,
      scurve: 0.12,
      serpent: 0.08,
      hills: 0.04,
      roll: 0.02,
      tophat: 0.0,
    },
  },
  {
    id: 'zero-g-odyssey',
    name: 'Zero-G Odyssey',
    desc: 'Weightless airtime crests, elongated zero-G rolls & wide panoramic turns',
    refSpeed: 29,
    lengthScale: 1.15,
    weights: {
      roll: 0.20,
      hills: 0.24,
      curve: 0.20,
      serpent: 0.14,
      helix: 0.10,
      tophat: 0.06,
      scurve: 0.04,
      loop: 0.02,
      corkscrew: 0.0,
    },
  },
];

const GRAVITY = 9.81;
const MIN_CLEARANCE_M = 15.0;
const MAX_VERTICAL_G = 4.6;
const MIN_VERTICAL_G = -1.1;
const MAX_LATERAL_G = 0.45;
const MAX_JERK_MPS3 = 48.0;

/**
 * Deterministic 1D C2-continuous Perlin gradient noise with quintic fade.
 */
class Perlin1D {
  private readonly perm: Uint8Array;
  private readonly grad: Float32Array;

  constructor(seed: number) {
    const r = rng(seed ^ 0x9e3779b9);
    this.perm = new Uint8Array(512);
    this.grad = new Float32Array(256);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      p[i] = i;
      this.grad[i] = r() * 2 - 1;
    }
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
    }
  }

  sample(x: number): number {
    const xi = Math.floor(x);
    const xf = x - xi;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const i0 = xi & 255;
    const i1 = (xi + 1) & 255;
    const g0 = this.grad[this.perm[i0]] * xf;
    const g1 = this.grad[this.perm[i1]] * (xf - 1);
    return (g0 + u * (g1 - g0)) * 2.0;
  }

  /** Returns [value, dValue/dx] smoothly for analytic curvature & FVD banking */
  fbmWithDeriv(x: number, octaves = 2): [number, number] {
    const eps = 0.05;
    let total = 0;
    let totalP = 0;
    let totalM = 0;
    let amp = 0.68;
    let freq = 1;
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
      total += this.sample(x * freq) * amp;
      totalP += this.sample((x + eps) * freq) * amp;
      totalM += this.sample((x - eps) * freq) * amp;
      norm += amp;
      amp *= 0.42;
      freq *= 2.03;
    }
    const v = total / norm;
    const dv = (totalP - totalM) / (2 * eps * norm);
    return [v, dv];
  }
}

function basisFromHPB(
  heading: number,
  pitch: number,
  bank: number,
  out: THREE.Quaternion,
  qH: THREE.Quaternion,
  qP: THREE.Quaternion,
  qR: THREE.Quaternion,
): THREE.Quaternion {
  qH.setFromAxisAngle(Y_AXIS, heading);
  qP.setFromAxisAngle(X_AXIS, pitch);
  qR.setFromAxisAngle(Z_AXIS, bank);
  return out.copy(qH).multiply(qP).multiply(qR).normalize();
}

function physicalSpeedAt(y: number, refSpeed: number): number {
  const dy = THREE.MathUtils.clamp(y, -55, 130);
  const v2 = refSpeed * refSpeed - 2 * GRAVITY * dy * 0.76;
  return THREE.MathUtils.clamp(Math.sqrt(Math.max(14.5 * 14.5, v2)), 14.5, 38);
}

/**
 * Analytic Force-Vector Design (FVD) bank solver from smooth curvature rates:
 *   kappaHoriz = cos(pitch) * dHeading/ds
 *   kappaVert  = dPitch/ds
 * Centripetal accelerations: aLat = v^2 * kappaHoriz, aVert = v^2 * kappaVert + g * cos(pitch).
 * Exact zero-lateral-G bank angle satisfies tan(bank) = aLat / aVert.
 */
function fvdBankFromRates(
  vPhys: number,
  pitch: number,
  dHeadingDs: number,
  dPitchDs: number,
  maxBank = 1.32,
): number {
  const aLat = vPhys * vPhys * Math.cos(pitch) * dHeadingDs;
  const aVert = vPhys * vPhys * dPitchDs + GRAVITY * Math.cos(pitch);
  const raw = Math.atan2(aLat, Math.max(2.5, aVert));
  return THREE.MathUtils.clamp(raw, -maxBank, maxBank);
}

function hashSeed(seed: number): number {
  let h = seed | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = h ^ (h >>> 16);
  return h >>> 0;
}

function pickWeightedElement(
  weights: ArchetypeSpec['weights'],
  lastKind: ElementKind,
  lastInversionAge: number,
  curY: number,
  r: () => number,
): Exclude<ElementKind, 'launch'> {
  const entries = (Object.entries(weights) as [Exclude<ElementKind, 'launch'>, number][]).map(
    ([kind, baseW]) => {
      let w = baseW;
      if (kind === lastKind && kind !== 'curve' && kind !== 'hills') {
        w *= 0.16;
      }
      if ((kind === 'loop' || kind === 'corkscrew' || kind === 'roll') && lastInversionAge < 2) {
        w *= 0.25;
      }
      if (kind === 'tophat' && curY > 45) {
        w *= 0.12;
      }
      if ((kind === 'helix' || kind === 'curve' || kind === 'serpent') && curY > 45) {
        w *= 1.5;
      }
      return [kind, Math.max(0, w)] as const;
    },
  );

  let sum = 0;
  for (const [, w] of entries) sum += w;
  if (sum <= 0) return 'curve';

  let t = r() * sum;
  for (const [kind, w] of entries) {
    t -= w;
    if (t <= 0) return kind;
  }
  return 'curve';
}

function synthesizeSequence(
  seed: number,
  attempt: number,
  targetLength: number,
): { spec: ArchetypeSpec; seq: GeneratedElement[] } {
  const mixedSeed = (hashSeed(seed) + Math.imul(attempt, 1013904223)) >>> 0;
  const r = rng(mixedSeed);
  const archIdx = hashSeed(seed) % ARCHETYPES.length;
  const spec = ARCHETYPES[archIdx];

  const desiredTotal = targetLength * spec.lengthScale + (r() - 0.5) * 140;
  const seq: GeneratedElement[] = [];

  // Opening section: varies meaningfully across seeds
  const openRoll = r();
  let curPitch = 0;
  let curY = 0;
  let curHeading = 0;

  if (openRoll < 0.34) {
    const len = 56 + Math.round(r() * 24);
    const pt = (r() - 0.45) * 0.12;
    seq.push({ kind: 'launch', len, pitchTarget: pt, noiseAmp: 0.012, label: 'Launch Straight' });
    curY += len * Math.sin((curPitch + pt) * 0.5);
    curPitch = pt;
  } else if (openRoll < 0.68) {
    const len = 76 + Math.round(r() * 26);
    const yaw = (r() < 0.5 ? 1 : -1) * (0.45 + r() * 0.45);
    const pt = 0.05 + r() * 0.1;
    seq.push({ kind: 'curve', len, yaw, pitchTarget: pt, noiseAmp: 0.015, label: 'Launch Sweep' });
    curHeading += yaw;
    curY += len * Math.sin((curPitch + pt) * 0.5);
    curPitch = pt;
  } else {
    const len = 88 + Math.round(r() * 26);
    const drift = (r() - 0.5) * 0.5;
    seq.push({
      kind: 'serpent',
      len,
      yawAmp: 0.25 + r() * 0.2,
      pitchAmp: 0.12 + r() * 0.07,
      driftYaw: drift,
      freq: 1.5,
      label: 'Canyon Lead-In',
    });
    curHeading += drift;
    curPitch = 0;
  }

  let estLen = seq[0].len;
  let lastKind: ElementKind = seq[0].kind;
  let invAge = 2;
  let turnBias = r() < 0.5 ? 1 : -1;

  while (estLen < desiredTotal) {
    const kind = pickWeightedElement(spec.weights, lastKind, invAge, curY, r);
    lastKind = kind;
    invAge = kind === 'loop' || kind === 'corkscrew' || kind === 'roll' ? 0 : invAge + 1;

    // Spatial spread heuristic: alternate turns gently to avoid tight self-coiling
    if (Math.abs(curHeading) > 3.2) {
      turnBias = curHeading > 0 ? -1 : 1;
    } else if (r() < 0.62) {
      turnBias = -turnBias;
    }

    // Target altitude envelope stays scenic within [-28m, +52m] baseline
    const desiredAltPitch =
      curY > 40
        ? -0.18 - r() * 0.14
        : curY > 20
          ? -0.06 - r() * 0.12
          : curY < -18
            ? 0.14 + r() * 0.14
            : (r() - 0.48) * 0.22;

    if (kind === 'curve') {
      const sharp = r() < 0.45;
      const len = sharp ? 88 + Math.round(r() * 32) : 118 + Math.round(r() * 48);
      // Max instantaneous yaw rate <= 2*yaw/len <= 0.032 rad/m for comfortable G & bank bounds
      const maxYawForLen = len * 0.0155;
      const mag = Math.min(maxYawForLen, sharp ? 1.05 + r() * 0.72 : 0.72 + r() * 0.88);
      const yaw = turnBias * mag;
      const pt = THREE.MathUtils.clamp(desiredAltPitch, -0.32, 0.32);
      seq.push({
        kind: 'curve',
        len,
        yaw,
        pitchTarget: pt,
        noiseAmp: 0.015 + r() * 0.018,
        label: sharp ? 'Whip Turn' : 'Sweeping Turn',
      });
      estLen += len;
      curHeading += yaw;
      curY += len * Math.sin((curPitch + pt) * 0.5);
      curPitch = pt;
    } else if (kind === 'helix') {
      const len = 175 + Math.round(r() * 55);
      const maxYawForLen = len * 0.016;
      const yaw = turnBias * Math.min(maxYawForLen, 2.5 + r() * 1.25);
      const pt =
        curY > 18 ? -(0.14 + r() * 0.1) : curY < -12 ? 0.12 + r() * 0.1 : (r() < 0.55 ? -1 : 1) * 0.13;
      seq.push({
        kind: 'helix',
        len,
        yaw,
        pitchTarget: pt,
        label: pt < 0 ? 'Diving Helix' : 'Ascending Helix',
      });
      estLen += len;
      curHeading += yaw;
      curY += len * Math.sin((curPitch + pt) * 0.5);
      curPitch = pt;
    } else if (kind === 'scurve') {
      const cycles = r() < 0.65 ? 1 : 1.5;
      const len = Math.round(132 + cycles * 38 + r() * 24);
      const yawAmp = (0.34 + r() * 0.18) * turnBias;
      const pt = THREE.MathUtils.clamp(desiredAltPitch * 0.7, -0.26, 0.26);
      seq.push({
        kind: 'scurve',
        len,
        yawAmp,
        cycles,
        pitchTarget: pt,
        label: 'S-Curve Chicane',
      });
      estLen += len;
      curY += len * Math.sin((curPitch + pt) * 0.5);
      curPitch = pt;
    } else if (kind === 'hills') {
      // Smoothly level pitch before entering airtime hills if needed
      if (Math.abs(curPitch) > 0.12) {
        const transLen = 48;
        seq.push({ kind: 'launch', len: transLen, pitchTarget: 0, noiseAmp: 0.008, label: 'Valley Transition' });
        estLen += transLen;
        curY += transLen * Math.sin(curPitch * 0.5);
        curPitch = 0;
      }
      const cycles = 2 + Math.floor(r() * 2); // 2 or 3 hills
      const len = Math.round(cycles * (88 + r() * 22));
      const ampPitch = 0.33 + r() * 0.18;
      seq.push({
        kind: 'hills',
        len,
        cycles,
        ampPitch,
        noiseAmp: 0.02 + r() * 0.025,
        label: cycles >= 3 ? 'Bunny-Hop Run' : 'Camelback Hills',
      });
      estLen += len;
    } else if (kind === 'tophat') {
      if (Math.abs(curPitch) > 0.08) {
        const transLen = 48;
        seq.push({ kind: 'launch', len: transLen, pitchTarget: 0, noiseAmp: 0.008, label: 'Launch Track' });
        estLen += transLen;
        curY += transLen * Math.sin(curPitch * 0.5);
        curPitch = 0;
      }
      const len = 204 + Math.round(r() * 34);
      const maxPitch = 1.06 + r() * 0.2;
      const twistYaw = r() < 0.35 ? turnBias * (0.1 + r() * 0.12) : 0;
      seq.push({
        kind: 'tophat',
        len,
        maxPitch,
        twistYaw,
        label: twistYaw !== 0 ? 'Twisted Top Hat' : 'Top Hat Spire',
      });
      estLen += len;
      curHeading += twistYaw;
    } else if (kind === 'loop') {
      if (Math.abs(curPitch) > 0.08) {
        const transLen = 48;
        seq.push({ kind: 'launch', len: transLen, pitchTarget: 0, noiseAmp: 0.008, label: 'Loop Entry' });
        estLen += transLen;
        curY += transLen * Math.sin(curPitch * 0.5);
        curPitch = 0;
      }
      const len = 158 + Math.round(r() * 22);
      const lateralOffset = turnBias * (19.5 + r() * 4);
      seq.push({
        kind: 'loop',
        len,
        lateralOffset,
        label: 'Clothoid Loop',
      });
      estLen += len;
    } else if (kind === 'corkscrew') {
      if (Math.abs(curPitch) > 0.08) {
        const transLen = 48;
        seq.push({ kind: 'launch', len: transLen, pitchTarget: 0, noiseAmp: 0.008, label: 'Corkscrew Entry' });
        estLen += transLen;
        curY += transLen * Math.sin(curPitch * 0.5);
        curPitch = 0;
      }
      const len = 148 + Math.round(r() * 26);
      const yaw = turnBias * (1.55 + r() * 0.65);
      const lateralDrift = turnBias * (15 + r() * 7);
      seq.push({
        kind: 'corkscrew',
        len,
        yaw,
        lateralDrift,
        label: 'Corkscrew Inversion',
      });
      estLen += len;
      curHeading += yaw;
    } else if (kind === 'roll') {
      if (Math.abs(curPitch) > 0.08) {
        const transLen = 44;
        seq.push({ kind: 'launch', len: transLen, pitchTarget: 0, noiseAmp: 0.008, label: 'Roll Entry' });
        estLen += transLen;
        curY += transLen * Math.sin(curPitch * 0.5);
        curPitch = 0;
      }
      const len = 104 + Math.round(r() * 26);
      const archPitch = r() < 0.6 ? 0.2 + r() * 0.12 : 0;
      seq.push({
        kind: 'roll',
        len,
        turns: turnBias,
        archPitch,
        label: archPitch > 0 ? 'Zero-G Roll' : 'Heartline Roll',
      });
      estLen += len;
    } else {
      const len = 136 + Math.round(r() * 52);
      const driftYaw = turnBias * (0.45 + r() * 0.75);
      seq.push({
        kind: 'serpent',
        len,
        yawAmp: 0.36 + r() * 0.24,
        pitchAmp: 0.18 + r() * 0.1,
        driftYaw,
        freq: 1.5 + r() * 0.8,
        label: 'Serpent Ridge',
      });
      estLen += len;
      curHeading += driftYaw;
      curPitch = 0;
    }
  }

  // Smooth brake runout back to level flight (300m tail for finish & rhythm notes)
  seq.push({
    kind: 'launch',
    len: 300,
    pitchTarget: 0,
    noiseAmp: 0.008,
    label: 'Brake Run Finale',
  });

  return { spec, seq };
}

function simulateSequence(
  seed: number,
  attempt: number,
  spec: ArchetypeSpec,
  seq: GeneratedElement[],
): { raw: RawSample[]; elementNames: string[] } {
  const perlin = new Perlin1D((seed * 73856093) ^ (attempt * 19349663));
  const rawDs = 0.4;
  const raw: RawSample[] = [];
  const elementNames: string[] = [];

  const pos = new THREE.Vector3(0, 0, 0);
  let heading = 0;
  let pitch = 0;

  const qH = new THREE.Quaternion();
  const qP = new THREE.Quaternion();
  const qR = new THREE.Quaternion();
  const qTmp = new THREE.Quaternion();
  const fVec = new THREE.Vector3();

  raw.push({
    p: pos.clone(),
    q: new THREE.Quaternion(0, 0, 0, 1),
    bank: 0,
    sec: 0,
    vPhys: spec.refSpeed,
    isRoll: false,
  });

  let noiseCursor = 0;
  let si = 0;

  for (const def of seq) {
    if (si < seq.length - 1 && def.kind !== 'launch') {
      elementNames.push(def.label);
    } else if (si === 0) {
      elementNames.push(def.label);
    }

    const n = Math.max(4, Math.round(def.len / rawDs));
    const stepLen = def.len / n;

    if (def.kind === 'launch') {
      const p0 = pitch;
      const p1 = def.pitchTarget;
      for (let k = 1; k <= n; k++) {
        const u = k / n;
        const ease = u - Math.sin(2 * Math.PI * u) / (2 * Math.PI);
        const dease = (1 - Math.cos(2 * Math.PI * u)) / def.len;
        const sinPi = Math.sin(Math.PI * u);
        const env = sinPi * sinPi;
        const denv = (Math.PI * Math.sin(2 * Math.PI * u)) / def.len;
        const [nv, dnv] = perlin.fbmWithDeriv((noiseCursor + k * stepLen) * 0.025, 2);

        pitch = THREE.MathUtils.lerp(p0, p1, ease) + nv * def.noiseAmp * env;
        const dPitchDs = (p1 - p0) * dease + (dnv * 0.025 * env + nv * denv) * def.noiseAmp;
        const vPhys = physicalSpeedAt(pos.y, spec.refSpeed);
        const bank = fvdBankFromRates(vPhys, pitch, 0, dPitchDs, 0.35);

        basisFromHPB(heading, pitch, bank, qTmp, qH, qP, qR);
        fVec.set(0, 0, -1).applyQuaternion(qTmp);
        pos.addScaledVector(fVec, stepLen);
        raw.push({
          p: pos.clone(),
          q: qTmp.clone(),
          bank,
          sec: si,
          vPhys,
          isRoll: false,
        });
      }
      pitch = p1;
    } else if (def.kind === 'curve' || def.kind === 'helix') {
      const h0 = heading;
      const p0 = pitch;
      const p1 = def.pitchTarget;
      const maxBank = def.kind === 'helix' ? 1.32 : 1.28;
      const nAmp = def.kind === 'curve' ? def.noiseAmp : 0.01;

      for (let k = 1; k <= n; k++) {
        const u = k / n;
        const ease = u - Math.sin(2 * Math.PI * u) / (2 * Math.PI);
        const dease = (1 - Math.cos(2 * Math.PI * u)) / def.len;
        const sinPi = Math.sin(Math.PI * u);
        const env = sinPi * sinPi;
        const denv = (Math.PI * Math.sin(2 * Math.PI * u)) / def.len;

        const [nYv, dNYv] = perlin.fbmWithDeriv((noiseCursor + k * stepLen) * 0.02 + 11.3, 2);
        const [nPv, dNPv] = perlin.fbmWithDeriv((noiseCursor + k * stepLen) * 0.024 + 37.1, 2);

        heading = h0 + def.yaw * ease + nYv * nAmp * env;
        pitch = THREE.MathUtils.lerp(p0, p1, ease) + nPv * nAmp * 0.65 * env;

        const dHDs = def.yaw * dease + (dNYv * 0.02 * env + nYv * denv) * nAmp;
        const dPDs = (p1 - p0) * dease + (dNPv * 0.024 * env + nPv * denv) * nAmp * 0.65;
        const vPhys = physicalSpeedAt(pos.y, spec.refSpeed);
        const bank = fvdBankFromRates(vPhys, pitch, dHDs, dPDs, maxBank);

        basisFromHPB(heading, pitch, bank, qTmp, qH, qP, qR);
        fVec.set(0, 0, -1).applyQuaternion(qTmp);
        pos.addScaledVector(fVec, stepLen);
        raw.push({
          p: pos.clone(),
          q: qTmp.clone(),
          bank,
          sec: si,
          vPhys,
          isRoll: false,
        });
      }
      heading = h0 + def.yaw;
      pitch = p1;
    } else if (def.kind === 'scurve') {
      const h0 = heading;
      const p0 = pitch;
      const p1 = def.pitchTarget;
      const w = 2 * Math.PI * def.cycles;
      for (let k = 1; k <= n; k++) {
        const u = k / n;
        const ease = u - Math.sin(2 * Math.PI * u) / (2 * Math.PI);
        const dease = (1 - Math.cos(2 * Math.PI * u)) / def.len;
        const sinPi = Math.sin(Math.PI * u);
        const env = sinPi * sinPi;
        const denvDu = Math.PI * Math.sin(2 * Math.PI * u);
        const wave = Math.sin(w * u);
        const dwaveDu = w * Math.cos(w * u);

        heading = h0 + def.yawAmp * env * wave;
        pitch = THREE.MathUtils.lerp(p0, p1, ease);

        const dHDs = (def.yawAmp * (denvDu * wave + env * dwaveDu)) / def.len;
        const dPDs = (p1 - p0) * dease;
        const vPhys = physicalSpeedAt(pos.y, spec.refSpeed);
        const bank = fvdBankFromRates(vPhys, pitch, dHDs, dPDs, 1.14);

        basisFromHPB(heading, pitch, bank, qTmp, qH, qP, qR);
        fVec.set(0, 0, -1).applyQuaternion(qTmp);
        pos.addScaledVector(fVec, stepLen);
        raw.push({
          p: pos.clone(),
          q: qTmp.clone(),
          bank,
          sec: si,
          vPhys,
          isRoll: false,
        });
      }
      heading = h0;
      pitch = p1;
    } else if (def.kind === 'hills') {
      const p0 = pitch;
      const h0 = heading;
      const w = 2 * Math.PI * def.cycles;
      for (let k = 1; k <= n; k++) {
        const u = k / n;
        const sinPi = Math.sin(Math.PI * u);
        const env = sinPi * sinPi;
        const denvDu = Math.PI * Math.sin(2 * Math.PI * u);
        const wave = Math.sin(w * u);
        const dwaveDu = w * Math.cos(w * u);

        const [nPv, dNPv] = perlin.fbmWithDeriv((noiseCursor + k * stepLen) * 0.018 + 5.7, 2);
        const [nYv, dNYv] = perlin.fbmWithDeriv((noiseCursor + k * stepLen) * 0.014 + 19.4, 2);

        pitch = THREE.MathUtils.clamp(
          p0 + def.ampPitch * env * wave + nPv * def.noiseAmp * env,
          -0.75,
          0.75,
        );
        heading = h0 + nYv * 0.14 * env;

        const dPDs =
          (def.ampPitch * (denvDu * wave + env * dwaveDu)) / def.len +
          (dNPv * 0.018 * env + (nPv * denvDu) / def.len) * def.noiseAmp;
        const dHDs = (dNYv * 0.014 * env + (nYv * denvDu) / def.len) * 0.14;
        const vPhys = physicalSpeedAt(pos.y, spec.refSpeed);
        const bank = fvdBankFromRates(vPhys, pitch, dHDs, dPDs, 0.55);

        basisFromHPB(heading, pitch, bank, qTmp, qH, qP, qR);
        fVec.set(0, 0, -1).applyQuaternion(qTmp);
        pos.addScaledVector(fVec, stepLen);
        raw.push({
          p: pos.clone(),
          q: qTmp.clone(),
          bank,
          sec: si,
          vPhys,
          isRoll: false,
        });
      }
      heading = h0;
      pitch = p0;
    } else if (def.kind === 'serpent') {
      const h0 = heading;
      const p0 = pitch;
      for (let k = 1; k <= n; k++) {
        const u = k / n;
        const ease = u - Math.sin(2 * Math.PI * u) / (2 * Math.PI);
        const dease = (1 - Math.cos(2 * Math.PI * u)) / def.len;
        const sinPi = Math.sin(Math.PI * u);
        const env = sinPi * sinPi;
        const denv = (Math.PI * Math.sin(2 * Math.PI * u)) / def.len;
        const nxFreq = 0.011 * def.freq;
        const nx = (noiseCursor + k * stepLen) * nxFreq;

        const [nYv, dNYv] = perlin.fbmWithDeriv(nx + 3.1, 2);
        const [nPv, dNPv] = perlin.fbmWithDeriv(nx + 41.7, 2);

        heading = h0 + def.driftYaw * ease + nYv * def.yawAmp * env;
        pitch = THREE.MathUtils.clamp(p0 * (1 - ease) + nPv * def.pitchAmp * env, -0.58, 0.58);

        const dHDs = def.driftYaw * dease + (dNYv * nxFreq * env + nYv * denv) * def.yawAmp;
        const dPDs = -p0 * dease + (dNPv * nxFreq * env + nPv * denv) * def.pitchAmp;
        const vPhys = physicalSpeedAt(pos.y, spec.refSpeed);
        const bank = fvdBankFromRates(vPhys, pitch, dHDs, dPDs, 1.12);

        basisFromHPB(heading, pitch, bank, qTmp, qH, qP, qR);
        fVec.set(0, 0, -1).applyQuaternion(qTmp);
        pos.addScaledVector(fVec, stepLen);
        raw.push({
          p: pos.clone(),
          q: qTmp.clone(),
          bank,
          sec: si,
          vPhys,
          isRoll: false,
        });
      }
      heading = h0 + def.driftYaw;
      pitch = 0;
    } else if (def.kind === 'tophat') {
      const h0 = heading;
      const q0 = basisFromHPB(heading, pitch, 0, qTmp, qH, qP, qR).clone();
      const F0 = new THREE.Vector3(0, 0, -1).applyQuaternion(q0).normalize();
      const R0 = new THREE.Vector3(1, 0, 0).applyQuaternion(q0).normalize();
      const U0 = new THREE.Vector3(0, 1, 0).applyQuaternion(q0).normalize();
      const pStart = pos.clone();

      const T = new THREE.Vector3();
      const U = new THREE.Vector3();
      const R = new THREE.Vector3();
      const B = new THREE.Vector3();
      const mat = new THREE.Matrix4();
      const curF = new THREE.Vector3();
      let lf = 0;
      let lr = 0;
      let lu = 0;

      for (let k = 1; k <= n; k++) {
        const u = (k - 0.5) / n;
        const sinPi = Math.sin(Math.PI * u);
        const rawS = (sinPi * sinPi * Math.sin(2 * Math.PI * u)) / 0.649519;
        const theta = def.maxPitch * rawS;
        const yawRel = def.twistYaw * (u - Math.sin(2 * Math.PI * u) / (2 * Math.PI));

        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const cosY = Math.cos(yawRel);
        const sinY = Math.sin(yawRel);

        lf += cosT * cosY * stepLen;
        lr += -cosT * sinY * stepLen;
        lu += sinT * stepLen;

        curF.copy(F0).multiplyScalar(cosY).addScaledVector(R0, -sinY).normalize();
        R.copy(R0).multiplyScalar(cosY).addScaledVector(F0, sinY).normalize();
        T.set(0, 0, 0).addScaledVector(curF, cosT).addScaledVector(U0, sinT).normalize();
        U.set(0, 0, 0).addScaledVector(curF, -sinT).addScaledVector(U0, cosT).normalize();
        B.copy(T).negate();
        mat.makeBasis(R, U, B);
        qTmp.setFromRotationMatrix(mat).normalize();

        pos
          .copy(pStart)
          .addScaledVector(F0, lf)
          .addScaledVector(R0, lr)
          .addScaledVector(U0, lu);
        raw.push({
          p: pos.clone(),
          q: qTmp.clone(),
          bank: 0,
          sec: si,
          vPhys: physicalSpeedAt(pos.y, spec.refSpeed + 3),
          isRoll: false,
        });
      }
      heading = h0 + def.twistYaw;
    } else if (def.kind === 'loop') {
      const q0 = basisFromHPB(heading, pitch, 0, qTmp, qH, qP, qR).clone();
      const F0 = new THREE.Vector3(0, 0, -1).applyQuaternion(q0).normalize();
      const R0 = new THREE.Vector3(1, 0, 0).applyQuaternion(q0).normalize();
      const U0 = new THREE.Vector3(0, 1, 0).applyQuaternion(q0).normalize();
      const pStart = pos.clone();

      const localPts: THREE.Vector3[] = [new THREE.Vector3(0, 0, 0)];
      let lf = 0;
      let lu = 0;
      let lr = 0;
      for (let k = 1; k <= n; k++) {
        const uMid = (k - 0.5) / n;
        const theta = 2 * Math.PI * (uMid - Math.sin(2 * Math.PI * uMid) / (2 * Math.PI));
        lf += Math.cos(theta) * stepLen;
        lu += Math.sin(theta) * stepLen;
        const latDeriv = def.lateralOffset * 30 * uMid * uMid * (1 - uMid) * (1 - uMid);
        lr += latDeriv / n;
        localPts.push(new THREE.Vector3(lf, lu, lr));
      }

      const T = new THREE.Vector3();
      const Uideal = new THREE.Vector3();
      const Rbase = new THREE.Vector3();
      const Ubase = new THREE.Vector3();
      const Bvec = new THREE.Vector3();
      const mat = new THREE.Matrix4();

      const Tprev = F0.clone();
      const dTloop = new THREE.Vector3();
      const fSeatLoop = new THREE.Vector3();
      let smoothLoopBank = 0;

      for (let k = 1; k <= n; k++) {
        const u = k / n;
        const a = localPts[k - 1];
        const b = localPts[k];

        const w0 = pStart
          .clone()
          .addScaledVector(F0, a.x)
          .addScaledVector(U0, a.y)
          .addScaledVector(R0, a.z);
        const w1 = pStart
          .clone()
          .addScaledVector(F0, b.x)
          .addScaledVector(U0, b.y)
          .addScaledVector(R0, b.z);

        T.subVectors(w1, w0).normalize();
        const theta = 2 * Math.PI * (u - Math.sin(2 * Math.PI * u) / (2 * Math.PI));
        Uideal.set(0, 0, 0).addScaledVector(F0, -Math.sin(theta)).addScaledVector(U0, Math.cos(theta));

        Rbase.crossVectors(T, Uideal).normalize();
        Ubase.crossVectors(Rbase, T).normalize();
        Bvec.copy(T).negate();

        const vPhys = physicalSpeedAt(w1.y, spec.refSpeed + 2);
        dTloop.subVectors(T, Tprev).divideScalar(stepLen);
        Tprev.copy(T);
        fSeatLoop.copy(dTloop).multiplyScalar(vPhys * vPhys);
        fSeatLoop.y += GRAVITY;
        const rawLoopBank = Math.atan2(
          -fSeatLoop.dot(Rbase),
          Math.max(8, fSeatLoop.dot(Ubase)),
        );
        const targetLoopBank = THREE.MathUtils.clamp(rawLoopBank, -0.45, 0.45);
        smoothLoopBank += (targetLoopBank - smoothLoopBank) * 0.25;

        mat.makeBasis(Rbase, Ubase, Bvec);
        qTmp.setFromRotationMatrix(mat);
        qR.setFromAxisAngle(Z_AXIS, smoothLoopBank);
        qTmp.multiply(qR).normalize();

        pos.copy(w1);
        raw.push({
          p: pos.clone(),
          q: qTmp.clone(),
          bank: smoothLoopBank,
          sec: si,
          vPhys,
          isRoll: false,
        });
      }
    } else if (def.kind === 'corkscrew') {
      const h0 = heading;
      const q0 = basisFromHPB(heading, pitch, 0, qTmp, qH, qP, qR).clone();
      const F0 = new THREE.Vector3(0, 0, -1).applyQuaternion(q0).normalize();
      const R0 = new THREE.Vector3(1, 0, 0).applyQuaternion(q0).normalize();
      const U0 = new THREE.Vector3(0, 1, 0).applyQuaternion(q0).normalize();
      const pStart = pos.clone();

      const localPts: THREE.Vector3[] = [new THREE.Vector3(0, 0, 0)];
      let lx = 0;
      let ly = 0;
      let lz = 0;

      for (let k = 1; k <= n; k++) {
        const uMid = (k - 0.5) / n;
        const ease = uMid - Math.sin(2 * Math.PI * uMid) / (2 * Math.PI);
        const theta = 2 * Math.PI * ease;
        const yawRel = def.yaw * ease;
        const latDriftDeriv = def.lateralDrift * 30 * uMid * uMid * (1 - uMid) * (1 - uMid);

        lx += Math.cos(yawRel) * Math.cos(theta) * stepLen;
        lz += -Math.sin(yawRel) * Math.cos(theta) * stepLen + latDriftDeriv / n;
        ly += Math.sin(theta) * stepLen;
        localPts.push(new THREE.Vector3(lx, ly, lz));
      }

      const T = new THREE.Vector3();
      const Fhor = new THREE.Vector3();
      const Uideal = new THREE.Vector3();
      const Rbase = new THREE.Vector3();
      const Ubase = new THREE.Vector3();
      const Bvec = new THREE.Vector3();
      const mat = new THREE.Matrix4();

      for (let k = 1; k <= n; k++) {
        const u = k / n;
        const a = localPts[k - 1];
        const b = localPts[k];

        const w0 = pStart
          .clone()
          .addScaledVector(F0, a.x)
          .addScaledVector(U0, a.y)
          .addScaledVector(R0, a.z);
        const w1 = pStart
          .clone()
          .addScaledVector(F0, b.x)
          .addScaledVector(U0, b.y)
          .addScaledVector(R0, b.z);

        T.subVectors(w1, w0).normalize();
        const ease = u - Math.sin(2 * Math.PI * u) / (2 * Math.PI);
        const theta = 2 * Math.PI * ease;
        const yawRel = def.yaw * ease;

        Fhor
          .copy(F0)
          .multiplyScalar(Math.cos(yawRel))
          .addScaledVector(R0, -Math.sin(yawRel))
          .normalize();
        Uideal
          .set(0, 0, 0)
          .addScaledVector(Fhor, -Math.sin(theta))
          .addScaledVector(U0, Math.cos(theta))
          .normalize();

        Rbase.crossVectors(T, Uideal).normalize();
        Ubase.crossVectors(Rbase, T).normalize();
        Bvec.copy(T).negate();

        mat.makeBasis(Rbase, Ubase, Bvec);
        qTmp.setFromRotationMatrix(mat).normalize();

        pos.copy(w1);
        raw.push({
          p: pos.clone(),
          q: qTmp.clone(),
          bank: theta,
          sec: si,
          vPhys: physicalSpeedAt(pos.y, spec.refSpeed + 2),
          isRoll: true,
        });
      }
      heading = h0 + def.yaw;
    } else {
      const p0 = pitch;
      const totalRoll = def.turns * Math.PI * 2;
      for (let k = 1; k <= n; k++) {
        const u = k / n;
        const ease = u - Math.sin(2 * Math.PI * u) / (2 * Math.PI);
        const roll = totalRoll * ease;
        const sinPi = Math.sin(Math.PI * u);
        const arch = def.archPitch * Math.sin(2 * Math.PI * u) * sinPi * sinPi;
        pitch = THREE.MathUtils.clamp(p0 + arch, -0.5, 0.5);

        basisFromHPB(heading, pitch, roll, qTmp, qH, qP, qR);
        fVec.set(0, 0, -1).applyQuaternion(qTmp);
        pos.addScaledVector(fVec, stepLen);
        raw.push({
          p: pos.clone(),
          q: qTmp.clone(),
          bank: roll,
          sec: si,
          vPhys: physicalSpeedAt(pos.y, spec.refSpeed),
          isRoll: true,
        });
      }
      pitch = p0;
    }

    noiseCursor += def.len;
    si++;
  }

  return { raw, elementNames };
}

function resampleAndValidate(
  seed: number,
  spec: ArchetypeSpec,
  raw: RawSample[],
  elementNames: string[],
): GeneratedTrackData {
  const ds = 0.8;
  const cumS = new Float64Array(raw.length);
  for (let i = 1; i < raw.length; i++) {
    cumS[i] = cumS[i - 1] + raw[i].p.distanceTo(raw[i - 1].p);
  }
  const totalArc = cumS[raw.length - 1];
  const count = Math.floor(totalArc / ds) + 1;

  const P = new Float32Array(count * 3);
  const Qa = new Float32Array(count * 4);
  const Bank = new Float32Array(count);
  const SC = new Uint16Array(count);
  const VPhys = new Float32Array(count);
  const IsRoll = new Uint8Array(count);

  let ri = 0;
  const prevQ = new THREE.Quaternion(0, 0, 0, 1);
  const qTmp = new THREE.Quaternion();
  const fVec = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    const targetS = i * ds;
    while (ri < raw.length - 2 && cumS[ri + 1] < targetS) {
      ri++;
    }
    const segStart = cumS[ri];
    const segEnd = cumS[ri + 1];
    const alpha =
      segEnd > segStart ? THREE.MathUtils.clamp((targetS - segStart) / (segEnd - segStart), 0, 1) : 0;

    const a = raw[ri];
    const b = raw[ri + 1];
    fVec.lerpVectors(a.p, b.p, alpha);
    P[i * 3] = fVec.x;
    P[i * 3 + 1] = fVec.y;
    P[i * 3 + 2] = fVec.z;

    qTmp.copy(a.q).slerp(b.q, alpha).normalize();
    if (i > 0 && prevQ.dot(qTmp) < 0) {
      qTmp.set(-qTmp.x, -qTmp.y, -qTmp.z, -qTmp.w);
    }
    prevQ.copy(qTmp);

    Qa[i * 4] = qTmp.x;
    Qa[i * 4 + 1] = qTmp.y;
    Qa[i * 4 + 2] = qTmp.z;
    Qa[i * 4 + 3] = qTmp.w;

    Bank[i] = THREE.MathUtils.lerp(a.bank, b.bank, alpha);
    SC[i] = alpha < 0.5 ? a.sec : b.sec;
    VPhys[i] = THREE.MathUtils.lerp(a.vPhys, b.vPhys, alpha);
    IsRoll[i] = a.isRoll || b.isRoll ? 1 : 0;
  }

  let minY = 1e9;
  let maxY = -1e9;
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < count; i++) {
    const y = P[i * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    sx += P[i * 3];
    sz += P[i * 3 + 2];
  }
  const center = new THREE.Vector3(sx / count, 0, sz / count);

  let minD2 = 1e9;
  const skip = Math.ceil(24 / ds);
  for (let i = 0; i < count; i += 2) {
    const ax = P[i * 3];
    const ay = P[i * 3 + 1];
    const az = P[i * 3 + 2];
    for (let j = i + skip; j < count; j += 2) {
      const dx = ax - P[j * 3];
      const dy = ay - P[j * 3 + 1];
      const dz = az - P[j * 3 + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < minD2) minD2 = d2;
    }
  }
  const minClearance = Math.sqrt(minD2);

  let minVerticalG = 99;
  let maxVerticalG = -99;
  let maxLateralG = 0;
  let maxJerk = 0;
  let maxBankDeg = 0;
  let continuityMaxAngleDeg = 0;

  const tPrev = new THREE.Vector3();
  const tNext = new THREE.Vector3();
  const dT = new THREE.Vector3();
  const aFelt = new THREE.Vector3();
  const prevAFelt = new THREE.Vector3();
  const uVec = new THREE.Vector3();
  const rVec = new THREE.Vector3();
  const qSample = new THREE.Quaternion();

  let hasPrevFelt = false;
  for (let i = 1; i < count - 1; i++) {
    tPrev.set(
      P[i * 3] - P[(i - 1) * 3],
      P[i * 3 + 1] - P[(i - 1) * 3 + 1],
      P[i * 3 + 2] - P[(i - 1) * 3 + 2],
    ).normalize();
    tNext.set(
      P[(i + 1) * 3] - P[i * 3],
      P[(i + 1) * 3 + 1] - P[i * 3 + 1],
      P[(i + 1) * 3 + 2] - P[i * 3 + 2],
    ).normalize();

    const stepAngleDeg = THREE.MathUtils.radToDeg(
      Math.acos(THREE.MathUtils.clamp(tPrev.dot(tNext), -1, 1)),
    );
    if (stepAngleDeg > continuityMaxAngleDeg) continuityMaxAngleDeg = stepAngleDeg;

    qSample.fromArray(Qa, i * 4);
    rVec.set(1, 0, 0).applyQuaternion(qSample).normalize();
    uVec.set(0, 1, 0).applyQuaternion(qSample).normalize();

    dT.subVectors(tNext, tPrev).divideScalar(ds);
    const v = VPhys[i];
    aFelt.copy(dT).multiplyScalar(v * v);
    aFelt.y += GRAVITY;

    const gVert = aFelt.dot(uVec) / GRAVITY;
    const gLat = Math.abs(aFelt.dot(rVec) / GRAVITY);

    if (gVert < minVerticalG) minVerticalG = gVert;
    if (gVert > maxVerticalG) maxVerticalG = gVert;
    if (!IsRoll[i] && gLat > maxLateralG) maxLateralG = gLat;

    const bankDeg = Math.abs(THREE.MathUtils.radToDeg(Bank[i]));
    if (!IsRoll[i] && bankDeg > maxBankDeg) maxBankDeg = bankDeg;

    if (hasPrevFelt) {
      const dt = ds / v;
      const jerk = aFelt.distanceTo(prevAFelt) / Math.max(1e-3, dt);
      if (jerk > maxJerk) maxJerk = jerk;
    }
    prevAFelt.copy(aFelt);
    hasPrevFelt = true;
  }

  let inversionCount = 0;
  let hillCount = 0;
  let turnCount = 0;
  for (const name of elementNames) {
    if (/Loop|Corkscrew|Roll/i.test(name)) inversionCount++;
    else if (/Hill|Bunny|Serpent|Top Hat/i.test(name)) hillCount++;
    else if (/Turn|Helix|Chicane/i.test(name)) turnCount++;
  }

  const valid =
    minClearance >= MIN_CLEARANCE_M &&
    maxVerticalG <= MAX_VERTICAL_G &&
    minVerticalG >= MIN_VERTICAL_G &&
    maxLateralG <= MAX_LATERAL_G &&
    maxJerk <= MAX_JERK_MPS3 &&
    continuityMaxAngleDeg <= 4.0 &&
    minY >= -110 &&
    maxY <= 190;

  return {
    N: count,
    ds,
    P,
    Qa,
    Bank,
    SC,
    length: (count - 1) * ds,
    minY,
    maxY,
    minClearance,
    center,
    report: {
      seed,
      archetypeId: spec.id,
      archetypeName: spec.name,
      archetypeDesc: spec.desc,
      totalLength: Math.round((count - 1) * ds),
      segmentCount: elementNames.length,
      elements: elementNames,
      minY: Number(minY.toFixed(1)),
      maxY: Number(maxY.toFixed(1)),
      elevationSpan: Number((maxY - minY).toFixed(1)),
      minVerticalG: Number(minVerticalG.toFixed(2)),
      maxVerticalG: Number(maxVerticalG.toFixed(2)),
      maxLateralG: Number(maxLateralG.toFixed(2)),
      maxJerk: Number(maxJerk.toFixed(1)),
      maxBankDeg: Number(maxBankDeg.toFixed(1)),
      inversionCount,
      hillCount,
      turnCount,
      minClearance: Number(minClearance.toFixed(1)),
      continuityMaxAngleDeg: Number(continuityMaxAngleDeg.toFixed(2)),
      valid,
    },
  };
}

export function generateCoasterTrack(seed: number, targetLength = 2000): GeneratedTrackData {
  const cleanSeed = Math.max(1, Math.abs(Math.floor(seed)) || 1);
  let best: GeneratedTrackData | null = null;
  let bestScore = -1e9;

  const maxAttempts = 32;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { spec, seq } = synthesizeSequence(cleanSeed, attempt, targetLength);
    const { raw, elementNames } = simulateSequence(cleanSeed, attempt, spec, seq);
    const data = resampleAndValidate(cleanSeed, spec, raw, elementNames);

    if (data.report.valid) {
      return data;
    }

    const r = data.report;
    const score =
      Math.min(r.minClearance, 25) * 4 -
      Math.max(0, r.maxVerticalG - MAX_VERTICAL_G) * 30 -
      Math.max(0, MIN_VERTICAL_G - r.minVerticalG) * 30 -
      Math.max(0, r.maxLateralG - MAX_LATERAL_G) * 40 -
      Math.max(0, r.maxJerk - MAX_JERK_MPS3) * 1.5 -
      Math.max(0, r.maxY - 190) * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = data;
    }
  }

  return best!;
}
