import * as THREE from 'three';
import * as Tone from 'tone';
import type { AudioBandSample } from './AudioShaderUniforms';
import { CFG, FREQ, type GameConfig } from './config';
import type { MelodyTrack } from './melody';
import { BUILT_IN_TRACKS, getSectionAtBeat, type MusicTrackDef } from './tracks';

const SALAMANDER_BASE_URL = 'https://tonejs.github.io/audio/salamander/';

const SALAMANDER_URLS: Record<string, string> = {
  A0: 'A0.mp3',
  C1: 'C1.mp3',
  'D#1': 'Ds1.mp3',
  'F#1': 'Fs1.mp3',
  A1: 'A1.mp3',
  C2: 'C2.mp3',
  'D#2': 'Ds2.mp3',
  'F#2': 'Fs2.mp3',
  A2: 'A2.mp3',
  C3: 'C3.mp3',
  'D#3': 'Ds3.mp3',
  'F#3': 'Fs3.mp3',
  A3: 'A3.mp3',
  C4: 'C4.mp3',
  'D#4': 'Ds4.mp3',
  'F#4': 'Fs4.mp3',
  A4: 'A4.mp3',
  C5: 'C5.mp3',
  'D#5': 'Ds5.mp3',
  'F#5': 'Fs5.mp3',
  A5: 'A5.mp3',
  C6: 'C6.mp3',
  'D#6': 'Ds6.mp3',
  'F#6': 'Fs6.mp3',
  A6: 'A6.mp3',
  C7: 'C7.mp3',
  'D#7': 'Ds7.mp3',
  'F#7': 'Fs7.mp3',
  A7: 'A7.mp3',
  C8: 'C8.mp3',
};

export interface MatchedNotePayload {
  noteName?: string;
  midi?: number;
  freqHz?: number;
  duration?: number;
  durationSec?: number;
  velocity?: number;
}

export class AudioManager {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicPreGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins = new Uint8Array(128);
  private noiseSource: AudioBufferSourceNode | null = null;
  private bus: GainNode | null = null;
  private noise: AudioBuffer | null = null;

  private pianoSampler: Tone.Sampler | null = null;
  private player: Tone.Player | null = null;
  private previewPlayer: Tone.Player | null = null;
  private transportRepeatId: number | null = null;
  private transportSynced = false;
  private leadSec = CFG.lead;

  private previewTimer = 0;
  private melodyTrackStartTime = 0;
  private readonly scheduledMelodyOscillators = new Set<OscillatorNode>();
  private t0 = 0;
  private beat = 60 / CFG.bpm;
  private n = 0;
  private cfg: GameConfig = CFG;
  private track: MusicTrackDef = BUILT_IN_TRACKS[0];
  private customBuffer: AudioBuffer | null = null;
  private isPreview = false;
  private musicVolume = 0.75;
  private muted = false;

  // Fallback wall-clock tracking in case AudioContext is unavailable or suspended
  private fallbackStart = 0;
  private pausedAt: number | null = null;
  private pausedOffset = 0;

  init(): void {
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      try {
        const c = (this.ctx = new AudioCtor());
        Tone.setContext(c);

        this.master = c.createGain();
        this.master.gain.value = 0.9;
        this.master.connect(c.destination);

        this.musicPreGain = c.createGain();
        this.musicPreGain.gain.value = 1.0;

        this.analyser = c.createAnalyser();
        this.analyser.fftSize = 256;
        this.analyser.smoothingTimeConstant = 0.45;
        if (this.freqBins.length !== this.analyser.frequencyBinCount) {
          this.freqBins = new Uint8Array(this.analyser.frequencyBinCount);
        }

        this.musicGain = c.createGain();
        this.musicGain.gain.value = this.muted ? 0 : this.musicVolume;
        this.musicPreGain.connect(this.analyser);
        this.musicPreGain.connect(this.musicGain);
        this.musicGain.connect(this.master);

        this.sfxGain = c.createGain();
        this.sfxGain.gain.value = 0.9;
        this.sfxGain.connect(this.master);

        // Real acoustic Salamander Grand Piano Tone.Sampler
        this.pianoSampler = new Tone.Sampler({
          urls: SALAMANDER_URLS,
          baseUrl: SALAMANDER_BASE_URL,
          attack: 0.002,
          release: 1.15,
          volume: -1,
          onerror: () => {
            // Keep running cleanly if sample fetch fails offline
          },
        });
        this.pianoSampler.connect(this.sfxGain);

        const b = (this.noise = c.createBuffer(1, c.sampleRate, c.sampleRate));
        const d = b.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

        const w = (this.noiseSource = c.createBufferSource());
        const f = c.createBiquadFilter();
        const g = c.createGain();
        w.buffer = b;
        w.loop = true;
        f.type = 'bandpass';
        f.frequency.value = 700;
        g.gain.value = 0.02;
        w.connect(f);
        f.connect(g);
        g.connect(this.sfxGain);
        w.start();
      } catch {
        this.ctx = null;
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void Tone.start().catch(() => {});
    }
  }

  get isSamplerLoaded(): boolean {
    return Boolean(this.pianoSampler?.loaded);
  }

  async decodeAudioFile(file: File): Promise<AudioBuffer> {
    this.init();
    if (!this.ctx) {
      throw new Error('Web Audio is not supported in this browser.');
    }
    const buf = await file.arrayBuffer();
    return await this.ctx.decodeAudioData(buf);
  }

  setMusicVolume(vol: number): void {
    this.musicVolume = THREE.MathUtils.clamp(vol, 0, 1);
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.setTargetAtTime(
        this.muted ? 0 : this.musicVolume,
        this.ctx.currentTime,
        0.04,
      );
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.setTargetAtTime(
        this.muted ? 0 : this.musicVolume,
        this.ctx.currentTime,
        0.04,
      );
    }
  }

  private osc(
    type: OscillatorType,
    f: number,
    t: number,
    d: number,
    v: number,
    f2: number,
    dest?: AudioNode | null,
    filterHz = 0,
  ): void {
    const c = this.ctx;
    const target = dest || this.sfxGain;
    if (!c || !target) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (f2 > 0) o.frequency.exponentialRampToValueAtTime(f2, t + d);

    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(v, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);

    if (filterHz > 0) {
      const flt = c.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(filterHz, t);
      flt.frequency.exponentialRampToValueAtTime(Math.max(180, filterHz * 0.35), t + d);
      o.connect(flt);
      flt.connect(g);
    } else {
      o.connect(g);
    }

    g.connect(target);
    o.start(t);
    o.stop(t + d + 0.05);
  }

  private scheduleMelody(melody: MelodyTrack, startAt: number, destination: AudioNode): void {
    const c = this.ctx;
    if (!c) return;

    for (const note of melody.notes) {
      if (note.isRest) continue;
      const start = startAt + note.startMs / 1000;
      const duration = note.durationMs / 1000;
      const attack = Math.min(0.01, duration * 0.2);
      const decay = Math.min(0.12, duration * 0.25);
      const release = Math.min(0.2, duration * 0.3);
      const releaseStart = Math.max(start + attack + decay, start + duration - release);
      const partials = [
        { multiplier: 1, gain: 0.16, type: 'triangle' as OscillatorType },
        { multiplier: 2, gain: 0.045, type: 'sine' as OscillatorType },
        { multiplier: 3, gain: 0.018, type: 'sine' as OscillatorType },
      ];

      for (const partial of partials) {
        const frequency = note.frequencyHz * partial.multiplier;
        if (frequency >= c.sampleRate / 2) continue;

        const oscillator = c.createOscillator();
        const envelope = c.createGain();
        const filter = c.createBiquadFilter();
        oscillator.type = partial.type;
        oscillator.frequency.setValueAtTime(frequency, start);
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(
          Math.min(c.sampleRate * 0.45, Math.max(1200, frequency * 8)),
          start,
        );
        filter.frequency.exponentialRampToValueAtTime(
          Math.max(600, frequency * 3),
          start + duration,
        );
        filter.Q.value = 0.35;
        envelope.gain.setValueAtTime(0.0001, start);
        envelope.gain.linearRampToValueAtTime(partial.gain, start + attack);
        envelope.gain.exponentialRampToValueAtTime(
          partial.gain * 0.45,
          start + attack + decay,
        );
        envelope.gain.setValueAtTime(partial.gain * 0.45, releaseStart);
        envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
        oscillator.connect(filter);
        filter.connect(envelope);
        envelope.connect(destination);
        oscillator.onended = () => {
          oscillator.disconnect();
          filter.disconnect();
          envelope.disconnect();
          this.scheduledMelodyOscillators.delete(oscillator);
        };
        this.scheduledMelodyOscillators.add(oscillator);
        oscillator.start(start);
        oscillator.stop(start + duration + 0.01);
      }
    }
  }

  private noiseHit(
    t: number,
    d: number,
    v: number,
    type: BiquadFilterType,
    f1: number,
    f2: number,
    dest?: AudioNode | null,
  ): void {
    const c = this.ctx;
    const target = dest || this.sfxGain;
    if (!c || !this.noise || !target) return;
    const s = c.createBufferSource();
    const f = c.createBiquadFilter();
    const g = c.createGain();
    s.buffer = this.noise;
    f.type = type;
    f.frequency.setValueAtTime(f1, t);
    if (f2 > 0) f.frequency.exponentialRampToValueAtTime(f2, t + d);
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    s.connect(f);
    f.connect(g);
    g.connect(target);
    s.start(t, Math.random() * 0.5, d + 0.05);
  }

  start(
    cfg: GameConfig,
    track: MusicTrackDef,
    customBuffer: AudioBuffer | null = null,
    customMelody: MelodyTrack | null = null,
  ): void {
    this.init();
    this.stop();
    this.isPreview = false;
    this.cfg = cfg;
    this.track = track;
    this.customBuffer = customBuffer;
    this.beat = 60 / cfg.bpm;
    this.leadSec = cfg.lead;
    this.n = 0;
    this.pausedAt = null;
    this.pausedOffset = 0;
    this.fallbackStart = performance.now() / 1000 + cfg.lead;

    const c = this.ctx;
    const dest = this.musicPreGain || this.musicGain;
    if (!c || !dest) return;
    if (c.state === 'suspended') {
      void Tone.start().catch(() => {});
    }

    this.bus = c.createGain();
    this.bus.gain.value = 0.68;
    this.bus.connect(dest);

    if (customMelody) {
      this.t0 = c.currentTime + cfg.lead;
      this.scheduleMelody(customMelody, this.t0, this.bus);
      return;
    }

    const transport = Tone.getTransport();
    transport.stop();
    transport.cancel(0);
    transport.bpm.value = cfg.bpm;
    this.t0 = c.currentTime + cfg.lead;

    if (customBuffer) {
      // Master Clock & Background Playback locked strictly to Tone.Transport
      const player = new Tone.Player({
        url: customBuffer,
        loop: false,
        fadeIn: 0.01,
        fadeOut: 0.05,
      });
      player.connect(this.bus);
      player.sync().start(cfg.lead);
      this.player = player;
    } else {
      const halfBeat = this.beat / 2;
      const maxSteps = (cfg.beats + 4) * 2;
      this.transportRepeatId = transport.scheduleRepeat(
        (audioTime) => {
          if (this.n >= maxSteps) return;
          this.step(this.n, audioTime);
          this.n++;
        },
        halfBeat,
        cfg.lead,
      );
    }

    this.transportSynced = true;
    transport.start(Tone.now(), 0);
  }

  startPreview(
    cfg: GameConfig,
    track: MusicTrackDef,
    customBuffer: AudioBuffer | null = null,
    customMelody: MelodyTrack | null = null,
  ): void {
    this.init();
    this.stop();
    this.isPreview = true;
    this.cfg = cfg;
    this.track = track;
    this.customBuffer = customBuffer;
    this.beat = 60 / cfg.bpm;
    this.leadSec = 0;
    this.n = 32; // start preview right at the upbeat drop!
    this.pausedAt = null;
    this.pausedOffset = 0;
    this.fallbackStart = performance.now() / 1000;

    const c = this.ctx;
    const dest = this.musicPreGain || this.musicGain;
    if (!c || !dest) return;
    if (c.state === 'suspended') {
      void Tone.start().catch(() => {});
    }
    this.bus = c.createGain();
    this.bus.gain.value = 0.62;
    this.bus.connect(dest);
    this.t0 = c.currentTime - this.n * (this.beat / 2);

    if (customMelody) {
      this.t0 = c.currentTime;
      this.scheduleMelody(customMelody, this.t0, this.bus);
      return;
    }

    if (customBuffer) {
      const previewPlayer = new Tone.Player({
        url: customBuffer,
        loop: true,
        fadeIn: 0.02,
      });
      previewPlayer.connect(this.bus);
      previewPlayer.start(Tone.now());
      this.previewPlayer = previewPlayer;
      return;
    }

    this.previewTimer = window.setInterval(() => this.schedPreview(), 25);
  }

  pause(): void {
    window.clearInterval(this.previewTimer);
    this.previewTimer = 0;
    if (this.pausedAt === null) {
      this.pausedAt = performance.now() / 1000;
    }
    if (this.transportSynced) {
      Tone.getTransport().pause();
    } else if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    }
  }

  resume(): void {
    if (this.pausedAt !== null) {
      this.pausedOffset += performance.now() / 1000 - this.pausedAt;
      this.pausedAt = null;
    }
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void Tone.start().catch(() => {});
    }
    if (this.transportSynced) {
      Tone.getTransport().start(Tone.now());
    } else if (this.bus && this.isPreview && !this.customBuffer && !this.previewTimer) {
      this.previewTimer = window.setInterval(() => this.schedPreview(), 25);
    }
  }

  stop(): void {
    window.clearInterval(this.previewTimer);
    this.previewTimer = 0;
    this.isPreview = false;

    for (const oscillator of this.scheduledMelodyOscillators) {
      try {
        oscillator.stop();
      } catch {
        // The oscillator may already have stopped naturally.
      }
    }
    this.scheduledMelodyOscillators.clear();

    if (this.transportSynced) {
      const transport = Tone.getTransport();
      transport.stop();
      if (this.transportRepeatId !== null) {
        transport.clear(this.transportRepeatId);
        this.transportRepeatId = null;
      }
      transport.cancel(0);
      this.transportSynced = false;
    }

    if (this.player) {
      try {
        this.player.unsync();
        this.player.stop();
        this.player.disconnect();
        this.player.dispose();
      } catch {
        // ignore disposed player
      }
      this.player = null;
    }

    if (this.previewPlayer) {
      try {
        this.previewPlayer.stop();
        this.previewPlayer.disconnect();
        this.previewPlayer.dispose();
      } catch {
        // ignore disposed preview player
      }
      this.previewPlayer = null;
    }

    if (this.bus && this.ctx) {
      const b = this.bus;
      b.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      window.setTimeout(() => {
        try {
          b.disconnect();
        } catch {
          // ignore already disconnected
        }
      }, 600);
      this.bus = null;
    }
  }

  clearCustomBuffer(): void {
    if (this.player) {
      try {
        this.player.unsync();
        this.player.stop();
        this.player.disconnect();
        this.player.dispose();
      } catch {
        // ignore
      }
      this.player = null;
    }
    if (this.previewPlayer) {
      try {
        this.previewPlayer.stop();
        this.previewPlayer.disconnect();
        this.previewPlayer.dispose();
      } catch {
        // ignore
      }
      this.previewPlayer = null;
    }
    this.customBuffer = null;
  }

  dispose(): void {
    this.stop();
    this.clearCustomBuffer();
    if (this.pianoSampler) {
      try {
        this.pianoSampler.disconnect();
        this.pianoSampler.dispose();
      } catch {
        // ignore
      }
      this.pianoSampler = null;
    }
    if (this.noiseSource) {
      try {
        this.noiseSource.stop();
        this.noiseSource.disconnect();
      } catch {
        // ignore
      }
      this.noiseSource = null;
    }
    this.noise = null;
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  /**
   * Master Clock reading synchronized to Tone.Transport / AudioContext.currentTime.
   * Negative during the initial coaster launch lead-in, 0.0 exactly when the song enters.
   */
  get time(): number {
    if (this.ctx && this.ctx.state === 'running') {
      if (this.transportSynced) {
        return Tone.getTransport().seconds - this.leadSec;
      }
      return this.ctx.currentTime - this.t0;
    }
    const now = this.pausedAt !== null ? this.pausedAt : performance.now() / 1000;
    return now - this.fallbackStart - this.pausedOffset;
  }

  /** Returns 1.0 on the beat downstroke and decays smoothly toward 0 */
  getBeatPulse(): number {
    const t = this.time;
    const phase = (((t % this.beat) + this.beat) % this.beat) / this.beat;
    return Math.pow(1 - phase, 2.5);
  }

  /**
   * Zero-allocation live FFT sampler writing smoothed band energies into `out`.
   */
  sampleBands(out: AudioBandSample, active: boolean): void {
    if (!active || !this.analyser || !this.ctx || this.ctx.state !== 'running') {
      out.bass = 0;
      out.mid = 0;
      out.high = 0;
      out.beat = 0;
      return;
    }
    const bins = this.freqBins;
    this.analyser.getByteFrequencyData(bins);
    const sr = this.ctx.sampleRate || 44100;
    const binHz = sr / (this.analyser.fftSize || 256);

    let bassSum = 0;
    let bassCount = 0;
    let midSum = 0;
    let midCount = 0;
    let highSum = 0;
    let highCount = 0;

    for (let i = 1; i < bins.length; i++) {
      const hz = i * binHz;
      const v = bins[i] / 255;
      if (hz <= 180) {
        bassSum += v;
        bassCount++;
      } else if (hz <= 2400) {
        midSum += v;
        midCount++;
      } else if (hz <= 11000) {
        highSum += v;
        highCount++;
      }
    }

    const bass = bassCount > 0 ? Math.min(1, (bassSum / bassCount) * 1.45) : 0;
    const mid = midCount > 0 ? Math.min(1, (midSum / midCount) * 1.65) : 0;
    const high = highCount > 0 ? Math.min(1, (highSum / highCount) * 2.1) : 0;
    const beatPulse = this.getBeatPulse();

    out.bass = bass;
    out.mid = mid;
    out.high = high;
    out.beat = Math.max(beatPulse * 0.65, bass * 0.95);
  }

  private schedPreview(): void {
    if (!this.bus || !this.ctx) return;
    const h = this.beat / 2;
    while (this.t0 + this.n * h < this.ctx.currentTime + 0.25) {
      this.step(this.n, this.t0 + this.n * h);
      this.n++;
    }
  }

  private step(n: number, t: number): void {
    const b = this.bus;
    if (!b) return;
    const beat = this.isPreview ? ((n / 2) % 32) + 32 : n / 2;
    const sec = getSectionAtBeat(beat);
    const bar = (n >> 3) & 3;
    const s = n & 7;
    const tr = this.track;
    const halfBeat = this.beat / 2;

    // 1. Kick drum (4-on-the-floor except breakdown)
    if (sec !== 'break' && (s & 1) === 0) {
      this.osc('sine', 155, t, 0.22, sec === 'drop' ? 0.95 : 0.8, 42, b);
      if (sec === 'drop') {
        this.osc('triangle', 95, t, 0.1, 0.25, 45, b);
      }
    }

    // 2. Hats & Percussion
    if (sec === 'drop' || sec === 'verse') {
      if (s & 1) {
        this.noiseHit(t, sec === 'drop' ? 0.08 : 0.05, 0.2, 'highpass', 7200, 0, b);
      } else if (sec === 'drop') {
        this.noiseHit(t + halfBeat * 0.5, 0.03, 0.08, 'highpass', 9000, 0, b);
      }
    } else if (sec === 'intro') {
      if (s & 1) this.noiseHit(t, 0.04, 0.12, 'highpass', 7500, 0, b);
    }

    // 3. Snare / Clap & Build-up Snare Roll
    if (sec === 'buildup') {
      this.noiseHit(t, 0.09, 0.16, 'bandpass', 1900, 2600, b);
      if (beat >= 30 || (beat >= 70 && beat < 72)) {
        this.noiseHit(t + halfBeat * 0.5, 0.07, 0.14, 'bandpass', 2300, 3200, b);
      }
    } else if (s === 2 || s === 6) {
      const snareVol = sec === 'break' ? 0.09 : sec === 'drop' ? 0.24 : 0.18;
      this.noiseHit(t, 0.13, snareVol, 'bandpass', 1800, 1200, b);
      if (sec === 'drop') {
        this.osc('triangle', 200, t, 0.08, 0.16, 110, b);
      }
    }

    // 4. Driving Bassline
    const bassStep = tr.bassPattern[s] ?? 0;
    if (bassStep >= 0 && sec !== 'break') {
      const root = tr.roots[bar];
      const freq =
        bassStep === 1 ? root * 2 : bassStep === 0.5 ? root * 1.5 : root;
      const bassCutoff = sec === 'drop' ? 1400 : sec === 'verse' ? 950 : 650;
      const bassVol = sec === 'drop' ? 0.15 : 0.11;
      this.osc('sawtooth', freq, t, halfBeat * 0.9, bassVol, 0, b, bassCutoff);
    }

    // 5. Chord Stabs / Arp Pad
    const chord = tr.chords[bar];
    if (sec === 'drop' && (s === 0 || s === 3 || s === 6)) {
      for (const cf of chord) {
        this.osc('sawtooth', cf, t, halfBeat * 1.2, 0.045, 0, b, 2400);
      }
    } else if (sec === 'break' || sec === 'intro') {
      const arpFreq = chord[n % 3] * (sec === 'break' ? 2 : 1);
      this.osc('triangle', arpFreq, t, 0.35, 0.07, 0, b);
    } else {
      this.osc('triangle', chord[n % 3] * 2, t, 0.28, 0.055, 0, b);
    }

    // 6. Lead Melody (matches 3D key spawns)
    const leadEntry = tr.lead[n % tr.lead.length];
    if (leadEntry && (sec === 'verse' || sec === 'drop' || sec === 'buildup')) {
      const [leadFreq] = leadEntry;
      const leadVol = sec === 'drop' ? 0.11 : 0.075;
      this.osc(tr.leadWave, leadFreq, t, halfBeat * 1.15, leadVol, 0, b, 3400);
      if (sec === 'drop') {
        this.osc('sine', leadFreq * 2, t, halfBeat * 0.8, 0.035, 0, b);
      }
    }
  }

  /**
   * Triggers the real acoustic Salamander Grand Piano Tone.Sampler matched strictly to the
   * hit note's quantized pitch (`noteName`), hold length (`duration`), and dynamics (`velocity`).
   */
  playMatchedPianoNote(matchedNote: MatchedNotePayload, perfect = false): void {
    const c = this.ctx;
    if (!c) return;
    if (c.state === 'suspended') {
      void Tone.start().catch(() => {});
    }

    const noteName =
      matchedNote.noteName ??
      (matchedNote.midi !== undefined
        ? Tone.Midi(matchedNote.midi).toNote()
        : Tone.Frequency(matchedNote.freqHz ?? 440).toNote());
    const duration = Math.max(0.08, matchedNote.duration ?? matchedNote.durationSec ?? 0.35);
    const velocity = THREE.MathUtils.clamp(
      (matchedNote.velocity ?? 0.85) * (perfect ? 1.05 : 0.92),
      0.15,
      1.0,
    );

    if (this.pianoSampler && this.pianoSampler.loaded) {
      this.pianoSampler.triggerAttackRelease(noteName, duration, Tone.now(), velocity);
    }
  }

  note(
    lane: number,
    perfect: boolean,
    matchedNoteOrFreqHz?: MatchedNotePayload | number,
    durationSec?: number,
    velocity?: number,
  ): void {
    if (typeof matchedNoteOrFreqHz === 'object' && matchedNoteOrFreqHz !== null) {
      this.playMatchedPianoNote(matchedNoteOrFreqHz, perfect);
      return;
    }
    const freqHz = matchedNoteOrFreqHz ?? FREQ[lane] ?? FREQ[0];
    this.playMatchedPianoNote(
      {
        freqHz,
        duration: durationSec ?? (perfect ? 0.45 : 0.35),
        velocity: velocity ?? (perfect ? 0.92 : 0.78),
      },
      perfect,
    );
  }

  error(): void {
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    this.osc('sawtooth', 140, t, 0.4, 0.25, 55, this.sfxGain);
    this.osc('square', 95, t, 0.3, 0.1, 50, this.sfxGain);
  }

  whoosh(): void {
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    this.noiseHit(t, 0.7, 0.08, 'bandpass', 300, 2600, this.sfxGain);
  }
}
