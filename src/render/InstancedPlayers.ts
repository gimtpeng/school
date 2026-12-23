import * as THREE from 'three';
import type { PlayerSim, RefereeSim, ReplayPlayerFrame, TeamRoster } from '../types/game';

const MAX_HUMANS = 23; // 22 players + 1 referee
const REF_INDEX = 22;

export class InstancedPlayers {
  readonly group = new THREE.Group();

  private shadowMesh: THREE.InstancedMesh;
  private torsoMesh: THREE.InstancedMesh;
  private stripeMesh: THREE.InstancedMesh;
  private shortsMesh: THREE.InstancedMesh;
  private headMesh: THREE.InstancedMesh;
  private hairMesh: THREE.InstancedMesh;
  private leftArmMesh: THREE.InstancedMesh;
  private rightArmMesh: THREE.InstancedMesh;
  private leftHandMesh: THREE.InstancedMesh;
  private rightHandMesh: THREE.InstancedMesh;
  private leftLegMesh: THREE.InstancedMesh;
  private rightLegMesh: THREE.InstancedMesh;
  private leftBootMesh: THREE.InstancedMesh;
  private rightBootMesh: THREE.InstancedMesh;

  // Indicators
  private activeRingHome: THREE.Mesh;
  private activeRingAway: THREE.Mesh;
  private runArrowMesh: THREE.Mesh;
  private refCardMesh: THREE.Mesh;

  // Reusable math scratch objects (zero GC allocations per frame!)
  private readonly mat = new THREE.Matrix4();
  private readonly mat2 = new THREE.Matrix4();
  private readonly rootMat = new THREE.Matrix4();
  private readonly pos = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly scl = new THREE.Vector3(1, 1, 1);
  private readonly euler = new THREE.Euler();
  private readonly tmpVec = new THREE.Vector3();
  private readonly col = new THREE.Color();
  private readonly hiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor() {
    const flatMat = (roughness = 0.72) =>
      new THREE.MeshLambertMaterial({ color: 0xffffff });

    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x05110a,
      transparent: true,
      opacity: 0.36,
      depthWrite: false
    });

    // Low-poly '3D Soccer League' simplified primitive geometries
    const shadowGeo = new THREE.CircleGeometry(0.46, 12);
    shadowGeo.rotateX(-Math.PI / 2);

    const torsoGeo = new THREE.BoxGeometry(0.32, 0.56, 0.48);
    const stripeGeo = new THREE.BoxGeometry(0.335, 0.14, 0.495);
    const shortsGeo = new THREE.BoxGeometry(0.30, 0.25, 0.46);
    const headGeo = new THREE.SphereGeometry(0.185, 9, 7);
    const hairGeo = new THREE.BoxGeometry(0.32, 0.13, 0.34);
    const armGeo = new THREE.CapsuleGeometry(0.068, 0.30, 4, 6);
    const handGeo = new THREE.SphereGeometry(0.08, 6, 5);
    const legGeo = new THREE.CapsuleGeometry(0.082, 0.36, 4, 6);
    const bootGeo = new THREE.BoxGeometry(0.24, 0.11, 0.14);

    this.shadowMesh = this.makeInst(shadowGeo, shadowMat);
    this.torsoMesh = this.makeInst(torsoGeo, flatMat());
    this.stripeMesh = this.makeInst(stripeGeo, flatMat());
    this.shortsMesh = this.makeInst(shortsGeo, flatMat());
    this.headMesh = this.makeInst(headGeo, flatMat());
    this.hairMesh = this.makeInst(hairGeo, flatMat());
    this.leftArmMesh = this.makeInst(armGeo, flatMat());
    this.rightArmMesh = this.makeInst(armGeo, flatMat());
    this.leftHandMesh = this.makeInst(handGeo, flatMat());
    this.rightHandMesh = this.makeInst(handGeo, flatMat());
    this.leftLegMesh = this.makeInst(legGeo, flatMat());
    this.rightLegMesh = this.makeInst(legGeo, flatMat());
    this.leftBootMesh = this.makeInst(bootGeo, flatMat());
    this.rightBootMesh = this.makeInst(bootGeo, flatMat());

    // Active player rings
    const ringGeo = new THREE.RingGeometry(0.55, 0.78, 20);
    ringGeo.rotateX(-Math.PI / 2);
    this.activeRingHome = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
    );
    this.activeRingHome.position.y = 0.04;
    this.activeRingAway = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
    );
    this.activeRingAway.position.y = 0.04;

    // Q Manual penetration run floating triangle
    const arrowGeo = new THREE.ConeGeometry(0.22, 0.42, 4);
    arrowGeo.rotateX(Math.PI);
    this.runArrowMesh = new THREE.Mesh(
      arrowGeo,
      new THREE.MeshBasicMaterial({ color: 0xfacc15 })
    );
    this.runArrowMesh.visible = false;

    // Referee card mesh
    this.refCardMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.22, 0.02),
      new THREE.MeshBasicMaterial({ color: 0xfacc15 })
    );
    this.refCardMesh.visible = false;

    this.group.add(
      this.shadowMesh,
      this.torsoMesh,
      this.stripeMesh,
      this.shortsMesh,
      this.headMesh,
      this.hairMesh,
      this.leftArmMesh,
      this.rightArmMesh,
      this.leftHandMesh,
      this.rightHandMesh,
      this.leftLegMesh,
      this.rightLegMesh,
      this.leftBootMesh,
      this.rightBootMesh,
      this.activeRingHome,
      this.activeRingAway,
      this.runArrowMesh,
      this.refCardMesh
    );

    // Initialize default hidden matrices
    for (let i = 0; i < MAX_HUMANS; i++) {
      this.hideInstance(i);
    }
  }

  private makeInst(geo: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(geo, mat, MAX_HUMANS);
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    return m;
  }

  private hideInstance(i: number): void {
    this.shadowMesh.setMatrixAt(i, this.hiddenMat);
    this.torsoMesh.setMatrixAt(i, this.hiddenMat);
    this.stripeMesh.setMatrixAt(i, this.hiddenMat);
    this.shortsMesh.setMatrixAt(i, this.hiddenMat);
    this.headMesh.setMatrixAt(i, this.hiddenMat);
    this.hairMesh.setMatrixAt(i, this.hiddenMat);
    this.leftArmMesh.setMatrixAt(i, this.hiddenMat);
    this.rightArmMesh.setMatrixAt(i, this.hiddenMat);
    this.leftHandMesh.setMatrixAt(i, this.hiddenMat);
    this.rightHandMesh.setMatrixAt(i, this.hiddenMat);
    this.leftLegMesh.setMatrixAt(i, this.hiddenMat);
    this.rightLegMesh.setMatrixAt(i, this.hiddenMat);
    this.leftBootMesh.setMatrixAt(i, this.hiddenMat);
    this.rightBootMesh.setMatrixAt(i, this.hiddenMat);
  }

  applyTeamColors(players: PlayerSim[], homeTeam: TeamRoster, awayTeam: TeamRoster): void {
    for (let i = 0; i < players.length && i < 22; i++) {
      const p = players[i];
      const team = p.team === 'home' ? homeTeam : awayTeam;
      const isGk = p.data.role === 'GK';

      const jersey = isGk ? team.gkColor : team.primaryColor;
      const stripe = isGk ? '#111827' : team.secondaryColor;
      const shorts = isGk ? '#111827' : team.shortsColor;
      const handCol = isGk ? '#f8fafc' : p.data.skinTone; // GK wears bright gloves!
      const bootCol = p.team === 'home' ? '#111827' : '#f8fafc';

      this.torsoMesh.setColorAt(i, this.col.set(jersey));
      this.stripeMesh.setColorAt(i, this.col.set(stripe));
      this.shortsMesh.setColorAt(i, this.col.set(shorts));
      this.headMesh.setColorAt(i, this.col.set(p.data.skinTone));
      this.hairMesh.setColorAt(i, this.col.set(p.data.hairColor));
      this.leftArmMesh.setColorAt(i, this.col.set(jersey));
      this.rightArmMesh.setColorAt(i, this.col.set(jersey));
      this.leftHandMesh.setColorAt(i, this.col.set(handCol));
      this.rightHandMesh.setColorAt(i, this.col.set(handCol));
      this.leftLegMesh.setColorAt(i, this.col.set(jersey));
      this.rightLegMesh.setColorAt(i, this.col.set(jersey));
      this.leftBootMesh.setColorAt(i, this.col.set(bootCol));
      this.rightBootMesh.setColorAt(i, this.col.set(bootCol));
    }

    // Referee outfit (neon yellow shirt, black shorts/boots)
    this.torsoMesh.setColorAt(REF_INDEX, this.col.set('#eab308'));
    this.stripeMesh.setColorAt(REF_INDEX, this.col.set('#18181b'));
    this.shortsMesh.setColorAt(REF_INDEX, this.col.set('#18181b'));
    this.headMesh.setColorAt(REF_INDEX, this.col.set('#e2b28c'));
    this.hairMesh.setColorAt(REF_INDEX, this.col.set('#27272a'));
    this.leftArmMesh.setColorAt(REF_INDEX, this.col.set('#eab308'));
    this.rightArmMesh.setColorAt(REF_INDEX, this.col.set('#eab308'));
    this.leftHandMesh.setColorAt(REF_INDEX, this.col.set('#e2b28c'));
    this.rightHandMesh.setColorAt(REF_INDEX, this.col.set('#e2b28c'));
    this.leftLegMesh.setColorAt(REF_INDEX, this.col.set('#18181b'));
    this.rightLegMesh.setColorAt(REF_INDEX, this.col.set('#18181b'));
    this.leftBootMesh.setColorAt(REF_INDEX, this.col.set('#09090b'));
    this.rightBootMesh.setColorAt(REF_INDEX, this.col.set('#09090b'));

    this.markColorsDirty();
  }

  private markColorsDirty(): void {
    const meshes = [
      this.torsoMesh, this.stripeMesh, this.shortsMesh, this.headMesh, this.hairMesh,
      this.leftArmMesh, this.rightArmMesh, this.leftHandMesh, this.rightHandMesh,
      this.leftLegMesh, this.rightLegMesh, this.leftBootMesh, this.rightBootMesh
    ];
    for (const m of meshes) {
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  private composePart(
    parent: THREE.Matrix4,
    lx: number, ly: number, lz: number,
    rx: number, ry: number, rz: number,
    sx = 1, sy = 1, sz = 1
  ): THREE.Matrix4 {
    this.pos.set(lx, ly, lz);
    this.euler.set(rx, ry, rz, 'XYZ');
    this.quat.setFromEuler(this.euler);
    this.scl.set(sx, sy, sz);
    this.mat2.compose(this.pos, this.quat, this.scl);
    return this.mat.multiplyMatrices(parent, this.mat2);
  }

  private updateHumanPose(
    index: number,
    x: number,
    y: number,
    z: number,
    facing: number,
    runPhase: number,
    speedNorm: number,
    kickAnim: number,
    diveTimer: number,
    diveDir: number,
    tackleTimer: number,
    armRaise: number,
    celebrationPose: PlayerSim['celebrationPose'],
    wallCrouch: boolean,
    isGk: boolean,
    outLeftHand?: { x: number; y: number; z: number },
    outRightHand?: { x: number; y: number; z: number }
  ): void {
    // Ground contact shadow
    this.pos.set(x, 0.03, z);
    this.quat.identity();
    const shadowScale = Math.max(0.6, 1 - y * 0.28);
    this.scl.set(shadowScale, 1, shadowScale);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.shadowMesh.setMatrixAt(index, this.mat);

    // Compute body root transform (facing: 0 => +X in Three.js world)
    let bodyY = y;
    let bodyPitch = 0; // forward lean (rotation Z in local +X facing)
    let bodyRoll = 0;  // side tilt / GK dive (rotation X in local +X facing)

    const stride = Math.sin(runPhase) * Math.min(1, speedNorm);
    let leftLegSwing = stride * 0.72;
    let rightLegSwing = -stride * 0.72;
    let leftArmSwing = -stride * 0.58;
    let rightArmSwing = stride * 0.58;
    let leftArmOut = 0.14 + armRaise * 0.95;  // abduction away from torso (handball!)
    let rightArmOut = 0.14 + armRaise * 0.95;

    // Slight bounce while running
    if (speedNorm > 0.1 && diveTimer <= 0 && tackleTimer <= 0) {
      bodyY += Math.abs(Math.sin(runPhase)) * 0.07;
      bodyPitch = -0.10 * Math.min(1, speedNorm);
    }

    // Wall crouch during free kicks
    if (wallCrouch) {
      bodyY -= 0.28;
      bodyPitch = -0.35;
      leftArmOut = 0.05;
      rightArmOut = 0.05;
    }

    // Kick animation
    if (kickAnim > 0) {
      rightLegSwing = Math.sin(kickAnim * Math.PI) * 1.15;
      leftArmOut = Math.max(leftArmOut, 0.55);
      rightArmOut = Math.max(rightArmOut, 0.35);
    }

    // Controlled low tackle lunge (stays cleanly grounded on position without snapping backwards)
    if (tackleTimer > 0) {
      bodyY = 0.14;
      bodyPitch = 0.62;
      rightLegSwing = 0.85;
      leftLegSwing = -0.3;
      leftArmOut = 0.65;
      rightArmOut = 0.65;
    }

    // Goalkeeper dramatic airborne full-stretch Superman dive!
    // Rotates cleanly around torso center so head & BOTH gloved hands fly head-first toward `diveDir` (+Z or -Z)!
    const isDiving = diveTimer > 0;
    if (isDiving) {
      const facingSign = Math.cos(facing) >= 0 ? 1 : -1;
      bodyY = Math.max(bodyY + 0.52, 0.58);
      bodyRoll = diveDir * facingSign * 1.42; // Horizontal full stretch head-first toward diveDir!
      leftLegSwing = -0.22;
      rightLegSwing = 0.14;
    }

    // Automatic Random 3D Celebrations!
    if (celebrationPose === 'knee_slide') {
      bodyY = 0.28;
      bodyPitch = 0.35;
      leftLegSwing = -1.1;
      rightLegSwing = -1.1;
      leftArmOut = 1.1;
      rightArmOut = 1.1;
      leftArmSwing = -0.4;
      rightArmSwing = -0.4;
    } else if (celebrationPose === 'airplane') {
      bodyPitch = -0.24;
      leftArmOut = 1.48;
      rightArmOut = 1.48;
      leftArmSwing = 0;
      rightArmSwing = 0;
    } else if (celebrationPose === 'fist_pump') {
      bodyY += Math.abs(Math.sin(runPhase * 2.2)) * 0.42;
      leftArmOut = 0.55;
      rightArmOut = 0.55;
      leftArmSwing = 2.4;
      rightArmSwing = 2.4;
    } else if (celebrationPose === 'team_huddle') {
      bodyY += Math.abs(Math.sin(runPhase * 2.6)) * 0.25;
      leftArmOut = 1.0;
      rightArmOut = 1.0;
      leftArmSwing = 1.7;
      rightArmSwing = 1.7;
    }

    // Build root matrix: rotate around Y so local +X points in `facing` direction
    // During a GK dive, offset slightly opposite diveDir so torso stays centered at (x, bodyY, z) instead of flipping around feet!
    const diveCenterOffsetZ = isDiving ? -diveDir * 0.82 : 0;
    this.pos.set(x, bodyY, z + diveCenterOffsetZ);
    this.euler.set(bodyRoll, -facing, bodyPitch, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.scl.set(1, 1, 1);
    this.rootMat.compose(this.pos, this.quat, this.scl);

    // Torso, stripe, shorts, head, hair
    this.torsoMesh.setMatrixAt(index, this.composePart(this.rootMat, 0, 1.08, 0, 0, 0, 0));
    this.stripeMesh.setMatrixAt(index, this.composePart(this.rootMat, 0, 1.16, 0, 0, 0, 0));
    this.shortsMesh.setMatrixAt(index, this.composePart(this.rootMat, 0, 0.70, 0, 0, 0, 0));
    this.headMesh.setMatrixAt(index, this.composePart(this.rootMat, 0, 1.56, 0, 0, 0, 0));
    this.hairMesh.setMatrixAt(index, this.composePart(this.rootMat, -0.02, 1.69, 0, 0, 0, 0));

    // Left & Right Arms + Hands (during GK dive, stretch BOTH arms straight ahead past the head toward the ball!)
    const handScale = isGk ? 1.45 : 1.0;
    let lArmMat: THREE.Matrix4;
    let lHandMat: THREE.Matrix4;
    let rArmMat: THREE.Matrix4;
    let rHandMat: THREE.Matrix4;

    if (isDiving) {
      // Superman full-stretch: both arms extend straight along local +Y past the head!
      lArmMat = this.composePart(this.rootMat, 0.14, 1.64, -0.18, 0, 0, -0.12);
      lHandMat = this.composePart(this.rootMat, 0.18, 1.98, -0.18, 0, 0, 0, handScale, handScale, handScale);
      rArmMat = this.composePart(this.rootMat, 0.14, 1.64, 0.18, 0, 0, -0.12);
      rHandMat = this.composePart(this.rootMat, 0.18, 1.98, 0.18, 0, 0, 0, handScale, handScale, handScale);
    } else {
      lArmMat = this.composePart(
        this.rootMat,
        Math.sin(leftArmSwing) * 0.12,
        1.05 + Math.max(0, leftArmSwing - 1.2) * 0.22,
        -0.31 - Math.sin(leftArmOut) * 0.14,
        leftArmOut,
        0,
        leftArmSwing
      );
      lHandMat = this.composePart(
        this.rootMat,
        Math.sin(leftArmSwing) * 0.28,
        0.82 + Math.max(0, leftArmOut - 0.6) * 0.26 + Math.max(0, leftArmSwing - 1.0) * 0.35,
        -0.33 - Math.sin(leftArmOut) * 0.34,
        0, 0, 0,
        handScale, handScale, handScale
      );
      rArmMat = this.composePart(
        this.rootMat,
        Math.sin(rightArmSwing) * 0.12,
        1.05 + Math.max(0, rightArmSwing - 1.2) * 0.22,
        0.31 + Math.sin(rightArmOut) * 0.14,
        -rightArmOut,
        0,
        rightArmSwing
      );
      rHandMat = this.composePart(
        this.rootMat,
        Math.sin(rightArmSwing) * 0.28,
        0.82 + Math.max(0, rightArmOut - 0.6) * 0.26 + Math.max(0, rightArmSwing - 1.0) * 0.35,
        0.33 + Math.sin(rightArmOut) * 0.34,
        0, 0, 0,
        handScale, handScale, handScale
      );
    }

    this.leftArmMesh.setMatrixAt(index, lArmMat);
    this.leftHandMesh.setMatrixAt(index, lHandMat);
    if (outLeftHand) {
      this.tmpVec.setFromMatrixPosition(lHandMat);
      outLeftHand.x = this.tmpVec.x;
      outLeftHand.y = this.tmpVec.y;
      outLeftHand.z = this.tmpVec.z;
    }

    this.rightArmMesh.setMatrixAt(index, rArmMat);
    this.rightHandMesh.setMatrixAt(index, rHandMat);
    if (outRightHand) {
      this.tmpVec.setFromMatrixPosition(rHandMat);
      outRightHand.x = this.tmpVec.x;
      outRightHand.y = this.tmpVec.y;
      outRightHand.z = this.tmpVec.z;
    }

    // Legs & Boots
    this.leftLegMesh.setMatrixAt(
      index,
      this.composePart(this.rootMat, Math.sin(leftLegSwing) * 0.14, 0.38, -0.13, 0, 0, leftLegSwing)
    );
    this.rightLegMesh.setMatrixAt(
      index,
      this.composePart(this.rootMat, Math.sin(rightLegSwing) * 0.14, 0.38, 0.13, 0, 0, rightLegSwing)
    );
    this.leftBootMesh.setMatrixAt(
      index,
      this.composePart(this.rootMat, Math.sin(leftLegSwing) * 0.26 + 0.05, 0.09, -0.13, 0, 0, leftLegSwing * 0.5)
    );
    this.rightBootMesh.setMatrixAt(
      index,
      this.composePart(this.rootMat, Math.sin(rightLegSwing) * 0.26 + 0.05, 0.09, 0.13, 0, 0, rightLegSwing * 0.5)
    );
  }

  updateLive(
    players: PlayerSim[],
    referee: RefereeSim,
    activeHomeId: string | null,
    activeAwayId: string | null,
    showAwayRing: boolean,
    nowSec: number
  ): void {
    let runArrowShown = false;

    for (let i = 0; i < players.length && i < 22; i++) {
      const p = players[i];
      if (p.sentOff) {
        this.hideInstance(i);
        continue;
      }
      const speedNorm = Math.hypot(p.vx, p.vz) / 8.5;
      this.updateHumanPose(
        i,
        p.x,
        p.y + p.wallJumpY,
        p.z,
        p.facing,
        p.runPhase,
        speedNorm,
        p.kickAnim,
        p.diveTimer,
        p.diveDir,
        p.tackleTimer,
        p.armRaise,
        p.celebrationPose,
        p.wallCrouch,
        p.data.role === 'GK',
        p.leftHandWorld,
        p.rightHandWorld
      );

      if (p.id === activeHomeId) {
        this.activeRingHome.visible = true;
        this.activeRingHome.position.set(p.x, 0.05, p.z);
      }
      if (showAwayRing && p.id === activeAwayId) {
        this.activeRingAway.visible = true;
        this.activeRingAway.position.set(p.x, 0.05, p.z);
      }
      if (p.manualRunTimer > 0 && !runArrowShown) {
        this.runArrowMesh.visible = true;
        this.runArrowMesh.position.set(p.x, 2.35 + Math.sin(nowSec * 9) * 0.12, p.z);
        this.runArrowMesh.rotation.y = nowSec * 4;
        runArrowShown = true;
      }
    }

    if (!activeHomeId) this.activeRingHome.visible = false;
    if (!showAwayRing || !activeAwayId) this.activeRingAway.visible = false;
    if (!runArrowShown) this.runArrowMesh.visible = false;

    // Update Referee
    const refArmRaise = referee.cardTimer > 0 ? 1.0 : 0.05;
    this.updateHumanPose(
      REF_INDEX,
      referee.x,
      0,
      referee.z,
      referee.facing,
      nowSec * 4,
      0.35,
      0,
      0,
      0,
      0,
      refArmRaise,
      referee.cardTimer > 0 ? 'fist_pump' : null,
      false,
      false
    );

    if (referee.cardTimer > 0 && referee.cardRaised !== 'none') {
      this.refCardMesh.visible = true;
      (this.refCardMesh.material as THREE.MeshBasicMaterial).color.set(
        referee.cardRaised === 'red' ? '#ef4444' : '#facc15'
      );
      this.refCardMesh.position.set(referee.x, 2.18, referee.z);
      this.refCardMesh.rotation.y = -referee.facing + Math.PI / 2;
    } else {
      this.refCardMesh.visible = false;
    }

    this.markMatricesDirty();
  }

  updateFromReplay(
    frames: ReplayPlayerFrame[],
    refX: number,
    refZ: number,
    refFacing: number
  ): void {
    this.activeRingHome.visible = false;
    this.activeRingAway.visible = false;
    this.runArrowMesh.visible = false;
    this.refCardMesh.visible = false;

    for (let i = 0; i < frames.length && i < 22; i++) {
      const f = frames[i];
      if (f.sentOff) {
        this.hideInstance(i);
        continue;
      }
      this.updateHumanPose(
        i,
        f.x,
        f.y,
        f.z,
        f.facing,
        f.runPhase,
        0.65,
        f.kickAnim,
        f.diveTimer,
        f.diveDir,
        f.tackleTimer,
        f.armRaise,
        null,
        false,
        i === 0 || i === 11
      );
    }

    this.updateHumanPose(REF_INDEX, refX, 0, refZ, refFacing, 0, 0.1, 0, 0, 0, 0, 0, null, false, false);
    this.markMatricesDirty();
  }

  private markMatricesDirty(): void {
    this.shadowMesh.instanceMatrix.needsUpdate = true;
    this.torsoMesh.instanceMatrix.needsUpdate = true;
    this.stripeMesh.instanceMatrix.needsUpdate = true;
    this.shortsMesh.instanceMatrix.needsUpdate = true;
    this.headMesh.instanceMatrix.needsUpdate = true;
    this.hairMesh.instanceMatrix.needsUpdate = true;
    this.leftArmMesh.instanceMatrix.needsUpdate = true;
    this.rightArmMesh.instanceMatrix.needsUpdate = true;
    this.leftHandMesh.instanceMatrix.needsUpdate = true;
    this.rightHandMesh.instanceMatrix.needsUpdate = true;
    this.leftLegMesh.instanceMatrix.needsUpdate = true;
    this.rightLegMesh.instanceMatrix.needsUpdate = true;
    this.leftBootMesh.instanceMatrix.needsUpdate = true;
    this.rightBootMesh.instanceMatrix.needsUpdate = true;
  }
}

