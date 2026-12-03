import * as THREE from 'three';
import { AudioManager } from './AudioManager';
import {
  AudioEnvelopeFilter,
  createAudioReactiveUniforms,
  type AudioBandSample,
  type AudioReactiveUniforms,
} from './AudioShaderUniforms';
import type { MidiTranscriptionResult } from './AudioToMidiAMT';
import type {
  AudioTrajectoryOutput,
  AudioTrajectoryTuning,
} from './AudioTrajectoryAdapter';
import { AudioWorkerClient } from './AudioWorkerClient';
import { CameraController } from './CameraController';
import type { TrackPhysicsReport } from './CoasterGenerator';
import {
  COL,
  DEFAULT_AUDIO_TUNING_CONFIG,
  detectSoftwareGl,
  type Difficulty,
  type GameConfig,
  getDiffConfig,
  loadAngle,
  loadAudioTuning,
  loadDifficulty,
  loadMusicVolume,
  loadTouchOpacity,
  loadTrackId,
  loadTrackSeed,
  randomTrackSeed,
  saveAngle,
  saveAudioTuning,
  saveDifficulty,
  saveMusicVolume,
  saveTouchOpacity,
  saveTrackId,
  saveTrackSeed,
} from './config';
import { EnvironmentManager } from './EnvironmentManager';
import { InputController } from './InputController';
import type { MelodyTrack } from './melody';
import { BurstPool, HitZone, NoteRenderer } from './NoteRenderer';
import { RhythmManager, type JudgeResult } from './RhythmManager';
import { TrackManager } from './TrackManager';
import { BUILT_IN_TRACKS, getTrackById, type MusicTrackDef } from './tracks';

export type GameState = 'menu' | 'play' | 'pause' | 'over';
export type TrackMode = 'seeded' | 'audio';

export interface HudSnapshot {
  state: GameState;
  score: number;
  lives: number;
  maxLives: number;
  combo: number;
  progress: number;
  win: boolean;
  hits: number;
  totalNotes: number;
  yawDeg: number;
  pitchDeg: number;
  touchOpacity: number;
  diff: Difficulty;
  trackId: string;
  trackTitle: string;
  trackGenre: string;
  trackBpm: number;
  trackAccent: string;
  hasCustomTrack: boolean;
  customTrackHasAudioSync: boolean;
  customTrackName: string | null;
  previewing: boolean;
  musicVolume: number;
  musicMuted: boolean;
  trackSeed: number;
  trackMode: TrackMode;
  audioAnomalyCount: number;
  audioKeyframeCount: number;
  audioTuning: AudioTrajectoryTuning;
  isAnalyzingAudio: boolean;
  musicalKey: string | null;
  detectedBpm: number | null;
  transcribedNoteCount: number;
  trackReport: TrackPhysicsReport;
}

export interface JudgeEvent {
  id: number;
  text: string;
  color: string;
}

export interface EngineCallbacks {
  onHudChange: (snapshot: HudSnapshot) => void;
  onJudge: (event: JudgeEvent) => void;
}

export class GameEngine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly cam: THREE.PerspectiveCamera;
  private readonly audio: AudioManager;
  private rhythm: RhythmManager;
  private readonly track: TrackManager;
  private readonly env: EnvironmentManager;
  private readonly camCtl: CameraController;
  private readonly notes: NoteRenderer;
  private readonly zone: HitZone;
  private readonly fx: BurstPool;
  private readonly input: InputController;
  private readonly clock = new THREE.Clock();
  private readonly wp = new THREE.Vector3();
  private readonly notePos = new THREE.Vector3();
  private readonly noteQuat = new THREE.Quaternion();
  private readonly isSoftwareGl: boolean;
  private readonly callbacks: EngineCallbacks;

  private readonly audioUniforms: AudioReactiveUniforms = createAudioReactiveUniforms();
  private readonly audioEnvelope = new AudioEnvelopeFilter(this.audioUniforms);
  private readonly bandSample: AudioBandSample = { bass: 0, mid: 0, high: 0, beat: 0 };
  private readonly workerClient = new AudioWorkerClient();

  private diff: Difficulty;
  private trackId: string;
  private trackSeed: number;
  private trackMode: TrackMode = 'seeded';
  private audioTrackOutput: AudioTrajectoryOutput | null = null;
  private audioTuning: AudioTrajectoryTuning;
  private tuningRebuildTimer = 0;
  private isAnalyzingAudio = false;
  private customTrackName: string | null = null;
  private customBuffer: AudioBuffer | null = null;
  private customTranscription: MidiTranscriptionResult | null = null;
  private customMelody: MelodyTrack | null = null;
  private musicVolume: number;
  private musicMuted = false;
  private previewing = false;
  private cfg: GameConfig;
  private state: GameState = 'menu';
  private prevState: GameState = 'menu';
  private restartOnClose = false;
  private s = 0;
  private score = 0;
  private combo = 0;
  private lives: number;
  private sec = -1;
  private win = false;
  private finalProgress = 0;
  private yawDeg: number;
  private pitchDeg: number;
  private touchOpacity: number;
  private judgeSeq = 0;
  private lastHudKey = '';
  private frameId = 0;
  private disposed = false;

  private readonly onResizeBound = () => this.resize();
  private readonly onVisibilityBound = () => {
    if (document.hidden) {
      this.audio.pause();
    } else if (this.state === 'play' || this.previewing) {
      this.audio.resume();
    }
  };
  private readonly onOrientationBound = () => window.setTimeout(() => this.resize(), 150);

  constructor(canvas: HTMLCanvasElement, callbacks: EngineCallbacks) {
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareGl();

    this.diff = loadDifficulty();
    this.trackId = loadTrackId();
    if (this.trackId === 'custom') {
      this.trackId = BUILT_IN_TRACKS[0].id;
    }
    this.trackSeed = loadTrackSeed();
    this.audioTuning = loadAudioTuning();
    this.musicVolume = loadMusicVolume();
    const activeTrack = this.getActiveTrack();
    this.cfg = getDiffConfig(this.diff, activeTrack.bpm);
    this.lives = this.cfg.lives;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );

    this.scene = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(72, 1, 0.3, 1500);
    this.scene.add(this.cam);

    this.audio = new AudioManager();
    this.audio.setMusicVolume(this.musicVolume);
    this.rhythm = new RhythmManager(this.cfg, activeTrack, null);
    const minTrackLen = Math.max(2000, Math.ceil((this.rhythm.end + this.cfg.lead + 12) * this.cfg.speed));
    this.track = new TrackManager(
      this.scene,
      minTrackLen,
      this.renderer,
      this.trackSeed,
      this.audioUniforms,
    );
    this.env = new EnvironmentManager(
      this.scene,
      this.cam,
      this.track,
      this.cfg,
      this.renderer,
      this.audioUniforms,
    );

    const ang = loadAngle();
    this.yawDeg = ang.yaw;
    this.pitchDeg = ang.pitch;
    this.touchOpacity = loadTouchOpacity();
    this.camCtl = new CameraController(this.cam, this.track, this.yawDeg, this.pitchDeg);

    this.notes = new NoteRenderer(
      this.scene,
      this.rhythm.notes,
      this.track,
      this.cfg,
      this.touchOpacity,
    );
    this.zone = new HitZone(this.scene, this.track, this.cfg);
    this.fx = new BurstPool(this.scene);

    this.input = new InputController(
      canvas,
      this.cam,
      this.notes,
      (l) => this.pressLane(l),
      (idx, hitPoint) => this.tapNote(idx, hitPoint),
    );

    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('orientationchange', this.onOrientationBound);
    document.addEventListener('visibilitychange', this.onVisibilityBound);
    this.resize();
    this.emitHud(true);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.cam);
    }

    this.scheduleNextFrame();
  }

  private isCustomActive(): boolean {
    return this.trackId === 'custom' && (this.customBuffer !== null || this.customMelody !== null);
  }

  private isCustomMelodyActive(): boolean {
    return this.trackId === 'custom' && this.customMelody !== null;
  }

  private getActiveTrack(): MusicTrackDef {
    return getTrackById(this.trackId);
  }

  private getBaseBpm(): number {
    if (this.isCustomMelodyActive() && this.customMelody) return this.customMelody.bpm;
    return this.isCustomActive()
      ? this.customTranscription?.tempoEstimateBpm || 116
      : this.getActiveTrack().bpm;
  }

  /**
   * Explicit memory cleanup hook before loading a new song or switching coaster layouts.
   * Stops active audio, disposes chunk/instanced geometries, clears note meshes, and resets shader envelopes.
   */
  cleanupTrack(releaseAudioBuffer = false): void {
    this.audio.stop();
    this.previewing = false;
    this.track.cleanupTrack();
    this.env.cleanupTrack();
    this.notes.cleanupTrack();
    this.zone.reset();
    this.audioEnvelope.reset();
    if (releaseAudioBuffer) {
      this.audio.clearCustomBuffer();
      this.customBuffer = null;
      this.customTranscription = null;
      this.customMelody = null;
      this.audioTrackOutput = null;
    }
  }

  private rebuildRhythm(forceSeededRebuild = false): void {
    const activeTrack = this.getActiveTrack();
    this.cfg = getDiffConfig(this.diff, this.getBaseBpm());

    if (!(this.isCustomActive() && this.trackMode === 'audio')) {
      const estLen = Math.max(2000, Math.ceil((this.rhythm.end + this.cfg.lead + 12) * this.cfg.speed));
      if (forceSeededRebuild || this.track.isAudioDriven || this.track.length < estLen) {
        this.track.rebuild(this.trackSeed, estLen);
        this.env.syncTrack(this.track);
        this.zone.reset();
      }
    }

    this.rhythm = new RhythmManager(
      this.cfg,
      activeTrack,
      this.isCustomActive() ? this.customBuffer : null,
      this.track,
      this.isCustomActive() ? this.customTranscription : null,
      this.isCustomMelodyActive() ? this.customMelody : null,
    );

    if (!this.track.isAudioDriven) {
      const neededLen = Math.max(2000, Math.ceil((this.rhythm.end + this.cfg.lead + 12) * this.cfg.speed));
      if (this.track.length < neededLen) {
        this.track.rebuild(this.trackSeed, neededLen);
        this.env.syncTrack(this.track);
        this.zone.reset();
      }
    }

    this.notes.setNotes(this.rhythm.notes, this.cfg);
    this.env.setReveal(this.cfg.reveal, this.cfg);
    this.lives = this.cfg.lives;
  }

  private async rebuildAudioTrackOffThread(): Promise<void> {
    if (!this.customBuffer) return;
    const buffer = this.customBuffer;
    const nextCfg = getDiffConfig(this.diff, this.getBaseBpm());
    this.isAnalyzingAudio = true;
    this.emitHud(true);

    try {
      const out = await this.workerClient.buildAsync(
        buffer,
        nextCfg.speed,
        nextCfg.lead,
        this.trackSeed,
        this.audioTuning,
      );
      if (this.disposed || this.customBuffer !== buffer || this.trackMode !== 'audio') return;

      if (out.transcription) {
        this.customTranscription = out.transcription;
      }
      this.cfg = getDiffConfig(this.diff, this.getBaseBpm());
      this.audioTrackOutput = this.track.applyAudioTrajectoryOutput(out, this.cfg.lead);
      this.env.syncTrack(this.track);
      this.zone.reset();
      this.rebuildRhythm();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      throw err;
    } finally {
      this.isAnalyzingAudio = false;
      this.emitHud(true);
    }
  }

  setTrackSeed(seed: number): void {
    const clean = Math.max(1, Math.min(999999, Math.floor(seed) || 1));
    this.trackSeed = clean;
    this.trackMode = 'seeded';
    saveTrackSeed(clean);
    this.rebuildRhythm(true);
    if (this.state === 'pause') {
      this.restartOnClose = true;
    } else {
      this.s = 0;
      this.camCtl.snap = true;
    }
    this.emitHud(true);
  }

  randomizeTrack(): void {
    this.setTrackSeed(randomTrackSeed(this.trackSeed));
  }

  setAudioTuning(partial: Partial<AudioTrajectoryTuning>): void {
    this.audioTuning = {
      peakSensitivity: THREE.MathUtils.clamp(
        partial.peakSensitivity ?? this.audioTuning.peakSensitivity,
        0.8,
        2.8,
      ),
      minKeyframeInterval: THREE.MathUtils.clamp(
        partial.minKeyframeInterval ?? this.audioTuning.minKeyframeInterval,
        0.2,
        0.6,
      ),
      bassDropScale: THREE.MathUtils.clamp(
        partial.bassDropScale ?? this.audioTuning.bassDropScale,
        0.5,
        2.0,
      ),
    };
    saveAudioTuning(this.audioTuning);
    this.emitHud(true);

    if (this.isCustomActive() && this.trackMode === 'audio') {
      window.clearTimeout(this.tuningRebuildTimer);
      this.tuningRebuildTimer = window.setTimeout(() => {
        if (this.disposed || !this.isCustomActive() || this.trackMode !== 'audio') return;
        if (this.state === 'pause') this.restartOnClose = true;
        void this.rebuildAudioTrackOffThread();
      }, 160);
    }
  }

  resetAudioTuning(): void {
    this.setAudioTuning({ ...DEFAULT_AUDIO_TUNING_CONFIG });
  }

  toggleTrackMode(): void {
    if (!this.isCustomActive()) return;
    this.trackMode = this.trackMode === 'audio' ? 'seeded' : 'audio';
    if (this.trackMode === 'audio') {
      if (this.state === 'pause') this.restartOnClose = true;
      else {
        this.s = 0;
        this.camCtl.snap = true;
      }
      void this.rebuildAudioTrackOffThread();
      return;
    }
    this.rebuildRhythm(true);
    if (this.state === 'pause') {
      this.restartOnClose = true;
    } else {
      this.s = 0;
      this.camCtl.snap = true;
    }
    this.emitHud(true);
  }

  private scheduleNextFrame(): void {
    if (this.disposed) return;
    if (this.isSoftwareGl) {
      this.afterDraw(() => this.tick());
    } else {
      this.frameId = requestAnimationFrame(() => this.tick());
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (status === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  resize(): void {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    const a = w / h;
    this.renderer.setSize(w, h, false);
    this.cam.aspect = a;
    this.cam.fov = a < 1 ? Math.min(108, Math.max(88, (2 * Math.atan(0.55 / a) * 180) / Math.PI)) : 72;
    this.cam.updateProjectionMatrix();
  }

  setAngle(y: number, p: number): void {
    this.yawDeg = THREE.MathUtils.clamp(Math.round(y), -60, 60);
    this.pitchDeg = THREE.MathUtils.clamp(Math.round(p), -40, 25);
    this.camCtl.setAngle(this.yawDeg, this.pitchDeg);
    saveAngle(this.yawDeg, this.pitchDeg);
    this.emitHud(true);
  }

  setTouchOpacity(opacity: number): void {
    this.touchOpacity = THREE.MathUtils.clamp(opacity, 0, 1);
    this.notes.setTouchOpacity(this.touchOpacity);
    saveTouchOpacity(this.touchOpacity);
    this.emitHud(true);
  }

  setDifficulty(diff: Difficulty): void {
    if (diff === this.diff) return;
    this.diff = diff;
    saveDifficulty(diff);
    if (this.isCustomActive() && this.trackMode === 'audio') {
      if (this.state === 'pause') this.restartOnClose = true;
      void this.rebuildAudioTrackOffThread().then(() => {
        if (this.previewing) {
          this.audio.startPreview(this.cfg, this.getActiveTrack(), this.customBuffer);
        }
      });
      this.emitHud(true);
      return;
    }
    this.rebuildRhythm();
    if (this.state === 'pause') {
      this.restartOnClose = true;
    } else if (this.previewing) {
      this.audio.startPreview(
        this.cfg,
        this.getActiveTrack(),
        this.isCustomActive() ? this.customBuffer : null,
        this.isCustomMelodyActive() ? this.customMelody : null,
      );
    }
    this.emitHud(true);
  }

  selectTrack(id: string): void {
    if (id === 'custom' && !this.customBuffer && !this.customMelody) return;
    this.trackId = id;
    if (id !== 'custom') {
      saveTrackId(id);
      this.trackMode = 'seeded';
      this.rebuildRhythm();
    } else if (this.customMelody) {
      this.trackMode = 'seeded';
      this.rebuildRhythm(true);
      if (this.state === 'pause') {
        this.restartOnClose = true;
      } else {
        this.s = 0;
        this.camCtl.snap = true;
        if (this.previewing) {
          this.audio.startPreview(this.cfg, this.getActiveTrack(), null, this.customMelody);
        }
      }
      this.emitHud(true);
      return;
    } else {
      this.trackMode = 'audio';
      if (this.state === 'pause') {
        this.restartOnClose = true;
      } else {
        this.s = 0;
        this.camCtl.snap = true;
      }
      void this.rebuildAudioTrackOffThread().then(() => {
        if (this.previewing) {
          this.audio.startPreview(this.cfg, this.getActiveTrack(), this.customBuffer);
        }
      });
      this.emitHud(true);
      return;
    }
    if (this.state === 'pause') {
      this.restartOnClose = true;
    } else {
      this.s = 0;
      this.camCtl.snap = true;
      if (this.previewing) {
        this.audio.startPreview(
          this.cfg,
          this.getActiveTrack(),
          this.isCustomActive() ? this.customBuffer : null,
          this.isCustomMelodyActive() ? this.customMelody : null,
        );
      }
    }
    this.emitHud(true);
  }

  private getTrackCycle(): string[] {
    const ids = BUILT_IN_TRACKS.map((t) => t.id);
    if (this.customBuffer || this.customMelody) ids.push('custom');
    return ids;
  }

  nextTrack(): void {
    const ids = this.getTrackCycle();
    const cur = ids.indexOf(this.trackId);
    const next = ids[(cur + 1) % ids.length];
    this.selectTrack(next);
  }

  prevTrack(): void {
    const ids = this.getTrackCycle();
    const cur = ids.indexOf(this.trackId);
    const prev = ids[(cur - 1 + ids.length) % ids.length];
    this.selectTrack(prev);
  }

  togglePreview(): void {
    if (this.state === 'play' || this.state === 'pause') return;
    if (this.previewing) {
      this.previewing = false;
      this.audio.stop();
    } else {
      this.previewing = true;
      this.audio.startPreview(
        this.cfg,
        this.getActiveTrack(),
        this.isCustomActive() ? this.customBuffer : null,
        this.isCustomMelodyActive() ? this.customMelody : null,
      );
    }
    this.emitHud(true);
  }

  async loadCustomAudio(file: File): Promise<void> {
    this.workerClient.cancelPending();
    this.isAnalyzingAudio = true;
    this.emitHud(true);

    try {
      const buffer = await this.audio.decodeAudioFile(file);
      const nextCfg = getDiffConfig(this.diff, 116);
      const out = await this.workerClient.buildAsync(
        buffer,
        nextCfg.speed,
        nextCfg.lead,
        this.trackSeed,
        this.audioTuning,
      );
      if (this.disposed) return;

      // Strictly dispose prior song's geometries, instanced buffers, and AudioBuffer before binding the new song
      this.cleanupTrack(true);

      this.customBuffer = buffer;
      this.customTranscription = out.transcription ?? null;
      this.customTrackName = file.name.replace(/\.[^.]+$/, '') || 'Custom Track';
      this.trackId = 'custom';
      this.trackMode = 'audio';
      this.cfg = getDiffConfig(this.diff, this.getBaseBpm());
      this.audioTrackOutput = this.track.applyAudioTrajectoryOutput(out, this.cfg.lead);
      this.env.syncTrack(this.track);
      this.rebuildRhythm();

      if (this.state === 'pause') {
        this.restartOnClose = true;
      } else {
        this.s = 0;
        this.camCtl.snap = true;
        if (this.state === 'menu' || this.state === 'over') {
          this.previewing = true;
          this.audio.startPreview(this.cfg, this.getActiveTrack(), this.customBuffer);
        }
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      throw err;
    } finally {
      this.isAnalyzingAudio = false;
      this.emitHud(true);
    }
  }

  loadCustomMelody(melody: MelodyTrack, title: string): void {
    this.workerClient.cancelPending();
    this.cleanupTrack(true);
    this.customMelody = melody;
    this.customTrackName = title.trim() || 'Custom Melody';
    this.trackId = 'custom';
    this.trackMode = 'seeded';
    this.cfg = getDiffConfig(this.diff, melody.bpm);
    this.rebuildRhythm(true);

    if (this.state === 'pause') {
      this.restartOnClose = true;
    } else {
      this.s = 0;
      this.camCtl.snap = true;
      if (this.state === 'menu' || this.state === 'over') {
        this.previewing = true;
        this.audio.startPreview(this.cfg, this.getActiveTrack(), null, melody);
      }
    }
    this.emitHud(true);
  }

  setMusicVolume(vol: number): void {
    this.musicVolume = THREE.MathUtils.clamp(vol, 0, 1);
    this.audio.setMusicVolume(this.musicVolume);
    saveMusicVolume(this.musicVolume);
    if (this.musicMuted && this.musicVolume > 0) {
      this.musicMuted = false;
      this.audio.setMuted(false);
    }
    this.emitHud(true);
  }

  toggleMute(): void {
    this.musicMuted = !this.musicMuted;
    this.audio.setMuted(this.musicMuted);
    this.emitHud(true);
  }

  openSettings(): void {
    this.audio.init();
    if (this.state !== 'pause') {
      this.prevState = this.state;
      this.restartOnClose = false;
    }
    if (this.state === 'play') {
      this.state = 'pause';
      this.audio.pause();
      this.emitHud(true);
    }
  }

  closeSettings(): void {
    if (this.restartOnClose) {
      this.restartOnClose = false;
      this.start();
      return;
    }
    if (this.prevState === 'play' && this.state === 'pause') {
      this.state = 'play';
      this.audio.resume();
      this.emitHud(true);
    }
  }

  start(): void {
    this.previewing = false;
    this.audio.init();
    this.rhythm.reset();
    this.notes.reset();
    this.zone.reset();
    this.score = 0;
    this.combo = 0;
    this.lives = this.cfg.lives;
    this.sec = -1;
    this.win = false;
    this.finalProgress = 0;
    this.restartOnClose = false;
    this.camCtl.snap = true;
    this.audio.start(
      this.cfg,
      this.getActiveTrack(),
      this.isCustomActive() ? this.customBuffer : null,
      this.isCustomMelodyActive() ? this.customMelody : null,
    );
    this.state = 'play';
    this.s = this.track.timeToArcLength(-this.cfg.lead, this.cfg.lead, this.cfg.speed);
    this.emitHud(true);
  }

  private applyHit(
    res: Extract<JudgeResult, { type: 'perfect' | 'good' }>,
    impactPoint?: THREE.Vector3,
  ): void {
    const l = res.note.lane;
    const perf = res.type === 'perfect';
    this.combo++;
    this.score += (perf ? 100 : 60) + Math.min(this.combo, 20) * 5;
    this.audio.note(l, perf, res.note);
    this.zone.flash(l, 1);
    this.notes.triggerHit(res.idx);
    this.notes.noteOrientation(res.idx, this.notePos, this.noteQuat);
    const burstPos = impactPoint ?? this.notes.worldPos(res.idx, this.wp);
    this.fx.burst(burstPos, this.noteQuat, COL[l], perf);
    const judgeBase = perf ? 'PERFECT' : 'GOOD';
    const judgeLabel = res.note.noteName ? `${judgeBase} · ${res.note.noteName}` : judgeBase;
    this.emitJudge(judgeLabel, perf ? '#fff27a' : '#7ff3ff');
  }

  private pressLane(l: number): void {
    this.zone.flash(l, 0.45);
    if (this.state !== 'play') return;
    const r = this.rhythm.press(l, this.audio.time);
    if (r.type === 'none') return;
    if (r.type === 'wrong') {
      this.fail('WRONG');
      return;
    }
    if (r.type === 'perfect' || r.type === 'good') {
      this.applyHit(r);
    }
  }

  private tapNote(idx: number, hitPoint?: THREE.Vector3): void {
    if (this.state !== 'play') return;
    const r = this.rhythm.tap(idx, this.audio.time);
    if (r.type === 'none') return;
    if (r.type === 'early') {
      this.notes.triggerPulse(idx);
      return;
    }
    if (r.type === 'perfect' || r.type === 'good') {
      this.applyHit(r, hitPoint);
    }
  }

  private fail(text: string): void {
    this.combo = 0;
    this.lives--;
    this.audio.error();
    this.emitJudge(text, '#ff5470');
    if (this.lives <= 0) {
      this.end(false);
    }
  }

  private end(win: boolean): void {
    this.finalProgress = win
      ? 1
      : Math.max(0, Math.min(1, this.audio.time / this.rhythm.end));
    this.win = win;
    this.state = 'over';
    this.previewing = false;
    this.audio.stop();
    this.emitHud(true);
  }

  private getProgress(): number {
    if (this.state === 'menu') return 0;
    if (this.state === 'over') return this.finalProgress;
    return Math.max(0, Math.min(1, this.audio.time / this.rhythm.end));
  }

  private emitJudge(text: string, color: string): void {
    this.callbacks.onJudge({ id: ++this.judgeSeq, text, color });
  }

  private emitHud(force = false): void {
    const progress = this.getProgress();
    const progPermille = Math.round(progress * 1000);
    const touchPct = Math.round(this.touchOpacity * 100);
    const volPct = Math.round(this.musicVolume * 100);
    const isCustom = this.isCustomActive();
    const t = this.getActiveTrack();
    const trackTitle = isCustom ? this.customTrackName || 'Custom Track' : t.title;
    const trackGenre = isCustom
      ? this.isCustomMelodyActive()
        ? 'Custom Melody'
        : 'Custom Audio'
      : t.genre;
    const trackAccent = isCustom ? '#7ff3ff' : t.accentCss;

    const musicalKey = isCustom ? this.rhythm.musicalKey : null;
    const detectedBpm = isCustom ? this.rhythm.detectedBpm : null;
    const transcribedNoteCount = isCustom ? this.rhythm.notes.length : 0;

    const audioKeyframeCount = this.audioTrackOutput?.keyframeCount ?? 0;
    const tuningKey = `${this.audioTuning.peakSensitivity.toFixed(2)}|${this.audioTuning.minKeyframeInterval.toFixed(2)}|${this.audioTuning.bassDropScale.toFixed(2)}`;

    const key = `${this.state}|${this.score}|${this.lives}|${this.cfg.lives}|${this.combo}|${progPermille}|${this.yawDeg}|${this.pitchDeg}|${touchPct}|${this.diff}|${this.trackId}|${trackTitle}|${this.previewing}|${volPct}|${this.musicMuted}|${this.win}|${this.trackSeed}|${this.trackMode}|${this.isAnalyzingAudio}|${musicalKey ?? ''}|${detectedBpm ?? 0}|${transcribedNoteCount}|${audioKeyframeCount}|${tuningKey}|${this.track.report.totalLength}`;
    if (!force && key === this.lastHudKey) return;
    this.lastHudKey = key;

    this.callbacks.onHudChange({
      state: this.state,
      score: this.score,
      lives: Math.max(0, this.lives),
      maxLives: this.cfg.lives,
      combo: this.combo,
      progress,
      win: this.win,
      hits: this.rhythm.hits,
      totalNotes: this.rhythm.notes.length,
      yawDeg: this.yawDeg,
      pitchDeg: this.pitchDeg,
      touchOpacity: this.touchOpacity,
      diff: this.diff,
      trackId: this.trackId,
      trackTitle,
      trackGenre,
      trackBpm:
        this.isCustomMelodyActive() && this.customMelody
          ? Math.round(this.customMelody.bpm)
          : this.cfg.bpm,
      trackAccent,
      hasCustomTrack: this.customBuffer !== null || this.customMelody !== null,
      customTrackHasAudioSync: this.customBuffer !== null,
      customTrackName: this.customTrackName,
      previewing: this.previewing,
      musicVolume: this.musicVolume,
      musicMuted: this.musicMuted,
      trackSeed: this.trackSeed,
      trackMode: this.track.isAudioDriven ? 'audio' : 'seeded',
      audioAnomalyCount: this.audioTrackOutput?.anomalyCount ?? 0,
      audioKeyframeCount,
      audioTuning: { ...this.audioTuning },
      isAnalyzingAudio: this.isAnalyzingAudio,
      musicalKey,
      detectedBpm,
      transcribedNoteCount,
      trackReport: this.track.report,
    });
  }

  private tick(): void {
    if (this.disposed) return;

    const dt = Math.min(this.clock.getDelta(), 0.05);
    const sp = this.cfg.speed;
    let curSpeed = sp;

    if (this.state === 'play') {
      const gt = this.audio.time;
      this.s = this.track.timeToArcLength(gt, this.cfg.lead, sp);
      curSpeed = this.track.speedAtTime(gt, sp);
      for (const _ of this.rhythm.update(gt)) {
        this.fail('MISS');
        if (this.state !== 'play') break;
      }
      if (this.state === 'play') {
        const sec = this.track.secAt(this.s);
        if (sec !== this.sec) {
          if (this.sec >= 0) this.audio.whoosh();
          this.sec = sec;
        }
        if (gt > this.rhythm.end) {
          this.end(true);
        }
      }
      this.emitHud();
    } else if (this.state !== 'pause') {
      const loopLen = Math.max(120, Math.min(this.track.length - 40, this.track.length * 0.65));
      const nextS = this.s + dt * sp * 0.6;
      if (nextS >= loopLen) {
        this.s = nextS % loopLen;
        this.camCtl.snap = true;
      } else {
        this.s = nextS;
      }
    }

    const audioActive = this.state === 'play' || this.previewing;
    this.audio.sampleBands(this.bandSample, audioActive);
    this.audioEnvelope.update(dt, this.bandSample);

    this.camCtl.update(this.s, dt);
    this.env.update(dt, curSpeed, this.track);
    this.notes.update(this.s, dt);
    this.zone.update(this.s, dt, this.audioUniforms.uBeatPulse.value);
    this.fx.update(dt);
    this.renderer.render(this.scene, this.cam);

    this.scheduleNextFrame();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    window.clearTimeout(this.tuningRebuildTimer);
    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('orientationchange', this.onOrientationBound);
    document.removeEventListener('visibilitychange', this.onVisibilityBound);
    this.workerClient.dispose();
    this.input.dispose();
    this.cleanupTrack(true);
    this.track.dispose();
    this.env.dispose();
    this.notes.dispose();
    this.zone.dispose();
    this.fx.dispose();
    this.audio.dispose();
    this.renderer.dispose();
  }
}
