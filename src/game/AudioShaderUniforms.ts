import * as THREE from 'three';

export interface AudioReactiveUniforms {
  [uniform: string]: THREE.IUniform<number>;
  uBass: THREE.IUniform<number>;
  uMid: THREE.IUniform<number>;
  uHigh: THREE.IUniform<number>;
  uBeatPulse: THREE.IUniform<number>;
  uTime: THREE.IUniform<number>;
}

export interface AudioBandSample {
  bass: number;
  mid: number;
  high: number;
  beat: number;
}

export function createAudioReactiveUniforms(): AudioReactiveUniforms {
  return {
    uBass: { value: 0 },
    uMid: { value: 0 },
    uHigh: { value: 0 },
    uBeatPulse: { value: 0 },
    uTime: { value: 0 },
  };
}

/**
 * Attack-Decay exponential envelope filter for global audio shader uniforms.
 * Zero per-frame allocations; prevents harsh strobing on glitch/breakcore spikes.
 */
export class AudioEnvelopeFilter {
  readonly uniforms: AudioReactiveUniforms;
  private bass = 0;
  private mid = 0;
  private high = 0;
  private beat = 0;
  private elapsed = 0;

  constructor(uniforms: AudioReactiveUniforms = createAudioReactiveUniforms()) {
    this.uniforms = uniforms;
  }

  private static stepEnvelope(
    current: number,
    target: number,
    attackRate: number,
    decayRate: number,
    dt: number,
  ): number {
    const rate = target > current ? attackRate : decayRate;
    const alpha = 1 - Math.exp(-rate * dt);
    return current + (target - current) * alpha;
  }

  update(dt: number, sample: AudioBandSample): void {
    const clampedDt = Math.min(dt, 0.05);
    this.elapsed += clampedDt;

    this.bass = AudioEnvelopeFilter.stepEnvelope(this.bass, sample.bass, 18.0, 4.2, clampedDt);
    this.mid = AudioEnvelopeFilter.stepEnvelope(this.mid, sample.mid, 16.0, 5.0, clampedDt);
    this.high = AudioEnvelopeFilter.stepEnvelope(this.high, sample.high, 20.0, 6.0, clampedDt);
    this.beat = AudioEnvelopeFilter.stepEnvelope(this.beat, sample.beat, 24.0, 5.2, clampedDt);

    this.uniforms.uBass.value = this.bass;
    this.uniforms.uMid.value = this.mid;
    this.uniforms.uHigh.value = this.high;
    this.uniforms.uBeatPulse.value = this.beat;
    this.uniforms.uTime.value = this.elapsed;
  }

  reset(): void {
    this.bass = 0;
    this.mid = 0;
    this.high = 0;
    this.beat = 0;
    this.uniforms.uBass.value = 0;
    this.uniforms.uMid.value = 0;
    this.uniforms.uHigh.value = 0;
    this.uniforms.uBeatPulse.value = 0;
  }
}
