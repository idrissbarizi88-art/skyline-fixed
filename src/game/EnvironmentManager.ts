import * as THREE from 'three';
import {
  createAudioReactiveUniforms,
  type AudioReactiveUniforms,
} from './AudioShaderUniforms';
import { CFG, createCanvas, rng } from './config';
import type { TrackManager } from './TrackManager';

export class EnvironmentManager {
  private readonly cam: THREE.PerspectiveCamera;
  private readonly fog: THREE.Fog;
  private readonly scene: THREE.Scene;
  private readonly audioUniforms: AudioReactiveUniforms;

  private readonly sky: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly ground: THREE.Mesh;
  private readonly groundTex: THREE.CanvasTexture;
  private readonly dust: THREE.Points;
  private readonly dp: Float32Array;

  private readonly ringBaseGeo: THREE.TorusGeometry;
  private readonly ringMat: THREE.ShaderMaterial;
  private ringInstanced: THREE.InstancedMesh | null = null;

  // Pre-allocated scratch math & color objects (zero GC in update/syncTrack)
  private readonly pp = new THREE.Vector3();
  private readonly qq = new THREE.Quaternion();
  private readonly rr = new THREE.Vector3();
  private readonly cand = new THREE.Vector3();
  private readonly dummyEuler = new THREE.Euler();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3();
  private readonly dummyMat4 = new THREE.Matrix4();

  private readonly fogBaseColor = new THREE.Color(0xc4e6df);
  private readonly fogBassColor = new THREE.Color(0x4b1852);
  private readonly fogMidColor = new THREE.Color(0x1f5a7a);
  private readonly fogHighColor = new THREE.Color(0x3a2e78);
  private readonly curFogColor = new THREE.Color(0xc4e6df);

  constructor(
    scene: THREE.Scene,
    cam: THREE.PerspectiveCamera,
    track: TrackManager,
    cfg: typeof CFG,
    renderer: THREE.WebGLRenderer,
    audioUniforms: AudioReactiveUniforms = createAudioReactiveUniforms(),
  ) {
    this.scene = scene;
    this.cam = cam;
    this.audioUniforms = audioUniforms;

    scene.background = this.curFogColor.clone();
    this.fog = scene.fog = new THREE.Fog(0xc4e6df, 10, 90);

    // 1. GPU Shader Sky Dome (reacts smoothly to uBass/uMid/uHigh/uBeatPulse)
    const sg = new THREE.SphereGeometry(900, 18, 12);
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uBass: this.audioUniforms.uBass,
        uMid: this.audioUniforms.uMid,
        uHigh: this.audioUniforms.uHigh,
        uBeatPulse: this.audioUniforms.uBeatPulse,
        uTime: this.audioUniforms.uTime,
      },
      vertexShader: `
        varying vec3 vLocalDir;
        void main() {
          vLocalDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uBass;
        uniform float uMid;
        uniform float uHigh;
        uniform float uBeatPulse;
        uniform float uTime;
        varying vec3 vLocalDir;
        void main() {
          float y = vLocalDir.y;
          vec3 baseMid = vec3(0.768, 0.902, 0.875);
          vec3 baseTop = vec3(0.55, 0.78, 0.95);
          vec3 baseBot = vec3(0.33, 0.70, 0.58);

          vec3 bassHorizon = vec3(0.294, 0.094, 0.322);
          vec3 midHorizon = vec3(0.122, 0.353, 0.478);
          vec3 highHorizon = vec3(0.227, 0.180, 0.471);

          float energy = clamp(uBass * 0.65 + uMid * 0.45 + uHigh * 0.35, 0.0, 0.85);
          vec3 horizon = mix(baseMid, midHorizon, clamp(uMid * 0.75, 0.0, 0.75));
          horizon = mix(horizon, bassHorizon, clamp(uBass * 0.7, 0.0, 0.75));
          horizon = mix(horizon, highHorizon, clamp(uHigh * 0.45, 0.0, 0.55));

          vec3 zenith = mix(baseTop, vec3(0.08, 0.12, 0.32), energy * 0.75);
          vec3 nadir = mix(baseBot, vec3(0.09, 0.22, 0.28), energy * 0.65);

          float t = pow(abs(y), 0.6);
          vec3 skyCol = mix(horizon, y > 0.0 ? zenith : nadir, t);

          float aurora = sin(vLocalDir.x * 5.0 + uTime * 0.7) * cos(vLocalDir.z * 5.0 - uTime * 0.5);
          float bandMask = smoothstep(0.05, 0.45, y) * (1.0 - smoothstep(0.45, 0.9, y));
          vec3 auroraCol = mix(vec3(0.22, 0.92, 1.0), vec3(0.95, 0.35, 0.88), 0.5 + 0.5 * aurora);
          skyCol += auroraCol * bandMask * (0.04 + uHigh * 0.16 + uBeatPulse * 0.12) * max(0.0, aurora);

          gl_FragColor = vec4(skyCol, 1.0);
        }
      `,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });

    this.sky = new THREE.Mesh(sg, this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -2;
    scene.add(this.sky);

    // 2. Ground terrain plane
    const k = createCanvas(512, 512);
    const g = k.getContext('2d')!;
    const r = rng(3);
    const pal = ['#3f9e5a', '#74c46a', '#2f8f78', '#9bd67c', '#58b8a0', '#4aa8d8'];
    g.fillStyle = '#50ae8c';
    g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 150; i++) {
      g.fillStyle = pal[i % 6];
      g.globalAlpha = 0.55 + r() * 0.4;
      g.beginPath();
      g.ellipse(r() * 512, r() * 512, 15 + r() * 50, 10 + r() * 35, r() * 3, 0, 7);
      g.fill();
    }
    const gt = (this.groundTex = new THREE.CanvasTexture(k));
    gt.colorSpace = THREE.SRGBColorSpace;
    gt.wrapS = gt.wrapT = THREE.RepeatWrapping;
    gt.repeat.set(10, 10);
    gt.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());

    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(6000, 6000),
      new THREE.MeshBasicMaterial({ map: gt, fog: false }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    scene.add(this.ground);

    // 3. GPU Instanced Floating Rings (1 draw call total, audio-reactive ShaderMaterial)
    this.ringBaseGeo = new THREE.TorusGeometry(14, 0.45, 6, 40);
    this.ringMat = new THREE.ShaderMaterial({
      uniforms: {
        uBass: this.audioUniforms.uBass,
        uMid: this.audioUniforms.uMid,
        uHigh: this.audioUniforms.uHigh,
        uBeatPulse: this.audioUniforms.uBeatPulse,
        uFogColor: { value: this.curFogColor },
        uFogNear: { value: 25 },
        uFogFar: { value: 180 },
      },
      vertexShader: `
        attribute float aRingTint;
        varying float vTint;
        varying float vFogDepth;
        void main() {
          vTint = aRingTint;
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
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying float vTint;
        varying float vFogDepth;
        void main() {
          vec3 colA = mix(vec3(0.60, 0.42, 1.0), vec3(1.0, 0.30, 0.78), clamp(uBass, 0.0, 1.0));
          vec3 colB = mix(vec3(0.22, 0.91, 1.0), vec3(0.75, 0.95, 1.0), clamp(uHigh, 0.0, 1.0));
          vec3 col = mix(colA, colB, vTint) * (0.9 + uMid * 0.25 + uBeatPulse * 0.4);
          float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
          col = mix(col, uFogColor, fogFactor);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.syncTrack(track);

    // 4. Pre-allocated Speed Dust Particle Buffer
    const n = 150;
    this.dp = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) this.resetDust(i, true);
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(this.dp, 3));
    this.dust = new THREE.Points(
      dg,
      new THREE.PointsMaterial({
        color: 0xffffff,
        size: 0.14,
        transparent: true,
        opacity: 0.55,
        fog: false,
        depthWrite: false,
      }),
    );
    this.dust.frustumCulled = false;
    cam.add(this.dust);

    this.setReveal(cfg.reveal, cfg);
    this.syncFogAndTrackUniforms(track);
  }

  cleanupTrack(): void {
    if (this.ringInstanced) {
      this.ringInstanced.geometry.dispose();
      this.scene.remove(this.ringInstanced);
      this.ringInstanced = null;
    }
  }

  syncTrack(track: TrackManager): void {
    this.ground.position.set(track.center.x, track.minY - 130, track.center.z);
    this.cleanupTrack();

    const maxRings = 14;
    const ringGeo = this.ringBaseGeo.clone();
    const tints = new Float32Array(maxRings);
    const mesh = new THREE.InstancedMesh(ringGeo, this.ringMat, maxRings);
    mesh.frustumCulled = false;

    const R = rng(track.seed ^ 11);
    let placed = 0;

    for (let i = 0; i < maxRings; i++) {
      track.at(((i + 0.5) / maxRings) * track.length * 0.95, this.pp, this.qq);
      this.rr.set(1, 0, 0).applyQuaternion(this.qq);
      const side = i & 1 ? 1 : -1;
      for (let attempt = 0; attempt < 8; attempt++) {
        const dist = 48 + R() * 48;
        const dy = (R() - 0.5) * 80;
        this.cand.copy(this.pp).addScaledVector(this.rr, side * dist);
        this.cand.y += dy;
        const scale = 1 + R() * 1.6;
        const minClear = 14 * scale + 18;
        if (track.distanceToPointSq(this.cand) >= minClear * minClear) {
          this.dummyEuler.set(R() * 3, R() * 3, 0);
          this.dummyQuat.setFromEuler(this.dummyEuler);
          this.dummyScale.setScalar(scale);
          this.dummyMat4.compose(this.cand, this.dummyQuat, this.dummyScale);
          mesh.setMatrixAt(placed, this.dummyMat4);
          tints[placed] = i & 1 ? 1 : 0;
          placed++;
          break;
        }
      }
    }

    if (placed > 0) {
      ringGeo.setAttribute('aRingTint', new THREE.InstancedBufferAttribute(tints, 1));
      mesh.count = placed;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.scene.add(mesh);
      this.ringInstanced = mesh;
    } else {
      ringGeo.dispose();
    }
  }

  private resetDust(i: number, init = false): void {
    const a = this.dp;
    a[i * 3] = (Math.random() - 0.5) * 28;
    a[i * 3 + 1] = (Math.random() - 0.5) * 16;
    a[i * 3 + 2] = init ? -Math.random() * 60 : -60 - Math.random() * 10;
  }

  setReveal(steps: number, cfg: typeof CFG): void {
    const far = (steps * cfg.speed * 60) / cfg.bpm;
    this.fog.far = far;
    this.fog.near = far * 0.25;
  }

  private syncFogAndTrackUniforms(track: TrackManager): void {
    const uBass = THREE.MathUtils.clamp(this.audioUniforms.uBass.value, 0, 1);
    const uMid = THREE.MathUtils.clamp(this.audioUniforms.uMid.value, 0, 1);
    const uHigh = THREE.MathUtils.clamp(this.audioUniforms.uHigh.value, 0, 1);

    this.curFogColor.copy(this.fogBaseColor);
    this.curFogColor.lerp(this.fogMidColor, Math.min(0.75, uMid * 0.75));
    this.curFogColor.lerp(this.fogBassColor, Math.min(0.75, uBass * 0.7));
    this.curFogColor.lerp(this.fogHighColor, Math.min(0.55, uHigh * 0.45));

    this.fog.color.copy(this.curFogColor);
    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(this.curFogColor);
    }

    this.ringMat.uniforms.uFogColor.value.copy(this.curFogColor);
    this.ringMat.uniforms.uFogNear.value = this.fog.near;
    this.ringMat.uniforms.uFogFar.value = this.fog.far;

    track.syncEnvironmentShaderUniforms(this.curFogColor, this.fog.near, this.fog.far);
  }

  update(dt: number, speed: number, track: TrackManager): void {
    this.sky.position.copy(this.cam.position);
    this.syncFogAndTrackUniforms(track);

    const a = this.dp;
    const count = a.length / 3;
    for (let i = 0; i < count; i++) {
      a[i * 3 + 2] += speed * dt * 0.85;
      if (a[i * 3 + 2] > 2) this.resetDust(i);
    }
    this.dust.geometry.attributes.position.needsUpdate = true;
  }

  dispose(): void {
    this.cleanupTrack();
    this.sky.geometry.dispose();
    this.skyMat.dispose();
    this.ground.geometry.dispose();
    (this.ground.material as THREE.Material).dispose();
    this.groundTex.dispose();
    this.ringBaseGeo.dispose();
    this.ringMat.dispose();
    this.dust.geometry.dispose();
    (this.dust.material as THREE.Material).dispose();
  }
}
