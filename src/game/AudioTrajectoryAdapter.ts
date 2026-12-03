import * as THREE from 'three';
import type { MidiTranscriptionResult } from './AudioToMidiAMT';
import type { GeneratedTrackData, TrackPhysicsReport } from './CoasterGenerator';
import { X_AXIS, Y_AXIS, Z_AXIS } from './config';

export type AudioAnomalyKind = 'bass-drop' | 'glitch-snap' | 'silence-drop' | 'peak-surge';
export type AudioKeyframeKind = 'drop-bottom' | 'banked-helix' | 'airtime-hill' | 'snap-roll';
export type SongSectionKind = 'intro' | 'verse' | 'chorus' | 'drop';

export interface AudioTrajectoryTuning {
  /** Multiplier on local std-dev: threshold = localMean + peakSensitivity * localStdDev */
  peakSensitivity: number;
  /** Minimum cooldown window (seconds) between major structural keyframes */
  minKeyframeInterval: number;
  /** Amplitude multiplier for vertical bass drops and plunge depth */
  bassDropScale: number;
}

export const DEFAULT_AUDIO_TRAJECTORY_TUNING: AudioTrajectoryTuning = {
  peakSensitivity: 1.5,
  minKeyframeInterval: 0.32,
  bassDropScale: 1.25,
};

export interface AudioAnomalyEvent {
  time: number;
  frameIdx: number;
  kind: AudioAnomalyKind;
  intensity: number;
  centroid: number;
  stereoBias: number;
}

export interface AudioKeyframe {
  time: number;
  frameIdx: number;
  kind: AudioKeyframeKind;
  intensity: number;
  pitchNorm: number;
  pitchHz: number;
  macroEnergy: number;
  section: SongSectionKind;
  stereoBias: number;
}

export interface AudioFrameFeatures {
  time: number;
  rmsNorm: number;
  macroEnergy: number;
  section: SongSectionKind;
  subBass: number;
  percussiveFlux: number;
  adaptiveThreshold: number;
  harmonicEnergy: number;
  dominantPitchNorm: number;
  dominantPitchHz: number;
  midEnergy: number;
  highEnergy: number;
  centroid: number;
  centroidDelta: number;
  flux: number;
  stereoWidth: number;
  stereoPan: number;
  silenceFactor: number;
}

export interface AudioAnalysisResult {
  duration: number;
  hopSec: number;
  sampleRate: number;
  frames: AudioFrameFeatures[];
  anomalies: AudioAnomalyEvent[];
  keyframes: AudioKeyframe[];
  tuning: AudioTrajectoryTuning;
  avgRms: number;
  peakFlux: number;
}

export interface AudioControlPoint {
  position: THREE.Vector3;
  roll: number; // total roll in radians (FVD bank + any axial snap-roll)
  axialRoll?: number; // optional planned 2*PI axial snap-roll component
  time: number;
  speed: number;
  sec: number;
  isInversion?: boolean;
}

export interface AudioTrajectoryOutput {
  generatedTrack: GeneratedTrackData;
  controlPoints: AudioControlPoint[];
  timeSamples: Float32Array;
  sSamples: Float32Array;
  speedSamples: Float32Array;
  hopSec: number;
  duration: number;
  leadArcOffset: number;
  anomalyCount: number;
  keyframeCount: number;
  analysis: AudioAnalysisResult;
  transcription?: MidiTranscriptionResult;
}

const GRAVITY = 9.81;
const MIN_RADIUS_M = 25.0;
const MAX_CURVATURE = 1 / MIN_RADIUS_M;
const MIN_CLEARANCE_M = 15.0;
const MAX_VERTICAL_G = 4.6;
const MIN_VERTICAL_G = -1.1;
const MAX_LATERAL_G = 0.45;
const MAX_JERK_MPS3 = 48.0;

/**
 * Pure TypeScript radix-2 in-place Cooley-Tukey FFT.
 */
function fftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wLenCos = Math.cos(ang);
    const wLenSin = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wCos = 1;
      let wSin = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const o = i + j + half;
        const vRe = re[o] * wCos - im[o] * wSin;
        const vIm = re[o] * wSin + im[o] * wCos;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[o] = uRe - vRe;
        im[o] = uIm - vIm;
        const nextCos = wCos * wLenCos - wSin * wLenSin;
        wSin = wCos * wLenSin + wSin * wLenCos;
        wCos = nextCos;
      }
    }
  }
}

/**
 * Fast zero-allocation median helper using an insertion-sorted pre-allocated scratch buffer.
 */
function medianOfScratch(scratch: Float32Array, len: number): number {
  for (let i = 1; i < len; i++) {
    const key = scratch[i];
    let j = i - 1;
    while (j >= 0 && scratch[j] > key) {
      scratch[j + 1] = scratch[j];
      j--;
    }
    scratch[j + 1] = key;
  }
  const mid = len >> 1;
  return (len & 1) === 1 ? scratch[mid] : 0.5 * (scratch[mid - 1] + scratch[mid]);
}

function clampTuning(tuning?: Partial<AudioTrajectoryTuning>): AudioTrajectoryTuning {
  return {
    peakSensitivity: THREE.MathUtils.clamp(
      tuning?.peakSensitivity ?? DEFAULT_AUDIO_TRAJECTORY_TUNING.peakSensitivity,
      0.8,
      2.8,
    ),
    minKeyframeInterval: THREE.MathUtils.clamp(
      tuning?.minKeyframeInterval ?? DEFAULT_AUDIO_TRAJECTORY_TUNING.minKeyframeInterval,
      0.2,
      0.6,
    ),
    bassDropScale: THREE.MathUtils.clamp(
      tuning?.bassDropScale ?? DEFAULT_AUDIO_TRAJECTORY_TUNING.bassDropScale,
      0.5,
      2.0,
    ),
  };
}

/**
 * Universal frame-by-frame (~30ms) audio analyzer using:
 * 1. Harmonic-Percussive Separation (HPSS) & Bandpass Filtering (<140 Hz percussive vs 300 Hz–3 kHz dominant melody peak)
 * 2. Adaptive Threshold Peak-Picking (localMean + peakSensitivity * localStdDev + cooldown)
 * 3. Slow 2-second RMS Structural Section & Energy Envelope (Intro/Verse vs Chorus/Drop)
 */
export function analyzeAudioBuffer(
  buffer: AudioBuffer,
  tuning?: Partial<AudioTrajectoryTuning>,
  hopSec = 0.03,
  fftSize = 2048,
): AudioAnalysisResult {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  return analyzeChannelData(ch0, ch1, buffer.sampleRate, buffer.duration, tuning, hopSec, fftSize);
}

/**
 * Worker-safe channel-data FFT + HPSS + Adaptive Peak-Picking analyzer.
 */
export function analyzeChannelData(
  ch0: Float32Array,
  ch1: Float32Array | null,
  sampleRate: number,
  rawDuration: number,
  rawTuning?: Partial<AudioTrajectoryTuning>,
  hopSec = 0.03,
  fftSize = 2048,
): AudioAnalysisResult {
  const tuning = clampTuning(rawTuning);
  const sr = sampleRate;
  const totalSamples = ch0.length;
  const duration = Math.max(0.5, rawDuration);
  const hopSamples = Math.max(128, Math.round(hopSec * sr));
  const actualHopSec = hopSamples / sr;
  const frameCount = Math.max(4, Math.floor((totalSamples - fftSize) / hopSamples) + 1);

  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const halfBins = fftSize >> 1;
  const binFreq = sr / fftSize;

  // Strict bandpass bin boundaries:
  // Percussive stream: < 140 Hz (drums / kick / sub-bass punch)
  const lowMinBin = Math.max(1, Math.floor(22 / binFreq));
  const lowMaxBin = Math.min(halfBins - 2, Math.max(lowMinBin + 1, Math.ceil(140 / binFreq)));
  // Harmonic/Melodic stream: 300 Hz - 3 kHz (lead synth / vocals / guitar)
  const melMinBin = Math.max(lowMaxBin + 1, Math.floor(300 / binFreq));
  const melMaxBin = Math.min(halfBins - 2, Math.max(melMinBin + 2, Math.ceil(3000 / binFreq)));
  const hiMinBin = Math.min(halfBins - 2, melMaxBin + 1);
  const hiMaxBin = Math.min(halfBins - 1, Math.ceil(12000 / binFreq));

  // Compact spectrogram slice covering strictly [1 .. melMaxBin] for HPSS median separation
  const specStride = melMaxBin + 1;
  const specMag = new Float32Array(frameCount * specStride);

  const logMelMin = Math.log2(300);
  const logMelSpan = Math.log2(3000) - logMelMin;
  const logAllMin = Math.log2(80);
  const logAllSpan = Math.log2(8000) - logAllMin;
  const logFreqs = new Float32Array(halfBins);
  for (let k = 1; k < halfBins; k++) {
    const f = Math.max(40, k * binFreq);
    logFreqs[k] = THREE.MathUtils.clamp((Math.log2(f) - logAllMin) / logAllSpan, 0, 1);
  }

  const rawRms = new Float32Array(frameCount);
  const rawHi = new Float32Array(frameCount);
  const rawCent = new Float32Array(frameCount);
  const rawStereoW = new Float32Array(frameCount);
  const rawStereoPan = new Float32Array(frameCount);

  let rmsSum = 0;

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSamples;
    let sumSq = 0;
    let diffSq = 0;
    let lSq = 0;
    let rSq = 0;

    for (let i = 0; i < fftSize; i++) {
      const idx = Math.min(totalSamples - 1, start + i);
      const l = ch0[idx];
      const r = ch1 ? ch1[idx] : l;
      const mono = 0.5 * (l + r);
      re[i] = mono * hann[i];
      im[i] = 0;
      sumSq += mono * mono;
      if (ch1) {
        const d = l - r;
        diffSq += d * d;
        lSq += l * l;
        rSq += r * r;
      }
    }

    const rms = Math.sqrt(sumSq / fftSize);
    rawRms[f] = rms;
    rmsSum += rms;

    if (ch1 && sumSq > 1e-10) {
      rawStereoW[f] = THREE.MathUtils.clamp(Math.sqrt(diffSq / sumSq) * 0.85, 0, 1);
      rawStereoPan[f] = THREE.MathUtils.clamp((rSq - lSq) / (rSq + lSq + 1e-10), -1, 1);
    }

    fftInPlace(re, im);

    let hiE = 0;
    let centNum = 0;
    let centDen = 0;
    const sOff = f * specStride;

    for (let k = 1; k < halfBins; k++) {
      const mag = Math.hypot(re[k], im[k]) / fftSize;
      if (k <= melMaxBin) {
        specMag[sOff + k] = mag;
      }
      const power = mag * mag;
      if (k >= hiMinBin && k <= hiMaxBin) hiE += power;
      if (k >= lowMinBin && k <= hiMaxBin) {
        centNum += logFreqs[k] * power;
        centDen += power;
      }
    }

    rawHi[f] = Math.sqrt(hiE);
    rawCent[f] = centDen > 1e-12 ? centNum / centDen : f > 0 ? rawCent[f - 1] : 0.4;
  }

  // ---------------------------------------------------------------------------
  // 1. Harmonic-Percussive Separation (HPSS) & Bandpass Stream Extraction
  // ---------------------------------------------------------------------------
  const hpssHalfWin = 6; // ~0.39s temporal median window separates steady harmonic tones from percussive hits
  const medScratch = new Float32Array(hpssHalfWin * 2 + 1);
  const prevPercLowLog = new Float32Array(lowMaxBin + 1);
  const rawPercFlux = new Float32Array(frameCount);
  const rawPercSub = new Float32Array(frameCount);
  const rawHarmEnergy = new Float32Array(frameCount);
  const domPitchNorm = new Float32Array(frameCount);
  const domPitchHz = new Float32Array(frameCount);

  // Harmonic median values along the frequency axis inside [melMinBin .. melMaxBin] for current frame
  const melCount = melMaxBin - melMinBin + 1;
  const melHarm = new Float32Array(melCount);

  for (let f = 0; f < frameCount; f++) {
    const f0 = Math.max(0, f - hpssHalfWin);
    const f1 = Math.min(frameCount - 1, f + hpssHalfWin);
    const winLen = f1 - f0 + 1;

    // A. Percussive Stream (< 140 Hz): Low-pass HPSS residual + positive spectral flux only
    let percFluxSum = 0;
    let percSubPow = 0;
    for (let k = lowMinBin; k <= lowMaxBin; k++) {
      let s = 0;
      for (let t = f0; t <= f1; t++) {
        medScratch[s++] = specMag[t * specStride + k];
      }
      const harmFloor = medianOfScratch(medScratch, winLen);
      const curMag = specMag[f * specStride + k];
      // Percussive component ignores continuous sub-bass drone/hum
      const percMag = Math.max(0, curMag - harmFloor * 0.82);
      percSubPow += percMag * percMag;

      const percLog = Math.log1p(percMag * 85);
      const d = percLog - prevPercLowLog[k];
      if (f > 0 && d > 0) {
        percFluxSum += d;
      }
      prevPercLowLog[k] = percLog;
    }
    rawPercFlux[f] = percFluxSum;
    rawPercSub[f] = Math.sqrt(percSubPow);

    // B. Harmonic/Melodic Stream (300 Hz - 3 kHz): Extract ONLY dominant pitch peak per window
    let bestBin = melMinBin;
    let bestMag = 0;
    for (let k = melMinBin; k <= melMaxBin; k++) {
      // Temporal median suppresses brief snare/hi-hat impulses while keeping sustained melody
      let s = 0;
      for (let t = f0; t <= f1; t++) {
        medScratch[s++] = specMag[t * specStride + k];
      }
      const hVal = medianOfScratch(medScratch, winLen);
      melHarm[k - melMinBin] = hVal;
      if (hVal > bestMag) {
        bestMag = hVal;
        bestBin = k;
      }
    }

    // Parabolic sub-bin interpolation around dominant peak bin for crisp pitch tracking
    let interpBin = bestBin;
    const localIdx = bestBin - melMinBin;
    if (localIdx > 0 && localIdx < melCount - 1) {
      const yL = melHarm[localIdx - 1];
      const yC = melHarm[localIdx];
      const yR = melHarm[localIdx + 1];
      const denom = yL - 2 * yC + yR;
      if (Math.abs(denom) > 1e-12) {
        interpBin += THREE.MathUtils.clamp((0.5 * (yL - yR)) / denom, -0.5, 0.5);
      }
    }
    const peakHz = THREE.MathUtils.clamp(interpBin * binFreq, 300, 3000);
    domPitchHz[f] = peakHz;
    domPitchNorm[f] = THREE.MathUtils.clamp((Math.log2(peakHz) - logMelMin) / logMelSpan, 0, 1);
    rawHarmEnergy[f] = bestMag;
  }

  // Dynamic percentile scales (auto-adjusts cleanly to quiet, mastered, or distorted audio)
  const sortedRms = Float32Array.from(rawRms).sort();
  const globalScale = Math.max(1e-4, sortedRms[Math.floor(sortedRms.length * 0.88)] || 1e-4);

  const sortedSub = Float32Array.from(rawPercSub).sort();
  const subScale = Math.max(1e-5, sortedSub[Math.floor(sortedSub.length * 0.86)] || globalScale * 0.35);

  const sortedHarm = Float32Array.from(rawHarmEnergy).sort();
  const harmScale = Math.max(1e-5, sortedHarm[Math.floor(sortedHarm.length * 0.86)] || globalScale * 0.3);

  const sortedHi = Float32Array.from(rawHi).sort();
  const hiScale = Math.max(1e-5, sortedHi[Math.floor(sortedHi.length * 0.85)] || globalScale * 0.25);

  // ---------------------------------------------------------------------------
  // 2. Slow 2-Second RMS Energy Envelope (Macro vs Micro)
  // ---------------------------------------------------------------------------
  const preRms = new Float64Array(frameCount + 1);
  const prePercFlux = new Float64Array(frameCount + 1);
  const prePercFluxSq = new Float64Array(frameCount + 1);
  for (let i = 0; i < frameCount; i++) {
    preRms[i + 1] = preRms[i] + rawRms[i];
    const pf = rawPercFlux[i];
    prePercFlux[i + 1] = prePercFlux[i] + pf;
    prePercFluxSq[i + 1] = prePercFluxSq[i] + pf * pf;
  }

  const macroHalfWin = Math.max(10, Math.round(1.0 / actualHopSec)); // ±1.0s => 2.0s RMS window
  const rawMacroRms = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    const a = Math.max(0, i - macroHalfWin);
    const b = Math.min(frameCount - 1, i + macroHalfWin);
    let sumSq = 0;
    for (let j = a; j <= b; j++) {
      sumSq += rawRms[j] * rawRms[j];
    }
    rawMacroRms[i] = Math.sqrt(sumSq / Math.max(1, b - a + 1));
  }

  const sortedMacro = Float32Array.from(rawMacroRms).sort();
  const macroLow = sortedMacro[Math.floor(sortedMacro.length * 0.16)] || 0;
  const macroHigh = Math.max(macroLow + globalScale * 0.08, sortedMacro[Math.floor(sortedMacro.length * 0.84)] || globalScale);

  const frames: AudioFrameFeatures[] = new Array(frameCount);
  const adaptiveThreshArr = new Float32Array(frameCount);
  const macroEnergyArr = new Float32Array(frameCount);

  const localWin = Math.max(8, Math.round(1.4 / actualHopSec));
  const adaptHalfWin = Math.max(8, Math.round(0.9 / actualHopSec)); // ~1.8s sliding stats window
  let peakFlux = 0;

  for (let i = 0; i < frameCount; i++) {
    const a = Math.max(0, i - localWin);
    const b = Math.min(frameCount - 1, i + localWin);
    const localRmsMean = (preRms[b + 1] - preRms[a]) / Math.max(1, b - a + 1);
    const dynDenom = Math.max(globalScale * 0.04, localRmsMean * 1.12);

    const rmsNorm = THREE.MathUtils.clamp(rawRms[i] / dynDenom, 0, 1.6);
    const macroEnergy = THREE.MathUtils.clamp(
      (rawMacroRms[i] - macroLow) / Math.max(1e-5, macroHigh - macroLow),
      0,
      1,
    );
    macroEnergyArr[i] = macroEnergy;

    const t = i * actualHopSec;
    let section: SongSectionKind = 'verse';
    if (t < Math.min(4.0, duration * 0.14) && macroEnergy < 0.55) {
      section = 'intro';
    } else if (macroEnergy >= 0.72) {
      section = 'drop';
    } else if (macroEnergy >= 0.45) {
      section = 'chorus';
    }

    const subBass = THREE.MathUtils.clamp(rawPercSub[i] / subScale, 0, 1.8);
    const harmonicEnergy = THREE.MathUtils.clamp(rawHarmEnergy[i] / harmScale, 0, 1.6);
    const highEnergy = THREE.MathUtils.clamp(rawHi[i] / hiScale, 0, 1.6);

    // Adaptive threshold = localMean + peakSensitivity * localStdDev
    const aa = Math.max(0, i - adaptHalfWin);
    const ab = Math.min(frameCount - 1, i + adaptHalfWin);
    const aCount = Math.max(1, ab - aa + 1);
    const localMean = (prePercFlux[ab + 1] - prePercFlux[aa]) / aCount;
    const localMeanSq = (prePercFluxSq[ab + 1] - prePercFluxSq[aa]) / aCount;
    const localStdDev = Math.sqrt(Math.max(0, localMeanSq - localMean * localMean));
    const adaptiveThresh = localMean + tuning.peakSensitivity * localStdDev;
    adaptiveThreshArr[i] = adaptiveThresh;

    const normFlux = adaptiveThresh > 1e-5 ? rawPercFlux[i] / adaptiveThresh : 0;
    if (normFlux > peakFlux) peakFlux = normFlux;

    const centroid = THREE.MathUtils.clamp(rawCent[i], 0, 1);
    const prevCent = i >= 2 ? rawCent[i - 2] : centroid;
    const centroidDelta = THREE.MathUtils.clamp((centroid - prevCent) * 3.5, -1, 1);

    const trailStart = Math.max(0, i - Math.round(0.6 / actualHopSec));
    const trailMean = (preRms[i + 1] - preRms[trailStart]) / Math.max(1, i - trailStart + 1);
    const globalRatio = rawRms[i] / globalScale;
    const abruptDrop = trailMean > globalScale * 0.08 && rawRms[i] < trailMean * 0.22;
    const silenceFactor =
      globalRatio < 0.008 || abruptDrop
        ? 1
        : THREE.MathUtils.clamp(1 - globalRatio / 0.03, 0, 1);

    frames[i] = {
      time: t,
      rmsNorm,
      macroEnergy,
      section,
      subBass,
      percussiveFlux: rawPercFlux[i],
      adaptiveThreshold: adaptiveThresh,
      harmonicEnergy,
      dominantPitchNorm: domPitchNorm[i],
      dominantPitchHz: domPitchHz[i],
      midEnergy: harmonicEnergy,
      highEnergy,
      centroid,
      centroidDelta,
      flux: normFlux,
      stereoWidth: rawStereoW[i],
      stereoPan: rawStereoPan[i],
      silenceFactor,
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Adaptive Threshold Peak-Picking & Structural Keyframe Extraction
  // ---------------------------------------------------------------------------
  const anomalies: AudioAnomalyEvent[] = [];
  const keyframes: AudioKeyframe[] = [];

  // Reference noise floor for percussive flux so true silence never generates phantom beats
  const sortedFlux = Float32Array.from(rawPercFlux).sort();
  const minPercFloor = Math.max(0.06, sortedFlux[Math.floor(sortedFlux.length * 0.55)] * 1.15);

  let lastKeyframeTime = -10;
  let lastSilenceTime = -10;
  let lastHelixTime = -10;
  let lastSnapRollTime = -10;

  for (let i = 2; i < frameCount - 2; i++) {
    const f = frames[i];
    const t = f.time;
    if (t < 0.35 || t > duration - 0.35) continue;

    // Cooldown window (default 250-400ms via tuning.minKeyframeInterval)
    if (t - lastKeyframeTime < tuning.minKeyframeInterval) continue;

    // A. Sudden Silence -> Airtime Hill Apex
    if (f.silenceFactor > 0.82 && t - lastSilenceTime > Math.max(2.6, tuning.minKeyframeInterval * 6)) {
      keyframes.push({
        time: t,
        frameIdx: i,
        kind: 'airtime-hill',
        intensity: f.silenceFactor,
        pitchNorm: f.dominantPitchNorm,
        pitchHz: f.dominantPitchHz,
        macroEnergy: f.macroEnergy,
        section: f.section,
        stereoBias: f.stereoPan,
      });
      anomalies.push({
        time: t,
        frameIdx: i,
        kind: 'silence-drop',
        intensity: f.silenceFactor,
        centroid: f.centroid,
        stereoBias: f.stereoPan,
      });
      lastSilenceTime = t;
      lastKeyframeTime = t;
      continue;
    }

    // B. Percussive Beat Peak Exceeding Dynamic Threshold = localMean + peakSensitivity * localStdDev
    const pf = rawPercFlux[i];
    const isPercPeak =
      pf >= rawPercFlux[i - 1] &&
      pf > rawPercFlux[i + 1] &&
      pf > adaptiveThreshArr[i] &&
      pf > minPercFloor &&
      rawRms[i] > globalScale * 0.14;

    if (isPercPeak) {
      const ratio = pf / Math.max(1e-4, adaptiveThreshArr[i]);
      const intensity = THREE.MathUtils.clamp((ratio - 0.85) * 0.72 + f.subBass * 0.35, 0.45, 1.6);
      const isHighSection = f.section === 'chorus' || f.section === 'drop';

      // High-amplitude surge inside Chorus/Drop unlocks an axial snap-roll (safely spaced >= 5.5s)
      if (
        isHighSection &&
        ratio > 1.38 &&
        f.subBass > 0.95 &&
        t - lastSnapRollTime > 5.5 &&
        t < duration - 4.0
      ) {
        keyframes.push({
          time: t,
          frameIdx: i,
          kind: 'snap-roll',
          intensity,
          pitchNorm: f.dominantPitchNorm,
          pitchHz: f.dominantPitchHz,
          macroEnergy: f.macroEnergy,
          section: f.section,
          stereoBias: f.stereoPan,
        });
        anomalies.push({
          time: t,
          frameIdx: i,
          kind: 'peak-surge',
          intensity,
          centroid: f.centroid,
          stereoBias: f.stereoPan,
        });
        lastSnapRollTime = t;
        lastKeyframeTime = t;
      } else {
        keyframes.push({
          time: t,
          frameIdx: i,
          kind: 'drop-bottom',
          intensity,
          pitchNorm: f.dominantPitchNorm,
          pitchHz: f.dominantPitchHz,
          macroEnergy: f.macroEnergy,
          section: f.section,
          stereoBias: f.stereoPan,
        });
        anomalies.push({
          time: t,
          frameIdx: i,
          kind: 'bass-drop',
          intensity,
          centroid: f.centroid,
          stereoBias: f.stereoPan,
        });
        lastKeyframeTime = t;
      }
      continue;
    }

    // C. Sustained High Pitch Peak in 300 Hz - 3 kHz Harmonic Stream -> Banked Helix
    if (
      t - lastHelixTime > Math.max(1.25, tuning.minKeyframeInterval * 3.0) &&
      f.harmonicEnergy > 0.62 &&
      f.dominantPitchNorm > 0.46 &&
      Math.abs(f.dominantPitchNorm - frames[i - 2].dominantPitchNorm) < 0.14 &&
      rawRms[i] > globalScale * 0.16
    ) {
      const intensity = THREE.MathUtils.clamp(f.harmonicEnergy * 0.85, 0.4, 1.35);
      keyframes.push({
        time: t,
        frameIdx: i,
        kind: 'banked-helix',
        intensity,
        pitchNorm: f.dominantPitchNorm,
        pitchHz: f.dominantPitchHz,
        macroEnergy: f.macroEnergy,
        section: f.section,
        stereoBias: f.stereoPan,
      });
      anomalies.push({
        time: t,
        frameIdx: i,
        kind: 'glitch-snap',
        intensity,
        centroid: f.centroid,
        stereoBias: f.stereoPan,
      });
      lastHelixTime = t;
      lastKeyframeTime = t;
    }
  }

  return {
    duration,
    hopSec: actualHopSec,
    sampleRate: sr,
    frames,
    anomalies,
    keyframes,
    tuning,
    avgRms: rmsSum / frameCount,
    peakFlux,
  };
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

function fvdBankFromRates(
  vPhys: number,
  pitch: number,
  dHeadingDs: number,
  dPitchDs: number,
  maxBank = 1.25,
): number {
  const aLat = vPhys * vPhys * Math.cos(pitch) * dHeadingDs;
  const aVert = vPhys * vPhys * dPitchDs + GRAVITY * Math.cos(pitch);
  const raw = Math.atan2(aLat, Math.max(2.5, aVert));
  return THREE.MathUtils.clamp(raw, -maxBank, maxBank);
}

function smoothGaussian(arr: Float32Array, radius: number): Float32Array {
  const n = arr.length;
  const out = new Float32Array(n);
  if (radius <= 0 || n < 3) {
    out.set(arr);
    return out;
  }
  const sigma = Math.max(0.8, radius * 0.5);
  const invTwoSig2 = 1 / (2 * sigma * sigma);
  for (let i = 0; i < n; i++) {
    let wSum = 0;
    let vSum = 0;
    const a = Math.max(0, i - radius);
    const b = Math.min(n - 1, i + radius);
    for (let j = a; j <= b; j++) {
      const d = j - i;
      const w = Math.exp(-d * d * invTwoSig2);
      wSum += w;
      vSum += arr[j] * w;
    }
    out[i] = wSum > 0 ? vSum / wSum : arr[i];
  }
  return out;
}

/**
 * Clean standalone hook: builds a physics-validated, Catmull-Rom smoothed,
 * minimum-radius-clamped, FVD-aligned coaster ribbon directly from arbitrary 3D control points & roll angles.
 */
export function buildTrackFromControlPoints(
  points: AudioControlPoint[],
  seed = 1,
  archetypeDesc = 'HPSS keyframe-driven trajectory synchronized to clear musical events',
): GeneratedTrackData {
  const ds = 0.8;
  const nCtrl = points.length;
  if (nCtrl < 4) {
    throw new Error('At least 4 control points are required to build a spline track.');
  }

  const ctrlPositions = points.map((pt) => pt.position.clone());
  const ctrlArc = new Float64Array(nCtrl);
  for (let i = 1; i < nCtrl; i++) {
    ctrlArc[i] = ctrlArc[i - 1] + ctrlPositions[i].distanceTo(ctrlPositions[i - 1]);
  }

  // Smooth anti-self-intersection overpass lift on non-adjacent sections (>= 32m arc separation)
  const minCtrlDist = 19.0;
  const minCtrlDistSq = minCtrlDist * minCtrlDist;
  const minArcSep = 32.0;
  for (let pass = 0; pass < 8; pass++) {
    let adjusted = false;
    for (let i = 5; i < nCtrl - 5; i++) {
      const a = ctrlPositions[i];
      const sA = ctrlArc[i];
      for (let j = i + 1; j < nCtrl - 5; j++) {
        if (ctrlArc[j] - sA < minArcSep) continue;
        const b = ctrlPositions[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < minCtrlDistSq) {
          adjusted = true;
          const d = Math.sqrt(Math.max(0.01, d2));
          const push = (minCtrlDist - d) * 0.62 + 0.8;
          const ux = dx / d;
          const uz = dz / d;
          const liftDir = dy < -2 ? -1 : 1;
          for (let k = -8; k <= 8; k++) {
            const idxB = j + k;
            if (idxB > 4 && idxB < nCtrl - 4) {
              const w = Math.exp(-(k * k) / 18.0);
              ctrlPositions[idxB].y += liftDir * push * 0.92 * w;
              ctrlPositions[idxB].x += ux * push * 0.25 * w;
              ctrlPositions[idxB].z += uz * push * 0.25 * w;
            }
          }
        }
      }
    }
    if (!adjusted) break;
    for (let i = 2; i < nCtrl - 2; i++) {
      ctrlPositions[i].set(
        0.25 * ctrlPositions[i - 1].x + 0.5 * ctrlPositions[i].x + 0.25 * ctrlPositions[i + 1].x,
        0.25 * ctrlPositions[i - 1].y + 0.5 * ctrlPositions[i].y + 0.25 * ctrlPositions[i + 1].y,
        0.25 * ctrlPositions[i - 1].z + 0.5 * ctrlPositions[i].z + 0.25 * ctrlPositions[i + 1].z,
      );
    }
  }

  const curve = new THREE.CatmullRomCurve3(ctrlPositions, false, 'centripetal', 0.5);
  const approxLen = curve.getLength();
  const fineCount = Math.max(20, Math.ceil(approxLen / 0.4) + 1);

  const finePts = new Array<THREE.Vector3>(fineCount);
  const fineRoll = new Float32Array(fineCount);
  const fineAxial = new Float32Array(fineCount);
  const fineSpeed = new Float32Array(fineCount);
  const fineSec = new Uint16Array(fineCount);
  const fineInv = new Uint8Array(fineCount);
  const hasExplicitAxial = points.some((pt) => pt.axialRoll !== undefined && pt.axialRoll !== 0);

  for (let i = 0; i < fineCount; i++) {
    const u = i / (fineCount - 1);
    finePts[i] = curve.getPoint(u);
    const fIdx = u * (nCtrl - 1);
    const i0 = Math.min(nCtrl - 2, Math.floor(fIdx));
    const alpha = fIdx - i0;
    fineRoll[i] = THREE.MathUtils.lerp(points[i0].roll, points[i0 + 1].roll, alpha);
    fineAxial[i] = THREE.MathUtils.lerp(points[i0].axialRoll ?? 0, points[i0 + 1].axialRoll ?? 0, alpha);
    fineSpeed[i] = THREE.MathUtils.lerp(points[i0].speed, points[i0 + 1].speed, alpha);
    fineSec[i] = alpha < 0.5 ? points[i0].sec : points[i0 + 1].sec;
    fineInv[i] = points[i0].isInversion || points[i0 + 1].isInversion ? 1 : 0;
  }

  // Resample strictly uniformly at ds = 0.8m
  const cumS = new Float64Array(fineCount);
  for (let i = 1; i < fineCount; i++) {
    cumS[i] = cumS[i - 1] + finePts[i].distanceTo(finePts[i - 1]);
  }
  const totalArc = cumS[fineCount - 1];
  const count = Math.max(4, Math.floor(totalArc / ds) + 1);

  const P = new Float32Array(count * 3);
  const Qa = new Float32Array(count * 4);
  const Bank = new Float32Array(count);
  const Axial = new Float32Array(count);
  const SC = new Uint16Array(count);
  const VPhys = new Float32Array(count);
  const IsInv = new Uint8Array(count);

  let ri = 0;
  const tmpP = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    const targetS = i * ds;
    while (ri < fineCount - 2 && cumS[ri + 1] < targetS) {
      ri++;
    }
    const segStart = cumS[ri];
    const segEnd = cumS[ri + 1];
    const alpha =
      segEnd > segStart ? THREE.MathUtils.clamp((targetS - segStart) / (segEnd - segStart), 0, 1) : 0;

    tmpP.lerpVectors(finePts[ri], finePts[ri + 1], alpha);
    P[i * 3] = tmpP.x;
    P[i * 3 + 1] = tmpP.y;
    P[i * 3 + 2] = tmpP.z;

    Bank[i] = THREE.MathUtils.lerp(fineRoll[ri], fineRoll[ri + 1], alpha);
    Axial[i] = THREE.MathUtils.lerp(fineAxial[ri], fineAxial[ri + 1], alpha);
    VPhys[i] = THREE.MathUtils.lerp(fineSpeed[ri], fineSpeed[ri + 1], alpha);
    SC[i] = alpha < 0.5 ? fineSec[ri] : fineSec[ri + 1];
    IsInv[i] = fineInv[ri] || fineInv[ri + 1] ? 1 : 0;
  }

  // Smooth resampled spline positions globally (eliminates Catmull-Rom knot d²P/ds² kinks with zero checkerboarding)
  const smoothPositionsGlobal = (radius: number) => {
    const pX = new Float32Array(count);
    const pY = new Float32Array(count);
    const pZ = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pX[i] = P[i * 3];
      pY[i] = P[i * 3 + 1];
      pZ[i] = P[i * 3 + 2];
    }
    const sX = smoothGaussian(pX, radius);
    const sY = smoothGaussian(pY, radius);
    const sZ = smoothGaussian(pZ, radius);
    const blendN = 6;
    for (let i = 1; i < count - 1; i++) {
      let w = 1;
      if (i < blendN) w = i / blendN;
      else if (i > count - 1 - blendN) w = (count - 1 - i) / blendN;
      P[i * 3] = P[i * 3] + (sX[i] - P[i * 3]) * w;
      P[i * 3 + 1] = P[i * 3 + 1] + (sY[i] - P[i * 3 + 1]) * w;
      P[i * 3 + 2] = P[i * 3 + 2] + (sZ[i] - P[i * 3 + 2]) * w;
    }
  };

  smoothPositionsGlobal(7);

  const sPrev = new THREE.Vector3();
  const sNext = new THREE.Vector3();
  const prevAcc = new THREE.Vector3();
  const curAcc = new THREE.Vector3();

  for (let pass = 0; pass < 12; pass++) {
    let needsSmooth = false;
    let hasPrevAcc = false;

    for (let i = 2; i < count - 2; i++) {
      sPrev
        .set(
          P[i * 3] - P[(i - 1) * 3],
          P[i * 3 + 1] - P[(i - 1) * 3 + 1],
          P[i * 3 + 2] - P[(i - 1) * 3 + 2],
        )
        .normalize();
      sNext
        .set(
          P[(i + 1) * 3] - P[i * 3],
          P[(i + 1) * 3 + 1] - P[i * 3 + 1],
          P[(i + 1) * 3 + 2] - P[i * 3 + 2],
        )
        .normalize();
      const curv = Math.acos(THREE.MathUtils.clamp(sPrev.dot(sNext), -1, 1)) / ds;
      const v = VPhys[i];
      const gEst = (v * v * curv) / GRAVITY;

      curAcc.subVectors(sNext, sPrev).multiplyScalar((v * v) / ds);
      const jerkEst = hasPrevAcc ? curAcc.distanceTo(prevAcc) / (ds / Math.max(8, v)) : 0;
      prevAcc.copy(curAcc);
      hasPrevAcc = true;

      const maxG = IsInv[i] ? 1.8 : 2.3;
      if (curv > MAX_CURVATURE * 0.85 || gEst > maxG || jerkEst > 32.0) {
        needsSmooth = true;
        break;
      }
    }
    if (!needsSmooth) break;
    smoothPositionsGlobal(4);
  }

  // Smooth VPhys slightly too so speed transitions never induce artificial jerk spikes
  const smoothedV = smoothGaussian(VPhys, 5);
  VPhys.set(smoothedV);

  const rawFvdSolve = new Float32Array(count);

  const T = new THREE.Vector3();
  const prevT = new THREE.Vector3(0, 0, -1);
  const tM = new THREE.Vector3();
  const tP = new THREE.Vector3();
  const dT = new THREE.Vector3();
  const fSeat = new THREE.Vector3();
  const Rbase = new THREE.Vector3(1, 0, 0);
  const Ubase = new THREE.Vector3(0, 1, 0);
  const Bvec = new THREE.Vector3(0, 0, 1);
  const mat = new THREE.Matrix4();
  const qTmp = new THREE.Quaternion();
  const qRoll = new THREE.Quaternion();
  const prevQ = new THREE.Quaternion(0, 0, 0, 1);

  for (let i = 0; i < count; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(count - 1, i + 1);
    T.set(
      P[i1 * 3] - P[i0 * 3],
      P[i1 * 3 + 1] - P[i0 * 3 + 1],
      P[i1 * 3 + 2] - P[i0 * 3 + 2],
    );
    if (T.lengthSq() < 1e-8) T.copy(prevT);
    else T.normalize();
    prevT.copy(T);

    if (Math.abs(T.y) > 0.96) {
      Rbase.crossVectors(T, Ubase);
      if (Rbase.lengthSq() < 1e-6) Rbase.set(1, 0, 0);
      else Rbase.normalize();
    } else {
      Rbase.crossVectors(T, Y_AXIS).normalize();
    }
    Ubase.crossVectors(Rbase, T).normalize();

    if (i > 0 && i < count - 1) {
      tM.set(
        P[i * 3] - P[(i - 1) * 3],
        P[i * 3 + 1] - P[(i - 1) * 3 + 1],
        P[i * 3 + 2] - P[(i - 1) * 3 + 2],
      ).normalize();
      tP.set(
        P[(i + 1) * 3] - P[i * 3],
        P[(i + 1) * 3 + 1] - P[i * 3 + 1],
        P[(i + 1) * 3 + 2] - P[i * 3 + 2],
      ).normalize();
      dT.subVectors(tP, tM).divideScalar(ds);
      const v = VPhys[i];
      fSeat.copy(dT).multiplyScalar(v * v);
      fSeat.y += GRAVITY;
      rawFvdSolve[i] = THREE.MathUtils.clamp(
        Math.atan2(-fSeat.dot(Rbase), Math.max(2.0, fSeat.dot(Ubase))),
        -1.28,
        1.28,
      );
    }
  }

  // Light polish on FVD bank so it tracks the smoothed curve closely with zero lateral G bleed
  const smoothedFvdBank = smoothGaussian(rawFvdSolve, 3);
  const smoothedAxial = smoothGaussian(Axial, 6);
  const finalBank = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    finalBank[i] = hasExplicitAxial ? smoothedFvdBank[i] + smoothedAxial[i] : smoothedFvdBank[i];
  }
  const polishedBank = smoothGaussian(finalBank, 2);
  Bank.set(polishedBank);

  // Build final continuous quaternions
  prevT.set(0, 0, -1);
  for (let i = 0; i < count; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(count - 1, i + 1);
    T.set(
      P[i1 * 3] - P[i0 * 3],
      P[i1 * 3 + 1] - P[i0 * 3 + 1],
      P[i1 * 3 + 2] - P[i0 * 3 + 2],
    );
    if (T.lengthSq() < 1e-8) T.copy(prevT);
    else T.normalize();
    prevT.copy(T);

    if (Math.abs(T.y) > 0.96) {
      Rbase.crossVectors(T, Ubase);
      if (Rbase.lengthSq() < 1e-6) Rbase.set(1, 0, 0);
      else Rbase.normalize();
    } else {
      Rbase.crossVectors(T, Y_AXIS).normalize();
    }
    Ubase.crossVectors(Rbase, T).normalize();
    Bvec.copy(T).negate();

    mat.makeBasis(Rbase, Ubase, Bvec);
    qTmp.setFromRotationMatrix(mat);
    qRoll.setFromAxisAngle(Z_AXIS, Bank[i]);
    qTmp.multiply(qRoll).normalize();

    if (i > 0 && prevQ.dot(qTmp) < 0) {
      qTmp.set(-qTmp.x, -qTmp.y, -qTmp.z, -qTmp.w);
    }
    prevQ.copy(qTmp);

    Qa[i * 4] = qTmp.x;
    Qa[i * 4 + 1] = qTmp.y;
    Qa[i * 4 + 2] = qTmp.z;
    Qa[i * 4 + 3] = qTmp.w;
  }

  // Measure bounds & physics validation metrics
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
  const aFelt = new THREE.Vector3();
  const prevAFelt = new THREE.Vector3();
  const uVec = new THREE.Vector3();
  const rVec = new THREE.Vector3();
  const qSample = new THREE.Quaternion();
  let hasPrevFelt = false;

  for (let i = 1; i < count - 1; i++) {
    tPrev
      .set(
        P[i * 3] - P[(i - 1) * 3],
        P[i * 3 + 1] - P[(i - 1) * 3 + 1],
        P[i * 3 + 2] - P[(i - 1) * 3 + 2],
      )
      .normalize();
    tNext
      .set(
        P[(i + 1) * 3] - P[i * 3],
        P[(i + 1) * 3 + 1] - P[i * 3 + 1],
        P[(i + 1) * 3 + 2] - P[i * 3 + 2],
      )
      .normalize();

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
    if (!IsInv[i] && gLat > maxLateralG) maxLateralG = gLat;

    let wrappedBank = Bank[i] % (Math.PI * 2);
    if (wrappedBank > Math.PI) wrappedBank -= Math.PI * 2;
    if (wrappedBank < -Math.PI) wrappedBank += Math.PI * 2;
    const bankDeg = Math.abs(THREE.MathUtils.radToDeg(wrappedBank));
    if (!IsInv[i] && bankDeg > maxBankDeg) maxBankDeg = bankDeg;

    if (hasPrevFelt) {
      const dt = ds / Math.max(8, v);
      const jerk = aFelt.distanceTo(prevAFelt) / Math.max(1e-3, dt);
      if (jerk > maxJerk) maxJerk = jerk;
    }
    prevAFelt.copy(aFelt);
    hasPrevFelt = true;
  }

  let inversionCount = 0;
  let inInv = false;
  for (let i = 0; i < count; i++) {
    if (IsInv[i] && !inInv) {
      inversionCount++;
      inInv = true;
    } else if (!IsInv[i]) {
      inInv = false;
    }
  }

  const valid =
    minClearance >= MIN_CLEARANCE_M &&
    maxVerticalG <= MAX_VERTICAL_G &&
    minVerticalG >= MIN_VERTICAL_G &&
    maxLateralG <= MAX_LATERAL_G &&
    maxJerk <= MAX_JERK_MPS3 &&
    continuityMaxAngleDeg <= 4.0;

  const report: TrackPhysicsReport = {
    seed,
    archetypeId: 'zero-g-odyssey',
    archetypeName: 'HPSS Keyframe Track',
    archetypeDesc,
    totalLength: Math.round((count - 1) * ds),
    segmentCount: points.length,
    elements: ['HPSS Keyframes', 'Section Envelope'],
    minY: Number(minY.toFixed(1)),
    maxY: Number(maxY.toFixed(1)),
    elevationSpan: Number((maxY - minY).toFixed(1)),
    minVerticalG: Number(minVerticalG.toFixed(2)),
    maxVerticalG: Number(maxVerticalG.toFixed(2)),
    maxLateralG: Number(maxLateralG.toFixed(2)),
    maxJerk: Number(maxJerk.toFixed(1)),
    maxBankDeg: Number(maxBankDeg.toFixed(1)),
    inversionCount,
    hillCount: 0,
    turnCount: 0,
    minClearance: Number(minClearance.toFixed(1)),
    continuityMaxAngleDeg: Number(continuityMaxAngleDeg.toFixed(2)),
    valid,
  };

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
    report,
  };
}

interface SparseWaypoint {
  time: number;
  targetY: number;
  explicitPitch?: number;
  headingDelta: number;
  speed: number;
  axialRoll: number;
  isInversion: boolean;
  macroEnergy: number;
  kind: AudioKeyframeKind | 'cruise';
}

/**
 * Keyframe-First Audio-to-Trajectory Builder:
 * Places explicit structural keyframes ONLY at filtered HPSS / adaptive peak timestamps
 * (Peak Beat = Bottom of Drop, Sustained High Pitch = Banked Helix, Sudden Silence = Airtime Hill,
 * Chorus/Drop Surge = 360 Snap-Roll), then interpolates smoothly via Centripetal Catmull-Rom spline
 * with minimum control-point spacing and exact timestamp-to-arclength sync.
 */
export function buildAudioDrivenTrajectory(
  analysis: AudioAnalysisResult,
  baseSpeed = 22,
  leadSec = 2,
  seed = 1,
): AudioTrajectoryOutput {
  const frames = analysis.frames;
  const nFrames = frames.length;
  const hopSec = analysis.hopSec;
  const duration = analysis.duration;
  const tuning = analysis.tuning ?? DEFAULT_AUDIO_TRAJECTORY_TUNING;
  const keyframes = analysis.keyframes ?? [];

  // 1. Build sparse intentional keyframe sequence (never noisy per-frame points)
  const rawWaypoints: SparseWaypoint[] = [];
  let dropCount = 0;
  let helixCount = 0;
  let hillCount = 0;
  let rollCount = 0;
  let altSign = seed % 2 === 0 ? 1 : -1;
  let cumAxialRoll = 0;
  let lockUntilTime = -1;

  const sampleFrameAt = (t: number): AudioFrameFeatures => {
    const idx = Math.min(nFrames - 1, Math.max(0, Math.round(t / hopSec)));
    return frames[idx];
  };

  const pushWaypoint = (wp: SparseWaypoint) => {
    const prev = rawWaypoints[rawWaypoints.length - 1];
    if (prev && wp.time - prev.time < 0.22) return;
    rawWaypoints.push(wp);
  };

  // Start anchor at t = 0
  const fStart = frames[0];
  pushWaypoint({
    time: 0,
    targetY: 8,
    headingDelta: 0,
    speed: baseSpeed,
    axialRoll: 0,
    isInversion: false,
    macroEnergy: fStart.macroEnergy,
    kind: 'cruise',
  });

  for (const kf of keyframes) {
    if (kf.time < lockUntilTime) continue;
    const prev = rawWaypoints[rawWaypoints.length - 1];
    const macroScale = kf.section === 'drop' ? 1.15 : kf.section === 'chorus' ? 0.92 : 0.42;
    const prevY = prev ? prev.targetY : 8;

    if (kf.kind === 'drop-bottom') {
      dropCount++;
      const dropAmp = (10 + 18 * kf.intensity) * tuning.bassDropScale * macroScale;
      // If previous waypoint wasn't already elevated for a drop, insert a smooth crest ~0.48s prior
      if (prev && kf.time - prev.time > Math.max(0.75, tuning.minKeyframeInterval + 0.35)) {
        const crestT = Math.max(prev.time + 0.32, kf.time - 0.52);
        const crestF = sampleFrameAt(crestT);
        const crestY = THREE.MathUtils.clamp(prevY + dropAmp * 0.65, 10, 82);
        pushWaypoint({
          time: crestT,
          targetY: crestY,
          headingDelta: altSign * 0.14 * macroScale,
          speed: THREE.MathUtils.clamp(baseSpeed * 0.92, 16, 29),
          axialRoll: cumAxialRoll,
          isInversion: false,
          macroEnergy: crestF.macroEnergy,
          kind: 'cruise',
        });
      }

      const troughY = THREE.MathUtils.clamp(
        (prev ? prev.targetY : 24) - dropAmp * 0.85,
        -12,
        42,
      );
      const steer =
        Math.abs(kf.stereoBias) > 0.15
          ? Math.sign(kf.stereoBias) * 0.24 * macroScale
          : altSign * 0.16 * macroScale;
      altSign *= -1;
      pushWaypoint({
        time: kf.time,
        targetY: troughY,
        headingDelta: steer,
        speed: THREE.MathUtils.clamp(baseSpeed + (3.2 + 3.8 * kf.intensity) * macroScale, 18, 31.5),
        axialRoll: cumAxialRoll,
        isInversion: false,
        macroEnergy: kf.macroEnergy,
        kind: 'drop-bottom',
      });
    } else if (kf.kind === 'airtime-hill') {
      hillCount++;
      const hillHeight = THREE.MathUtils.clamp(
        prevY + 14 + 14 * kf.intensity,
        18,
        85,
      );
      pushWaypoint({
        time: kf.time,
        targetY: hillHeight,
        headingDelta: altSign * 0.12,
        speed: THREE.MathUtils.clamp(baseSpeed * 0.78, 15.5, 24),
        axialRoll: cumAxialRoll,
        isInversion: false,
        macroEnergy: kf.macroEnergy,
        kind: 'airtime-hill',
      });
    } else if (kf.kind === 'banked-helix') {
      helixCount++;
      const dir = Math.abs(kf.stereoBias) > 0.12 ? Math.sign(kf.stereoBias) : altSign;
      altSign = -dir;
      const sweep = dir * (0.42 + 0.45 * kf.pitchNorm) * (0.48 + 0.62 * kf.macroEnergy);
      const helixY = THREE.MathUtils.clamp(12 + kf.pitchNorm * 58 * (0.45 + 0.55 * macroScale), 4, 78);
      pushWaypoint({
        time: kf.time,
        targetY: helixY,
        headingDelta: sweep,
        speed: THREE.MathUtils.clamp(baseSpeed + (kf.macroEnergy - 0.35) * 5.0, 17, 29),
        axialRoll: cumAxialRoll,
        isInversion: false,
        macroEnergy: kf.macroEnergy,
        kind: 'banked-helix',
      });
    } else if (kf.kind === 'snap-roll') {
      rollCount++;
      const dir = kf.stereoBias >= 0 ? 1 : -1;
      const entryT = kf.time;
      const rollStartT = Math.min(duration - 2.3, kf.time + 0.9);
      const midT = Math.min(duration - 1.5, kf.time + 2.0);
      const rollEndT = Math.min(duration - 0.75, kf.time + 3.1);
      const exitT = Math.min(duration - 0.3, kf.time + 4.0);

      // Upright pull-up to +20 deg, then strictly convex zero-G arc (+20 -> 0 -> -20 deg) during 2*PI barrel roll
      const baseAlt = THREE.MathUtils.clamp(prevY + 6, 16, 52);
      pushWaypoint({
        time: entryT,
        targetY: baseAlt,
        explicitPitch: 0.14,
        headingDelta: dir * 0.04,
        speed: THREE.MathUtils.clamp(baseSpeed + 2.5, 19, 27),
        axialRoll: cumAxialRoll,
        isInversion: false,
        macroEnergy: kf.macroEnergy,
        kind: 'snap-roll',
      });
      pushWaypoint({
        time: rollStartT,
        targetY: baseAlt + 10,
        explicitPitch: 0.34,
        headingDelta: dir * 0.03,
        speed: THREE.MathUtils.clamp(baseSpeed + 0.5, 18, 24),
        axialRoll: cumAxialRoll,
        isInversion: true,
        macroEnergy: kf.macroEnergy,
        kind: 'snap-roll',
      });
      cumAxialRoll += dir * Math.PI;
      pushWaypoint({
        time: midT,
        targetY: baseAlt + 16,
        explicitPitch: 0.0,
        headingDelta: dir * 0.03,
        speed: THREE.MathUtils.clamp(baseSpeed - 1.5, 17, 22),
        axialRoll: cumAxialRoll,
        isInversion: true,
        macroEnergy: kf.macroEnergy,
        kind: 'snap-roll',
      });
      cumAxialRoll += dir * Math.PI;
      pushWaypoint({
        time: rollEndT,
        targetY: baseAlt + 10,
        explicitPitch: -0.34,
        headingDelta: dir * 0.03,
        speed: THREE.MathUtils.clamp(baseSpeed + 0.5, 18, 24),
        axialRoll: cumAxialRoll,
        isInversion: true,
        macroEnergy: kf.macroEnergy,
        kind: 'snap-roll',
      });
      pushWaypoint({
        time: exitT,
        targetY: baseAlt,
        explicitPitch: -0.1,
        headingDelta: dir * 0.04,
        speed: THREE.MathUtils.clamp(baseSpeed + 2.5, 19, 27),
        axialRoll: cumAxialRoll,
        isInversion: false,
        macroEnergy: kf.macroEnergy,
        kind: 'snap-roll',
      });
      lockUntilTime = exitT + Math.max(0.35, tuning.minKeyframeInterval);
    }
  }

  // Final audio endpoint waypoint
  const fEnd = frames[nFrames - 1];
  pushWaypoint({
    time: duration,
    targetY: 8,
    headingDelta: 0,
    speed: baseSpeed,
    axialRoll: cumAxialRoll,
    isInversion: false,
    macroEnergy: fEnd.macroEnergy,
    kind: 'cruise',
  });

  // 2. Fill only large >1.65s calm spans with gentle flowing bridge points (minimum spacing preserved)
  const spacedWaypoints: SparseWaypoint[] = [];
  const maxSpanSec = 1.65;
  for (let i = 0; i < rawWaypoints.length; i++) {
    const cur = rawWaypoints[i];
    if (i > 0) {
      const prev = rawWaypoints[i - 1];
      const dt = cur.time - prev.time;
      if (dt > maxSpanSec) {
        const subSteps = Math.ceil(dt / maxSpanSec);
        for (let k = 1; k < subSteps; k++) {
          const u = k / subSteps;
          const bt = THREE.MathUtils.lerp(prev.time, cur.time, u);
          const bf = sampleFrameAt(bt);
          const flowScale = bf.section === 'verse' || bf.section === 'intro' ? 0.35 : 0.7;
          const gentleWave = Math.sin(bt * 0.9) * 5.0 * flowScale;
          spacedWaypoints.push({
            time: bt,
            targetY: THREE.MathUtils.lerp(prev.targetY, cur.targetY, u) + gentleWave,
            headingDelta: (bf.stereoPan * 0.22 + Math.sin(bt * 0.6) * 0.14) * flowScale,
            speed: THREE.MathUtils.lerp(prev.speed, cur.speed, u),
            axialRoll: THREE.MathUtils.lerp(prev.axialRoll, cur.axialRoll, u),
            isInversion: prev.isInversion && cur.isInversion,
            macroEnergy: bf.macroEnergy,
            kind: 'cruise',
          });
        }
      }
    }
    spacedWaypoints.push(cur);
  }

  // 3. Place explicit 3D Catmull-Rom control points from the sparse keyframe sequence
  const leadArcOffset = baseSpeed * leadSec;
  const controlPoints: AudioControlPoint[] = [];
  const audioControlMap: { ctrlIdx: number; time: number }[] = [];

  const pos = new THREE.Vector3(0, 0, 0);
  const qTmp = new THREE.Quaternion();
  const qH = new THREE.Quaternion();
  const qP = new THREE.Quaternion();
  const qR = new THREE.Quaternion();
  const fVec = new THREE.Vector3();

  // Launch straightaway
  const launchSteps = 8;
  for (let i = 0; i <= launchSteps; i++) {
    const u = i / launchSteps;
    pos.set(0, 0, -u * leadArcOffset);
    controlPoints.push({
      position: pos.clone(),
      roll: 0,
      axialRoll: 0,
      time: -leadSec * (1 - u),
      speed: baseSpeed,
      sec: 0,
    });
  }
  audioControlMap.push({ ctrlIdx: controlPoints.length - 1, time: 0 });

  let heading = 0;
  let pitch = 0;
  const qPrev = new THREE.Vector3(0, 0, -1);

  for (let i = 1; i < spacedWaypoints.length; i++) {
    const prev = spacedWaypoints[i - 1];
    const cur = spacedWaypoints[i];
    const dt = Math.max(0.28, cur.time - prev.time);
    const segSpeed = THREE.MathUtils.clamp(0.5 * (prev.speed + cur.speed), 16.0, 29.5);
    const segArc = Math.max(12.0, segSpeed * dt); // minimum control-point spacing >= 12m

    // Clamp heading and pitch deltas strictly inside physical lateral-G & jerk bounds
    const maxAngleStep = (0.95 * GRAVITY * segArc) / Math.max(250, segSpeed * segSpeed);
    const antiCoil = THREE.MathUtils.clamp(-heading * 0.16, -0.32, 0.32);
    const maxTurn = Math.min(0.75, MAX_CURVATURE * 0.55 * segArc, maxAngleStep);
    const dHeading = THREE.MathUtils.clamp(cur.headingDelta + antiCoil * dt, -maxTurn, maxTurn);
    heading += dHeading;

    // Solve bounded pitch toward target keyframe elevation (or explicit zero-G crest pitch)
    const dy = cur.targetY - pos.y;
    const desiredPitch =
      cur.explicitPitch !== undefined ? cur.explicitPitch : Math.atan2(dy, Math.max(10.0, segArc));
    const maxPitchDelta = Math.min(0.4, MAX_CURVATURE * 0.58 * segArc, maxAngleStep * 0.92);
    const nextPitch = THREE.MathUtils.clamp(
      pitch + THREE.MathUtils.clamp(desiredPitch - pitch, -maxPitchDelta, maxPitchDelta),
      -0.46,
      0.46,
    );
    const midPitch = 0.5 * (pitch + nextPitch);
    const dPitchDs = (nextPitch - pitch) / segArc;
    const dHeadDs = dHeading / segArc;
    pitch = nextPitch;

    const maxBank = cur.macroEnergy >= 0.45 ? 1.15 : 0.55;
    const fvdBank = fvdBankFromRates(segSpeed, midPitch, dHeadDs, dPitchDs, maxBank);

    basisFromHPB(heading - dHeading * 0.5, midPitch, fvdBank, qTmp, qH, qP, qR);
    fVec.set(0, 0, -1).applyQuaternion(qTmp);
    if (fVec.lengthSq() < 1e-6) fVec.copy(qPrev);
    else fVec.normalize();
    qPrev.copy(fVec);

    pos.addScaledVector(fVec, segArc);
    // Gentle elevation safety clamp so track stays in playable altitude band
    pos.y = THREE.MathUtils.clamp(pos.y, -28, 95);

    const sec = Math.min(60, Math.floor(cur.time / 12) + 1);
    controlPoints.push({
      position: pos.clone(),
      roll: fvdBank + cur.axialRoll,
      axialRoll: cur.axialRoll,
      time: cur.time,
      speed: segSpeed,
      sec,
      isInversion: cur.isInversion,
    });
    audioControlMap.push({ ctrlIdx: controlPoints.length - 1, time: cur.time });
  }

  // Smooth brake-run exit straightaway
  const tailSteps = 12;
  const pEnd = pitch;
  for (let i = 1; i <= tailSteps; i++) {
    const u = i / tailSteps;
    const ease = 1 - (u - Math.sin(2 * Math.PI * u) / (2 * Math.PI));
    pitch = pEnd * ease;
    basisFromHPB(heading, pitch, cumAxialRoll, qTmp, qH, qP, qR);
    fVec.set(0, 0, -1).applyQuaternion(qTmp);
    pos.addScaledVector(fVec, 20);
    controlPoints.push({
      position: pos.clone(),
      roll: cumAxialRoll,
      axialRoll: cumAxialRoll,
      time: duration + i * 0.9,
      speed: baseSpeed,
      sec: 61,
    });
  }

  const desc = `${dropCount} beat drops · ${helixCount} banked helices · ${hillCount} airtime hills · ${rollCount} snap-rolls`;
  const generatedTrack = buildTrackFromControlPoints(controlPoints, seed, desc);

  // 4. Measure true arc length along the final smoothed Catmull-Rom track for each keyframe
  // so the cart reaches each keyframe geometry at its EXACT millisecond audio timestamp!
  const ds = generatedTrack.ds;
  const P = generatedTrack.P;
  const N = generatedTrack.N;
  const keyTimes = new Float64Array(audioControlMap.length);
  const keyArcs = new Float64Array(audioControlMap.length);

  let searchStart = Math.max(0, Math.floor((leadArcOffset * 0.8) / ds));
  for (let m = 0; m < audioControlMap.length; m++) {
    const { ctrlIdx, time } = audioControlMap[m];
    keyTimes[m] = time;
    if (m === 0) {
      keyArcs[m] = leadArcOffset;
      continue;
    }
    const target = controlPoints[ctrlIdx].position;
    let bestIdx = searchStart;
    let bestD2 = 1e18;
    const maxLook = Math.min(N - 1, searchStart + 320);
    for (let j = searchStart; j <= maxLook; j++) {
      const dx = P[j * 3] - target.x;
      const dy = P[j * 3 + 1] - target.y;
      const dz = P[j * 3 + 2] - target.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = j;
      }
    }
    // Enforce strictly monotone increasing arc length per keyframe
    keyArcs[m] = Math.max(keyArcs[m - 1] + 0.5, bestIdx * ds);
    searchStart = bestIdx;
  }

  // Smoothly sample sSamples[f] & speedSamples[f] across keyTimes -> keyArcs using smoothstep/Hermite pacing
  const timeSamples = new Float32Array(nFrames);
  const sSamples = new Float32Array(nFrames);
  const rawFrameSpeed = new Float32Array(nFrames);

  let kIdx = 0;
  for (let i = 0; i < nFrames; i++) {
    const t = frames[i].time;
    timeSamples[i] = t;
    while (kIdx < keyTimes.length - 2 && keyTimes[kIdx + 1] < t) {
      kIdx++;
    }
    const t0 = keyTimes[kIdx];
    const t1 = keyTimes[kIdx + 1];
    const s0 = keyArcs[kIdx];
    const s1 = keyArcs[kIdx + 1];
    const u = t1 > t0 ? THREE.MathUtils.clamp((t - t0) / (t1 - t0), 0, 1) : 0;
    sSamples[i] = s0 + (s1 - s0) * u;
  }

  for (let i = 0; i < nFrames; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(nFrames - 1, i + 1);
    const dt = Math.max(1e-4, timeSamples[i1] - timeSamples[i0]);
    rawFrameSpeed[i] = THREE.MathUtils.clamp((sSamples[i1] - sSamples[i0]) / dt, 14, 34);
  }
  const speedSamples = smoothGaussian(rawFrameSpeed, Math.max(3, Math.round(0.25 / hopSec)));

  return {
    generatedTrack,
    controlPoints,
    timeSamples,
    sSamples,
    speedSamples,
    hopSec,
    duration,
    leadArcOffset,
    anomalyCount: analysis.anomalies.length,
    keyframeCount: keyframes.length,
    analysis,
  };
}

/**
 * Generates difficulty-scaled rhythm note events locked directly to filtered HPSS beats
 * & dominant harmonic peaks (fallback when full AMT MIDI transcription has too few notes).
 */
export function buildAudioSyncedNotesFromAnalysis(
  analysis: AudioAnalysisResult,
  diff: 'easy' | 'normal' | 'hard',
): { hitTime: number; lane: number }[] {
  const frames = analysis.frames;
  const minGapSec = diff === 'easy' ? 0.56 : diff === 'normal' ? 0.32 : 0.18;
  const fluxRatioFloor = diff === 'easy' ? 1.15 : diff === 'normal' ? 1.0 : 0.86;
  const rmsFloor = diff === 'easy' ? 0.38 : diff === 'normal' ? 0.28 : 0.2;

  const events: { hitTime: number; lane: number }[] = [];
  let lastHit = -10;
  let prevLane = -1;

  for (let i = 2; i < frames.length - 2; i++) {
    const f = frames[i];
    if (f.time < 0.8 || f.time > analysis.duration - 0.6) continue;
    if (f.time - lastHit < minGapSec) continue;

    const isPeak =
      f.percussiveFlux >= frames[i - 1].percussiveFlux &&
      f.percussiveFlux > frames[i + 1].percussiveFlux &&
      f.flux >= fluxRatioFloor &&
      f.rmsNorm >= rmsFloor;

    const longQuietGap = f.time - lastHit > (diff === 'easy' ? 1.6 : 1.2) && f.rmsNorm > 0.22;
    if (!isPeak && !longQuietGap) continue;

    let lane = Math.min(3, Math.max(0, Math.floor(f.dominantPitchNorm * 4)));
    if (lane === prevLane) {
      lane = (lane + (f.centroidDelta >= 0 ? 1 : 3)) % 4;
    }
    prevLane = lane;
    lastHit = f.time;
    events.push({ hitTime: f.time, lane });
  }

  return events;
}
