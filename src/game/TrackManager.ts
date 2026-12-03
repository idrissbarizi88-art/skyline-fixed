import * as THREE from 'three';
import {
  createAudioReactiveUniforms,
  type AudioReactiveUniforms,
} from './AudioShaderUniforms';
import {
  analyzeAudioBuffer,
  buildAudioDrivenTrajectory,
  buildTrackFromControlPoints,
  type AudioAnalysisResult,
  type AudioControlPoint,
  type AudioTrajectoryOutput,
  type AudioTrajectoryTuning,
} from './AudioTrajectoryAdapter';
import {
  generateCoasterTrack,
  type GeneratedTrackData,
  type TrackPhysicsReport,
} from './CoasterGenerator';
import { CFG, createCanvas, DEFAULT_TRACK_SEED, rng } from './config';

interface AudioSyncMapping {
  timeSamples: Float32Array;
  sSamples: Float32Array;
  speedSamples: Float32Array;
  hopSec: number;
  leadSec: number;
  leadArcOffset: number;
  duration: number;
  analysis: AudioAnalysisResult;
}

const CHUNK_STEPS = 200; // 200 * 0.8m = 160m per spatial LOD chunk

/**
 * High-performance, FVD-banked, collision-free 3D coaster ribbon manager:
 * - Chunked spatial THREE.LOD meshes (160m chunks) with merged deck + neon edge rail BufferGeometry
 *   and tight bounding spheres for automatic renderer frustum culling.
 * - GPU Instancing (InstancedMesh) for cross-ties, support pillars, and reactive edge lights (3 draw calls total).
 * - GPU ShaderMaterials bound to global audio uniforms (uBass, uMid, uHigh, uBeatPulse, uTime).
 * - Strict cleanupTrack() and dispose() resource management.
 */
export class TrackManager {
  readonly ds = 0.8;
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly audioUniforms: AudioReactiveUniforms;

  seed: number;
  N = 0;
  P!: Float32Array;
  Qa!: Float32Array;
  Bank!: Float32Array;
  SC!: Uint16Array;
  length = 0;
  minY = 0;
  maxY = 0;
  minClearance = 0;
  center = new THREE.Vector3();
  report!: TrackPhysicsReport;

  tex!: THREE.CanvasTexture;
  group!: THREE.Group;

  // Shared GPU materials (reused across track rebuilds, disposed on engine shutdown)
  private readonly deckRailMat: THREE.ShaderMaterial;
  private readonly glowMat: THREE.ShaderMaterial;
  private readonly tieMat: THREE.ShaderMaterial;
  private readonly pillarMat: THREE.ShaderMaterial;
  private readonly lightMat: THREE.ShaderMaterial;

  // Shared base geometries for InstancedMesh cloning/disposal safety
  private readonly tieBaseGeo: THREE.BoxGeometry;
  private readonly pillarBaseGeo: THREE.CylinderGeometry;
  private readonly lightBaseGeo: THREE.OctahedronGeometry;

  // Active chunk LODs and instanced meshes cleaned up via cleanupTrack()
  private readonly chunkLods: THREE.LOD[] = [];
  private tiesInstanced: THREE.InstancedMesh | null = null;
  private pillarsInstanced: THREE.InstancedMesh | null = null;
  private lightsInstanced: THREE.InstancedMesh | null = null;

  // Pre-allocated scratch helpers (zero GC in build/lookup paths)
  private readonly qa = new THREE.Quaternion();
  private readonly qb = new THREE.Quaternion();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpR = new THREE.Vector3();
  private readonly tmpU = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat4 = new THREE.Matrix4();

  private audioSync: AudioSyncMapping | null = null;

  constructor(
    scene: THREE.Scene,
    length: number,
    renderer: THREE.WebGLRenderer,
    seed = DEFAULT_TRACK_SEED,
    audioUniforms: AudioReactiveUniforms = createAudioReactiveUniforms(),
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.seed = seed;
    this.audioUniforms = audioUniforms;

    this.tex = this.createTrackTexture();

    this.deckRailMat = this.createDeckRailShaderMaterial();
    this.glowMat = this.createGlowShaderMaterial();
    this.tieMat = this.createTieShaderMaterial();
    this.pillarMat = this.createPillarShaderMaterial();
    this.lightMat = this.createLightShaderMaterial();

    this.tieBaseGeo = new THREE.BoxGeometry(CFG.laneW * 4 + 0.55, 0.11, 0.28);
    // Shift cylinder vertically to [0, 1] or [-1, 0] so scaling Y extends strictly downward from track
    this.pillarBaseGeo = new THREE.CylinderGeometry(0.28, 0.44, 1, 6, 1, true);
    this.pillarBaseGeo.translate(0, -0.5, 0);
    this.lightBaseGeo = new THREE.OctahedronGeometry(0.24, 0);

    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.applyTrackData(generateCoasterTrack(seed, length));
    this.buildTrackMeshes();
  }

  private createTrackTexture(): THREE.CanvasTexture {
    const c = createCanvas(256, 128);
    const g = c.getContext('2d')!;
    const r = rng(5);

    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 4; col++) {
        const x = col * 64;
        const y = row * 64;
        if ((row + col) & 1) {
          g.fillStyle = '#0a0e3a';
          g.fillRect(x, y, 64, 64);
        } else {
          const gr = g.createLinearGradient(x, y, x + 64, y + 64);
          gr.addColorStop(0, '#6b5cff');
          gr.addColorStop(0.5, '#38b8ff');
          gr.addColorStop(1, '#c26cff');
          g.fillStyle = gr;
          g.fillRect(x, y, 64, 64);
          g.fillStyle = 'rgba(255,255,255,.8)';
          for (let i = 0; i < 9; i++) {
            g.fillRect(x + r() * 62, y + r() * 62, 1.5, 1.5);
          }
        }
      }
    }
    g.strokeStyle = 'rgba(150,240,255,.7)';
    g.lineWidth = 2;
    for (let i = 0; i <= 4; i++) {
      g.beginPath();
      g.moveTo(i * 64, 0);
      g.lineTo(i * 64, 128);
      g.stroke();
    }
    g.strokeStyle = 'rgba(220,248,255,.28)';
    g.lineWidth = 2;
    for (const y of [0, 64]) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(256, y);
      g.stroke();
    }

    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    return t;
  }

  private createDeckRailShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.tex },
        uBass: this.audioUniforms.uBass,
        uMid: this.audioUniforms.uMid,
        uHigh: this.audioUniforms.uHigh,
        uBeatPulse: this.audioUniforms.uBeatPulse,
        uTime: this.audioUniforms.uTime,
        uFogColor: { value: new THREE.Color(0xc4e6df) },
        uFogNear: { value: 25 },
        uFogFar: { value: 180 },
      },
      vertexShader: `
        attribute float aStripKind;
        varying vec2 vUv;
        varying float vKind;
        varying float vFogDepth;
        void main() {
          vUv = uv;
          vKind = aStripKind;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          vFogDepth = -mvPosition.z;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform float uBass;
        uniform float uMid;
        uniform float uHigh;
        uniform float uBeatPulse;
        uniform float uTime;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying vec2 vUv;
        varying float vKind;
        varying float vFogDepth;
        void main() {
          vec3 texCol = texture2D(uMap, vUv).rgb;
          vec3 bassTint = vec3(1.0, 0.25, 0.72);
          vec3 midTint = vec3(0.22, 0.92, 1.0);
          vec3 highTint = vec3(0.76, 0.56, 1.0);

          float wave = 0.5 + 0.5 * sin(vUv.y * 0.65 - uTime * 3.5);
          vec3 deckGlow = texCol * (0.92 + uMid * 0.28 + uBeatPulse * 0.22);
          deckGlow = mix(deckGlow, deckGlow + bassTint * 0.22, clamp(uBass * 0.75, 0.0, 0.65));

          vec3 railBase = mix(midTint, bassTint, clamp(uBass * 0.7 + wave * 0.25, 0.0, 1.0));
          railBase = mix(railBase, highTint, clamp(uHigh * 0.55, 0.0, 0.65));
          vec3 railCol = railBase * (0.9 + uBeatPulse * 0.55 + uHigh * 0.25);

          vec3 col = mix(deckGlow, railCol, step(0.5, vKind));
          float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
          col = mix(col, uFogColor, fogFactor);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      side: THREE.DoubleSide,
    });
  }

  private createGlowShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uBass: this.audioUniforms.uBass,
        uMid: this.audioUniforms.uMid,
        uHigh: this.audioUniforms.uHigh,
        uBeatPulse: this.audioUniforms.uBeatPulse,
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uBass;
        uniform float uMid;
        uniform float uHigh;
        uniform float uBeatPulse;
        varying vec2 vUv;
        void main() {
          float edgeFade = 1.0 - abs(vUv.x * 2.0 - 1.0);
          vec3 cA = vec3(0.42, 0.32, 1.0);
          vec3 cB = vec3(0.95, 0.25, 0.78);
          vec3 cC = vec3(0.22, 0.90, 1.0);
          vec3 col = mix(cA, cB, clamp(uBass * 0.85, 0.0, 1.0));
          col = mix(col, cC, clamp(uMid * 0.6 + uHigh * 0.25, 0.0, 0.75));
          float alpha = (0.16 + uBass * 0.14 + uBeatPulse * 0.16) * smoothstep(0.0, 0.45, edgeFade);
          gl_FragColor = vec4(col, alpha);
        }
      `,
      side: THREE.DoubleSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
  }

  private createTieShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uBass: this.audioUniforms.uBass,
        uMid: this.audioUniforms.uMid,
        uBeatPulse: this.audioUniforms.uBeatPulse,
        uFogColor: { value: new THREE.Color(0xc4e6df) },
        uFogNear: { value: 25 },
        uFogFar: { value: 180 },
      },
      vertexShader: `
        varying float vFogDepth;
        void main() {
          vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vFogDepth = -mvPosition.z;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform float uBass;
        uniform float uMid;
        uniform float uBeatPulse;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying float vFogDepth;
        void main() {
          vec3 baseCol = vec3(0.11, 0.16, 0.36);
          vec3 accent = mix(vec3(0.22, 0.85, 1.0), vec3(0.88, 0.32, 0.95), clamp(uBass, 0.0, 1.0));
          vec3 col = mix(baseCol, accent, 0.22 + uMid * 0.2 + uBeatPulse * 0.25);
          float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
          col = mix(col, uFogColor, fogFactor);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }

  private createPillarShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uMid: this.audioUniforms.uMid,
        uFogColor: { value: new THREE.Color(0xc4e6df) },
        uFogNear: { value: 25 },
        uFogFar: { value: 180 },
      },
      vertexShader: `
        varying float vFogDepth;
        varying float vLocalY;
        void main() {
          vLocalY = position.y;
          vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vFogDepth = -mvPosition.z;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform float uMid;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying float vFogDepth;
        varying float vLocalY;
        void main() {
          float topFade = smoothstep(-0.35, 0.0, vLocalY);
          vec3 col = mix(vec3(0.16, 0.24, 0.38), vec3(0.32, 0.72, 0.95), topFade * (0.4 + uMid * 0.45));
          float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
          col = mix(col, uFogColor, fogFactor);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }

  private createLightShaderMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uBass: this.audioUniforms.uBass,
        uMid: this.audioUniforms.uMid,
        uHigh: this.audioUniforms.uHigh,
        uBeatPulse: this.audioUniforms.uBeatPulse,
        uTime: this.audioUniforms.uTime,
        uFogColor: { value: new THREE.Color(0xc4e6df) },
        uFogNear: { value: 25 },
        uFogFar: { value: 180 },
      },
      vertexShader: `
        attribute float aPhase;
        varying float vPhase;
        varying float vFogDepth;
        void main() {
          vPhase = aPhase;
          vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vFogDepth = -mvPosition.z;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform float uBass;
        uniform float uMid;
        uniform float uHigh;
        uniform float uBeatPulse;
        uniform float uTime;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying float vPhase;
        varying float vFogDepth;
        void main() {
          float chase = 0.55 + 0.45 * sin(vPhase * 6.28318 - uTime * 5.0);
          vec3 cLow = vec3(1.0, 0.28, 0.72);
          vec3 cMid = vec3(0.24, 0.94, 1.0);
          vec3 cHi = vec3(1.0, 0.94, 0.48);
          vec3 col = mix(cMid, cLow, clamp(uBass * 0.85, 0.0, 1.0));
          col = mix(col, cHi, clamp(uHigh * 0.65 * chase + uBeatPulse * 0.4, 0.0, 1.0));
          col *= (0.8 + chase * 0.45 + uBeatPulse * 0.55);
          float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
          col = mix(col, uFogColor, fogFactor);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }

  syncEnvironmentShaderUniforms(fogColor: THREE.Color, near: number, far: number): void {
    this.deckRailMat.uniforms.uFogColor.value.copy(fogColor);
    this.deckRailMat.uniforms.uFogNear.value = near;
    this.deckRailMat.uniforms.uFogFar.value = far;

    this.tieMat.uniforms.uFogColor.value.copy(fogColor);
    this.tieMat.uniforms.uFogNear.value = near;
    this.tieMat.uniforms.uFogFar.value = far;

    this.pillarMat.uniforms.uFogColor.value.copy(fogColor);
    this.pillarMat.uniforms.uFogNear.value = near;
    this.pillarMat.uniforms.uFogFar.value = far;

    this.lightMat.uniforms.uFogColor.value.copy(fogColor);
    this.lightMat.uniforms.uFogNear.value = near;
    this.lightMat.uniforms.uFogFar.value = far;
  }

  private applyTrackData(data: GeneratedTrackData): void {
    this.seed = data.report.seed;
    this.N = data.N;
    this.P = data.P;
    this.Qa = data.Qa;
    this.Bank = data.Bank;
    this.SC = data.SC;
    this.length = data.length;
    this.minY = data.minY;
    this.maxY = data.maxY;
    this.minClearance = data.minClearance;
    this.center.copy(data.center);
    this.report = data.report;
  }

  get isAudioDriven(): boolean {
    return this.audioSync !== null;
  }

  get audioAnalysis(): AudioAnalysisResult | null {
    return this.audioSync ? this.audioSync.analysis : null;
  }

  /**
   * Explicitly disposes all chunked geometries, LOD meshes, and instanced track geometries
   * before loading a new track or song so GPU/CPU RAM stays flat across multiple plays.
   */
  cleanupTrack(): void {
    this.audioSync = null;

    for (const lod of this.chunkLods) {
      lod.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) {
          mesh.geometry.dispose();
        }
      });
      this.group.remove(lod);
    }
    this.chunkLods.length = 0;

    if (this.tiesInstanced) {
      this.tiesInstanced.geometry.dispose();
      this.group.remove(this.tiesInstanced);
      this.tiesInstanced = null;
    }

    if (this.pillarsInstanced) {
      this.pillarsInstanced.geometry.dispose();
      this.group.remove(this.pillarsInstanced);
      this.pillarsInstanced = null;
    }

    if (this.lightsInstanced) {
      this.lightsInstanced.geometry.dispose();
      this.group.remove(this.lightsInstanced);
      this.lightsInstanced = null;
    }
  }

  rebuild(seed: number, targetLength = 2000): TrackPhysicsReport {
    this.cleanupTrack();
    this.applyTrackData(generateCoasterTrack(seed, targetLength));
    this.buildTrackMeshes();
    return this.report;
  }

  /**
   * Direct spline hook: feeds externally generated 3D control points and roll angles
   * through Catmull-Rom smoothing, minimum-radius/G-force clamping, and FVD banking
   * directly into the chunked/instanced coaster renderer.
   */
  rebuildFromControlPoints(
    points: AudioControlPoint[],
    seed = this.seed,
    archetypeDesc?: string,
  ): TrackPhysicsReport {
    this.cleanupTrack();
    const data = buildTrackFromControlPoints(points, seed, archetypeDesc);
    this.applyTrackData(data);
    this.buildTrackMeshes();
    return this.report;
  }

  /**
   * Applies precomputed AudioTrajectoryOutput (from the background Web Worker) cleanly
   * without running heavy FFT or spline math on the main UI/render thread.
   */
  applyAudioTrajectoryOutput(out: AudioTrajectoryOutput, leadSec = 2): AudioTrajectoryOutput {
    this.cleanupTrack();
    this.applyTrackData(out.generatedTrack);
    this.buildTrackMeshes();
    this.audioSync = {
      timeSamples: out.timeSamples,
      sSamples: out.sSamples,
      speedSamples: out.speedSamples,
      hopSec: out.hopSec,
      leadSec,
      leadArcOffset: out.leadArcOffset,
      duration: out.duration,
      analysis: out.analysis,
    };
    return out;
  }

  /**
   * Synchronous helper for direct programmatic callers; UI file uploads prefer AudioWorkerClient + applyAudioTrajectoryOutput.
   */
  rebuildFromAudioBuffer(
    buffer: AudioBuffer,
    baseSpeed = 22,
    leadSec = 2,
    seed = this.seed,
    tuning?: AudioTrajectoryTuning,
  ): AudioTrajectoryOutput {
    const analysis = analyzeAudioBuffer(buffer, tuning);
    const out = buildAudioDrivenTrajectory(analysis, baseSpeed, leadSec, seed);
    return this.applyAudioTrajectoryOutput(out, leadSec);
  }

  /**
   * Maps audio playback timestamp t (seconds) directly to spline arc-length s(t) with zero allocations.
   */
  timeToArcLength(timeSec: number, leadSec: number, fallbackSpeed: number): number {
    const sync = this.audioSync;
    if (!sync) {
      return Math.max(0, fallbackSpeed * (timeSec + leadSec));
    }
    const { sSamples, speedSamples, hopSec, leadArcOffset } = sync;
    const count = sSamples.length;
    if (count === 0) {
      return Math.max(0, fallbackSpeed * (timeSec + leadSec));
    }

    if (timeSec <= 0) {
      const u = THREE.MathUtils.clamp((timeSec + leadSec) / Math.max(0.01, leadSec), 0, 1);
      return u * leadArcOffset;
    }

    const fIdx = timeSec / hopSec;
    if (fIdx >= count - 1) {
      const lastTime = (count - 1) * hopSec;
      const tailSpeed = speedSamples[count - 1] || fallbackSpeed;
      return Math.min(this.length - 2, sSamples[count - 1] + (timeSec - lastTime) * tailSpeed);
    }

    const i0 = Math.floor(fIdx);
    const frac = fIdx - i0;
    return sSamples[i0] + (sSamples[i0 + 1] - sSamples[i0]) * frac;
  }

  speedAtTime(timeSec: number, fallbackSpeed: number): number {
    const sync = this.audioSync;
    if (!sync || sync.speedSamples.length === 0) return fallbackSpeed;
    const { speedSamples, hopSec, leadSec } = sync;
    if (timeSec <= 0) {
      const u = THREE.MathUtils.clamp((timeSec + leadSec) / Math.max(0.01, leadSec), 0, 1);
      return THREE.MathUtils.lerp(fallbackSpeed, speedSamples[0], u);
    }
    const fIdx = timeSec / hopSec;
    const i0 = Math.min(speedSamples.length - 2, Math.max(0, Math.floor(fIdx)));
    const frac = THREE.MathUtils.clamp(fIdx - i0, 0, 1);
    return speedSamples[i0] + (speedSamples[i0 + 1] - speedSamples[i0]) * frac;
  }

  at(s: number, p: THREE.Vector3, q: THREE.Quaternion): number {
    const i0 = Math.max(0, Math.min(this.N - 2, Math.floor(s / this.ds)));
    const f = Math.max(0, Math.min(1, s / this.ds - i0));
    const P = this.P;
    const i = i0 * 3;
    const j = i + 3;
    p.set(
      P[i] + (P[j] - P[i]) * f,
      P[i + 1] + (P[j + 1] - P[i + 1]) * f,
      P[i + 2] + (P[j + 2] - P[i + 2]) * f,
    );
    this.qa.fromArray(this.Qa, i0 * 4);
    this.qb.fromArray(this.Qa, i0 * 4 + 4);
    q.copy(this.qa).slerp(this.qb, f);
    return this.Bank[i0] + (this.Bank[i0 + 1] - this.Bank[i0]) * f;
  }

  secAt(s: number): number {
    return this.SC[Math.max(0, Math.min(this.N - 1, Math.floor(s / this.ds)))];
  }

  distanceToPointSq(pt: THREE.Vector3): number {
    let minD2 = 1e9;
    for (let i = 0; i < this.N; i += 3) {
      const dx = this.P[i * 3] - pt.x;
      const dy = this.P[i * 3 + 1] - pt.y;
      const dz = this.P[i * 3 + 2] - pt.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < minD2) minD2 = d2;
    }
    return minD2;
  }

  /**
   * Builds a single merged BufferGeometry containing deck + left neon rail + right neon rail
   * for track slice [startIdx .. endIdx] sampled every `stride` points.
   */
  private buildMergedDeckAndRailsGeometry(
    startIdx: number,
    endIdx: number,
    stride: number,
    halfWidth: number,
    uvScale: number,
  ): THREE.BufferGeometry {
    const sampleIndices: number[] = [];
    for (let i = startIdx; i < endIdx; i += stride) {
      sampleIndices.push(i);
    }
    if (sampleIndices[sampleIndices.length - 1] !== endIdx) {
      sampleIndices.push(endIdx);
    }
    const segPts = sampleIndices.length;
    const strips = [
      { cx: 0, hw: halfWidth, yo: 0, vs: uvScale, kind: 0 },
      { cx: -halfWidth, hw: 0.12, yo: 0.025, vs: 0, kind: 1 },
      { cx: halfWidth, hw: 0.12, yo: 0.025, vs: 0, kind: 1 },
    ];

    const vertsPerStrip = segPts * 2;
    const trisPerStrip = (segPts - 1) * 2;
    const totalVerts = vertsPerStrip * strips.length;
    const totalIndices = trisPerStrip * 3 * strips.length;

    const pos = new Float32Array(totalVerts * 3);
    const uv = new Float32Array(totalVerts * 2);
    const kindAttr = new Float32Array(totalVerts);
    const idx = new Uint32Array(totalIndices);

    const q = this.tmpQ;
    const r = this.tmpR;
    const u = this.tmpU;

    for (let s = 0; s < strips.length; s++) {
      const st = strips[s];
      const vBase = s * vertsPerStrip;
      const iBase = s * trisPerStrip * 3;

      for (let p = 0; p < segPts; p++) {
        const trackI = sampleIndices[p];
        q.fromArray(this.Qa, trackI * 4);
        r.set(1, 0, 0).applyQuaternion(q);
        u.set(0, 1, 0).applyQuaternion(q);

        const px = this.P[trackI * 3];
        const py = this.P[trackI * 3 + 1];
        const pz = this.P[trackI * 3 + 2];

        for (let k = 0; k < 2; k++) {
          const o = k ? st.cx + st.hw : st.cx - st.hw;
          const vIdx = vBase + p * 2 + k;
          pos[vIdx * 3] = px + r.x * o + u.x * st.yo;
          pos[vIdx * 3 + 1] = py + r.y * o + u.y * st.yo;
          pos[vIdx * 3 + 2] = pz + r.z * o + u.z * st.yo;
          uv[vIdx * 2] = k;
          uv[vIdx * 2 + 1] = trackI * this.ds * st.vs;
          kindAttr[vIdx] = st.kind;
        }

        if (p < segPts - 1) {
          const a = vBase + p * 2;
          const kIdx = iBase + p * 6;
          idx[kIdx] = a;
          idx[kIdx + 1] = a + 1;
          idx[kIdx + 2] = a + 2;
          idx[kIdx + 3] = a + 1;
          idx[kIdx + 4] = a + 3;
          idx[kIdx + 5] = a + 2;
        }
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('aStripKind', new THREE.BufferAttribute(kindAttr, 1));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  private buildGlowStripGeometry(
    startIdx: number,
    endIdx: number,
    stride: number,
    halfWidth: number,
  ): THREE.BufferGeometry {
    const sampleIndices: number[] = [];
    for (let i = startIdx; i < endIdx; i += stride) {
      sampleIndices.push(i);
    }
    if (sampleIndices[sampleIndices.length - 1] !== endIdx) {
      sampleIndices.push(endIdx);
    }
    const segPts = sampleIndices.length;
    const pos = new Float32Array(segPts * 6);
    const uv = new Float32Array(segPts * 4);
    const idx = new Uint32Array((segPts - 1) * 6);

    const q = this.tmpQ;
    const r = this.tmpR;
    const u = this.tmpU;

    for (let p = 0; p < segPts; p++) {
      const trackI = sampleIndices[p];
      q.fromArray(this.Qa, trackI * 4);
      r.set(1, 0, 0).applyQuaternion(q);
      u.set(0, 1, 0).applyQuaternion(q);
      const px = this.P[trackI * 3];
      const py = this.P[trackI * 3 + 1];
      const pz = this.P[trackI * 3 + 2];

      for (let k = 0; k < 2; k++) {
        const o = k ? halfWidth : -halfWidth;
        const j = p * 6 + k * 3;
        pos[j] = px + r.x * o - u.x * 0.08;
        pos[j + 1] = py + r.y * o - u.y * 0.08;
        pos[j + 2] = pz + r.z * o - u.z * 0.08;
        uv[p * 4 + k * 2] = k;
        uv[p * 4 + k * 2 + 1] = trackI * this.ds;
      }

      if (p < segPts - 1) {
        const a = p * 2;
        const k = p * 6;
        idx[k] = a;
        idx[k + 1] = a + 1;
        idx[k + 2] = a + 2;
        idx[k + 3] = a + 1;
        idx[k + 4] = a + 3;
        idx[k + 5] = a + 2;
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  private buildTrackMeshes(): void {
    const W = CFG.laneW * 4;
    const halfW = W / 2;
    const uvScale = 1 / (CFG.laneW * 2);

    // 1. Chunked spatial LOD meshes (merged deck+rails + under-glow, frustumCulled = true)
    for (let start = 0; start < this.N - 1; start += CHUNK_STEPS) {
      const end = Math.min(this.N - 1, start + CHUNK_STEPS);
      const lod = new THREE.LOD();

      const hiGroup = new THREE.Group();
      const hiSolidGeo = this.buildMergedDeckAndRailsGeometry(start, end, 1, halfW, uvScale);
      const hiSolidMesh = new THREE.Mesh(hiSolidGeo, this.deckRailMat);
      hiSolidMesh.frustumCulled = true;

      const hiGlowGeo = this.buildGlowStripGeometry(start, end, 2, halfW + 1.4);
      const hiGlowMesh = new THREE.Mesh(hiGlowGeo, this.glowMat);
      hiGlowMesh.frustumCulled = true;
      hiGroup.add(hiSolidMesh, hiGlowMesh);

      const loGeo = this.buildMergedDeckAndRailsGeometry(start, end, 4, halfW, uvScale);
      const loMesh = new THREE.Mesh(loGeo, this.deckRailMat);
      loMesh.frustumCulled = true;

      lod.addLevel(hiGroup, 0);
      lod.addLevel(loMesh, 220);

      // Center LOD bounding reference at chunk midpoint so distance LOD switches cleanly
      const midIdx = (start + end) >> 1;
      lod.position.set(
        this.P[midIdx * 3],
        this.P[midIdx * 3 + 1],
        this.P[midIdx * 3 + 2],
      );
      hiGroup.position.copy(lod.position).negate();
      loMesh.position.copy(lod.position).negate();
      lod.frustumCulled = true;

      this.group.add(lod);
      this.chunkLods.push(lod);
    }

    // 2. GPU Instanced Cross-Ties (1 draw call total)
    const tieStride = 4; // every 3.2m
    const tieCount = Math.max(1, Math.floor((this.N - 1) / tieStride) + 1);
    const tiesMesh = new THREE.InstancedMesh(this.tieBaseGeo.clone(), this.tieMat, tieCount);
    tiesMesh.frustumCulled = false;
    this.tmpScale.set(1, 1, 1);

    let tIdx = 0;
    for (let i = 0; i < this.N && tIdx < tieCount; i += tieStride) {
      this.tmpQ.fromArray(this.Qa, i * 4);
      this.tmpU.set(0, 1, 0).applyQuaternion(this.tmpQ);
      this.tmpPos
        .set(this.P[i * 3], this.P[i * 3 + 1], this.P[i * 3 + 2])
        .addScaledVector(this.tmpU, -0.09);
      this.tmpMat4.compose(this.tmpPos, this.tmpQ, this.tmpScale);
      tiesMesh.setMatrixAt(tIdx++, this.tmpMat4);
    }
    tiesMesh.count = tIdx;
    tiesMesh.instanceMatrix.needsUpdate = true;
    tiesMesh.computeBoundingSphere();
    this.group.add(tiesMesh);
    this.tiesInstanced = tiesMesh;

    // 3. GPU Instanced Support Pillars (1 draw call total, collision-checked underneath)
    const pillarStride = 30; // every 24m
    const maxPillars = Math.max(1, Math.floor((this.N - 1) / pillarStride) + 1);
    const pillarsMesh = new THREE.InstancedMesh(
      this.pillarBaseGeo.clone(),
      this.pillarMat,
      maxPillars,
    );
    pillarsMesh.frustumCulled = false;
    const groundY = this.minY - 130;
    this.tmpQ.set(0, 0, 0, 1);

    let pIdx = 0;
    for (let i = 8; i < this.N - 8 && pIdx < maxPillars; i += pillarStride) {
      this.qa.fromArray(this.Qa, i * 4);
      this.tmpU.set(0, 1, 0).applyQuaternion(this.qa);
      if (this.tmpU.y < 0.35) continue; // skip inverted track sections

      const px = this.P[i * 3];
      const py = this.P[i * 3 + 1];
      const pz = this.P[i * 3 + 2];
      const h = py - groundY - 0.15;
      if (h < 4) continue;

      // Skip support column if another track pass runs underneath within 6m horizontally
      let blocked = false;
      for (let j = 0; j < this.N; j += 6) {
        if (Math.abs(j - i) < 25) continue;
        const dx = this.P[j * 3] - px;
        const dz = this.P[j * 3 + 2] - pz;
        if (dx * dx + dz * dz < 36 && this.P[j * 3 + 1] < py) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      this.tmpPos.set(px, py - 0.15, pz);
      this.tmpScale.set(1, h, 1);
      this.tmpMat4.compose(this.tmpPos, this.tmpQ, this.tmpScale);
      pillarsMesh.setMatrixAt(pIdx++, this.tmpMat4);
    }
    pillarsMesh.count = pIdx;
    pillarsMesh.instanceMatrix.needsUpdate = true;
    pillarsMesh.computeBoundingSphere();
    if (pIdx > 0) {
      this.group.add(pillarsMesh);
      this.pillarsInstanced = pillarsMesh;
    } else {
      pillarsMesh.geometry.dispose();
    }

    // 4. GPU Instanced Reactive Pylon Lights (1 draw call total)
    const lightStride = 20; // every 16m, 2 sides
    const lightPairs = Math.max(1, Math.floor((this.N - 1) / lightStride) + 1);
    const lightCount = lightPairs * 2;
    const lightGeo = this.lightBaseGeo.clone();
    const phases = new Float32Array(lightCount);
    const lightsMesh = new THREE.InstancedMesh(lightGeo, this.lightMat, lightCount);
    lightsMesh.frustumCulled = false;
    this.tmpScale.set(1, 1.35, 1);

    let lIdx = 0;
    for (let i = 4; i < this.N && lIdx + 1 < lightCount; i += lightStride) {
      this.tmpQ.fromArray(this.Qa, i * 4);
      this.tmpR.set(1, 0, 0).applyQuaternion(this.tmpQ);
      this.tmpU.set(0, 1, 0).applyQuaternion(this.tmpQ);
      const px = this.P[i * 3];
      const py = this.P[i * 3 + 1];
      const pz = this.P[i * 3 + 2];
      const phase = (i / this.N) * 8;

      for (const side of [-1, 1]) {
        this.tmpPos
          .set(px, py, pz)
          .addScaledVector(this.tmpR, side * (halfW + 0.35))
          .addScaledVector(this.tmpU, 0.28);
        this.tmpMat4.compose(this.tmpPos, this.tmpQ, this.tmpScale);
        lightsMesh.setMatrixAt(lIdx, this.tmpMat4);
        phases[lIdx] = phase;
        lIdx++;
      }
    }
    lightGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    lightsMesh.count = lIdx;
    lightsMesh.instanceMatrix.needsUpdate = true;
    lightsMesh.computeBoundingSphere();
    this.group.add(lightsMesh);
    this.lightsInstanced = lightsMesh;
  }

  dispose(): void {
    this.cleanupTrack();
    this.tieBaseGeo.dispose();
    this.pillarBaseGeo.dispose();
    this.lightBaseGeo.dispose();
    this.deckRailMat.dispose();
    this.glowMat.dispose();
    this.tieMat.dispose();
    this.pillarMat.dispose();
    this.lightMat.dispose();
    this.tex.dispose();
    this.scene.remove(this.group);
  }
}
