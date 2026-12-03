export interface MelodyNote {
  key: string;
  frequencyHz: number;
  durationMs: number;
  startMs: number;
  lane: number;
  isRest: boolean;
}

export interface MelodyTrack {
  notes: MelodyNote[];
  durationMs: number;
  bpm: number;
}

const NOTE_OFFSETS: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function keyToFrequency(key: string): number | null {
  const match = /^([A-G])([#b]?)(-?\d+)$/.exec(key.toUpperCase());
  if (!match) return null;

  const [, letter, accidental, octaveText] = match;
  const octave = Number(octaveText);
  if (octave < -1 || octave > 9) return null;

  let semitone = NOTE_OFFSETS[letter];
  if (accidental === '#') semitone++;
  if (accidental === 'B') semitone--;
  const midi = (octave + 1) * 12 + semitone;
  return 440 * 2 ** ((midi - 69) / 12);
}

function frequencyToKey(frequencyHz: number): string {
  const midi = Math.round(69 + 12 * Math.log2(frequencyHz / 440));
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function laneForFrequency(frequencyHz: number): number {
  if (frequencyHz <= 349.23) return 0;
  if (frequencyHz <= 440) return 1;
  if (frequencyHz <= 554.37) return 2;
  return 3;
}

export function parseMelodyText(text: string): MelodyTrack {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Enter a valid JSON array of notes.');
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Melody must be a non-empty JSON array.');
  }

  let startMs = 0;
  const notes = parsed.map((value, index): MelodyNote => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`Note ${index + 1} must be an object.`);
    }

    const note = value as Record<string, unknown>;
    if (typeof note.ms !== 'number' || !Number.isFinite(note.ms) || note.ms <= 0) {
      throw new Error(`Note ${index + 1} needs a positive duration in ms.`);
    }

    if (note.key !== undefined && typeof note.key !== 'string') {
      throw new Error(`Note ${index + 1} has an invalid key.`);
    }
    const rawFrequency = typeof note.freq === 'number' ? note.freq : undefined;
    if (note.freq !== undefined && (rawFrequency === undefined || !Number.isFinite(rawFrequency))) {
      throw new Error(`Note ${index + 1} has an invalid frequency.`);
    }

    const rawKey = typeof note.key === 'string' ? note.key.trim() : '';
    const isRestKey = rawKey.toUpperCase() === 'REST';
    if (note.key !== undefined && !rawKey) {
      throw new Error(`Note ${index + 1} has an invalid key.`);
    }

    const keyFrequency = rawKey && !isRestKey ? keyToFrequency(rawKey) : null;
    if (rawKey && !isRestKey && keyFrequency === null) {
      throw new Error(`Note ${index + 1} has an invalid piano key.`);
    }
    const frequencyHz = rawFrequency ?? (isRestKey ? 0 : keyFrequency);

    if (isRestKey && rawFrequency !== undefined && rawFrequency !== 0) {
      throw new Error(`Note ${index + 1} cannot combine REST with a non-zero frequency.`);
    }
    if (frequencyHz === null) {
      throw new Error(`Note ${index + 1} needs a piano key or a frequency in Hz.`);
    }
    if (frequencyHz < 0 || frequencyHz > 20000) {
      throw new Error(`Note ${index + 1} frequency must be between 0 and 20000 Hz.`);
    }

    const isRest = isRestKey || frequencyHz === 0;

    const key = isRest
      ? 'REST'
      : rawKey && !isRestKey
        ? frequencyToKey(keyFrequency ?? frequencyHz)
        : frequencyToKey(frequencyHz);
    const result: MelodyNote = {
      key,
      frequencyHz,
      durationMs: note.ms,
      startMs,
      lane: isRest ? -1 : laneForFrequency(frequencyHz),
      isRest,
    };
    startMs += note.ms;
    return result;
  });

  const averageDurationMs = startMs / notes.length;
  return {
    notes,
    durationMs: startMs,
    bpm: 60000 / averageDurationMs,
  };
}

