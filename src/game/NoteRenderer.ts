import * as THREE from 'three';
import { COL, createGlowTexture, createShadedBoxGeo, type GameConfig } from './config';
import type { NoteData } from './RhythmManager';
import type { TrackManager } from './TrackManager';

export interface RaycastHit {
  idx: number;
  point: THREE.Vector3;
}

export class NoteRenderer {
  private readonly scene: THREE.Scene;
  private n: NoteData[] = [];
  private readonly t: TrackManager;
  private cfg: GameConfig;
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly r = new THREE.Vector3();
  private readonly u = new THREE.Vector3();
  private readonly geo: THREE.BoxGeometry;
  private readonly inlayGeo: THREE.PlaneGeometry;
  private readonly hitGeo: THREE.BoxGeometry;
  private readonly hitEdgeGeo: THREE.EdgesGeometry;
  private readonly hitMats: THREE.MeshBasicMaterial[];
  private readonly edgeMats: THREE.LineBasicMaterial[];
  private readonly mats: THREE.MeshBasicMaterial[];
  private readonly inlayMat: THREE.MeshBasicMaterial;
  private readonly popMat: THREE.MeshBasicMaterial;
  private hitAnim = new Float32Array(0);
  private pulse = new Float32Array(0);
  private readonly visKeys: THREE.Mesh[] = [];
  private readonly visHits: THREE.Mesh[] = [];
  private readonly hitMeshes: THREE.Mesh[] = [];
  private readonly hitEdges: THREE.LineSegments[] = [];
  private readonly rayHitResult: RaycastHit = { idx: 0, point: new THREE.Vector3() };
  private m: THREE.Mesh[] = [];
  private touchOpacity = 0.35;
  private i = 0;

  constructor(
    scene: THREE.Scene,
    notes: NoteData[],
    track: TrackManager,
    cfg: GameConfig,
    initialTouchOpacity = 0.35,
  ) {
    this.scene = scene;
    this.t = track;
    this.cfg = cfg;
    this.touchOpacity = THREE.MathUtils.clamp(initialTouchOpacity, 0, 1);

    this.geo = createShadedBoxGeo(1.2, 0.24, 1.95);
    this.inlayGeo = new THREE.PlaneGeometry(1.0, 1.65);
    this.inlayGeo.rotateX(-Math.PI / 2);
    this.hitGeo = new THREE.BoxGeometry(1.45, 0.95, 2.55);
    this.hitEdgeGeo = new THREE.EdgesGeometry(this.hitGeo);

    this.hitMats = COL.map(
      (c) =>
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: this.touchOpacity * 0.28,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
        }),
    );

    this.edgeMats = COL.map(
      (c) =>
        new THREE.LineBasicMaterial({
          color: c,
          transparent: true,
          opacity: this.touchOpacity * 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
        }),
    );

    this.mats = COL.map(
      (c) => new THREE.MeshBasicMaterial({ color: c, vertexColors: true, fog: false }),
    );
    this.inlayMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.45,
      fog: false,
    });
    this.popMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      fog: false,
    });

    this.setNotes(notes, cfg);
  }

  cleanupTrack(): void {
    for (const mesh of this.m) {
      this.scene.remove(mesh);
    }
    this.m = [];
    this.hitMeshes.length = 0;
    this.hitEdges.length = 0;
    this.visKeys.length = 0;
    this.visHits.length = 0;
    this.i = 0;
  }

  setNotes(notes: NoteData[], cfg: GameConfig): void {
    this.cleanupTrack();

    this.n = notes;
    this.cfg = cfg;
    this.hitAnim = new Float32Array(notes.length);
    this.pulse = new Float32Array(notes.length);

    const showEdges = this.touchOpacity > 0.005;

    this.m = notes.map((n, idx) => {
      const m = new THREE.Mesh(this.geo, this.mats[n.lane]);
      m.visible = false;
      m.renderOrder = 2;
      m.userData.idx = idx;

      const inlay = new THREE.Mesh(this.inlayGeo, this.inlayMat);
      inlay.position.set(0, 0.124, 0);
      inlay.renderOrder = 2;
      m.add(inlay);

      const h = new THREE.Mesh(this.hitGeo, this.hitMats[n.lane]);
      h.position.set(0, 0.22, 0);
      h.renderOrder = 3;
      h.userData.idx = idx;
      m.add(h);
      this.hitMeshes.push(h);

      const edge = new THREE.LineSegments(this.hitEdgeGeo, this.edgeMats[n.lane]);
      edge.renderOrder = 4;
      edge.visible = showEdges;
      h.add(edge);
      this.hitEdges.push(edge);

      this.scene.add(m);
      return m;
    });
  }

  setTouchOpacity(opacity: number): void {
    this.touchOpacity = THREE.MathUtils.clamp(opacity, 0, 1);
    const showEdges = this.touchOpacity > 0.005;
    for (let l = 0; l < 4; l++) {
      this.hitMats[l].opacity = this.touchOpacity * 0.28;
      this.edgeMats[l].opacity = this.touchOpacity * 0.9;
    }
    for (const edge of this.hitEdges) {
      edge.visible = showEdges;
    }
  }

  reset(): void {
    this.i = 0;
    this.hitAnim.fill(0);
    this.pulse.fill(0);
    this.visKeys.length = 0;
    this.visHits.length = 0;
    this.m.forEach((m, j) => {
      m.visible = false;
      m.material = this.mats[this.n[j].lane];
      m.scale.set(1, 1, 1);
      this.hitMeshes[j].visible = true;
    });
  }

  triggerHit(idx: number): void {
    if (idx >= 0 && idx < this.hitAnim.length) this.hitAnim[idx] = 1;
  }

  triggerPulse(idx: number): void {
    if (idx >= 0 && idx < this.pulse.length) this.pulse[idx] = 1;
  }

  worldPos(idx: number, out: THREE.Vector3): THREE.Vector3 {
    this.m[idx].updateMatrixWorld(true);
    return this.m[idx].getWorldPosition(out);
  }

  noteOrientation(idx: number, outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    const note = this.n[idx];
    if (!note) return;
    this.t.at(note.s, outPos, outQuat);
  }

  raycast(raycaster: THREE.Raycaster): RaycastHit | null {
    for (const m of this.visKeys) m.updateMatrixWorld(true);
    const hits = raycaster.intersectObjects(this.visKeys, false);
    if (hits.length) {
      this.rayHitResult.idx = hits[0].object.userData.idx as number;
      this.rayHitResult.point.copy(hits[0].point);
      return this.rayHitResult;
    }
    const pads = raycaster.intersectObjects(this.visHits, false);
    if (pads.length) {
      this.rayHitResult.idx = pads[0].object.userData.idx as number;
      this.rayHitResult.point.copy(pads[0].point);
      return this.rayHitResult;
    }
    return null;
  }

  dispose(): void {
    this.cleanupTrack();
    this.geo.dispose();
    this.inlayGeo.dispose();
    this.hitGeo.dispose();
    this.hitEdgeGeo.dispose();
    for (const m of this.hitMats) m.dispose();
    for (const m of this.edgeMats) m.dispose();
    for (const m of this.mats) m.dispose();
    this.inlayMat.dispose();
    this.popMat.dispose();
  }

  update(sCam: number, dt: number): void {
    const n = this.n;
    const span = (this.cfg.speed * this.cfg.look * 60) / this.cfg.bpm;
    this.visKeys.length = 0;
    this.visHits.length = 0;

    while (
      this.i < n.length &&
      ((n[this.i].state && this.hitAnim[this.i] <= 0) || n[this.i].s - sCam < -4)
    ) {
      this.m[this.i].visible = false;
      this.i++;
    }

    for (let j = this.i; j < n.length; j++) {
      const d = n[j].s - sCam;
      if (d >= span) break;
      const m = this.m[j];

      if (this.hitAnim[j] > 0) {
        this.hitAnim[j] = Math.max(0, this.hitAnim[j] - dt * 8);
        if (this.hitAnim[j] <= 0) {
          m.visible = false;
          continue;
        }
        this.hitMeshes[j].visible = false;
        this.t.at(n[j].s, this.p, this.q);
        this.r.set(1, 0, 0).applyQuaternion(this.q);
        this.u.set(0, 1, 0).applyQuaternion(this.q);
        m.position
          .copy(this.p)
          .addScaledVector(this.r, (n[j].lane - 1.5) * this.cfg.laneW)
          .addScaledVector(this.u, 0.16 + (1 - this.hitAnim[j]) * 0.25);
        m.quaternion.copy(this.q);
        m.material = this.popMat;
        m.scale.setScalar(1 + (1 - this.hitAnim[j]) * 0.35);
        m.visible = true;
        continue;
      }

      if (n[j].state) {
        m.visible = false;
        continue;
      }

      this.pulse[j] = Math.max(0, this.pulse[j] - dt * 6);
      this.t.at(n[j].s, this.p, this.q);
      this.r.set(1, 0, 0).applyQuaternion(this.q);
      this.u.set(0, 1, 0).applyQuaternion(this.q);
      m.position
        .copy(this.p)
        .addScaledVector(this.r, (n[j].lane - 1.5) * this.cfg.laneW)
        .addScaledVector(this.u, 0.16);
      m.quaternion.copy(this.q);
      m.material = this.pulse[j] > 0.3 ? this.popMat : this.mats[n[j].lane];
      const s = Math.max(0.05, Math.min(1, (span - d) / 10)) * (1 + this.pulse[j] * 0.15);
      const dur = n[j].durationSec;
      const durScale = dur ? Math.min(1.6, Math.max(0.85, dur / 0.36)) : 1;
      m.scale.set(s, s, s * durScale);
      this.hitMeshes[j].visible = true;
      m.visible = true;
      this.visKeys.push(m);
      this.visHits.push(this.hitMeshes[j]);
    }
  }
}

export class HitZone {
  private readonly t: TrackManager;
  private readonly cfg: GameConfig;
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly r = new THREE.Vector3();
  private readonly u = new THREE.Vector3();
  private readonly fl = [0, 0, 0, 0];
  private readonly pos = COL.map(() => new THREE.Vector3());
  private readonly line: THREE.Mesh;
  private readonly pulses: THREE.Mesh[];

  constructor(scene: THREE.Scene, track: TrackManager, cfg: GameConfig) {
    this.t = track;
    this.cfg = cfg;
    const lg = new THREE.PlaneGeometry(cfg.laneW * 4 + 0.3, 0.16);
    lg.rotateX(-Math.PI / 2);
    this.line = new THREE.Mesh(
      lg,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.85,
        fog: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.line.renderOrder = 1;
    scene.add(this.line);

    const pg = new THREE.PlaneGeometry(1.22, 0.5);
    pg.rotateX(-Math.PI / 2);
    this.pulses = COL.map((c) => {
      const m = new THREE.Mesh(
        pg,
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: 0,
          fog: false,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      m.renderOrder = 1;
      scene.add(m);
      return m;
    });
  }

  reset(): void {
    this.fl.fill(0);
  }

  flash(l: number, v: number): void {
    this.fl[l] = Math.max(this.fl[l], v);
  }

  update(sCam: number, dt: number, beatPulse = 0): void {
    this.t.at(sCam + this.cfg.pad, this.p, this.q);
    this.r.set(1, 0, 0).applyQuaternion(this.q);
    this.u.set(0, 1, 0).applyQuaternion(this.q);
    this.line.position.copy(this.p).addScaledVector(this.u, 0.05);
    this.line.quaternion.copy(this.q);
    (this.line.material as THREE.MeshBasicMaterial).opacity = 0.7 + beatPulse * 0.3;
    this.line.scale.set(1, 1, 1 + beatPulse * 0.45);

    for (let l = 0; l < 4; l++) {
      this.fl[l] = Math.max(0, this.fl[l] - dt * 4.5);
      this.pos[l]
        .copy(this.p)
        .addScaledVector(this.r, (l - 1.5) * this.cfg.laneW)
        .addScaledVector(this.u, 0.06);
      const m = this.pulses[l];
      m.position.copy(this.pos[l]);
      m.quaternion.copy(this.q);
      (m.material as THREE.MeshBasicMaterial).opacity = this.fl[l] * 0.85;
      m.scale.setScalar(1 + this.fl[l] * 0.3);
    }
  }

  dispose(): void {
    this.line.geometry.dispose();
    (this.line.material as THREE.Material).dispose();
    if (this.pulses.length > 0) {
      this.pulses[0].geometry.dispose();
    }
    for (const m of this.pulses) {
      (m.material as THREE.Material).dispose();
    }
  }
}

interface BurstSpark {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  life: number;
  decay: number;
  baseScale: number;
  growScale: number;
  vel: THREE.Vector3;
  grav: THREE.Vector3;
}

interface ImpactRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxScale: number;
}

interface ImpactCore {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  life: number;
  maxScale: number;
}

export class BurstPool {
  private readonly tex: THREE.CanvasTexture;
  private readonly sparks: BurstSpark[] = [];
  private readonly rings: ImpactRing[] = [];
  private readonly cores: ImpactCore[] = [];
  private readonly r = new THREE.Vector3();
  private readonly u = new THREE.Vector3();
  private readonly f = new THREE.Vector3();
  private sk = 0;
  private rk = 0;
  private ck = 0;

  constructor(scene: THREE.Scene) {
    this.tex = createGlowTexture();

    for (let i = 0; i < 140; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.tex,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.renderOrder = 5;
      scene.add(sprite);
      this.sparks.push({
        sprite,
        mat,
        life: 0,
        decay: 2.4,
        baseScale: 0.4,
        growScale: 0.9,
        vel: new THREE.Vector3(),
        grav: new THREE.Vector3(),
      });
    }

    const ringGeo = new THREE.RingGeometry(0.32, 0.58, 28);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 16; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 5;
      scene.add(mesh);
      this.rings.push({
        mesh,
        mat,
        life: 0,
        maxScale: 3,
      });
    }

    for (let i = 0; i < 12; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.tex,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.renderOrder = 6;
      scene.add(sprite);
      this.cores.push({
        sprite,
        mat,
        life: 0,
        maxScale: 2.6,
      });
    }
  }

  burst(
    pos: THREE.Vector3,
    trackQuat: THREE.Quaternion,
    color: number,
    perfect: boolean,
  ): void {
    this.r.set(1, 0, 0).applyQuaternion(trackQuat);
    this.u.set(0, 1, 0).applyQuaternion(trackQuat);
    this.f.set(0, 0, -1).applyQuaternion(trackQuat);

    // 1. Central white-hot impact flash core
    const core = this.cores[(this.ck = (this.ck + 1) % this.cores.length)];
    core.sprite.position.copy(pos).addScaledVector(this.u, 0.14);
    core.mat.color.setHex(perfect ? 0xfff8b0 : 0xffffff);
    core.mat.opacity = 1;
    core.life = 1;
    core.maxScale = perfect ? 3.2 : 2.3;
    core.sprite.scale.setScalar(0.8);
    core.sprite.visible = true;

    // 2. Expanding glowing shockwave ring aligned with track surface
    const ring = this.rings[(this.rk = (this.rk + 1) % this.rings.length)];
    ring.mesh.position.copy(pos).addScaledVector(this.u, 0.08);
    ring.mesh.quaternion.copy(trackQuat);
    ring.mat.color.setHex(perfect ? 0xfff27a : color);
    ring.mat.opacity = 0.95;
    ring.life = 1;
    ring.maxScale = perfect ? 3.6 : 2.7;
    ring.mesh.scale.setScalar(0.5);
    ring.mesh.visible = true;

    // 3. Radial & upward glowing spark shower in the track's local frame
    const count = perfect ? 28 : 18;
    for (let i = 0; i < count; i++) {
      const m = this.sparks[(this.sk = (this.sk + 1) % this.sparks.length)];
      m.sprite.position.copy(pos).addScaledVector(this.u, 0.1);

      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const radialSpeed = (perfect ? 5.2 : 4.0) + Math.random() * 5.2;
      const upSpeed = 2.5 + Math.random() * (perfect ? 6.5 : 4.8);

      m.vel
        .set(0, 0, 0)
        .addScaledVector(this.r, Math.cos(angle) * radialSpeed)
        .addScaledVector(this.f, Math.sin(angle) * radialSpeed)
        .addScaledVector(this.u, upSpeed);
      m.grav.copy(this.u).multiplyScalar(-11);

      // Mix bright white/gold sparks with the lane's neon glow color
      const sparkColor =
        i % 4 === 0 ? 0xffffff : perfect && i % 3 === 1 ? 0xfff27a : color;
      m.mat.color.setHex(sparkColor);
      m.mat.opacity = 1;
      m.life = 1;
      m.decay = 1.8 + Math.random() * 1.1;
      m.baseScale = 0.35 + Math.random() * 0.3;
      m.growScale = perfect ? 1.1 : 0.8;
      m.sprite.scale.setScalar(m.baseScale);
      m.sprite.visible = true;
    }
  }

  update(dt: number): void {
    for (const m of this.sparks) {
      if (!m.sprite.visible) continue;
      m.life -= dt * m.decay;
      if (m.life <= 0) {
        m.sprite.visible = false;
        continue;
      }
      m.vel.addScaledVector(m.grav, dt);
      m.vel.multiplyScalar(Math.max(0, 1 - dt * 1.6));
      m.sprite.position.addScaledVector(m.vel, dt);
      m.mat.opacity = m.life * m.life;
      m.sprite.scale.setScalar(m.baseScale + (1 - m.life) * m.growScale);
    }

    for (const ring of this.rings) {
      if (!ring.mesh.visible) continue;
      ring.life -= dt * 3.1;
      if (ring.life <= 0) {
        ring.mesh.visible = false;
        continue;
      }
      const ease = 1 - ring.life * ring.life;
      ring.mesh.scale.setScalar(0.5 + ease * ring.maxScale);
      ring.mat.opacity = ring.life * 0.9;
    }

    for (const core of this.cores) {
      if (!core.sprite.visible) continue;
      core.life -= dt * 4.5;
      if (core.life <= 0) {
        core.sprite.visible = false;
        continue;
      }
      const t = 1 - core.life;
      core.sprite.scale.setScalar(core.maxScale * (0.4 + Math.sin(t * Math.PI) * 0.8));
      core.mat.opacity = core.life;
    }
  }

  dispose(): void {
    for (const s of this.sparks) s.mat.dispose();
    if (this.rings.length > 0) this.rings[0].mesh.geometry.dispose();
    for (const r of this.rings) r.mat.dispose();
    for (const c of this.cores) c.mat.dispose();
    this.tex.dispose();
  }
}
