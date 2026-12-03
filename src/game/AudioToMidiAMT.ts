import type { Difficulty } from './config';

export type MusicalModeName = 'Major' | 'Minor';

export interface MusicalKeyInfo {
  rootPc: number;
  rootNote: string;
  rootName: string;
  mode: MusicalModeName;
  scaleIntervals: readonly number[];
  label: string;
  scaleMask: number; // 12-bit mask of pitch classes in key
}

export interface TranscribedMidiNote {
  hitTime: number;
  duration: number;
  durationSec: number;
  midi: number;
  freqHz: number;
  noteName: string;
  velocity: number;
  lane: number;
  salience: number;
}

export interface MidiTranscriptionResult {
  key: MusicalKeyInfo;
  tempoEstimateBpm: number;
  notes: TranscribedMidiNote[];
  melodyRange: [number, number];
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

const STFT_MIN_MIDI = 36; // C2
const STFT_MAX_MIDI = 96; // C7
const NUM_MIDI = STFT_MAX_MIDI - STFT_MIN_MIDI + 1; // 61 semitones
const NUM_HARMONICS = 5;

export const MELODY_MIN_MIDI = 48; // C3
export const MELODY_MAX_MIDI = 84; // C6
export const MIN_NOTE_DURATION_SEC = 0.08;

// Classic Krumhansl-Schmuckler Major and Minor tonal hierarchy profiles
const KRUMHANSL_MAJOR_PROFILE: readonly number[] = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const KRUMHANSL_MINOR_PROFILE: readonly number[] = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

const MAJOR_INTERVALS: readonly number[] = [0, 2, 4, 5, 7, 9, 11];
const MINOR_INTERVALS: readonly number[] = [0, 2, 3, 5, 7, 8, 10];

const KEY_PROFILES: {
  mode: MusicalModeName;
  weights: readonly number[];
  intervals: readonly number[];
}[] = [
  {
    mode: 'Major',
    weights: KRUMHANSL_MAJOR_PROFILE,
    intervals: MAJOR_INTERVALS,
  },
  {
    mode: 'Minor',
    weights: KRUMHANSL_MINOR_PROFILE,
    intervals: MINOR_INTERVALS,
  },
];

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi: number): string {
  const pc = ((Math.round(midi) % 12) + 12) % 12;
  const octave = Math.floor(Math.round(midi) / 12) - 1;
  return `${NOTE_NAMES[pc]}${octave}`;
}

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

function correlatePitchClassDistribution(pcDist: Float64Array): MusicalKeyInfo {
  let cMean = 0;
  for (let i = 0; i < 12; i++) cMean += pcDist[i];
  cMean /= 12;

  let bestScore = -1e9;
  let bestRoot = 0;
  let bestProfile = KEY_PROFILES[0];

  for (const prof of KEY_PROFILES) {
    let pMean = 0;
    for (let i = 0; i < 12; i++) pMean += prof.weights[i];
    pMean /= 12;

    for (let root = 0; root < 12; root++) {
      let num = 0;
      let denA = 0;
      let denB = 0;
      for (let pc = 0; pc < 12; pc++) {
        const a = pcDist[(root + pc) % 12] - cMean;
        const b = prof.weights[pc] - pMean;
        num += a * b;
        denA += a * a;
        denB += b * b;
      }
      const corr = denA > 1e-12 && denB > 1e-12 ? num / Math.sqrt(denA * denB) : 0;
      if (corr > bestScore) {
        bestScore = corr;
        bestRoot = root;
        bestProfile = prof;
      }
    }
  }

  let scaleMask = 0;
  for (const iv of bestProfile.intervals) {
    scaleMask |= 1 << ((bestRoot + iv) % 12);
  }

  const rootNote = NOTE_NAMES[bestRoot];
  return {
    rootPc: bestRoot,
    rootNote,
    rootName: rootNote,
    mode: bestProfile.mode,
    scaleIntervals: bestProfile.intervals,
    label: `${rootNote} ${bestProfile.mode}`,
    scaleMask,
  };
}

/**
 * 1. Automatic Key & Mode Detection (Krumhansl-Schmuckler Algorithm):
 * Sums the duration of each pitch class (C through B) across transcribed MIDI notes
 * and correlates the distribution against Major and Minor key profiles to detect
 * `rootNote` and `scaleIntervals`.
 */
export function detectKeyKrumhanslSchmuckler(
  notes: ReadonlyArray<{ midi: number; duration?: number; durationSec?: number }>,
): MusicalKeyInfo {
  const pcDurations = new Float64Array(12);
  let totalDur = 0;

  for (const note of notes) {
    const dur = Math.max(0.01, note.duration ?? note.durationSec ?? 0.2);
    const pc = ((Math.round(note.midi) % 12) + 12) % 12;
    pcDurations[pc] += dur;
    totalDur += dur;
  }

  if (totalDur <= 0) {
    pcDurations[0] = 1;
  }

  return correlatePitchClassDistribution(pcDurations);
}

/**
 * Quantizes any MIDI pitch strictly onto the closest valid note inside `[minMidi, maxMidi]`
 * belonging to `(rootPc + interval) % 12`. Out-of-key pitches can never pass through.
 */
export function quantizeMidiToScale(
  midi: number,
  rootPc: number,
  scaleIntervals: readonly number[],
  minMidi = MELODY_MIN_MIDI,
  maxMidi = MELODY_MAX_MIDI,
  salSlice?: Float32Array,
  frameOffset = 0,
): number {
  let scaleMask = 0;
  for (const iv of scaleIntervals) {
    scaleMask |= 1 << (((rootPc + iv) % 12 + 12) % 12);
  }

  const clamped = Math.min(maxMidi, Math.max(minMidi, Math.round(midi)));
  const pc = ((clamped % 12) + 12) % 12;
  if ((scaleMask & (1 << pc)) !== 0) return clamped;

  for (let dist = 1; dist <= 12; dist++) {
    const down = clamped - dist;
    const up = clamped + dist;
    const downValid = down >= minMidi && (scaleMask & (1 << (((down % 12) + 12) % 12))) !== 0;
    const upValid = up <= maxMidi && (scaleMask & (1 << (((up % 12) + 12) % 12))) !== 0;

    if (downValid && upValid) {
      if (salSlice) {
        const sDown = salSlice[frameOffset + (down - STFT_MIN_MIDI)] ?? 0;
        const sUp = salSlice[frameOffset + (up - STFT_MIN_MIDI)] ?? 0;
        return sDown > sUp ? down : up;
      }
      return up;
    }
    if (upValid) return up;
    if (downValid) return down;
  }

  return clamped;
}

/**
 * 2. Melody Filtering & Scale Quantization:
 * Filters out low bass/drum bleed (`midi < 48 || midi > 84`) and short glitches (`duration < 0.08s`),
 * runs Krumhansl-Schmuckler key detection on the surviving melody notes, and snaps every
 * remaining note strictly to the nearest pitch in the detected scale.
 */
export function filterAndQuantizeNotes<
  T extends { midi: number; duration?: number; durationSec?: number },
>(rawNotes: ReadonlyArray<T>): { key: MusicalKeyInfo; notes: T[] } {
  const filtered = rawNotes.filter((n) => {
    const dur = n.duration ?? n.durationSec ?? 0;
    return n.midi >= MELODY_MIN_MIDI && n.midi <= MELODY_MAX_MIDI && dur >= MIN_NOTE_DURATION_SEC;
  });

  const key = detectKeyKrumhanslSchmuckler(filtered);
  const quantized = filtered.map((n) => {
    const qMidi = quantizeMidiToScale(n.midi, key.rootPc, key.scaleIntervals);
    return {
      ...n,
      midi: qMidi,
    };
  });

  return { key, notes: quantized };
}

function estimateTempoBpm(onsetEnv: Float32Array, hopSec: number): number {
  const n = onsetEnv.length;
  const minLag = Math.max(4, Math.round((60 / 190) / hopSec));
  const maxLag = Math.min(n >> 1, Math.round((60 / 72) / hopSec));
  if (maxLag <= minLag + 2) return 120;

  let bestLag = Math.round((60 / 120) / hopSec);
  let bestCorr = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const limit = n - lag;
    for (let i = 0; i < limit; i++) {
      sum += onsetEnv[i] * onsetEnv[i + lag];
    }
    const bpm = 60 / (lag * hopSec);
    const tempoPrior = 1 - Math.abs(bpm - 128) * 0.0012;
    const score = (sum / Math.max(1, limit)) * tempoPrior;
    if (score > bestCorr) {
      bestCorr = score;
      bestLag = lag;
    }
  }
  return Math.round(60 / (bestLag * hopSec));
}

/**
 * Pure TypeScript Automatic Music Transcription (AMT) inspired by Basic Pitch's
 * harmonic salience + multi-pitch/melody tracking + Krumhansl-Schmuckler key estimation
 * + strict melody range filtering and scale quantization.
 */
export function transcribeAudioToMidi(
  ch0: Float32Array,
  ch1: Float32Array | null,
  sampleRate: number,
  rawDuration: number,
): MidiTranscriptionResult {
  const fftSize = 4096;
  const halfBins = fftSize >> 1;
  const hopSamples = Math.max(256, Math.round(0.02 * sampleRate)); // ~20ms resolution
  const hopSec = hopSamples / sampleRate;
  const duration = Math.max(0.5, rawDuration);
  const totalSamples = ch0.length;
  const frameCount = Math.max(8, Math.floor((totalSamples - fftSize) / hopSamples) + 1);
  const binFreq = sampleRate / fftSize;

  // Pre-allocate reusable FFT & STFT scratch buffers once
  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const logMag = new Float32Array(halfBins);
  const prevLogMag = new Float32Array(halfBins);

  // Precompute harmonic bin lookup table: 61 MIDI pitches x 5 harmonics
  const harmBins = new Float32Array(NUM_MIDI * NUM_HARMONICS);
  const harmWeights = new Float32Array([1.0, 0.72, 0.5, 0.34, 0.22]);
  const registerWeights = new Float32Array(NUM_MIDI);
  for (let m = 0; m < NUM_MIDI; m++) {
    const midi = STFT_MIN_MIDI + m;
    const f0 = midiToFreq(midi);
    for (let h = 0; h < NUM_HARMONICS; h++) {
      const bin = (f0 * (h + 1)) / binFreq;
      harmBins[m * NUM_HARMONICS + h] = bin >= 1 && bin < halfBins - 2 ? bin : -1;
    }
    const distFromLead = midi < 50 ? (50 - midi) * 0.05 : midi > 84 ? (midi - 84) * 0.08 : 0;
    registerWeights[m] = Math.max(0.4, 1.0 - distFromLead);
  }

  const onsetMinBin = Math.max(2, Math.floor(180 / binFreq));
  const onsetMaxBin = Math.min(halfBins - 1, Math.ceil(6500 / binFreq));

  const salience = new Float32Array(frameCount * NUM_MIDI);
  const frameRms = new Float32Array(frameCount);
  const onsetEnv = new Float32Array(frameCount);
  const chroma = new Float64Array(12);

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSamples;
    let sumSq = 0;
    for (let i = 0; i < fftSize; i++) {
      const idx = Math.min(totalSamples - 1, start + i);
      const l = ch0[idx];
      const mono = ch1 ? 0.5 * (l + ch1[idx]) : l;
      re[i] = mono * hann[i];
      im[i] = 0;
      sumSq += mono * mono;
    }
    frameRms[f] = Math.sqrt(sumSq / fftSize);

    fftInPlace(re, im);

    let flux = 0;
    for (let k = 1; k < halfBins; k++) {
      const mag = Math.hypot(re[k], im[k]) / fftSize;
      const lm = Math.log1p(mag * 120);
      logMag[k] = lm;
      if (f > 0 && k >= onsetMinBin && k <= onsetMaxBin) {
        const d = lm - prevLogMag[k];
        if (d > 0) flux += d;
      }
      prevLogMag[k] = lm;
    }
    onsetEnv[f] = flux;

    // Harmonic salience summation across MIDI 36..96
    const fOff = f * NUM_MIDI;
    for (let m = 0; m < NUM_MIDI; m++) {
      let sSum = 0;
      let fundEnergy = 0;
      for (let h = 0; h < NUM_HARMONICS; h++) {
        const bFloat = harmBins[m * NUM_HARMONICS + h];
        if (bFloat < 0) continue;
        const b0 = Math.floor(bFloat);
        const b1 = b0 + 1;
        const frac = bFloat - b0;
        const val = Math.max(
          logMag[b0] * (1 - frac) + logMag[b1] * frac,
          b0 > 1 ? logMag[b0 - 1] * 0.72 : 0,
          b1 + 1 < halfBins ? logMag[b1 + 1] * 0.72 : 0,
        );
        if (h === 0) fundEnergy = val;
        sSum += val * harmWeights[h];
      }
      const rawSal = sSum * (0.35 + 0.65 * Math.min(1, fundEnergy * 0.9)) * registerWeights[m];
      salience[fOff + m] = rawSal;
    }

    // Sub-octave suppression & chroma accumulation
    for (let m = 0; m < NUM_MIDI; m++) {
      let v = salience[fOff + m];
      if (m + 12 < NUM_MIDI && salience[fOff + m + 12] > v * 1.18) {
        v *= 0.68;
        salience[fOff + m] = v;
      }
      if (v > 0.2 && STFT_MIN_MIDI + m >= MELODY_MIN_MIDI && STFT_MIN_MIDI + m <= MELODY_MAX_MIDI) {
        const pc = (STFT_MIN_MIDI + m) % 12;
        chroma[pc] += v;
      }
    }
  }

  const tempoEstimateBpm = estimateTempoBpm(onsetEnv, hopSec);
  const fftSec = fftSize / sampleRate;
  const centerOffsetSec = fftSec * 0.45;
  const totalSal = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const fOff = f * NUM_MIDI;
    let sumSal = 0;
    for (let m = 0; m < NUM_MIDI; m++) {
      sumSal += salience[fOff + m];
    }
    totalSal[f] = sumSal;
  }

  // Compute adaptive onset strength combining pitched harmonic salience rise + spectral flux,
  // while suppressing note-off / fade-out transient spikes.
  const sortedRms = Float32Array.from(frameRms).sort();
  const rmsRef = Math.max(1e-4, sortedRms[Math.floor(sortedRms.length * 0.86)] || 1e-4);

  const combinedOnset = new Float32Array(frameCount);
  for (let f = 2; f < frameCount - 2; f++) {
    const fOff = f * NUM_MIDI;
    const pOff = (f - 2) * NUM_MIDI;
    let maxSalRise = 0;
    for (let m = 0; m < NUM_MIDI; m++) {
      const rise = salience[fOff + m] - salience[pOff + m];
      if (rise > maxSalRise) maxSalRise = rise;
    }
    const rmsAfter = Math.max(frameRms[f], frameRms[f + 1]);
    const rmsBefore = frameRms[f - 2];
    const salAfter = Math.max(totalSal[f], totalSal[f + 1]);
    const salBefore = totalSal[f - 2];

    const isRelease =
      rmsAfter < rmsBefore * 0.72 && salAfter < salBefore * 0.8 && maxSalRise < 0.25;
    if (isRelease) {
      combinedOnset[f] = 0;
      continue;
    }

    const energyBoost = rmsAfter > rmsBefore * 1.05 ? 1.2 : 0.85;
    combinedOnset[f] = (onsetEnv[f] * 0.45 + maxSalRise * 18.0) * energyBoost;
  }

  // Sliding window local mean for adaptive onset peak picking
  const preOnset = new Float64Array(frameCount + 1);
  for (let i = 0; i < frameCount; i++) {
    preOnset[i + 1] = preOnset[i] + combinedOnset[i];
  }
  const win = Math.max(6, Math.round(0.3 / hopSec));

  // Extract raw candidate melody notes (measuring un-clamped sustain down to 1 hop so < 0.08s glitches can be filtered)
  interface RawCandidateNote {
    hitTime: number;
    durationSec: number;
    midi: number;
    velocity: number;
    salience: number;
    frameIdx: number;
  }

  const candidateNotes: RawCandidateNote[] = [];
  const minOnsetGapFrames = Math.max(5, Math.round(0.13 / hopSec));
  let lastOnsetFrame = -100;

  for (let f = 3; f < frameCount - 4; f++) {
    const t = f * hopSec + centerOffsetSec;
    if (t < 0.2 || t > duration - 0.3) continue;
    if (f - lastOnsetFrame < minOnsetGapFrames) continue;
    if (frameRms[f] < rmsRef * 0.08 && frameRms[f + 1] < rmsRef * 0.08) continue;

    const a = Math.max(0, f - win);
    const b = Math.min(frameCount - 1, f + win);
    const localMean = (preOnset[b + 1] - preOnset[a]) / Math.max(1, b - a + 1);

    const cVal = combinedOnset[f];
    const isPeak =
      cVal >= combinedOnset[f - 1] &&
      cVal > combinedOnset[f + 1] &&
      cVal > localMean * 1.18 &&
      cVal > 0.45;

    const quietBridge = t - (lastOnsetFrame * hopSec + centerOffsetSec) > 0.85 && frameRms[f] > rmsRef * 0.16;
    if (!isPeak && !quietBridge) continue;

    // Pick dominant melody pitch in the [f, f+2] onset settle window
    let bestMidi = 60;
    let bestScore = -1;
    const settleEnd = Math.min(frameCount - 1, f + 2);
    for (let m = 0; m < NUM_MIDI; m++) {
      let avgS = 0;
      for (let k = f; k <= settleEnd; k++) {
        avgS += salience[k * NUM_MIDI + m];
      }
      avgS /= settleEnd - f + 1;
      const midi = STFT_MIN_MIDI + m;
      const melodyBias = midi >= 55 && midi <= 82 ? 1.15 : 0.9;
      const score = avgS * melodyBias;
      if (score > bestScore) {
        bestScore = score;
        bestMidi = midi;
      }
    }

    if (bestScore < 0.3) continue;

    // Measure un-clamped sustain duration so < 0.08s audio glitches are cleanly detectable
    const mIdx = bestMidi - STFT_MIN_MIDI;
    const startSal = Math.max(0.2, salience[Math.min(frameCount - 1, f + 1) * NUM_MIDI + mIdx]);
    let sustainFrames = 1;
    const maxSustainFrames = Math.round(1.6 / hopSec);
    while (
      f + sustainFrames < frameCount - 1 &&
      sustainFrames < maxSustainFrames &&
      salience[(f + sustainFrames) * NUM_MIDI + mIdx] > startSal * 0.44
    ) {
      sustainFrames++;
    }
    const rawDurationSec = Math.min(1.6, sustainFrames * hopSec);
    const velocity = Math.min(
      1,
      Math.max(0.38, Math.max(frameRms[f], frameRms[f + 1]) / (rmsRef * 0.95)),
    );

    candidateNotes.push({
      hitTime: t,
      durationSec: rawDurationSec,
      midi: bestMidi,
      velocity,
      salience: bestScore,
      frameIdx: f,
    });
    lastOnsetFrame = f;
  }

  // 2. Melody Filtering: discard low bass/drum bleed (midi < 48 or midi > 84) & short glitches (duration < 0.08s)
  const filteredNotes = candidateNotes.filter(
    (rn) =>
      rn.midi >= MELODY_MIN_MIDI &&
      rn.midi <= MELODY_MAX_MIDI &&
      rn.durationSec >= MIN_NOTE_DURATION_SEC,
  );

  // 1. Automatic Key & Mode Detection (Krumhansl-Schmuckler Algorithm) from transcribed note durations
  const key =
    filteredNotes.length >= 3
      ? detectKeyKrumhanslSchmuckler(filteredNotes)
      : correlatePitchClassDistribution(chroma);

  // Snap EVERY remaining note's MIDI pitch strictly to the closest valid note in the detected scale
  for (const rn of filteredNotes) {
    const settleFrameOffset = Math.min(frameCount - 1, rn.frameIdx + 1) * NUM_MIDI;
    rn.midi = quantizeMidiToScale(
      rn.midi,
      key.rootPc,
      key.scaleIntervals,
      MELODY_MIN_MIDI,
      MELODY_MAX_MIDI,
      salience,
      settleFrameOffset,
    );
  }

  // Prevent sustained notes from bleeding past the next onset while preserving >= MIN_NOTE_DURATION_SEC
  for (let i = 0; i < filteredNotes.length - 1; i++) {
    const gap = filteredNotes[i + 1].hitTime - filteredNotes[i].hitTime;
    if (filteredNotes[i].durationSec > gap * 0.92) {
      filteredNotes[i].durationSec = Math.max(MIN_NOTE_DURATION_SEC, gap * 0.92);
    }
  }

  // 3. Melodic contour-preserving 4-lane mapping
  let minObserved = 79;
  let maxObserved = 55;
  if (filteredNotes.length > 0) {
    const sortedMidi = filteredNotes.map((n) => n.midi).sort((a, b) => a - b);
    minObserved = sortedMidi[Math.floor(sortedMidi.length * 0.08)];
    maxObserved = Math.max(minObserved + 6, sortedMidi[Math.floor(sortedMidi.length * 0.92)]);
  }

  const notes: TranscribedMidiNote[] = [];
  let prevLane = 1;
  let prevMidi = -1;

  for (const rn of filteredNotes) {
    const pitchNorm = (rn.midi - minObserved) / Math.max(1, maxObserved - minObserved);
    let lane = Math.min(3, Math.max(0, Math.floor(pitchNorm * 4)));

    if (prevMidi >= 0) {
      if (rn.midi === prevMidi) {
        lane = prevLane;
      } else if (rn.midi > prevMidi && lane <= prevLane) {
        lane = Math.min(3, prevLane + 1);
      } else if (rn.midi < prevMidi && lane >= prevLane) {
        lane = Math.max(0, prevLane - 1);
      }
    }

    prevLane = lane;
    prevMidi = rn.midi;

    notes.push({
      hitTime: rn.hitTime,
      duration: rn.durationSec,
      durationSec: rn.durationSec,
      midi: rn.midi,
      freqHz: midiToFreq(rn.midi),
      noteName: midiToNoteName(rn.midi),
      velocity: rn.velocity,
      lane,
      salience: rn.salience,
    });
  }

  return {
    key,
    tempoEstimateBpm,
    notes,
    melodyRange: [minObserved, maxObserved],
  };
}

/**
 * Scales transcribed MIDI melody density cleanly to player difficulty while preserving
 * exact timestamps, quantized MIDI pitches, durations, and musical key lock.
 */
export function filterTranscribedNotesForDifficulty(
  transcription: MidiTranscriptionResult,
  diff: Difficulty,
): TranscribedMidiNote[] {
  const src = transcription.notes;
  if (src.length === 0) return [];
  if (diff === 'hard') return src;

  const minGap = diff === 'easy' ? 0.48 : 0.28;
  const out: TranscribedMidiNote[] = [];
  let i = 0;

  while (i < src.length) {
    let best = src[i];
    let j = i + 1;
    while (j < src.length && src[j].hitTime - best.hitTime < minGap) {
      if (src[j].salience > best.salience * 1.05) {
        best = src[j];
      }
      j++;
    }
    out.push(best);

    i = j;
    while (i < src.length && src[i].hitTime - best.hitTime < minGap) {
      i++;
    }
  }

  return out;
}
