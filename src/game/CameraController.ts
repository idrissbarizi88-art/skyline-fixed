import * as THREE from 'three';
import { CFG, X_AXIS, Y_AXIS } from './config';
import type { TrackManager } from './TrackManager';

export class CameraController {
  private readonly cam: THREE.PerspectiveCamera;
  private readonly t: TrackManager;
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly tq = new THREE.Quaternion();
  private readonly yawQ = new THREE.Quaternion();
  private readonly pitchQ = new THREE.Quaternion();
  private readonly up = new THREE.Vector3();
  private targetYaw = 0;
  private targetPitch = 0;
  private curYaw = 0;
  private curPitch = 0;
  private time = 0;
  snap = true;

  constructor(
    cam: THREE.PerspectiveCamera,
    track: TrackManager,
    yawDeg = 0,
    pitchDeg = -10,
  ) {
    this.cam = cam;
    this.t = track;
    this.setAngle(yawDeg, pitchDeg);
    this.curYaw = this.targetYaw;
    this.curPitch = this.targetPitch;
  }

  setAngle(yawDeg: number, pitchDeg: number): void {
    this.targetYaw = -THREE.MathUtils.degToRad(yawDeg);
    this.targetPitch = THREE.MathUtils.degToRad(pitchDeg);
  }

  update(s: number, dt: number): void {
    this.t.at(s, this.p, this.q);
    this.time += dt;

    if (this.snap) {
      this.curYaw = this.targetYaw;
      this.curPitch = this.targetPitch;
      this.snap = false;
    } else {
      this.curYaw = THREE.MathUtils.damp(this.curYaw, this.targetYaw, 14, dt);
      this.curPitch = THREE.MathUtils.damp(this.curPitch, this.targetPitch, 14, dt);
    }

    this.yawQ.setFromAxisAngle(Y_AXIS, this.curYaw);
    this.pitchQ.setFromAxisAngle(X_AXIS, this.curPitch);

    // Track quaternion already includes exact banking, loop, and roll frame;
    // follow it directly so high-speed loops never lag and clip into the ribbon.
    this.tq.copy(this.q).multiply(this.yawQ).multiply(this.pitchQ);
    this.cam.quaternion.copy(this.tq);

    // Offset eye height along the true banked track normal
    this.up.set(0, 1, 0).applyQuaternion(this.q);
    const microVib =
      Math.sin(this.time * 23) * 0.015 + Math.sin(this.time * 9.7) * 0.012;
    this.cam.position.copy(this.p).addScaledVector(this.up, CFG.eye + microVib);
  }
}
