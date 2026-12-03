/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Music,
  Pause,
  Play,
  Shuffle,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { TrackPhysicsReport } from './game/CoasterGenerator';
import {
  CFG,
  DIFF,
  type Difficulty,
  loadAudioTuning,
  loadDifficulty,
  loadMusicVolume,
  loadTouchOpacity,
  loadTrackId,
  loadTrackSeed,
} from './game/config';
import { GameEngine, type HudSnapshot, type JudgeEvent } from './game/GameEngine';
import { parseMelodyText } from './game/melody';
import { BUILT_IN_TRACKS, getTrackById } from './game/tracks';

const PRESETS = [
  { label: 'Default', yaw: 0, pitch: -10 },
  { label: 'Steep', yaw: 0, pitch: -22 },
  { label: 'Low', yaw: 0, pitch: -4 },
  { label: 'Left', yaw: -28, pitch: -12 },
  { label: 'Right', yaw: 28, pitch: -12 },
] as const;

const DIFFICULTIES: Difficulty[] = ['easy', 'normal', 'hard'];

const initialDiff = loadDifficulty();
const initialTrack = getTrackById(loadTrackId());
const initialSeed = loadTrackSeed();
const INITIAL_REPORT: TrackPhysicsReport = {
  seed: initialSeed,
  archetypeId: 'inversion-blitz',
  archetypeName: 'Inversion Blitz',
  archetypeDesc: 'Clothoid teardrop loops, zero-G heartline rolls & corkscrew combos',
  totalLength: 2480,
  segmentCount: 14,
  elements: [],
  minY: 0,
  maxY: 85,
  elevationSpan: 85,
  minVerticalG: -1,
  maxVerticalG: 3.9,
  maxLateralG: 0.15,
  maxJerk: 38,
  maxBankDeg: 65,
  inversionCount: 4,
  hillCount: 3,
  turnCount: 6,
  minClearance: 18,
  continuityMaxAngleDeg: 3.2,
  valid: true,
};

const INITIAL_HUD: HudSnapshot = {
  state: 'menu',
  score: 0,
  lives: DIFF[initialDiff].lives,
  maxLives: DIFF[initialDiff].lives,
  combo: 0,
  progress: 0,
  win: false,
  hits: 0,
  totalNotes: 0,
  yawDeg: 0,
  pitchDeg: -10,
  touchOpacity: loadTouchOpacity(),
  diff: initialDiff,
  trackId: initialTrack.id,
  trackTitle: initialTrack.title,
  trackGenre: initialTrack.genre,
  trackBpm: Math.round(initialTrack.bpm * DIFF[initialDiff].tempoScale),
  trackAccent: initialTrack.accentCss,
  hasCustomTrack: false,
  customTrackHasAudioSync: false,
  customTrackName: null,
  previewing: false,
  musicVolume: loadMusicVolume(),
  musicMuted: false,
  trackSeed: initialSeed,
  trackMode: 'seeded',
  audioAnomalyCount: 0,
  audioKeyframeCount: 0,
  audioTuning: loadAudioTuning(),
  isAnalyzingAudio: false,
  musicalKey: null,
  detectedBpm: null,
  transcribedNoteCount: 0,
  trackReport: INITIAL_REPORT,
};

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [judge, setJudge] = useState<JudgeEvent | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pasteMelodyOpen, setPasteMelodyOpen] = useState(false);
  const [melodyText, setMelodyText] = useState('');
  const [songTitle, setSongTitle] = useState('');
  const [melodyError, setMelodyError] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const engine = new GameEngine(canvas, {
      onHudChange: (snapshot) => setHud(snapshot),
      onJudge: (event) => setJudge(event),
    });
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleStart = () => {
    engineRef.current?.start();
  };

  const handleOpenSettings = () => {
    engineRef.current?.openSettings();
    setSettingsOpen(true);
  };

  const handleCloseSettings = () => {
    setSettingsOpen(false);
    engineRef.current?.closeSettings();
  };

  const handleSetAngle = (yaw: number, pitch: number) => {
    engineRef.current?.setAngle(yaw, pitch);
  };

  const handleSetTouchOpacity = (opacity: number) => {
    engineRef.current?.setTouchOpacity(opacity);
  };

  const handleSetDifficulty = (diff: Difficulty) => {
    engineRef.current?.setDifficulty(diff);
  };

  const [seedInput, setSeedInput] = useState(String(initialSeed));

  useEffect(() => {
    setSeedInput(String(hud.trackSeed));
  }, [hud.trackSeed]);

  const handleSeedCommit = () => {
    const parsed = Math.floor(Number(seedInput));
    if (Number.isFinite(parsed) && parsed >= 1) {
      engineRef.current?.setTrackSeed(parsed);
    } else {
      setSeedInput(String(hud.trackSeed));
    }
  };

  const handleResetSettings = () => {
    engineRef.current?.setAngle(0, -10);
    engineRef.current?.setTouchOpacity(0.35);
    engineRef.current?.setDifficulty('normal');
    engineRef.current?.setMusicVolume(0.75);
    engineRef.current?.resetAudioTuning();
    engineRef.current?.selectTrack(BUILT_IN_TRACKS[0].id);
  };

  const handleLoadMelody = () => {
    try {
      const melody = parseMelodyText(melodyText);
      const engine = engineRef.current;
      if (!engine) throw new Error('The music player is not ready yet.');
      engine.loadCustomMelody(melody, songTitle);
      setMelodyError(null);
      setPasteMelodyOpen(false);
    } catch (error) {
      setMelodyError(error instanceof Error ? error.message : 'Could not load this melody.');
    }
  };


  const showHud = hud.state === 'play' || hud.state === 'pause';
  const showMenu = hud.state === 'menu' || hud.state === 'over';
  const maxLives = hud.maxLives || CFG.lives;
  const hearts = '♥'.repeat(hud.lives) + '♡'.repeat(Math.max(0, maxLives - hud.lives));
  const progressPct = Math.round(hud.progress * 100);
  const diffInfo = DIFF[hud.diff];

  return (
    <div className="relative h-full w-full overflow-hidden">
      <canvas ref={canvasRef} className="fixed inset-0 block h-full w-full touch-none" />

      {showHud && (
        <div
          className="pointer-events-none fixed inset-x-0 top-0 z-10 px-4 pt-3"
          style={{ textShadow: '0 1px 8px rgba(0,30,70,0.85)' }}
        >
          <div className="flex items-center justify-between gap-2.5 text-xl font-bold tracking-wider">
            <div className="flex items-center gap-3">
              <span>{hud.score}</span>
              <span className="hidden items-center gap-1.5 rounded-full border border-white/15 bg-[#0a0e2c]/70 px-2.5 py-0.5 text-xs font-semibold tracking-normal text-[#f2f6ff]/90 sm:inline-flex">
                <Music className="h-3.5 w-3.5" style={{ color: hud.trackAccent }} />
                {hud.trackTitle}
                {hud.trackId === 'custom' && hud.musicalKey ? ` · ${hud.musicalKey}` : ''}
              </span>
            </div>
            <span className="text-[#ff7ab8]">{hearts}</span>
            <div className="flex items-center gap-2">
              <span className="min-w-[74px] text-right text-[#7ff3ff]">
                {hud.combo > 1 ? `${hud.combo}× combo` : ''}
              </span>
              <button
                type="button"
                aria-label={hud.musicMuted ? 'Unmute Music' : 'Mute Music'}
                onClick={() => engineRef.current?.toggleMute()}
                className="pointer-events-auto grid h-9 w-9 cursor-pointer place-items-center rounded-full border border-[#78e6ff]/55 bg-[#0a0e2c]/80 text-[#f2f6ff] transition hover:bg-[#141a4a]"
              >
                {hud.musicMuted || hud.musicVolume === 0 ? (
                  <VolumeX className="h-4 w-4 text-[#ff7ab8]" />
                ) : (
                  <Volume2 className="h-4 w-4 text-[#7ff3ff]" />
                )}
              </button>
              <button
                type="button"
                aria-label="Settings"
                onClick={handleOpenSettings}
                className="pointer-events-auto grid h-9 w-9 cursor-pointer place-items-center rounded-full border border-[#78e6ff]/55 bg-[#0a0e2c]/80 text-lg font-bold text-[#f2f6ff] transition hover:bg-[#141a4a]"
              >
                ⚙
              </button>
            </div>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/30">
            <span
              className="block h-full bg-gradient-to-r from-[#38e8ff] to-[#b36bff] transition-[width] duration-100"
              style={{ width: `${Math.round(hud.progress * 1000) / 10}%` }}
            />
          </div>
        </div>
      )}

      {judge && (
        <div
          key={judge.id}
          className="animate-judge-pop pointer-events-none fixed inset-x-0 top-[34%] z-10 text-center text-4xl font-extrabold tracking-widest"
          style={{
            color: judge.color,
            textShadow: '0 2px 12px rgba(0,20,60,0.8)',
          }}
        >
          {judge.text}
        </div>
      )}

      {showMenu && (
        <div
          className="fixed inset-0 z-20 flex items-center justify-center p-3"
          style={{
            background: 'radial-gradient(circle, rgba(8,10,40,0.18), rgba(8,10,40,0.62))',
          }}
        >
          <div className="max-h-[92vh] w-full max-w-[min(94vw,460px)] overflow-auto rounded-[22px] border border-[#78e6ff]/45 bg-[#0a0e2c]/92 px-6 py-5 text-center shadow-[0_0_40px_rgba(90,110,255,0.4)]">
            <h1 className="m-0 mb-2 bg-gradient-to-r from-[#38e8ff] via-[#b36bff] to-[#ff6bd6] bg-clip-text text-[clamp(26px,6vw,38px)] leading-[1.05] font-black tracking-[0.1em] text-transparent">
              {hud.state === 'over' ? (
                hud.win ? (
                  'RIDE COMPLETE'
                ) : (
                  'GAME OVER'
                )
              ) : (
                <>
                  SKYLINE
                  <br />
                  RHYTHM RIDE
                </>
              )}
            </h1>

            {hud.state === 'over' ? (
              <p className="my-1.5 text-[15px] leading-relaxed text-[#f2f6ff]/95">
                Score <b>{hud.score}</b> · Progress <b>{progressPct}%</b>
                <br />
                Notes hit <b>{hud.hits}/{hud.totalNotes}</b> ({diffInfo.label})
              </p>
            ) : (
              <p className="my-1.5 text-[14px] leading-relaxed text-[#f2f6ff]/90">
                Tap the 3D keys or press{' '}
                {(['C', 'V', 'B', 'N'] as const).map((k) => (
                  <kbd
                    key={k}
                    className="mx-0.5 inline-block min-w-[20px] rounded border border-current px-1 py-0.5 text-xs font-extrabold"
                  >
                    {k}
                  </kbd>
                ))}{' '}
                in sync with the beat.
              </p>
            )}

            {/* Music Track Player */}
            <div className="mt-3 rounded-2xl border border-[#78e6ff]/25 bg-white/5 px-3 py-2.5 text-left">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[11px] font-bold tracking-wider text-[#7ff3ff] uppercase">
                  <Music className="h-3.5 w-3.5" />
                  Music Track Player
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setMelodyError(null);
                    setPasteMelodyOpen(true);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#78e6ff]/35 bg-white/8 px-2.5 py-0.5 text-[11px] font-bold text-[#f2f6ff] transition hover:bg-white/15 disabled:cursor-wait disabled:opacity-70"
                >
                  <Music className="h-3 w-3" />
                  Paste Melody
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Previous Track"
                  onClick={() => engineRef.current?.prevTrack()}
                  className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-full border border-white/15 bg-white/8 text-[#f2f6ff] transition hover:bg-white/15"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>

                <div className="min-w-0 flex-1 text-center">
                  <div
                    className="truncate text-sm font-extrabold"
                    style={{ color: hud.trackAccent }}
                  >
                    {hud.trackTitle}
                  </div>
                  <div className="text-[11px] text-[#f2f6ff]/70">
                    {hud.isAnalyzingAudio
                      ? 'Transcribing melody, key & 3D track...'
                      : hud.trackId === 'custom'
                        ? !hud.customTrackHasAudioSync
                          ? `Custom Melody · ${hud.trackBpm} BPM · ${hud.transcribedNoteCount} notes`
                          : hud.musicalKey
                          ? `Key: ${hud.musicalKey} · ${hud.detectedBpm ?? hud.trackBpm} BPM · ${hud.transcribedNoteCount} MIDI keys`
                          : hud.trackMode === 'audio'
                            ? `Spectral Sync · ${hud.audioAnomalyCount} impulse events`
                            : `Custom Audio · ${hud.trackBpm} BPM`
                        : `${hud.trackGenre} · ${hud.trackBpm} BPM`}
                  </div>
                </div>

                <button
                  type="button"
                  aria-label={hud.previewing ? 'Stop Preview' : 'Preview Track'}
                  onClick={() => engineRef.current?.togglePreview()}
                  className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-full border border-[#78e6ff]/45 bg-[#38e8ff]/20 text-[#f2f6ff] transition hover:bg-[#38e8ff]/35"
                >
                  {hud.previewing ? (
                    <Pause className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5 translate-x-[0.5px]" />
                  )}
                </button>

                <button
                  type="button"
                  aria-label="Next Track"
                  onClick={() => engineRef.current?.nextTrack()}
                  className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-full border border-white/15 bg-white/8 text-[#f2f6ff] transition hover:bg-white/15"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>

            </div>

            {/* Coaster Trajectory Generator */}
            <div className="mt-2.5 rounded-2xl border border-[#b36bff]/25 bg-white/5 px-3 py-2.5 text-left">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold tracking-wider text-[#c59bff] uppercase">
                  {hud.trackMode === 'audio'
                    ? 'Coaster Layout · Audio-Synced'
                    : `Coaster Layout · #${hud.trackSeed}`}
                </span>
                <div className="flex items-center gap-1.5">
                  {hud.trackId === 'custom' && hud.customTrackHasAudioSync && (
                    <button
                      type="button"
                      onClick={() => engineRef.current?.toggleTrackMode()}
                      className="cursor-pointer rounded-full border border-[#38e8ff]/45 bg-[#38e8ff]/15 px-2.5 py-0.5 text-[11px] font-bold text-[#7ff3ff] transition hover:bg-[#38e8ff]/28"
                    >
                      {hud.trackMode === 'audio' ? 'Use Seeded' : 'Audio Sync'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => engineRef.current?.randomizeTrack()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#b36bff]/45 bg-[#b36bff]/18 px-2.5 py-0.5 text-[11px] font-bold text-[#f2f6ff] transition hover:bg-[#b36bff]/32"
                  >
                    <Shuffle className="h-3 w-3" />
                    New Track
                  </button>
                </div>
              </div>
              <div className="text-sm font-extrabold text-[#f2f6ff]">
                {hud.trackReport.archetypeName}
              </div>
              {hud.trackMode === 'audio' && (
                <div className="mt-0.5 text-[11px] font-medium text-[#7ff3ff]/90">
                  {hud.trackReport.archetypeDesc} · {hud.audioKeyframeCount} keyframes
                </div>
              )}
              <div className="mt-0.5 text-[11px] leading-snug text-[#f2f6ff]/70">
                {hud.trackReport.totalLength} m · ΔH {hud.trackReport.elevationSpan} m ·{' '}
                {hud.trackReport.inversionCount}{' '}
                {hud.trackReport.inversionCount === 1 ? 'inversion' : 'inversions'} ·{' '}
                {hud.trackReport.minVerticalG.toFixed(1)}g to +
                {hud.trackReport.maxVerticalG.toFixed(1)}g
              </div>
            </div>

            {/* Difficulty Selector */}
            <div className="mt-2.5 rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5">
              <div className="mb-1.5 text-[11px] font-bold tracking-wider text-[#7ff3ff] uppercase">
                Difficulty
              </div>
              <div className="flex justify-center gap-2">
                {DIFFICULTIES.map((d) => {
                  const active = hud.diff === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => handleSetDifficulty(d)}
                      className={`cursor-pointer rounded-full border px-4 py-1.5 text-sm font-extrabold transition ${
                        active
                          ? 'border-transparent bg-gradient-to-r from-[#38e8ff] to-[#b36bff] text-[#06102a]'
                          : 'border-[#78e6ff]/40 bg-white/8 text-[#f2f6ff] hover:bg-white/15'
                      }`}
                    >
                      {DIFF[d].label}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1.5 text-xs text-[#f2f6ff]/75">{diffInfo.desc}</div>
            </div>

            <div className="mt-4 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={handleStart}
                className="cursor-pointer rounded-full bg-gradient-to-r from-[#38e8ff] to-[#b36bff] px-7 py-3 text-[17px] font-extrabold tracking-wider text-[#06102a] shadow-[0_0_22px_rgba(90,200,255,0.6)] transition hover:brightness-110"
              >
                {hud.state === 'over' ? (hud.win ? 'Ride Again' : 'Restart') : 'Start Game'}
              </button>
              <button
                type="button"
                onClick={handleOpenSettings}
                className="cursor-pointer rounded-full border border-[#78e6ff]/45 bg-white/12 px-5 py-3 text-[17px] font-extrabold tracking-wider text-[#f2f6ff] transition hover:bg-white/20"
              >
                ⚙ Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {pasteMelodyOpen && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-[#080a28]/75 p-3"
          onClick={(event) => {
            if (event.target === event.currentTarget) setPasteMelodyOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="paste-melody-title"
            className="max-h-[92vh] w-full max-w-[min(94vw,560px)] overflow-auto rounded-[22px] border border-[#78e6ff]/45 bg-[#0a0e2c] px-5 py-5 text-left shadow-[0_0_40px_rgba(90,110,255,0.5)]"
          >
            <h2
              id="paste-melody-title"
              className="mb-1 text-xl font-extrabold tracking-wider text-[#7ff3ff]"
            >
              PASTE MELODY
            </h2>
            <p className="mb-3 text-xs leading-relaxed text-[#f2f6ff]/75">
              Paste a JSON array with piano keys, optional frequencies in Hz, and note durations in
              ms. Use <code>REST</code> or <code>"freq": 0</code> for pauses.
            </p>
            <label
              htmlFor="melody-json"
              className="mb-1 block text-xs font-bold tracking-wider text-[#f2f6ff]/90 uppercase"
            >
              Melody JSON
            </label>
            <textarea
              id="melody-json"
              autoFocus
              rows={9}
              value={melodyText}
              onChange={(event) => {
                setMelodyText(event.target.value);
                setMelodyError(null);
              }}
              placeholder={'[\n  { "key": "B4", "freq": 493.88, "ms": 400 },\n  { "key": "G4", "ms": 400 },\n  { "key": "REST", "ms": 250 }\n]'}
              spellCheck={false}
              className="w-full resize-y rounded-xl border border-white/20 bg-[#06091f] px-3 py-2 font-mono text-xs leading-relaxed text-[#f2f6ff] placeholder:text-[#f2f6ff]/35 focus:border-[#78e6ff] focus:outline-none"
              style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
            />
            <label
              htmlFor="melody-title"
              className="mt-3 mb-1 block text-xs font-bold tracking-wider text-[#f2f6ff]/90 uppercase"
            >
              Song Title <span className="font-normal normal-case text-[#f2f6ff]/55">(optional)</span>
            </label>
            <input
              id="melody-title"
              value={songTitle}
              onChange={(event) => setSongTitle(event.target.value)}
              placeholder="Custom Melody"
              className="w-full rounded-xl border border-white/20 bg-[#06091f] px-3 py-2 text-sm text-[#f2f6ff] placeholder:text-[#f2f6ff]/35 focus:border-[#78e6ff] focus:outline-none"
            />
            {melodyError && (
              <p role="alert" className="mt-2 mb-0 text-xs text-[#ff7a91]">
                {melodyError}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPasteMelodyOpen(false)}
                className="cursor-pointer rounded-full border border-white/20 bg-white/8 px-4 py-2 text-sm font-bold text-[#f2f6ff] transition hover:bg-white/15"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleLoadMelody}
                className="cursor-pointer rounded-full bg-gradient-to-r from-[#38e8ff] to-[#b36bff] px-5 py-2 text-sm font-extrabold text-[#06102a] transition hover:brightness-110"
              >
                Load Track
              </button>
            </div>
          </div>
        </div>
      )}

      {settingsOpen && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center p-3"
          style={{
            background: 'radial-gradient(circle, rgba(8,10,40,0.22), rgba(8,10,40,0.68))',
          }}
        >
          <div className="max-h-[90vh] w-full max-w-[min(92vw,440px)] overflow-auto rounded-[22px] border border-[#78e6ff]/45 bg-[#0a0e2c]/95 px-6 py-6 text-center shadow-[0_0_40px_rgba(90,110,255,0.4)]">
            <h2 className="m-0 mb-3 text-2xl font-extrabold tracking-wider text-[#7ff3ff]">
              SETTINGS
            </h2>

            {/* Track & Volume */}
            <div className="mb-3.5 border-b border-white/15 pb-3.5 text-left">
              <div className="mb-2 flex items-center justify-between text-xs font-bold tracking-wider text-[#7ff3ff] uppercase">
                <span>Music Track</span>
                <span>{hud.trackBpm} BPM</span>
              </div>
              <div className="mb-3 flex flex-wrap gap-1.5">
                {BUILT_IN_TRACKS.map((tr) => {
                  const active = hud.trackId === tr.id;
                  return (
                    <button
                      key={tr.id}
                      type="button"
                      onClick={() => engineRef.current?.selectTrack(tr.id)}
                      className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-bold transition ${
                        active
                          ? 'border-transparent bg-gradient-to-r from-[#38e8ff] to-[#b36bff] text-[#06102a]'
                          : 'border-[#78e6ff]/35 bg-white/8 text-[#f2f6ff] hover:bg-white/15'
                      }`}
                    >
                      {tr.title}
                    </button>
                  );
                })}
                {hud.hasCustomTrack && (
                  <button
                    type="button"
                    onClick={() => engineRef.current?.selectTrack('custom')}
                    className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-bold transition ${
                      hud.trackId === 'custom'
                        ? 'border-transparent bg-gradient-to-r from-[#38e8ff] to-[#b36bff] text-[#06102a]'
                        : 'border-[#78e6ff]/35 bg-white/8 text-[#f2f6ff] hover:bg-white/15'
                    }`}
                  >
                    {hud.customTrackName || 'Custom'}
                  </button>
                )}
              </div>

              <label className="mb-1.5 flex justify-between text-sm font-bold text-[#f2f6ff]/95">
                <span>Music Volume</span>
                <span>{hud.musicMuted ? 'Muted' : `${Math.round(hud.musicVolume * 100)}%`}</span>
              </label>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={hud.musicMuted ? 0 : Math.round(hud.musicVolume * 100)}
                onChange={(e) => engineRef.current?.setMusicVolume(Number(e.target.value) / 100)}
                className="w-full cursor-pointer accent-[#38e8ff]"
              />
            </div>

            {/* Coaster Seed & Layout */}
            <div className="mb-3.5 border-b border-white/15 pb-3.5 text-left">
              <div className="mb-2 flex items-center justify-between text-xs font-bold tracking-wider text-[#c59bff] uppercase">
                <span>Coaster Layout</span>
                <div className="flex items-center gap-2">
                  {hud.trackId === 'custom' && hud.customTrackHasAudioSync && (
                    <button
                      type="button"
                      onClick={() => engineRef.current?.toggleTrackMode()}
                      className="cursor-pointer rounded-full border border-[#38e8ff]/45 bg-[#38e8ff]/15 px-2 py-0.5 text-[10px] font-bold text-[#7ff3ff] normal-case transition hover:bg-[#38e8ff]/28"
                    >
                      {hud.trackMode === 'audio' ? 'Switch to Seeded' : 'Use Audio Sync'}
                    </button>
                  )}
                  <span>{hud.trackReport.archetypeName}</span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs font-semibold text-[#f2f6ff]/80" htmlFor="coaster-seed">
                  Seed
                </label>
                <input
                  id="coaster-seed"
                  type="number"
                  min={1}
                  max={999999}
                  value={seedInput}
                  onChange={(e) => setSeedInput(e.target.value)}
                  onBlur={handleSeedCommit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSeedCommit();
                  }}
                  className="w-28 rounded-lg border border-white/20 bg-white/8 px-2.5 py-1 text-sm font-bold text-[#f2f6ff] focus:border-[#78e6ff] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSeedCommit}
                  className="cursor-pointer rounded-full border border-[#78e6ff]/40 bg-white/10 px-3 py-1 text-xs font-bold text-[#f2f6ff] transition hover:bg-white/18"
                >
                  Apply
                </button>
                <button
                  type="button"
                  onClick={() => engineRef.current?.randomizeTrack()}
                  className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#b36bff]/45 bg-[#b36bff]/20 px-3 py-1 text-xs font-bold text-[#f2f6ff] transition hover:bg-[#b36bff]/35"
                >
                  <Shuffle className="h-3 w-3" />
                  Random
                </button>
              </div>
              <p className="mt-1.5 mb-0 text-[11px] text-[#f2f6ff]/70">
                {hud.trackReport.archetypeDesc} · {hud.trackReport.minClearance} m min clearance
              </p>

              {/* HPSS & Keyframe Trajectory Tuning */}
              <div className="mt-3 border-t border-white/10 pt-3">
                <div className="mb-2 flex items-center justify-between text-[11px] font-bold tracking-wider text-[#7ff3ff] uppercase">
                  <span>Audio Keyframe Tuning</span>
                  <button
                    type="button"
                    onClick={() => engineRef.current?.resetAudioTuning()}
                    className="cursor-pointer rounded-full border border-white/20 bg-white/8 px-2 py-0.5 text-[10px] font-semibold text-[#f2f6ff]/85 normal-case transition hover:bg-white/15"
                  >
                    Defaults
                  </button>
                </div>

                <label className="mb-1 flex justify-between text-xs font-bold text-[#f2f6ff]/90">
                  <span>Peak Sensitivity (σ)</span>
                  <span>{hud.audioTuning.peakSensitivity.toFixed(2)}σ</span>
                </label>
                <input
                  type="range"
                  min={0.8}
                  max={2.8}
                  step={0.05}
                  value={hud.audioTuning.peakSensitivity}
                  onChange={(e) =>
                    engineRef.current?.setAudioTuning({ peakSensitivity: Number(e.target.value) })
                  }
                  className="mb-2 w-full cursor-pointer accent-[#38e8ff]"
                />

                <label className="mb-1 flex justify-between text-xs font-bold text-[#f2f6ff]/90">
                  <span>Min Keyframe Interval</span>
                  <span>{Math.round(hud.audioTuning.minKeyframeInterval * 1000)} ms</span>
                </label>
                <input
                  type="range"
                  min={200}
                  max={600}
                  step={20}
                  value={Math.round(hud.audioTuning.minKeyframeInterval * 1000)}
                  onChange={(e) =>
                    engineRef.current?.setAudioTuning({
                      minKeyframeInterval: Number(e.target.value) / 1000,
                    })
                  }
                  className="mb-2 w-full cursor-pointer accent-[#b36bff]"
                />

                <label className="mb-1 flex justify-between text-xs font-bold text-[#f2f6ff]/90">
                  <span>Bass Drop Scale</span>
                  <span>{hud.audioTuning.bassDropScale.toFixed(2)}×</span>
                </label>
                <input
                  type="range"
                  min={0.5}
                  max={2.0}
                  step={0.05}
                  value={hud.audioTuning.bassDropScale}
                  onChange={(e) =>
                    engineRef.current?.setAudioTuning({ bassDropScale: Number(e.target.value) })
                  }
                  className="w-full cursor-pointer accent-[#ff6bd6]"
                />
              </div>
            </div>

            {/* Difficulty */}
            <div className="mb-4 border-b border-white/15 pb-3.5">
              <div className="mb-2 text-xs font-bold tracking-wider text-[#7ff3ff] uppercase">
                Difficulty
              </div>
              <div className="flex justify-center gap-2">
                {DIFFICULTIES.map((d) => {
                  const active = hud.diff === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => handleSetDifficulty(d)}
                      className={`cursor-pointer rounded-full border px-4 py-1.5 text-[13px] font-bold transition ${
                        active
                          ? 'border-transparent bg-gradient-to-r from-[#38e8ff] to-[#b36bff] text-[#06102a]'
                          : 'border-[#78e6ff]/40 bg-white/8 text-[#f2f6ff] hover:bg-white/15'
                      }`}
                    >
                      {DIFF[d].label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 mb-0 text-xs text-[#f2f6ff]/75">
                {diffInfo.desc}
                {hud.state === 'pause' ? ' · Changing restarts the ride' : ''}
              </p>
            </div>

            <p className="mb-2.5 text-[13px] text-[#f2f6ff]/80">
              Camera angle stays fixed during the ride.
            </p>

            <div className="mb-4 flex flex-wrap justify-center gap-2">
              {PRESETS.map((preset) => {
                const active = hud.yawDeg === preset.yaw && hud.pitchDeg === preset.pitch;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => handleSetAngle(preset.yaw, preset.pitch)}
                    className={`cursor-pointer rounded-full border px-3.5 py-1.5 text-[13px] font-bold transition ${
                      active
                        ? 'border-transparent bg-gradient-to-r from-[#38e8ff] to-[#b36bff] text-[#06102a]'
                        : 'border-[#78e6ff]/40 bg-white/8 text-[#f2f6ff] hover:bg-white/15'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="my-3 text-left">
              <label className="mb-1.5 flex justify-between text-sm font-bold text-[#f2f6ff]/95">
                <span>Horizontal Angle</span>
                <span>{(hud.yawDeg > 0 ? '+' : '') + hud.yawDeg}°</span>
              </label>
              <input
                type="range"
                min={-60}
                max={60}
                step={1}
                value={hud.yawDeg}
                onChange={(e) => handleSetAngle(Number(e.target.value), hud.pitchDeg)}
                className="w-full cursor-pointer accent-[#38e8ff]"
              />
            </div>

            <div className="my-3 text-left">
              <label className="mb-1.5 flex justify-between text-sm font-bold text-[#f2f6ff]/95">
                <span>Vertical Angle</span>
                <span>{(hud.pitchDeg > 0 ? '+' : '') + hud.pitchDeg}°</span>
              </label>
              <input
                type="range"
                min={-40}
                max={25}
                step={1}
                value={hud.pitchDeg}
                onChange={(e) => handleSetAngle(hud.yawDeg, Number(e.target.value))}
                className="w-full cursor-pointer accent-[#38e8ff]"
              />
            </div>

            <div className="my-3 border-t border-white/15 pt-3 text-left">
              <label className="mb-1.5 flex justify-between text-sm font-bold text-[#f2f6ff]/95">
                <span>Touch Space Opacity</span>
                <span>{Math.round(hud.touchOpacity * 100)}%</span>
              </label>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(hud.touchOpacity * 100)}
                onChange={(e) => handleSetTouchOpacity(Number(e.target.value) / 100)}
                className="w-full cursor-pointer accent-[#b36bff]"
              />
            </div>

            <div className="mt-4 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={handleResetSettings}
                className="cursor-pointer rounded-full border border-[#78e6ff]/45 bg-white/12 px-5 py-3 text-[17px] font-extrabold tracking-wider text-[#f2f6ff] transition hover:bg-white/20"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={handleCloseSettings}
                className="cursor-pointer rounded-full bg-gradient-to-r from-[#38e8ff] to-[#b36bff] px-7 py-3 text-[17px] font-extrabold tracking-wider text-[#06102a] shadow-[0_0_22px_rgba(90,200,255,0.6)] transition hover:brightness-110"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
