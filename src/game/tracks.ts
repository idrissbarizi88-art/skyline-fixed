import type { Difficulty } from './config';

export type TrackSectionKind = 'intro' | 'verse' | 'buildup' | 'drop' | 'break';

export interface MusicTrackDef {
  id: string;
  title: string;
  genre: string;
  bpm: number;
  accentCss: string;
  /** 4-bar chord roots (Hz, bass register) */
  roots: readonly [number, number, number, number];
  /** 4-bar chord triads (Hz) */
  chords: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  /** 16 eighth-note steps (2 bars = 16 steps) repeating lead melody: [freqMultiplierFromRootOrHz, lane 0..3] or null */
  lead: readonly (readonly [number, number] | null)[];
  /** 8 eighth-note steps per bar for bass octave pattern: 0 = root, 1 = +oct, 0.5 = fifth, -1 = rest */
  bassPattern: readonly number[];
  /** Lead synth waveform */
  leadWave: OscillatorType;
}

export const BUILT_IN_TRACKS: readonly MusicTrackDef[] = [
  {
    id: 'neon-overdrive',
    title: 'Neon Overdrive',
    genre: 'Upbeat Synthwave',
    bpm: 116,
    accentCss: '#38e8ff',
    // A minor -> F major -> C major -> G major
    roots: [110.0, 87.31, 130.81, 98.0],
    chords: [
      [220.0, 261.63, 329.63],
      [174.61, 220.0, 261.63],
      [261.63, 329.63, 392.0],
      [196.0, 246.94, 293.66],
    ],
    lead: [
      [440.0, 1],
      null,
      [523.25, 2],
      [659.25, 3],
      [587.33, 2],
      null,
      [523.25, 1],
      [440.0, 0],
      [523.25, 1],
      [659.25, 2],
      [783.99, 3],
      null,
      [659.25, 2],
      [587.33, 1],
      [523.25, 0],
      [659.25, 2],
    ],
    bassPattern: [0, 1, 0, 1, 0, 1, 0.5, 1],
    leadWave: 'sawtooth',
  },
  {
    id: 'cyber-velocity',
    title: 'Cyber Velocity',
    genre: 'Electro Bounce',
    bpm: 124,
    accentCss: '#b36bff',
    // D minor -> Bb major -> C major -> A minor
    roots: [73.42, 116.54, 130.81, 110.0],
    chords: [
      [293.66, 349.23, 440.0],
      [233.08, 293.66, 349.23],
      [261.63, 329.63, 392.0],
      [220.0, 261.63, 329.63],
    ],
    lead: [
      [587.33, 2],
      [587.33, 2],
      null,
      [698.46, 3],
      [659.25, 1],
      null,
      [587.33, 0],
      [523.25, 1],
      [440.0, 0],
      null,
      [523.25, 1],
      [587.33, 2],
      [659.25, 3],
      [587.33, 2],
      [523.25, 1],
      null,
    ],
    bassPattern: [0, -1, 1, 0, -1, 1, 0, 1],
    leadWave: 'square',
  },
  {
    id: 'starlight-rush',
    title: 'Starlight Rush',
    genre: 'Arcade Future',
    bpm: 108,
    accentCss: '#ff6bd6',
    // C major -> G major -> A minor -> F major
    roots: [130.81, 98.0, 110.0, 87.31],
    chords: [
      [261.63, 329.63, 392.0],
      [196.0, 246.94, 293.66],
      [220.0, 261.63, 329.63],
      [174.61, 220.0, 261.63],
    ],
    lead: [
      [523.25, 0],
      null,
      [659.25, 2],
      null,
      [783.99, 3],
      [659.25, 2],
      [587.33, 1],
      [523.25, 0],
      [659.25, 1],
      [783.99, 2],
      [880.0, 3],
      null,
      [783.99, 2],
      [659.25, 1],
      [587.33, 0],
      [659.25, 2],
    ],
    bassPattern: [0, 0.5, 1, 0.5, 0, 0.5, 1, 1],
    leadWave: 'triangle',
  },
];

export interface TrackNoteEvent {
  beat: number;
  lane: number;
}

export function getSectionAtBeat(beat: number): TrackSectionKind {
  if (beat < 16) return 'intro';
  if (beat < 28) return 'verse';
  if (beat < 32) return 'buildup';
  if (beat < 60) return 'drop';
  if (beat < 68) return 'break';
  if (beat < 72) return 'buildup';
  return 'drop';
}

export function getTrackById(id: string): MusicTrackDef {
  return BUILT_IN_TRACKS.find((t) => t.id === id) ?? BUILT_IN_TRACKS[0];
}

/**
 * Generates 3D key timing events locked directly to the selected track's
 * musical phrases, downbeats, build-ups, and chorus drops.
 */
export function buildSyncedNotesForTrack(
  track: MusicTrackDef,
  totalBeats: number,
  diff: Difficulty,
): TrackNoteEvent[] {
  const events: TrackNoteEvent[] = [];
  let prevLane = -1;

  const pushLane = (beat: number, desiredLane: number) => {
    let lane = ((desiredLane % 4) + 4) % 4;
    if (lane === prevLane) {
      lane = (lane + 1) % 4;
    }
    prevLane = lane;
    events.push({ beat, lane });
  };

  for (let n = 8; n < totalBeats * 2; n++) {
    const beat = n / 2;
    const isOnBeat = (n & 1) === 0;
    const sec = getSectionAtBeat(beat);
    const leadEntry = track.lead[n % track.lead.length];
    const barStep = n & 7; // 0..7 within a 4-beat bar

    if (diff === 'easy') {
      // Easy: steady on-beat pulses and clean melody anchors
      if (!isOnBeat) continue;
      if (sec === 'break' && barStep !== 0 && barStep !== 4) continue;
      if (sec === 'intro' && barStep === 6) continue;
      const fallbackLane = Math.floor(beat) % 4;
      pushLane(beat, leadEntry ? leadEntry[1] : fallbackLane);
      continue;
    }

    if (diff === 'normal') {
      if (isOnBeat) {
        if (sec === 'break' && barStep === 6) continue;
        const fallbackLane = (Math.floor(beat) + (barStep >> 1)) % 4;
        pushLane(beat, leadEntry ? leadEntry[1] : fallbackLane);
      } else {
        // Off-beat sync only on strong melody hits in verse/drop/buildup
        if (sec === 'drop' && leadEntry && (barStep === 3 || barStep === 7)) {
          pushLane(beat, leadEntry[1]);
        } else if (sec === 'buildup' && (barStep === 3 || barStep === 5 || barStep === 7)) {
          pushLane(beat, barStep % 4);
        }
      }
      continue;
    }

    // Hard: full melody-locked syncopation, drops, and build-up snare rolls
    if (isOnBeat) {
      const fallbackLane = (Math.floor(beat) * 3 + barStep) % 4;
      pushLane(beat, leadEntry ? leadEntry[1] : fallbackLane);
    } else if (sec === 'buildup') {
      pushLane(beat, (barStep + 1) % 4);
    } else if ((sec === 'drop' || sec === 'verse') && leadEntry) {
      pushLane(beat, leadEntry[1]);
    }
  }

  return events;
}

/**
 * Analyzes an uploaded AudioBuffer into beat-aligned onset peaks so custom
 * MP3/WAV tracks also spawn 3D keys in sync with the music's energy.
 */
export function buildSyncedNotesFromAudioBuffer(
  buffer: AudioBuffer,
  bpm: number,
  totalBeats: number,
  diff: Difficulty,
): TrackNoteEvent[] {
  const sr = buffer.sampleRate;
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const halfBeatSec = 60 / bpm / 2;
  const maxSteps = Math.min(
    totalBeats * 2,
    Math.floor(buffer.duration / halfBeatSec),
  );

  const energies = new Float32Array(maxSteps);
  for (let n = 0; n < maxSteps; n++) {
    const start = Math.floor(n * halfBeatSec * sr);
    const end = Math.min(ch0.length, Math.floor((n + 0.5) * halfBeatSec * sr));
    let sum = 0;
    const count = Math.max(1, end - start);
    for (let i = start; i < end; i += 4) {
      const s = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      sum += s * s;
    }
    energies[n] = Math.sqrt(sum / Math.max(1, count / 4));
  }

  const events: TrackNoteEvent[] = [];
  let prevLane = -1;

  for (let n = 8; n < maxSteps; n++) {
    const beat = n / 2;
    const isOnBeat = (n & 1) === 0;
    if (diff === 'easy' && !isOnBeat) continue;

    // Local average energy over +/- 4 steps
    let avg = 0;
    let cnt = 0;
    for (let k = Math.max(0, n - 4); k <= Math.min(maxSteps - 1, n + 4); k++) {
      avg += energies[k];
      cnt++;
    }
    avg /= Math.max(1, cnt);

    const e = energies[n];
    const ratio = avg > 0.0001 ? e / avg : 1;
    const include = isOnBeat
      ? ratio >= (diff === 'easy' ? 0.72 : 0.55)
      : ratio >= (diff === 'hard' ? 1.05 : 1.28);

    if (!include) continue;

    // Map energy level to lane 0..3 while avoiding consecutive duplicates
    let lane = Math.min(3, Math.floor(ratio * 1.8));
    if (lane === prevLane) lane = (lane + 1 + (n & 1)) % 4;
    prevLane = lane;
    events.push({ beat, lane });
  }

  // Fallback if track is very quiet at start
  if (events.length < 12) {
    return buildSyncedNotesForTrack(BUILT_IN_TRACKS[0], totalBeats, diff);
  }
  return events;
}
