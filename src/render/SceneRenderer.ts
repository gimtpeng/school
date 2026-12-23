import * as THREE from 'three';
import {
  BALL_RADIUS,
  CENTER_CIRCLE_RADIUS,
  GOAL_AREA_HALF_W,
  GOAL_AREA_LENGTH,
  GOAL_DEPTH,
  GOAL_HALF_WIDTH,
  GOAL_HEIGHT,
  HALF_LENGTH,
  HALF_WIDTH,
  PENALTY_AREA_HALF_W,
  PENALTY_AREA_LENGTH,
  PENALTY_SPOT_DIST,
  PITCH_LENGTH,
  PITCH_WIDTH,
  POST_RADIUS
} from '../engine/Constants';
import type {
  AimReticleState,
  BallSim,
  MatchPhase,
  PlayerSim,
  QualityMode,
  RefereeSim,
  ReplayContext,
  TeamRoster,
  TeamSide,
  Vec3,
  WeatherPreset
} from '../types/game';

const AIM_CURVE_POINTS = 24;
export type FreeKickCameraPreset = 'shoulder' | 'high_tactical' | 'side_broadcast';
import { InstancedPlayers } from './InstancedPlayers';
import { StadiumLOD } from './StadiumLOD';

const RAIN_COUNT = 320;

export class SceneRenderer {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private ambientLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private nightLights: THREE.PointLight[] = [];

  private pitchMat: THREE.MeshLambertMaterial;
  private ballMesh: THREE.Mesh;
  private ballShadow: THREE.Mesh;
  private ballTrails: THREE.Mesh[] = [];

  private varDefLine: THREE.Mesh;
  private varAttLine: THREE.Mesh;
  private handballRing: THREE.Mesh;
  private spraySpotMesh: THREE.Mesh;
  private sprayWallMesh: THREE.Mesh;
  private aimReticleGroup: THREE.Group;
  private aimOuterRing: THREE.Mesh;
  private aimInnerDot: THREE.Mesh;
  private aimBeamLine: THREE.Line;
  private aimBeamGeo: THREE.BufferGeometry;

  private rainMesh: THREE.InstancedMesh;
  private rainSeeds: Array<{ x: number; y: number; z: number; speed: number }> = [];
  private isRaining = false;

  readonly instancedPlayers: InstancedPlayers;
  readonly stadium: StadiumLOD;

  // Camera dynamics (impact zoom & shake)
  private camPos = new THREE.Vector3(0, 26, 38);
  private camLook = new THREE.Vector3(0, 0.8, 0);
  private impactZoomTimer = 0;
  private shakeTimer = 0;
  private shakeStrength = 0;
  private fkCameraPreset: FreeKickCameraPreset = 'shoulder';

  // FPS Auto-LOD tracking (<30fps -> Static Blocking!)
  private qualityMode: QualityMode = 'auto';
  private fpsSamples: number[] = [];
  private fpsAccumTime = 0;
  private fpsFrames = 0;
  private currentFps = 60;
  private lowFpsStreakSec = 0;
  private autoLodTriggered = false;
  private onLodChange?: (active: boolean) => void;

  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScl = new THREE.Vector3(1, 1, 1);

  constructor(container: HTMLElement, onLodChange?: (active: boolean) => void) {
    this.container = container;
    this.onLodChange = onLodChange;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x7dd3fc);

    this.camera = new THREE.PerspectiveCamera(
      46,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.5,
      260
    );

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    // Lights
    this.ambientLight = new THREE.HemisphereLight(0xe0f2fe, 0x14532d, 0.95);
    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.15);
    this.sunLight.position.set(28, 46, 26);
    this.scene.add(this.ambientLight, this.sunLight);

    // Night floodlight fill lights (toggled in night preset)
    const lightSpots: Array<[number, number]> = [
      [-32, -22], [32, -22], [-32, 22], [32, 22]
    ];
    for (const [lx, lz] of lightSpots) {
      const pl = new THREE.PointLight(0xfff7ed, 0, 95, 1.2);
      pl.position.set(lx, 24, lz);
      this.nightLights.push(pl);
      this.scene.add(pl);
    }

    // Build Low-Poly Pitch + Lines + Goals
    this.pitchMat = this.createPitch();
    this.createGoals();

    // Stadium + LOD Crowd
    this.stadium = new StadiumLOD();
    this.scene.add(this.stadium.group);

    // Instanced 22 Players + Referee
    this.instancedPlayers = new InstancedPlayers();
    this.scene.add(this.instancedPlayers.group);

    // Low-Poly Stylized Soccer Ball
    this.ballMesh = this.createSoccerBall();
    this.scene.add(this.ballMesh);

    const bShadowGeo = new THREE.CircleGeometry(BALL_RADIUS * 1.15, 12);
    bShadowGeo.rotateX(-Math.PI / 2);
    this.ballShadow = new THREE.Mesh(
      bShadowGeo,
      new THREE.MeshBasicMaterial({ color: 0x05110a, transparent: true, opacity: 0.42, depthWrite: false })
    );
    this.ballShadow.position.y = 0.03;
    this.scene.add(this.ballShadow);

    // Blazing multi-segment rocket shot trail (3 fiery comet spheres!)
    const trailColors = [0xfef08a, 0xf97316, 0xef4444];
    const trailRadii = [BALL_RADIUS * 1.45, BALL_RADIUS * 1.15, BALL_RADIUS * 0.82];
    const trailOps = [0.55, 0.38, 0.22];
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(trailRadii[i], 8, 6),
        new THREE.MeshBasicMaterial({ color: trailColors[i], transparent: true, opacity: trailOps[i] })
      );
      m.visible = false;
      this.ballTrails.push(m);
      this.scene.add(m);
    }

    // VAR 3D Offside Lines (Blue Defender / Red Attacker)
    const varGeo = new THREE.PlaneGeometry(0.32, PITCH_WIDTH + 1);
    varGeo.rotateX(-Math.PI / 2);
    this.varDefLine = new THREE.Mesh(
      varGeo,
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
    );
    this.varDefLine.position.y = 0.08;
    this.varDefLine.visible = false;

    this.varAttLine = new THREE.Mesh(
      varGeo,
      new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
    );
    this.varAttLine.position.y = 0.09;
    this.varAttLine.visible = false;

    // Handball highlight ring
    this.handballRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.42, 0.06, 8, 18),
      new THREE.MeshBasicMaterial({ color: 0xf97316 })
    );
    this.handballRing.visible = false;

    // Referee Vanishing Foam Spray (ball arc & wall line)
    const spraySpotGeo = new THREE.RingGeometry(0.45, 0.62, 18, 1, 0, Math.PI * 1.3);
    spraySpotGeo.rotateX(-Math.PI / 2);
    this.spraySpotMesh = new THREE.Mesh(
      spraySpotGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
    );
    this.spraySpotMesh.position.y = 0.05;
    this.spraySpotMesh.visible = false;

    const sprayWallGeo = new THREE.PlaneGeometry(0.24, 4.6);
    sprayWallGeo.rotateX(-Math.PI / 2);
    this.sprayWallMesh = new THREE.Mesh(
      sprayWallGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
    );
    this.sprayWallMesh.position.y = 0.05;
    this.sprayWallMesh.visible = false;

    // 3D Penalty / Free-Kick Aim Reticle inside goal mouth (all child meshes renderOrder=999!)
    this.aimReticleGroup = new THREE.Group();
    const outerGeo = new THREE.TorusGeometry(0.66, 0.075, 10, 28);
    outerGeo.rotateY(Math.PI / 2);
    this.aimOuterRing = new THREE.Mesh(
      outerGeo,
      new THREE.MeshBasicMaterial({ color: 0x22c55e, depthTest: false, depthWrite: false })
    );
    this.aimOuterRing.renderOrder = 999;

    const innerGeo = new THREE.SphereGeometry(0.16, 8, 8);
    this.aimInnerDot = new THREE.Mesh(
      innerGeo,
      new THREE.MeshBasicMaterial({ color: 0xfacc15, depthTest: false, depthWrite: false })
    );
    this.aimInnerDot.renderOrder = 999;

    const crossH = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.07, 1.65),
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false })
    );
    crossH.renderOrder = 999;

    const crossV = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 1.65, 0.07),
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false })
    );
    crossV.renderOrder = 999;

    this.aimReticleGroup.add(this.aimOuterRing, this.aimInnerDot, crossH, crossV);
    this.aimReticleGroup.visible = false;

    // 3D Glowing Curved Aiming Trajectory Beam (24 points: straight on PK, banana-curl arc over wall on FK!)
    const initPts: THREE.Vector3[] = [];
    for (let i = 0; i < AIM_CURVE_POINTS; i++) initPts.push(new THREE.Vector3(0, 0.3, 0));
    this.aimBeamGeo = new THREE.BufferGeometry().setFromPoints(initPts);
    this.aimBeamLine = new THREE.Line(
      this.aimBeamGeo,
      new THREE.LineBasicMaterial({
        color: 0xfacc15,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        depthWrite: false
      })
    );
    this.aimBeamLine.renderOrder = 998;
    this.aimBeamLine.visible = false;

    this.scene.add(
      this.varDefLine,
      this.varAttLine,
      this.handballRing,
      this.spraySpotMesh,
      this.sprayWallMesh,
      this.aimReticleGroup,
      this.aimBeamLine
    );

    // Rain Instanced Particles
    const rainGeo = new THREE.BoxGeometry(0.035, 0.9, 0.035);
    const rainMat = new THREE.MeshBasicMaterial({ color: 0xcbeafe, transparent: true, opacity: 0.55 });
    this.rainMesh = new THREE.InstancedMesh(rainGeo, rainMat, RAIN_COUNT);
    this.rainMesh.frustumCulled = false;
    this.rainMesh.visible = false;
    for (let i = 0; i < RAIN_COUNT; i++) {
      this.rainSeeds.push({
        x: (Math.random() - 0.5) * 95,
        y: Math.random() * 24,
        z: (Math.random() - 0.5) * 65,
        speed: 19 + Math.random() * 8
      });
    }
    this.scene.add(this.rainMesh);

    window.addEventListener('resize', this.handleResize);
  }

  private createPitch(): THREE.MeshLambertMaterial {
    // Procedural crisp mowed-stripe pitch canvas (zero external assets, 100% PWA offline!)
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;
    const stripes = 18;
    const sw = canvas.width / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#228b3c' : '#289c45';
      ctx.fillRect(i * sw, 0, sw + 1, canvas.height);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;

    const pitchMat = new THREE.MeshLambertMaterial({ map: tex });
    const outerGrass = new THREE.Mesh(
      new THREE.PlaneGeometry(PITCH_LENGTH + 34, PITCH_WIDTH + 34),
      new THREE.MeshLambertMaterial({ color: 0x1a6e30 })
    );
    outerGrass.rotation.x = -Math.PI / 2;
    outerGrass.position.y = -0.02;
    this.scene.add(outerGrass);

    const pitchMesh = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_LENGTH, PITCH_WIDTH), pitchMat);
    pitchMesh.rotation.x = -Math.PI / 2;
    pitchMesh.position.y = 0;
    this.scene.add(pitchMesh);

    // White pitch lines
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    const addLine = (x: number, z: number, w: number, d: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), lineMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.02, z);
      this.scene.add(m);
    };

    const t = 0.18;
    // Outer touchlines & goal lines
    addLine(0, -HALF_WIDTH, PITCH_LENGTH + t, t);
    addLine(0, HALF_WIDTH, PITCH_LENGTH + t, t);
    addLine(-HALF_LENGTH, 0, t, PITCH_WIDTH + t);
    addLine(HALF_LENGTH, 0, t, PITCH_WIDTH + t);
    // Halfway line
    addLine(0, 0, t, PITCH_WIDTH);

    // Center circle & spot
    const centerCircle = new THREE.Mesh(
      new THREE.RingGeometry(CENTER_CIRCLE_RADIUS - t * 0.5, CENTER_CIRCLE_RADIUS + t * 0.5, 42),
      lineMat
    );
    centerCircle.rotation.x = -Math.PI / 2;
    centerCircle.position.y = 0.02;
    this.scene.add(centerCircle);

    const spotGeo = new THREE.CircleGeometry(0.32, 12);
    spotGeo.rotateX(-Math.PI / 2);
    const cSpot = new THREE.Mesh(spotGeo, lineMat);
    cSpot.position.set(0, 0.025, 0);
    this.scene.add(cSpot);

    // Penalty boxes, 6-yard boxes, penalty spots (both ends)
    for (const sign of [-1, 1]) {
      const gx = sign * HALF_LENGTH;
      // Penalty box
      addLine(gx - sign * PENALTY_AREA_LENGTH, 0, t, PENALTY_AREA_HALF_W * 2 + t);
      addLine(gx - sign * (PENALTY_AREA_LENGTH / 2), -PENALTY_AREA_HALF_W, PENALTY_AREA_LENGTH, t);
      addLine(gx - sign * (PENALTY_AREA_LENGTH / 2), PENALTY_AREA_HALF_W, PENALTY_AREA_LENGTH, t);
      // Goal area (6-yard)
      addLine(gx - sign * GOAL_AREA_LENGTH, 0, t, GOAL_AREA_HALF_W * 2 + t);
      addLine(gx - sign * (GOAL_AREA_LENGTH / 2), -GOAL_AREA_HALF_W, GOAL_AREA_LENGTH, t);
      addLine(gx - sign * (GOAL_AREA_LENGTH / 2), GOAL_AREA_HALF_W, GOAL_AREA_LENGTH, t);
      // Penalty spot
      const pSpot = new THREE.Mesh(spotGeo, lineMat);
      pSpot.position.set(gx - sign * PENALTY_SPOT_DIST, 0.025, 0);
      this.scene.add(pSpot);
    }

    // 4 Corner Flags
    const flagPoleMat = new THREE.MeshLambertMaterial({ color: 0xf8fafc });
    const flagClothMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.5, 5), flagPoleMat);
        pole.position.set(sx * HALF_LENGTH, 0.75, sz * HALF_WIDTH);
        const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.35), flagClothMat);
        flag.position.set(sx * HALF_LENGTH + 0.25, 1.32, sz * HALF_WIDTH);
        this.scene.add(pole, flag);
      }
    }

    return pitchMat;
  }

  private createGoals(): void {
    const postMat = new THREE.MeshLambertMaterial({ color: 0xf8fafc });
    const netMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      wireframe: true,
      transparent: true,
      opacity: 0.42
    });

    for (const sign of [-1, 1]) {
      const gx = sign * HALF_LENGTH;
      const goalGroup = new THREE.Group();

      const postGeo = new THREE.CylinderGeometry(POST_RADIUS, POST_RADIUS, GOAL_HEIGHT, 8);
      const pLeft = new THREE.Mesh(postGeo, postMat);
      pLeft.position.set(gx, GOAL_HEIGHT / 2, -GOAL_HALF_WIDTH);
      const pRight = new THREE.Mesh(postGeo, postMat);
      pRight.position.set(gx, GOAL_HEIGHT / 2, GOAL_HALF_WIDTH);

      const barGeo = new THREE.CylinderGeometry(POST_RADIUS, POST_RADIUS, GOAL_HALF_WIDTH * 2 + POST_RADIUS * 2, 8);
      barGeo.rotateX(Math.PI / 2);
      const crossbar = new THREE.Mesh(barGeo, postMat);
      crossbar.position.set(gx, GOAL_HEIGHT, 0);

      // Back supports & net box
      const netGeo = new THREE.BoxGeometry(GOAL_DEPTH, GOAL_HEIGHT, GOAL_HALF_WIDTH * 2, 4, 4, 10);
      const net = new THREE.Mesh(netGeo, netMat);
      net.position.set(gx + sign * (GOAL_DEPTH / 2), GOAL_HEIGHT / 2, 0);

      goalGroup.add(pLeft, pRight, crossbar, net);
      this.scene.add(goalGroup);
    }
  }

  private createSoccerBall(): THREE.Mesh {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 128, 64);
    ctx.fillStyle = '#111827';
    for (let y = 8; y < 64; y += 22) {
      for (let x = 8; x < 128; x += 26) {
        ctx.beginPath();
        ctx.arc(x + (y % 44 === 8 ? 0 : 12), y, 6.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.IcosahedronGeometry(BALL_RADIUS, 1);
    const mat = new THREE.MeshLambertMaterial({ map: tex });
    return new THREE.Mesh(geo, mat);
  }

  setWeather(preset: WeatherPreset): void {
    this.isRaining = preset === 'rain';
    this.rainMesh.visible = this.isRaining;
    this.stadium.setNightMode(preset === 'night');

    if (preset === 'day') {
      this.scene.background = new THREE.Color(0x60a5fa);
      this.scene.fog = new THREE.FogExp2(0x93c5fd, 0.0022);
      this.ambientLight.intensity = 1.0;
      this.sunLight.intensity = 1.15;
      this.sunLight.color.set(0xfffbeb);
      this.pitchMat.color.set(0xffffff);
      this.nightLights.forEach((l) => (l.intensity = 0));
    } else if (preset === 'night') {
      this.scene.background = new THREE.Color(0x070d19);
      this.scene.fog = new THREE.FogExp2(0x0b1324, 0.0038);
      this.ambientLight.intensity = 0.55;
      this.sunLight.intensity = 0.65;
      this.sunLight.color.set(0xe0f2fe);
      this.pitchMat.color.set(0xdbeafe);
      this.nightLights.forEach((l) => (l.intensity = 1.35));
    } else if (preset === 'fog') {
      this.scene.background = new THREE.Color(0x94a3b8);
      this.scene.fog = new THREE.FogExp2(0xcbd5e1, 0.0135);
      this.ambientLight.intensity = 0.85;
      this.sunLight.intensity = 0.6;
      this.sunLight.color.set(0xf1f5f9);
      this.pitchMat.color.set(0xe2e8f0);
      this.nightLights.forEach((l) => (l.intensity = 0.25));
    } else {
      // Rain
      this.scene.background = new THREE.Color(0x334155);
      this.scene.fog = new THREE.FogExp2(0x475569, 0.007);
      this.ambientLight.intensity = 0.72;
      this.sunLight.intensity = 0.62;
      this.sunLight.color.set(0xcbd5e1);
      this.pitchMat.color.set(0xbbe6cc); // darker wet pitch
      this.nightLights.forEach((l) => (l.intensity = 0.55));
    }
  }

  setQualityMode(mode: QualityMode): void {
    this.qualityMode = mode;
    if (mode === 'low_divet') {
      this.renderer.setPixelRatio(1.0);
      this.stadium.setStaticBlocking(true);
      this.autoLodTriggered = true;
      this.onLodChange?.(true);
    } else if (mode === 'high') {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      this.stadium.setStaticBlocking(false);
      this.autoLodTriggered = false;
      this.onLodChange?.(false);
    } else {
      // Auto mode resets and monitors FPS
      this.lowFpsStreakSec = 0;
      this.autoLodTriggered = false;
      this.stadium.setStaticBlocking(false);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.35));
      this.onLodChange?.(false);
    }
  }

  triggerImpactEffect(strength = 0.45): void {
    this.impactZoomTimer = 0.14; // ~0.1s zoom-in!
    this.shakeTimer = 0.24;
    this.shakeStrength = strength;
  }

  cycleFreeKickCamera(): FreeKickCameraPreset {
    const order: FreeKickCameraPreset[] = ['shoulder', 'high_tactical', 'side_broadcast'];
    this.fkCameraPreset = order[(order.indexOf(this.fkCameraPreset) + 1) % order.length];
    return this.fkCameraPreset;
  }

  getFreeKickCamera(): FreeKickCameraPreset {
    return this.fkCameraPreset;
  }

  applyTeamColors(players: PlayerSim[], home: TeamRoster, away: TeamRoster): void {
    this.instancedPlayers.applyTeamColors(players, home, away);
  }

  getCurrentFps(): number {
    return this.currentFps;
  }

  isAutoLodActive(): boolean {
    return this.stadium.getStaticBlocking();
  }

  renderFrame(
    dt: number,
    elapsed: number,
    phase: MatchPhase,
    ball: BallSim,
    players: PlayerSim[],
    referee: RefereeSim,
    activeHomeId: string | null,
    activeAwayId: string | null,
    showAwayRing: boolean,
    replay: ReplayContext | null,
    aimReticle?: AimReticleState,
    setPieceTeam: TeamSide = 'home'
  ): void {
    // Track FPS & <30fps Automatic LOD switch
    this.fpsAccumTime += dt;
    this.fpsFrames += 1;
    if (this.fpsAccumTime >= 0.5) {
      const measured = Math.round(this.fpsFrames / this.fpsAccumTime);
      this.fpsSamples.push(measured);
      if (this.fpsSamples.length > 4) this.fpsSamples.shift();
      this.currentFps = Math.round(
        this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length
      );
      this.fpsAccumTime = 0;
      this.fpsFrames = 0;

      if (this.qualityMode === 'auto' && !this.autoLodTriggered) {
        if (this.currentFps < 30) {
          this.lowFpsStreakSec += 0.5;
          if (this.lowFpsStreakSec >= 1.5) {
            this.autoLodTriggered = true;
            this.stadium.setStaticBlocking(true);
            this.renderer.setPixelRatio(1.0);
            this.onLodChange?.(true);
          }
        } else {
          this.lowFpsStreakSec = Math.max(0, this.lowFpsStreakSec - 0.5);
        }
      }
    }

    // Update stadium crowd
    this.stadium.update(dt, elapsed);

    // Update Rain
    this.rainMesh.visible = this.isRaining && !this.stadium.getStaticBlocking();
    if (this.rainMesh.visible) {
      for (let i = 0; i < RAIN_COUNT; i++) {
        const r = this.rainSeeds[i];
        r.y -= r.speed * dt;
        r.x -= 2.4 * dt;
        if (r.y < 0) {
          r.y = 22 + Math.random() * 4;
          r.x = ball.x + (Math.random() - 0.5) * 76;
          r.z = ball.z + (Math.random() - 0.5) * 58;
        }
        this.tmpPos.set(r.x, r.y, r.z);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScl);
        this.rainMesh.setMatrixAt(i, this.tmpMat);
      }
      this.rainMesh.instanceMatrix.needsUpdate = true;
    }

    // Update Referee Vanishing Spray
    if (referee.sprayTimer > 0 && referee.sprayPos) {
      this.spraySpotMesh.visible = true;
      this.spraySpotMesh.position.set(referee.sprayPos.x, 0.05, referee.sprayPos.z);
      (this.spraySpotMesh.material as THREE.MeshBasicMaterial).opacity = Math.min(0.92, referee.sprayTimer / 3);
      if (referee.sprayWallPos) {
        this.sprayWallMesh.visible = true;
        this.sprayWallMesh.position.set(referee.sprayWallPos.x, 0.05, referee.sprayWallPos.z);
        (this.sprayWallMesh.material as THREE.MeshBasicMaterial).opacity = Math.min(0.92, referee.sprayTimer / 3);
      }
    } else {
      this.spraySpotMesh.visible = false;
      this.sprayWallMesh.visible = false;
    }

    // Render Replay OR Live state
    let targetBallX = ball.x;
    let targetBallY = ball.y;
    let targetBallZ = ball.z;

    if (phase === 'replay' && replay && replay.frames.length > 0) {
      const idx = Math.min(replay.frames.length - 1, Math.max(0, Math.floor(replay.playbackIndex)));
      const frame = replay.frames[idx];
      targetBallX = frame.ballX;
      targetBallY = frame.ballY;
      targetBallZ = frame.ballZ;
      this.instancedPlayers.updateFromReplay(frame.players, frame.refX, frame.refZ, frame.refFacing);

      // VAR Offside lines
      if (replay.reason === 'offside' && replay.offsideDefenderX !== undefined && replay.offsideAttackerX !== undefined) {
        this.varDefLine.visible = true;
        this.varDefLine.position.x = replay.offsideDefenderX;
        this.varAttLine.visible = true;
        this.varAttLine.position.x = replay.offsideAttackerX;
      } else {
        this.varDefLine.visible = false;
        this.varAttLine.visible = false;
      }

      // Handball contact ring
      if (replay.reason === 'handball' && replay.handballPos) {
        this.handballRing.visible = true;
        this.handballRing.position.set(replay.handballPos.x, replay.handballPos.y, replay.handballPos.z);
        this.handballRing.rotation.y = elapsed * 6;
      } else {
        this.handballRing.visible = false;
      }
    } else {
      this.varDefLine.visible = false;
      this.varAttLine.visible = false;
      this.handballRing.visible = false;
      this.instancedPlayers.updateLive(players, referee, activeHomeId, activeAwayId, showAwayRing, elapsed);
    }

    // Ball visual transform
    this.ballMesh.position.set(targetBallX, Math.max(BALL_RADIUS, targetBallY), targetBallZ);
    this.ballMesh.rotation.z -= ball.vx * dt * 2.2;
    this.ballMesh.rotation.x += ball.vz * dt * 2.2;
    this.ballShadow.position.set(targetBallX, 0.03, targetBallZ);
    const bShadowScale = Math.max(0.45, 1 - (targetBallY - BALL_RADIUS) * 0.12);
    this.ballShadow.scale.set(bShadowScale, 1, bShadowScale);

    // High-speed cannonball fiery comet trail!
    const ballSpeed = Math.hypot(ball.vx, ball.vy, ball.vz);
    if (ballSpeed > 26 && phase === 'playing') {
      for (let i = 0; i < this.ballTrails.length; i++) {
        const tm = this.ballTrails[i];
        tm.visible = true;
        const lag = (i + 1) * 0.022;
        tm.position.set(
          targetBallX - ball.vx * lag,
          Math.max(BALL_RADIUS, targetBallY - ball.vy * lag),
          targetBallZ - ball.vz * lag
        );
      }
    } else {
      for (const tm of this.ballTrails) tm.visible = false;
    }

    // 3D Penalty / Free Kick Aim Reticle + Laser Trajectory Beam
    if (aimReticle && aimReticle.visible) {
      this.aimReticleGroup.visible = true;
      this.aimReticleGroup.position.set(aimReticle.x, aimReticle.y, aimReticle.z);
      const pulse = 1 + Math.sin(elapsed * 9) * 0.08 - aimReticle.power * 0.16;
      this.aimReticleGroup.scale.setScalar(Math.max(0.7, pulse));
      const col =
        aimReticle.power > 0.92
          ? 0xef4444
          : aimReticle.power > 0.42
            ? 0xfacc15
            : 0x22c55e;
      (this.aimOuterRing.material as THREE.MeshBasicMaterial).color.setHex(col);

      // Update 24-point glowing trajectory (curved arc over wall on FK, direct laser on PK!)
      this.aimBeamLine.visible = true;
      const posAttr = this.aimBeamGeo.getAttribute('position') as THREE.BufferAttribute;
      const isFk = phase === 'free_kick' || phase === 'indirect_free_kick';
      const arcLift = isFk ? (aimReticle.power > 0 && aimReticle.power < 0.42 ? 0.35 : 2.55) : 0.25;
      const curlSign = -Math.sign(aimReticle.z || 1);
      const lateralCurl = isFk ? curlSign * 1.45 : 0;

      for (let i = 0; i < AIM_CURVE_POINTS; i++) {
        const u = i / (AIM_CURVE_POINTS - 1);
        const px = targetBallX + (aimReticle.x - targetBallX) * u;
        const py = Math.max(0.3, targetBallY) + (aimReticle.y - Math.max(0.3, targetBallY)) * u + Math.sin(u * Math.PI) * arcLift;
        const pz = targetBallZ + (aimReticle.z - targetBallZ) * u + Math.sin(u * Math.PI) * lateralCurl;
        posAttr.setXYZ(i, px, py, pz);
      }
      posAttr.needsUpdate = true;
      (this.aimBeamLine.material as THREE.LineBasicMaterial).color.setHex(col);
    } else {
      this.aimReticleGroup.visible = false;
      this.aimBeamLine.visible = false;
    }

    // Update Camera
    this.updateCamera(dt, elapsed, phase, { x: targetBallX, y: targetBallY, z: targetBallZ }, replay, setPieceTeam);
    this.renderer.render(this.scene, this.camera);
  }

  private updateCamera(
    dt: number,
    elapsed: number,
    phase: MatchPhase,
    ballPos: Vec3,
    replay: ReplayContext | null,
    setPieceTeam: TeamSide
  ): void {
    let desiredX = ballPos.x * 0.86;
    let desiredY = 23.5;
    let desiredZ = ballPos.z * 0.62 + 30.5;
    let lookX = ballPos.x * 0.96;
    let lookY = 0.8;
    let lookZ = ballPos.z * 0.72;

    if (phase === 'menu') {
      // Gentle scenic stadium orbit on title screen
      const a = elapsed * 0.18;
      desiredX = Math.cos(a) * 38;
      desiredY = 24;
      desiredZ = Math.sin(a) * 32 + 12;
      lookX = 0;
      lookY = 1;
      lookZ = 0;
    } else if (phase === 'replay' && replay) {
      // Dramatic close-up VAR / Raya save / Goal replay camera
      const angle = elapsed * 0.65;
      const dist = replay.reason === 'offside' ? 18 : 13.5;
      desiredX = ballPos.x + Math.cos(angle) * dist * 0.6;
      desiredY = replay.reason === 'offside' ? 14 : 7.5;
      desiredZ = ballPos.z + Math.max(8, Math.sin(angle) * dist + 10);
      lookX = ballPos.x;
      lookY = 1.1;
      lookZ = ballPos.z;
    } else if (phase === 'celebration') {
      desiredX = ballPos.x * 0.92;
      desiredY = 8.5;
      desiredZ = ballPos.z + 13.5;
      lookX = ballPos.x;
      lookY = 1.2;
      lookZ = ballPos.z;
    } else if (phase === 'penalty_kick') {
      // Crystal-clear centered behind-the-ball PK camera looking straight into goal!
      const attackDir = setPieceTeam === 'home' ? 1 : -1;
      desiredX = ballPos.x - attackDir * 10.6;
      desiredY = 4.2;
      desiredZ = 0;
      lookX = attackDir * HALF_LENGTH;
      lookY = 1.35;
      lookZ = 0;
    } else if (phase === 'free_kick' || phase === 'indirect_free_kick') {
      // Redesigned FIFA-broadcast Free Kick camera aligned strictly along Ball -> Target Goal vector!
      const attackDir = setPieceTeam === 'home' ? 1 : -1;
      const goalX = attackDir * HALF_LENGTH;
      const gx = goalX - ballPos.x;
      const gz = 0 - ballPos.z;
      const gDist = Math.max(1, Math.hypot(gx, gz));
      const ux = gx / gDist;
      const uz = gz / gDist;
      // Right-hand side offset perpendicular to Ball->Goal so kicker frames cleanly on left foreground
      const sideX = -uz;
      const sideZ = ux;

      if (this.fkCameraPreset === 'shoulder') {
        // Low dramatic over-the-shoulder kicker view (sees ball, spray, jumping wall & curved trajectory!)
        desiredX = ballPos.x - ux * 6.9 + sideX * 1.15;
        desiredY = 2.45;
        desiredZ = ballPos.z - uz * 6.9 + sideZ * 1.15;
        lookX = goalX;
        lookY = 1.45;
        lookZ = 0;
      } else if (this.fkCameraPreset === 'high_tactical') {
        // Elevated tactical view showing full box runners & wall gap
        desiredX = ballPos.x - ux * 11.5;
        desiredY = 8.4;
        desiredZ = ballPos.z - uz * 11.5;
        lookX = goalX - ux * 3.5;
        lookY = 1.2;
        lookZ = 0;
      } else {
        // Classic broadcast side angle
        desiredX = (ballPos.x + goalX) * 0.5;
        desiredY = 15.5;
        desiredZ = ballPos.z * 0.5 + 23.0;
        lookX = (ballPos.x + goalX) * 0.55;
        lookY = 1.1;
        lookZ = 0;
      }
    }

    // 0.1s Impact Zoom-In on D Power Shots / Deadball Free Kicks
    if (this.impactZoomTimer > 0) {
      this.impactZoomTimer = Math.max(0, this.impactZoomTimer - dt);
      desiredY *= 0.76;
      desiredZ = lookZ + (desiredZ - lookZ) * 0.76;
    }

    const lerpRate =
      phase === 'penalty_kick' || phase === 'free_kick' || phase === 'indirect_free_kick'
        ? 13.0
        : phase === 'menu'
          ? 2.5
          : 6.5;
    const t = Math.min(1, dt * lerpRate);
    this.camPos.x += (desiredX - this.camPos.x) * t;
    this.camPos.y += (desiredY - this.camPos.y) * t;
    this.camPos.z += (desiredZ - this.camPos.z) * t;
    this.camLook.x += (lookX - this.camLook.x) * t;
    this.camLook.y += (lookY - this.camLook.y) * t;
    this.camLook.z += (lookZ - this.camLook.z) * t;

    // Camera Shake
    let sx = 0;
    let sy = 0;
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      const s = this.shakeStrength * (this.shakeTimer / 0.24);
      sx = (Math.random() - 0.5) * s * 2;
      sy = (Math.random() - 0.5) * s * 2;
    }

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(this.camLook);
  }

  private handleResize = (): void => {
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    this.renderer.dispose();
  }
}
