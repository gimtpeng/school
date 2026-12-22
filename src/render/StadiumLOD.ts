import * as THREE from 'three';
import { HALF_LENGTH, HALF_WIDTH } from '../engine/Constants';

interface SpectatorSeed {
  x: number;
  y: number;
  z: number;
  phase: number;
}

/**
 * Low-Poly 3D Soccer League Stadium + Animated Crowd
 * Includes <30fps Automatic LOD 'Static Blocking' Mode (정적 블로킹 모드)
 * which disables crowd animations & leaves flat static blocks for low-spec Divet devices.
 */
export class StadiumLOD {
  readonly group = new THREE.Group();
  private animatedCrowd: THREE.InstancedMesh;
  private staticBlockingCrowd: THREE.Group;
  private floodlightLamps: THREE.Mesh[] = [];
  private seeds: SpectatorSeed[] = [];
  private isStaticBlocking = false;
  private cheerBoost = 0;

  private readonly mat = new THREE.Matrix4();
  private readonly pos = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly scl = new THREE.Vector3(1, 1, 1);

  constructor() {
    this.staticBlockingCrowd = new THREE.Group();

    const standMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
    const tierMat = new THREE.MeshLambertMaterial({ color: 0x475569 });
    const adMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    const adAccentMat = new THREE.MeshLambertMaterial({ color: 0x16a34a });

    // Perimeter low-poly boards
    const boardLong = new THREE.BoxGeometry(HALF_LENGTH * 2 + 12, 1.15, 0.5);
    const boardShort = new THREE.BoxGeometry(0.5, 1.15, HALF_WIDTH * 2 + 10);

    const bNorth = new THREE.Mesh(boardLong, adMat);
    bNorth.position.set(0, 0.58, -(HALF_WIDTH + 4.8));
    const bSouth = new THREE.Mesh(boardLong, adAccentMat);
    bSouth.position.set(0, 0.58, HALF_WIDTH + 4.8);
    const bWest = new THREE.Mesh(boardShort, adMat);
    bWest.position.set(-(HALF_LENGTH + 5.8), 0.58, 0);
    const bEast = new THREE.Mesh(boardShort, adMat);
    bEast.position.set(HALF_LENGTH + 5.8, 0.58, 0);
    this.group.add(bNorth, bSouth, bWest, bEast);

    // 4 Low-Poly Tiered Stands (North, South, East, West)
    const addStand = (
      cx: number,
      cz: number,
      lenX: number,
      lenZ: number,
      steps: number,
      dirX: number,
      dirZ: number
    ) => {
      for (let s = 0; s < steps; s++) {
        const w = dirX !== 0 ? 2.4 : lenX;
        const d = dirZ !== 0 ? 2.4 : lenZ;
        const h = 1.2 + s * 1.15;
        const px = cx + dirX * (s * 2.3);
        const pz = cz + dirZ * (s * 2.3);
        const tier = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), s % 2 === 0 ? standMat : tierMat);
        tier.position.set(px, h / 2, pz);
        this.group.add(tier);

        // Static blocking colored crowd bar (used in <30fps Static Blocking LOD!)
        const blockGeo = new THREE.BoxGeometry(
          dirX !== 0 ? 0.9 : lenX - 2,
          0.95,
          dirZ !== 0 ? 0.9 : lenZ - 2
        );
        const blockColor = s % 2 === 0 ? 0x64748b : 0x475569;
        const staticBar = new THREE.Mesh(blockGeo, new THREE.MeshBasicMaterial({ color: blockColor }));
        staticBar.position.set(px, h + 0.45, pz);
        this.staticBlockingCrowd.add(staticBar);

        // Seed animated spectators along this tier
        const span = dirX !== 0 ? lenZ : lenX;
        const count = Math.floor(span / 2.6);
        for (let k = 0; k < count; k++) {
          const offset = -span / 2 + 1.5 + k * 2.6;
          this.seeds.push({
            x: dirX !== 0 ? px : px + offset,
            y: h + 0.55,
            z: dirZ !== 0 ? pz : pz + offset,
            phase: (s * 1.3 + k * 0.7) % (Math.PI * 2)
          });
        }
      }
    };

    addStand(0, -(HALF_WIDTH + 9.5), HALF_LENGTH * 2 + 6, 4, 4, 0, -1);
    addStand(0, HALF_WIDTH + 9.5, HALF_LENGTH * 2 + 6, 4, 3, 0, 1);
    addStand(-(HALF_LENGTH + 10.5), 0, 4, HALF_WIDTH * 2 + 4, 3, -1, 0);
    addStand(HALF_LENGTH + 10.5, 0, 4, HALF_WIDTH * 2 + 4, 3, 1, 0);

    // Animated Instanced Crowd (1 draw call!)
    const specGeo = new THREE.BoxGeometry(0.62, 0.96, 0.52);
    const specMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.animatedCrowd = new THREE.InstancedMesh(specGeo, specMat, this.seeds.length);
    this.animatedCrowd.frustumCulled = false;

    const palette = [
      '#ef4444', '#3b82f6', '#facc15', '#22c55e', '#f8fafc',
      '#f97316', '#a855f7', '#38bdf8', '#e2e8f0'
    ];
    const col = new THREE.Color();
    for (let i = 0; i < this.seeds.length; i++) {
      const s = this.seeds[i];
      this.pos.set(s.x, s.y, s.z);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.animatedCrowd.setMatrixAt(i, this.mat);
      this.animatedCrowd.setColorAt(i, col.set(palette[(i * 7 + 3) % palette.length]));
    }
    this.animatedCrowd.instanceMatrix.needsUpdate = true;
    if (this.animatedCrowd.instanceColor) this.animatedCrowd.instanceColor.needsUpdate = true;

    this.staticBlockingCrowd.visible = false;

    // 4 Corner Stadium Floodlight Towers
    const poleMat = new THREE.MeshLambertMaterial({ color: 0x94a3b8 });
    const headMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    const corners = [
      [-(HALF_LENGTH + 11), -(HALF_WIDTH + 11)],
      [HALF_LENGTH + 11, -(HALF_WIDTH + 11)],
      [-(HALF_LENGTH + 11), HALF_WIDTH + 11],
      [HALF_LENGTH + 11, HALF_WIDTH + 11]
    ];
    for (const [cx, cz] of corners) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.72, 24, 6), poleMat);
      pole.position.set(cx, 12, cz);
      const head = new THREE.Mesh(new THREE.BoxGeometry(5.2, 2.2, 1.2), headMat);
      head.position.set(cx, 24.2, cz);
      head.lookAt(0, 0, 0);

      const lamp = new THREE.Mesh(
        new THREE.BoxGeometry(4.6, 1.5, 0.35),
        new THREE.MeshBasicMaterial({ color: 0xfffbeb })
      );
      lamp.position.set(cx, 24.2, cz);
      lamp.lookAt(0, 0, 0);
      lamp.translateZ(0.6);

      this.floodlightLamps.push(lamp);
      this.group.add(pole, head, lamp);
    }

    this.group.add(this.animatedCrowd, this.staticBlockingCrowd);
  }

  setNightMode(isNight: boolean): void {
    for (const lamp of this.floodlightLamps) {
      (lamp.material as THREE.MeshBasicMaterial).color.set(isNight ? 0xfffbeb : 0x94a3b8);
    }
  }

  setStaticBlocking(enabled: boolean): void {
    if (this.isStaticBlocking === enabled) return;
    this.isStaticBlocking = enabled;
    this.animatedCrowd.visible = !enabled;
    this.staticBlockingCrowd.visible = enabled;
  }

  getStaticBlocking(): boolean {
    return this.isStaticBlocking;
  }

  triggerGoalCheer(): void {
    this.cheerBoost = 4.0;
  }

  update(dt: number, elapsed: number): void {
    if (this.cheerBoost > 0) this.cheerBoost = Math.max(0, this.cheerBoost - dt);
    if (this.isStaticBlocking) return; // Zero per-frame CPU overhead in static blocking LOD!

    const amp = this.cheerBoost > 0 ? 0.38 : 0.08;
    const freq = this.cheerBoost > 0 ? 11.0 : 3.2;

    for (let i = 0; i < this.seeds.length; i++) {
      const s = this.seeds[i];
      const bob = Math.abs(Math.sin(elapsed * freq + s.phase)) * amp;
      this.pos.set(s.x, s.y + bob, s.z);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.animatedCrowd.setMatrixAt(i, this.mat);
    }
    this.animatedCrowd.instanceMatrix.needsUpdate = true;
  }
}

