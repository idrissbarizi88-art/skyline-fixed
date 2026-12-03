import * as THREE from 'three';
import type { NoteRenderer } from './NoteRenderer';

export class InputController {
  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly held = new Set<number>();
  private readonly cleanupFns: Array<() => void> = [];

  constructor(
    canvas: HTMLCanvasElement,
    cam: THREE.PerspectiveCamera,
    notes: NoteRenderer,
    onLane: (lane: number) => void,
    onNote: (idx: number, hitPoint?: THREE.Vector3) => void,
  ) {
    const map: Record<string, number> = { c: 0, v: 1, b: 2, n: 3 };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const l = map[e.key.toLowerCase()];
      if (l === undefined || this.held.has(l)) return;
      e.preventDefault();
      this.held.add(l);
      onLane(l);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const l = map[e.key.toLowerCase()];
      if (l !== undefined) {
        this.held.delete(l);
      }
    };

    const onBlur = () => {
      this.held.clear();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button > 0) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      this.ndc.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      cam.updateMatrixWorld();
      this.ray.setFromCamera(this.ndc, cam);
      const hit = notes.raycast(this.ray);
      if (hit !== null) {
        e.preventDefault();
        onNote(hit.idx, hit.point);
      }
    };

    const onContextMenu = (e: MouseEvent) => e.preventDefault();

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('contextmenu', onContextMenu);

    this.cleanupFns.push(
      () => window.removeEventListener('keydown', onKeyDown),
      () => window.removeEventListener('keyup', onKeyUp),
      () => window.removeEventListener('blur', onBlur),
      () => canvas.removeEventListener('pointerdown', onPointerDown),
      () => canvas.removeEventListener('contextmenu', onContextMenu),
    );
  }

  dispose(): void {
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns.length = 0;
  }
}
