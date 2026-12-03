import { transcribeAudioToMidi, type MidiTranscriptionResult } from './AudioToMidiAMT';
import {
  analyzeChannelData,
  buildAudioDrivenTrajectory,
  type AudioAnalysisResult,
  type AudioTrajectoryTuning,
} from './AudioTrajectoryAdapter';
import type { TrackPhysicsReport } from './CoasterGenerator';

export interface AudioWorkerRequest {
  jobId: number;
  ch0: Float32Array;
  ch1: Float32Array | null;
  sampleRate: number;
  duration: number;
  baseSpeed: number;
  leadSec: number;
  seed: number;
  tuning?: AudioTrajectoryTuning;
}

export interface AudioWorkerResponse {
  jobId: number;
  error?: string;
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
  center: [number, number, number];
  report: TrackPhysicsReport;
  timeSamples: Float32Array;
  sSamples: Float32Array;
  speedSamples: Float32Array;
  hopSec: number;
  duration: number;
  leadArcOffset: number;
  anomalyCount: number;
  keyframeCount: number;
  analysis: AudioAnalysisResult;
  transcription: MidiTranscriptionResult;
}

self.onmessage = (event: MessageEvent<AudioWorkerRequest>) => {
  const { jobId, ch0, ch1, sampleRate, duration, baseSpeed, leadSec, seed, tuning } = event.data;
  try {
    const analysis = analyzeChannelData(ch0, ch1, sampleRate, duration, tuning);
    const out = buildAudioDrivenTrajectory(analysis, baseSpeed, leadSec, seed);
    const transcription = transcribeAudioToMidi(ch0, ch1, sampleRate, duration);
    const gt = out.generatedTrack;

    const payload: AudioWorkerResponse = {
      jobId,
      N: gt.N,
      ds: gt.ds,
      P: gt.P,
      Qa: gt.Qa,
      Bank: gt.Bank,
      SC: gt.SC,
      length: gt.length,
      minY: gt.minY,
      maxY: gt.maxY,
      minClearance: gt.minClearance,
      center: [gt.center.x, gt.center.y, gt.center.z],
      report: gt.report,
      timeSamples: out.timeSamples,
      sSamples: out.sSamples,
      speedSamples: out.speedSamples,
      hopSec: out.hopSec,
      duration: out.duration,
      leadArcOffset: out.leadArcOffset,
      anomalyCount: out.anomalyCount,
      keyframeCount: out.keyframeCount,
      analysis: out.analysis,
      transcription,
    };

    const transferables: Transferable[] = [
      gt.P.buffer,
      gt.Qa.buffer,
      gt.Bank.buffer,
      gt.SC.buffer,
      out.timeSamples.buffer,
      out.sSamples.buffer,
      out.speedSamples.buffer,
    ];

    (self as unknown as { postMessage: (msg: AudioWorkerResponse, transfer: Transferable[]) => void }).postMessage(
      payload,
      transferables,
    );
  } catch (err) {
    (self as unknown as { postMessage: (msg: Partial<AudioWorkerResponse>) => void }).postMessage({
      jobId,
      error: err instanceof Error ? err.message : 'Worker audio analysis failed',
    });
  }
};
