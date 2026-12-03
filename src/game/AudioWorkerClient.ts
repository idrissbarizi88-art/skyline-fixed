import * as THREE from 'three';
import { transcribeAudioToMidi } from './AudioToMidiAMT';
import {
  analyzeAudioBuffer,
  buildAudioDrivenTrajectory,
  type AudioTrajectoryOutput,
  type AudioTrajectoryTuning,
} from './AudioTrajectoryAdapter';
import type { AudioWorkerRequest, AudioWorkerResponse } from './audioTrajectory.worker';

/**
 * Non-blocking background job runner for full-song FFT analysis, Audio-to-MIDI AMT transcription,
 * and 3D coaster spline generation.
 */
export class AudioWorkerClient {
  private worker: Worker | null = null;
  private nextJobId = 1;
  private activeJobId = 0;
  private pendingReject: ((reason?: unknown) => void) | null = null;
  private pendingResolve: ((value: AudioTrajectoryOutput) => void) | null = null;
  private disposed = false;

  private ensureWorker(): Worker | null {
    if (this.disposed || typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;

    try {
      const w = new Worker(new URL('./audioTrajectory.worker.ts', import.meta.url), {
        type: 'module',
      });
      w.onmessage = (event: MessageEvent<AudioWorkerResponse>) => {
        const res = event.data;
        if (res.jobId !== this.activeJobId) return;
        const resolve = this.pendingResolve;
        const reject = this.pendingReject;
        this.pendingResolve = null;
        this.pendingReject = null;
        if (!resolve || !reject) return;

        if (res.error) {
          reject(new Error(res.error));
          return;
        }

        const out: AudioTrajectoryOutput = {
          generatedTrack: {
            N: res.N,
            ds: res.ds,
            P: res.P,
            Qa: res.Qa,
            Bank: res.Bank,
            SC: res.SC,
            length: res.length,
            minY: res.minY,
            maxY: res.maxY,
            minClearance: res.minClearance,
            center: new THREE.Vector3(res.center[0], res.center[1], res.center[2]),
            report: res.report,
          },
          controlPoints: [],
          timeSamples: res.timeSamples,
          sSamples: res.sSamples,
          speedSamples: res.speedSamples,
          hopSec: res.hopSec,
          duration: res.duration,
          leadArcOffset: res.leadArcOffset,
          anomalyCount: res.anomalyCount,
          keyframeCount: res.keyframeCount,
          analysis: res.analysis,
          transcription: res.transcription,
        };
        resolve(out);
      };
      w.onerror = (err) => {
        if (this.pendingReject) {
          const reject = this.pendingReject;
          this.pendingResolve = null;
          this.pendingReject = null;
          reject(err);
        }
      };
      this.worker = w;
      return w;
    } catch {
      return null;
    }
  }

  cancelPending(): void {
    this.activeJobId = ++this.nextJobId;
    if (this.pendingReject) {
      const reject = this.pendingReject;
      this.pendingResolve = null;
      this.pendingReject = null;
      reject(new DOMException('Superseded by newer audio job', 'AbortError'));
    }
  }

  buildAsync(
    buffer: AudioBuffer,
    baseSpeed: number,
    leadSec: number,
    seed: number,
    tuning?: AudioTrajectoryTuning,
  ): Promise<AudioTrajectoryOutput> {
    this.cancelPending();
    const jobId = this.activeJobId;
    const worker = this.ensureWorker();

    if (!worker) {
      return new Promise((resolve) => {
        window.setTimeout(() => {
          const analysis = analyzeAudioBuffer(buffer, tuning);
          const out = buildAudioDrivenTrajectory(analysis, baseSpeed, leadSec, seed);
          const ch0 = buffer.getChannelData(0);
          const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
          out.transcription = transcribeAudioToMidi(ch0, ch1, buffer.sampleRate, buffer.duration);
          resolve(out);
        }, 0);
      });
    }

    return new Promise<AudioTrajectoryOutput>((resolve, reject) => {
      this.pendingResolve = resolve;
      this.pendingReject = reject;

      // Copy channel PCM buffers once so the original AudioBuffer stays usable for Web Audio playback
      const ch0 = new Float32Array(buffer.getChannelData(0));
      const ch1 = buffer.numberOfChannels > 1 ? new Float32Array(buffer.getChannelData(1)) : null;
      const transfer: Transferable[] = [ch0.buffer];
      if (ch1) transfer.push(ch1.buffer);

      const req: AudioWorkerRequest = {
        jobId,
        ch0,
        ch1,
        sampleRate: buffer.sampleRate,
        duration: buffer.duration,
        baseSpeed,
        leadSec,
        seed,
        tuning,
      };
      worker.postMessage(req, transfer);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPending();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
