import {
  filterTranscribedNotesForDifficulty,
  midiToNoteName,
  type MidiTranscriptionResult,
} from './AudioToMidiAMT';
import {
  buildAudioSyncedNotesFromAnalysis,
  type AudioAnalysisResult,
} from './AudioTrajectoryAdapter';
import { FREQ, type GameConfig } from './config';
import type { MelodyTrack } from './melody';
import {
  BUILT_IN_TRACKS,
  buildSyncedNotesForTrack,
  buildSyncedNotesFromAudioBuffer,
  type MusicTrackDef,
} from './tracks';

export interface NoteData {
  lane: number;
  hit: number;
  appear: number;
  s: number;
  state: number; // 0 pending, 1 hit, 2 missed/wrong
  midi?: number;
  freqHz?: number;
  duration?: number;
  durationSec?: number;
  velocity?: number;
  noteName?: string;
}

export interface RhythmTrackMap {
  timeToArcLength: (timeSec: number, leadSec: number, fallbackSpeed: number) => number;
  audioAnalysis?: AudioAnalysisResult | null;
}

export type JudgeResult =
  | { type: 'none' }
  | { type: 'early'; note: NoteData; idx: number }
  | { type: 'wrong'; note: NoteData; idx: number }
  | { type: 'perfect' | 'good'; note: NoteData; idx: number };

export class RhythmManager {
  readonly c: GameConfig;
  readonly beat: number;
  readonly notes: NoteData[];
  readonly end: number;
  readonly musicalKey: string | null;
  readonly detectedBpm: number | null;
  private readonly miss: NoteData[] = [];
  private i = 0;
  hits = 0;

  constructor(
    c: GameConfig,
    track: MusicTrackDef = BUILT_IN_TRACKS[0],
    customBuffer: AudioBuffer | null = null,
    trackMap?: RhythmTrackMap,
    transcription?: MidiTranscriptionResult | null,
    customMelody?: MelodyTrack | null,
  ) {
    this.c = c;
    this.beat = 60 / c.bpm;
    this.musicalKey = customBuffer && transcription ? transcription.key.label : null;
    this.detectedBpm = customMelody?.bpm ?? (customBuffer && transcription
      ? transcription.tempoEstimateBpm
      : null);

    const toS = (hitTime: number): number =>
      (trackMap
        ? trackMap.timeToArcLength(hitTime, c.lead, c.speed)
        : c.speed * (hitTime + c.lead)) + c.pad;

    const midiNotes =
      customBuffer && transcription
        ? filterTranscribedNotesForDifficulty(transcription, c.diff)
        : null;

    if (customMelody) {
      const lookSec = c.look * this.beat;
      this.notes = customMelody.notes
        .filter((note) => !note.isRest)
        .map((note) => {
          const hitTime = note.startMs / 1000;
          const midi = Math.round(69 + 12 * Math.log2(note.frequencyHz / 440));
          const durationSec = note.durationMs / 1000;
          return {
            lane: note.lane,
            hit: hitTime,
            appear: hitTime - lookSec,
            s: toS(hitTime),
            state: 0,
            midi,
            freqHz: note.frequencyHz,
            duration: durationSec,
            durationSec,
            velocity: 0.85,
            noteName: note.key,
          };
        });
    } else if (midiNotes && midiNotes.length >= 6) {
      const lookSec = c.look * this.beat;
      this.notes = midiNotes.map((ev) => ({
        lane: ev.lane,
        hit: ev.hitTime,
        appear: ev.hitTime - lookSec,
        s: toS(ev.hitTime),
        state: 0,
        midi: ev.midi,
        freqHz: ev.freqHz,
        duration: ev.duration,
        durationSec: ev.durationSec,
        velocity: ev.velocity,
        noteName: ev.noteName,
      }));
    } else {
      const analysisNotes =
        customBuffer && trackMap?.audioAnalysis
          ? buildAudioSyncedNotesFromAnalysis(trackMap.audioAnalysis, c.diff)
          : null;

      if (analysisNotes && analysisNotes.length >= 6) {
        const lookSec = c.look * this.beat;
        this.notes = analysisNotes.map((ev) => ({
          lane: ev.lane,
          hit: ev.hitTime,
          appear: ev.hitTime - lookSec,
          s: toS(ev.hitTime),
          state: 0,
        }));
      } else {
        const synced = customBuffer
          ? buildSyncedNotesFromAudioBuffer(customBuffer, c.bpm, c.beats, c.diff)
          : buildSyncedNotesForTrack(track, c.beats, c.diff);

        this.notes = synced.map((ev) => {
          const hitTime = ev.beat * this.beat;
          const stepIdx = Math.max(0, Math.round(ev.beat * 2));
          const leadFreq = !customBuffer
            ? (track.lead[stepIdx % track.lead.length]?.[0] ?? FREQ[ev.lane])
            : FREQ[ev.lane];
          const midi = Math.round(69 + 12 * Math.log2(leadFreq / 440));
          const dur = Math.max(0.22, this.beat * 0.55);
          return {
            lane: ev.lane,
            hit: hitTime,
            appear: (ev.beat - c.look) * this.beat,
            s: toS(hitTime),
            state: 0,
            midi,
            freqHz: leadFreq,
            duration: dur,
            durationSec: dur,
            velocity: 0.85,
            noteName: midiToNoteName(midi),
          };
        });
      }
    }

    const lastHit = this.notes.length > 0 ? this.notes[this.notes.length - 1].hit : 40;
    this.end = customMelody
      ? Math.max(lastHit, customMelody.durationMs / 1000) + 1.4
      : lastHit + 1.4;
    this.reset();
  }

  reset(): void {
    for (const n of this.notes) n.state = 0;
    this.i = 0;
    this.hits = 0;
  }

  press(lane: number, t: number): JudgeResult {
    const w = this.c.win;
    let best: NoteData | null = null;
    let bi = -1;
    let bd = 9;

    for (let j = this.i; j < this.notes.length; j++) {
      const n = this.notes[j];
      if (n.hit - t > w.good) break;
      if (n.state) continue;
      const d = Math.abs(n.hit - t);
      if (d < bd) {
        bd = d;
        best = n;
        bi = j;
      }
    }

    if (!best || bd > w.good) return { type: 'none' };
    best.state = lane === best.lane ? 1 : 2;
    if (best.state === 1) {
      this.hits++;
      return { type: bd <= w.perfect ? 'perfect' : 'good', note: best, idx: bi };
    }
    return { type: 'wrong', note: best, idx: bi };
  }

  tap(idx: number, t: number): JudgeResult {
    const w = this.c.win;
    const n = this.notes[idx];
    if (!n || n.state) return { type: 'none' };
    const d = Math.abs(n.hit - t);
    if (d > w.good) return { type: 'early', note: n, idx };
    n.state = 1;
    this.hits++;
    return { type: d <= w.perfect ? 'perfect' : 'good', note: n, idx };
  }

  update(t: number): NoteData[] {
    const m = this.miss;
    const w = this.c.win.good;
    m.length = 0;


    while (this.i < this.notes.length && this.notes[this.i].hit + w < t) {
      const n = this.notes[this.i++];
      if (!n.state) {
        n.state = 2;
        m.push(n);
      }
    }
    return m;
  }
}
