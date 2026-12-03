import * as THREE from 'three';
import type { AudioTrajectoryTuning } from './AudioTrajectoryAdapter';

export type Difficulty = 'easy' | 'normal' | 'hard';

export interface GameConfig {
  bpm: number;
  speed: number;
  reveal: number;
  lead: number;
  beats: number;
  lives: number;
  pad: number;
  eye: number;
  look: number;
  laneW: number;
  diff: Difficulty;
  win: { perfect: number; good: number };
}

export const CFG: GameConfig = {
  bpm: 106,
  speed: 22,
  reveal: 14,
  lead: 2,
  beats: 100,
  lives: 4,
  pad: 5.5,
  eye: 2.4,
  look: 6,
  laneW: 1.4,
  diff: 'normal',
  win: { perfect: 0.11, good: 0.26 },
};

export interface DifficultyTuning {
  label: string;
  desc: string;
  tempoScale: number;
  speed: number;
  off: number;
  onSkip: number;
  lives: number;
  win: { perfect: number; good: number };
}

export const DIFF: Record<Difficulty, DifficultyTuning> = {
  easy: {
    label: 'Easy',
    desc: 'Relaxed pace · 5 lives · Wide timing',
    tempoScale: 0.85,
    speed: 19,
    off: 0,
    onSkip: 0.28,
    lives: 5,
    win: { perfect: 0.14, good: 0.34 },
  },
  normal: {
    label: 'Normal',
    desc: 'Balanced pace · 4 lives · Standard timing',
    tempoScale: 1.0,
    speed: 22,
    off: 0.2,
    onSkip: 0.12,
    lives: 4,
    win: { perfect: 0.11, good: 0.26 },
  },
  hard: {
    label: 'Hard',
    desc: 'Fast pace · 3 lives · Tight timing',
    tempoScale: 1.12,
    speed: 26,
    off: 0.5,
    onSkip: 0.08,
    lives: 3,
    win: { perfect: 0.08, good: 0.18 },
  },
};

export function getDiffConfig(diff: Difficulty, baseTrackBpm = 116): GameConfig {
  const t = DIFF[diff];
  return {
    ...CFG,
    diff,
    bpm: Math.round(baseTrackBpm * t.tempoScale),
    speed: t.speed,
    lives: t.lives,
    win: { ...t.win },
  };
}

export function loadDifficulty(): Difficulty {
  try {
    const raw = localStorage.getItem('srr_diff');
    if (raw === 'easy' || raw === 'normal' || raw === 'hard') return raw;
  } catch {
    // ignore storage errors
  }
  return 'normal';
}

export function saveDifficulty(diff: Difficulty): void {
  try {
    localStorage.setItem('srr_diff', diff);
  } catch {
    // ignore storage errors
  }
}

export function loadTrackId(): string {
  try {
    const raw = localStorage.getItem('srr_track');
    if (raw) return raw;
  } catch {
    // ignore storage errors
  }
  return 'neon-overdrive';
}

export function saveTrackId(id: string): void {
  try {
    localStorage.setItem('srr_track', id);
  } catch {
    // ignore storage errors
  }
}

export function loadMusicVolume(): number {
  try {
    const raw = localStorage.getItem('srr_music_vol');
    if (raw !== null) {
      const val = Number(raw);
      if (Number.isFinite(val)) return THREE.MathUtils.clamp(val, 0, 1);
    }
  } catch {
    // ignore storage errors
  }
  return 0.75;
}

export function saveMusicVolume(vol: number): void {
  try {
    localStorage.setItem('srr_music_vol', String(THREE.MathUtils.clamp(vol, 0, 1)));
  } catch {
    // ignore storage errors
  }
}

export const COL = [0x38e8ff, 0x5b8cff, 0xb36bff, 0xff6bd6] as const;
export const CSS_COL = ['#38e8ff', '#5b8cff', '#b36bff', '#ff6bd6'] as const;
export const FREQ = [440, 523.25, 659.25, 783.99] as const;
export const ROOT = [110, 87.31, 130.81, 98] as const;
export const CH = [
  [220, 261.6, 329.6],
  [174.6, 220, 261.6],
  [261.6, 329.6, 392],
  [196, 246.9, 293.7],
] as const;

export const X_AXIS = new THREE.Vector3(1, 0, 0);
export const Y_AXIS = new THREE.Vector3(0, 1, 0);
export const Z_AXIS = new THREE.Vector3(0, 0, 1);

export function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function createGlowTexture(): THREE.CanvasTexture {
  const c = createCanvas(64, 64);
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.4, 'rgba(255,255,255,.4)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createShadedBoxGeo(w: number, h: number, d: number): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const sh = [0.58, 0.58, 1, 0.35, 0.8, 0.64];
  const c = new Float32Array(24 * 3);
  for (let f = 0; f < 6; f++) {
    const s = sh[f];
    for (let v = 0; v < 4; v++) {
      const i = (f * 4 + v) * 3;
      c[i] = s;
      c[i + 1] = s;
      c[i + 2] = s;
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}

export function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

export interface CameraAngles {
  yaw: number;
  pitch: number;
}

export function loadAngle(): CameraAngles {
  try {
    const s = JSON.parse(localStorage.getItem('srr_angle') || 'null');
    if (s && Number.isFinite(s.yaw) && Number.isFinite(s.pitch)) {
      return {
        yaw: THREE.MathUtils.clamp(s.yaw, -60, 60),
        pitch: THREE.MathUtils.clamp(s.pitch, -40, 25),
      };
    }
  } catch {
    // ignore storage errors
  }
  return { yaw: 0, pitch: -10 };
}

export function saveAngle(yaw: number, pitch: number): void {
  try {
    localStorage.setItem('srr_angle', JSON.stringify({ yaw, pitch }));
  } catch {
    // ignore storage errors
  }
}

export function loadTouchOpacity(): number {
  try {
    const raw = localStorage.getItem('srr_touch_opacity');
    if (raw !== null) {
      const val = Number(raw);
      if (Number.isFinite(val)) return THREE.MathUtils.clamp(val, 0, 1);
    }
  } catch {
    // ignore storage errors
  }
  return 0.35;
}

export function saveTouchOpacity(opacity: number): void {
  try {
    localStorage.setItem('srr_touch_opacity', String(THREE.MathUtils.clamp(opacity, 0, 1)));
  } catch {
    // ignore storage errors
  }
}

export const DEFAULT_TRACK_SEED = 4242;

export function loadTrackSeed(): number {
  try {
    const raw = localStorage.getItem('srr_track_seed');
    if (raw !== null) {
      const val = Math.floor(Number(raw));
      if (Number.isFinite(val) && val >= 1 && val <= 999999) return val;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_TRACK_SEED;
}

export function saveTrackSeed(seed: number): void {
  try {
    const clean = Math.max(1, Math.min(999999, Math.floor(seed) || DEFAULT_TRACK_SEED));
    localStorage.setItem('srr_track_seed', String(clean));
  } catch {
    // ignore storage errors
  }
}

export function randomTrackSeed(exclude?: number): number {
  let next = 1000 + Math.floor(Math.random() * 90000);
  if (exclude !== undefined && next === exclude) {
    next = ((next + 137) % 90000) + 1000;
  }
  return next;
}

export const DEFAULT_AUDIO_TUNING_CONFIG: AudioTrajectoryTuning = {
  peakSensitivity: 1.5,
  minKeyframeInterval: 0.32,
  bassDropScale: 1.25,
};

export function loadAudioTuning(): AudioTrajectoryTuning {
  try {
    const raw = JSON.parse(localStorage.getItem('srr_audio_tuning') || 'null');
    if (raw && typeof raw === 'object') {
      return {
        peakSensitivity: Number.isFinite(raw.peakSensitivity)
          ? THREE.MathUtils.clamp(Number(raw.peakSensitivity), 0.8, 2.8)
          : DEFAULT_AUDIO_TUNING_CONFIG.peakSensitivity,
        minKeyframeInterval: Number.isFinite(raw.minKeyframeInterval)
          ? THREE.MathUtils.clamp(Number(raw.minKeyframeInterval), 0.2, 0.6)
          : DEFAULT_AUDIO_TUNING_CONFIG.minKeyframeInterval,
        bassDropScale: Number.isFinite(raw.bassDropScale)
          ? THREE.MathUtils.clamp(Number(raw.bassDropScale), 0.5, 2.0)
          : DEFAULT_AUDIO_TUNING_CONFIG.bassDropScale,
      };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_AUDIO_TUNING_CONFIG };
}

export function saveAudioTuning(tuning: AudioTrajectoryTuning): void {
  try {
    localStorage.setItem(
      'srr_audio_tuning',
      JSON.stringify({
        peakSensitivity: THREE.MathUtils.clamp(tuning.peakSensitivity, 0.8, 2.8),
        minKeyframeInterval: THREE.MathUtils.clamp(tuning.minKeyframeInterval, 0.2, 0.6),
        bassDropScale: THREE.MathUtils.clamp(tuning.bassDropScale, 0.5, 2.0),
      }),
    );
  } catch {
    // ignore storage errors
  }
}
