import {
  BALL_RADIUS,
  CELEBRATION_DURATION,
  FIXED_DT,
  GOAL_HALF_WIDTH,
  GOAL_HEIGHT,
  GRAVITY,
  HALF_LENGTH,
  HALF_WIDTH,
  MAX_SUBS,
  OFFSIDE_TRAP_DURATION,
  PENALTY_SPOT_DIST,
  PLAYER_RADIUS
} from './Constants';
import { AIController } from './AIController';
import {
  checkHandballCollision,
  createInitialBall,
  isInsidePenaltyBox,
  stepBallPhysics
} from './Physics';
import { ReplayBuffer } from './ReplayBuffer';
import { RulesEngine } from './RulesEngine';
import { SoundEngine } from '../audio/SoundEngine';
import { InputManager } from '../input/InputManager';
import { NetworkManager } from '../net/NetworkManager';
import { SceneRenderer } from '../render/SceneRenderer';
import { StatsStorage } from '../storage/StatsStorage';
import { calculateSynergy } from '../data/rosters';
import type {
  AimReticleState,
  BallSim,
  CelebrationType,
  ChallengeDefinition,
  CornerTarget,
  InputState,
  MatchPhase,
  MatchSettings,
  MatchStats,
  PlayerRosterEntry,
  PlayerSim,
  RefereeSim,
  ReplayContext,
  TeamLineup,
  TeamSide,
  Vec3,
  VisualAlert,
  WallAction
} from '../types/game';

export interface EngineCallbacks {
  onHudUpdate: () => void;
  onAlert: (alert: VisualAlert) => void;
  onHint: (text: string | null) => void;
  onPhaseChange: (phase: MatchPhase) => void;
  onMatchEnd: (stats: MatchStats, challengeCleared: boolean) => void;
  onHalftime: (stats: MatchStats) => void;
}

const CELEBRATION_TYPES: CelebrationType[] = ['knee_slide', 'airplane', 'fist_pump', 'team_huddle'];
const CELEBRATION_LABELS: Record<CelebrationType, string> = {
  knee_slide: '🎉 무릎 슬라이딩 세레머니!',
  airplane: '✈️ 비행기 팔 벌리기 세레머니!',
  fist_pump: '✊ 점프 어퍼컷 세레머니!',
  team_huddle: '🤝 팀원 단체 허들 세레머니!'
};

export class MatchEngine {
  readonly renderer: SceneRenderer;
  readonly input: InputManager;
  readonly sound: SoundEngine;
  readonly net: NetworkManager;
  readonly rules = new RulesEngine();
  readonly ai = new AIController();
  readonly replayBuf = new ReplayBuffer();

  private callbacks: EngineCallbacks;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private accumulator = 0;
  private elapsed = 0;

  // Match Configuration & Lineups
  settings: MatchSettings;
  homeLineup!: TeamLineup;
  awayLineup!: TeamLineup;
  activeChallenge: ChallengeDefinition | null = null;
  challengeCleared = false;

  // Match State
  phase: MatchPhase = 'menu';
  paused = false;
  half: 1 | 2 = 1;
  clockSec = 0;
  inAddedTime = false;
  addedTimeLimitSec = 0;
  addedTimeDisplayMin = 0;

  ball: BallSim = createInitialBall();
  players: PlayerSim[] = [];
  referee: RefereeSim = this.createInitialReferee();
  stats: MatchStats = this.createEmptyStats();

  // Active controls
  activeHomeId: string | null = null;
  activeAwayId: string | null = null;
  kickoffTeam: TeamSide = 'home';

  // Set piece state
  setPieceTeam: TeamSide = 'home';
  setPieceSpot: Vec3 = { x: 0, y: BALL_RADIUS, z: 0 };
  setPieceWallAction: WallAction = 'stand';
  setPieceWallPlayerIds: string[] = [];
  setPieceAiTimer = 0;
  fkDistanceMeters = 0;
  wallJumpAnimTimer = 0;
  // Persistent smooth Penalty Kick & Free Kick 3D reticle aim coordinates
  setPieceAimZ = 0;
  setPieceAimY = 1.15;

  // Offside Trap timers & cooldowns
  offsideTrapTimer: Record<TeamSide, number> = { home: 0, away: 0 };
  offsideTrapCooldown: Record<TeamSide, number> = { home: 0, away: 0 };

  // Celebration & Replay state
  celebrationTimer = 0;
  celebrationLabel = '';
  celebrationScorerId: string | null = null;
  pendingGoalReplay: ReplayContext | null = null;
  activeReplay: ReplayContext | null = null;
  private postReplayAction: (() => void) | null = null;

  // Tactical hint & Raya save streak
  private rayaSaveStreak = 0;
  private alertSeq = 1;
  private hudThrottle = 0;
  private kickLockout = new Map<string, number>();
  private lastAimZ: Record<TeamSide, { z: number; time: number }> = {
    home: { z: 0, time: -10 },
    away: { z: 0, time: -10 }
  };
  private prevBallX = 0;
  private prevBallZ = 0;
  // Auto-cross target tracking (guides receiving teammate smoothly to exact landing spot!)
  private crossTargetId: string | null = null;
  private crossTargetX = 0;
  private crossTargetZ = 0;
  private crossTargetTimer = 0;

  constructor(
    renderer: SceneRenderer,
    input: InputManager,
    sound: SoundEngine,
    net: NetworkManager,
    settings: MatchSettings,
    callbacks: EngineCallbacks
  ) {
    this.renderer = renderer;
    this.input = input;
    this.sound = sound;
    this.net = net;
    this.settings = settings;
    this.callbacks = callbacks;

    this.input.onQuickKey = (code) => this.handleQuickKey(code);

    // Wire lightweight multiplayer packet handlers
    this.net.onTick = (msg) => {
      if (this.net.role !== 'guest') return;
      // Smooth ball interpolation (zero >1m jump!)
      const [bx, by, bz, bvx, bvy, bvz] = msg.b;
      const dist = Math.hypot(bx - this.ball.x, bz - this.ball.z);
      const blend = dist > 2.5 ? 0.85 : 0.42;
      this.ball.x += (bx - this.ball.x) * blend;
      this.ball.y += (by - this.ball.y) * blend;
      this.ball.z += (bz - this.ball.z) * blend;
      this.ball.vx = bvx;
      this.ball.vy = bvy;
      this.ball.vz = bvz;
      this.ball.ownerId = msg.own;
      this.clockSec = msg.time;
      this.stats.homeGoals = msg.sc[0];
      this.stats.awayGoals = msg.sc[1];

      // Smoothly lerp the two active players; non-active 20 players stay predicted locally!
      const syncActive = (arr: [string, number, number, number]) => {
        const p = this.players.find((pl) => pl.id === arr[0]);
        if (p) {
          p.x += (arr[1] - p.x) * 0.45;
          p.z += (arr[2] - p.z) * 0.45;
          p.facing = arr[3];
        }
      };
      syncActive(msg.hc);
      syncActive(msg.ac);
    };

    this.net.onEvent = (msg) => {
      if (msg.kind === 'SUB') {
        const team = msg.payload.team as TeamSide;
        const outId = msg.payload.outId as string;
        const inId = msg.payload.inId as string;
        this.performSubstitution(team, outId, inId, true);
      } else if (msg.kind === 'GOAL') {
        const side = msg.payload.team as TeamSide;
        this.sound.playGoalCheer();
        this.renderer.stadium.triggerGoalCheer();
        this.emitAlert('⚽', 'GOAL!', side === 'home' ? this.homeLineup.team.name : this.awayLineup.team.name, 'gold');
      } else if (msg.kind === 'CARD') {
        this.sound.playCard();
        const card = msg.payload.card === 'red' ? 'red' : 'yellow';
        this.emitAlert(card === 'red' ? '🟥' : '🟨', card === 'red' ? '퇴장!' : '옐로카드', String(msg.payload.name ?? ''), card);
      }
    };
  }

  private createInitialReferee(): RefereeSim {
    return {
      x: 0,
      z: -10,
      facing: Math.PI / 2,
      cardRaised: 'none',
      cardTimer: 0,
      sprayPos: null,
      sprayWallPos: null,
      sprayTimer: 0,
      advantageTeam: null,
      advantageTimer: 0,
      advantageFoulPos: null,
      advantageFoulPlayerId: null
    };
  }

  private createEmptyStats(): MatchStats {
    return {
      homeGoals: 0,
      awayGoals: 0,
      homePossessionTicks: 0,
      awayPossessionTicks: 0,
      homeShots: 0,
      awayShots: 0,
      homeShotsOnTarget: 0,
      awayShotsOnTarget: 0,
      homeWoodwork: 0,
      awayWoodwork: 0,
      homeOffsides: 0,
      awayOffsides: 0,
      homeRayaSaves: 0,
      awayRayaSaves: 0,
      homeYellows: 0,
      awayYellows: 0,
      homeReds: 0,
      awayReds: 0,
      homeSubsUsed: 0,
      awaySubsUsed: 0,
      longestFkGoalMeters: 0
    };
  }

  startLoop(): void {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();
    const loop = (nowMs: number) => {
      const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;
      this.elapsed += rawDt;

      if (!this.paused && this.phase !== 'menu' && this.phase !== 'halftime' && this.phase !== 'fulltime') {
        this.accumulator += rawDt;
        while (this.accumulator >= FIXED_DT) {
          this.fixedUpdate(FIXED_DT);
          this.accumulator -= FIXED_DT;
        }
      }

      const showAwayRing =
        this.settings.controlScheme === 'local_2p' || this.net.isMultiplayerActive();

      const aimReticle = this.getAimReticleState();

      this.renderer.renderFrame(
        rawDt,
        this.elapsed,
        this.phase,
        this.ball,
        this.players,
        this.referee,
        this.activeHomeId,
        this.activeAwayId,
        showAwayRing,
        this.activeReplay,
        aimReticle,
        this.setPieceTeam
      );

      this.hudThrottle += rawDt;
      if (this.hudThrottle >= 0.08) {
        this.hudThrottle = 0;
        this.callbacks.onHudUpdate();
      }

      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  startMatch(
    homeLineup: TeamLineup,
    awayLineup: TeamLineup,
    challenge: ChallengeDefinition | null = null
  ): void {
    // Deep copy lineups so in-match subs don't mutate saved templates
    this.homeLineup = {
      team: homeLineup.team,
      startingXI: [...homeLineup.startingXI],
      bench: [...homeLineup.bench],
      synergy: calculateSynergy(homeLineup.startingXI)
    };
    this.awayLineup = {
      team: awayLineup.team,
      startingXI: [...awayLineup.startingXI],
      bench: [...awayLineup.bench],
      synergy: calculateSynergy(awayLineup.startingXI)
    };
    this.activeChallenge = challenge;
    this.challengeCleared = false;

    this.rules.resetMatch();
    this.ai.reset();
    this.replayBuf.clear();
    this.stats = this.createEmptyStats();
    this.referee = this.createInitialReferee();
    this.ball = createInitialBall();
    this.rayaSaveStreak = 0;
    this.offsideTrapTimer = { home: 0, away: 0 };
    this.offsideTrapCooldown = { home: 0, away: 0 };
    this.paused = false;

    if (challenge) {
      this.half = challenge.startHalf;
      this.stats.homeGoals = challenge.startScoreHome;
      this.stats.awayGoals = challenge.startScoreAway;
      this.renderer.setWeather(challenge.weather);
    } else {
      this.half = 1;
      this.renderer.setWeather(this.settings.weather);
    }

    this.clockSec = 0;
    this.inAddedTime = false;
    this.addedTimeLimitSec = 0;
    this.addedTimeDisplayMin = 0;

    this.spawnPlayers();
    this.renderer.applyTeamColors(this.players, this.homeLineup.team, this.awayLineup.team);

    if (challenge?.startPhase === 'free_kick') {
      // Deadball Free Kick Challenge starts directly on a 24m free kick!
      this.setupFreeKick('home', { x: HALF_LENGTH - 24, y: BALL_RADIUS, z: 2.0 }, false);
    } else if (challenge?.startPhase === 'penalty_kick') {
      // Penalty Kick Duel Challenge starts directly on the 11m penalty spot!
      this.setupPenaltyKick('home');
    } else {
      this.setupKickoff('home');
    }

    this.sound.playWhistle('short');
    this.callbacks.onHudUpdate();
  }

  returnToMenu(): void {
    this.setPhase('menu');
    this.paused = false;
    this.activeReplay = null;
    this.callbacks.onHint(null);
  }

  setPaused(p: boolean): void {
    this.paused = p;
  }

  private spawnPlayers(): void {
    this.players = [];
    const buildTeam = (lineup: TeamLineup, side: TeamSide) => {
      lineup.startingXI.forEach((entry, idx) => {
        const coords = this.ai.getFormationCoords(idx, lineup.team.formation, side);
        const startStamina =
          this.activeChallenge?.id === 'late_comeback_sub' && idx > 0
            ? 24 + Math.random() * 14 // fatigued 2nd-half starters to encourage tactical sub!
            : 100;
        this.players.push({
          id: entry.id,
          slotIndex: idx,
          team: side,
          data: entry,
          x: coords.x,
          y: 0,
          z: coords.z,
          vx: 0,
          vz: 0,
          facing: side === 'home' ? 0 : Math.PI,
          stamina: startStamina,
          overpace: startStamina < 28,
          yellowCards: 0,
          sentOff: false,
          homePosX: coords.x,
          homePosZ: coords.z,
          runPhase: Math.random() * 6,
          kickAnim: 0,
          tackleTimer: 0,
          diveTimer: 0,
          diveDir: 1,
          stunTimer: 0,
          manualRunTimer: 0,
          armRaise: 0,
          celebrationPose: null,
          leftHandWorld: { x: coords.x, y: 0.9, z: coords.z - 0.35 },
          rightHandWorld: { x: coords.x, y: 0.9, z: coords.z + 0.35 },
          wallJumpY: 0,
          wallCrouch: false
        });
      });
    };
    buildTeam(this.homeLineup, 'home');
    buildTeam(this.awayLineup, 'away');
  }

  private setPhase(p: MatchPhase): void {
    this.phase = p;
    this.callbacks.onPhaseChange(p);
  }

  private emitAlert(
    icon: string,
    text: string,
    subtext: string | undefined,
    color: VisualAlert['color'],
    durationMs = 2300
  ): void {
    this.callbacks.onAlert({
      id: this.alertSeq++,
      icon,
      text,
      subtext,
      color,
      durationMs
    });
  }

  private setupKickoff(team: TeamSide): void {
    this.kickoffTeam = team;
    this.rules.clearOffside();
    this.rules.isIndirectFreeKickActive = false;
    this.ball = createInitialBall();
    this.ball.x = 0;
    this.ball.y = BALL_RADIUS;
    this.ball.z = 0;

    // Position all 22 players cleanly in their own halves
    for (const p of this.players) {
      if (p.sentOff) continue;
      p.celebrationPose = null;
      p.wallJumpY = 0;
      p.wallCrouch = false;
      p.y = 0;
      p.diveTimer = 0;
      p.tackleTimer = 0;
      p.vx = 0;
      p.vz = 0;
      const lineup = p.team === 'home' ? this.homeLineup : this.awayLineup;
      const c = this.ai.getFormationCoords(p.slotIndex, lineup.team.formation, p.team);
      const halfSign = p.team === 'home' ? -1 : 1;
      // Keep inside own half
      p.x = p.team === 'home' ? Math.min(-3.5, c.x * 0.72) : Math.max(3.5, c.x * 0.72);
      if (p.slotIndex === 0) p.x = halfSign * (HALF_LENGTH - 2.5);
      p.z = c.z * 0.85;
      p.facing = p.team === 'home' ? 0 : Math.PI;
    }

    // Place center forward of kickoffTeam right on the ball + support teammate nearby
    const teamField = this.players.filter((p) => p.team === team && !p.sentOff && p.slotIndex > 0);
    const kicker = teamField[teamField.length - 1] ?? teamField[0];
    const partner = teamField[teamField.length - 2] ?? teamField[0];
    if (kicker) {
      const sign = team === 'home' ? -1 : 1;
      kicker.x = sign * 0.65;
      kicker.z = 0;
      kicker.facing = team === 'home' ? 0 : Math.PI;
      this.ball.ownerId = kicker.id;
      if (team === 'home') this.activeHomeId = kicker.id;
      else this.activeAwayId = kicker.id;
    }
    if (partner && partner !== kicker) {
      const sign = team === 'home' ? -1 : 1;
      partner.x = sign * 5.2;
      partner.z = 4.2;
      if (kicker) {
        kicker.facing = Math.atan2(partner.z - kicker.z, partner.x - kicker.x);
      }
    }

    this.referee.x = 0;
    this.referee.z = -11;
    this.setPieceAiTimer = 0.85;
    this.setPhase('kickoff');

    if (this.isHumanSide(team)) {
      this.callbacks.onHint('⚽ 킥오프! 반드시 [S] 패스 키로만 시작할 수 있습니다');
    } else {
      this.callbacks.onHint('상대 팀 킥오프 준비 중...');
    }
  }

  private setupFreeKick(team: TeamSide, spot: Vec3, isIndirect: boolean): void {
    this.setPieceTeam = team;
    this.setPieceSpot = {
      x: Math.max(-HALF_LENGTH + 3, Math.min(HALF_LENGTH - 3, spot.x)),
      y: BALL_RADIUS,
      z: Math.max(-HALF_WIDTH + 3, Math.min(HALF_WIDTH - 3, spot.z))
    };
    this.rules.clearOffside();
    this.rules.isIndirectFreeKickActive = isIndirect;
    this.rules.applyVanishingSpray(this.referee, this.setPieceSpot, team);

    this.ball = createInitialBall();
    this.ball.x = this.setPieceSpot.x;
    this.ball.y = BALL_RADIUS;
    this.ball.z = this.setPieceSpot.z;
    this.ball.touchesSinceRestart = 0;

    const dir = team === 'home' ? 1 : -1;
    const oppGoalX = dir * HALF_LENGTH;
    this.fkDistanceMeters = Math.hypot(oppGoalX - this.setPieceSpot.x, -this.setPieceSpot.z);

    // Reset every player's tackle/dive/stun state & clear non-wall defenders 9.5m away from the ball!
    for (const p of this.players) {
      if (p.sentOff) continue;
      p.tackleTimer = 0;
      p.stunTimer = 0;
      p.diveTimer = 0;
      p.y = 0;
      p.vx = 0;
      p.vz = 0;
      p.wallJumpY = 0;
      p.wallCrouch = false;
    }

    // Pick best DEADBALL specialist on kicking team
    const candidates = this.players.filter((p) => p.team === team && !p.sentOff && p.slotIndex > 0);
    candidates.sort((a, b) => {
      const sa = (a.data.traits?.includes('DEADBALL') ? 15 : 0) + a.data.shooting;
      const sb = (b.data.traits?.includes('DEADBALL') ? 15 : 0) + b.data.shooting;
      return sb - sa;
    });
    const kicker = candidates[0];
    if (kicker) {
      kicker.x = this.setPieceSpot.x - dir * 1.1;
      kicker.z = this.setPieceSpot.z;
      kicker.facing = Math.atan2(-this.setPieceSpot.z, oppGoalX - this.setPieceSpot.x);
      this.ball.ownerId = kicker.id;
      if (team === 'home') this.activeHomeId = kicker.id;
      else this.activeAwayId = kicker.id;
    }

    // Place lay-off teammate slightly behind & off to the side so they NEVER block a direct free-kick shot!
    const layoff = candidates[1];
    if (layoff) {
      layoff.x = this.setPieceSpot.x - dir * 2.4;
      layoff.z = this.setPieceSpot.z + (this.setPieceSpot.z >= 0 ? -3.8 : 3.8);
    }

    // Line up 4-man defensive wall 9.15m between ball & goal!
    const defTeam: TeamSide = team === 'home' ? 'away' : 'home';
    const defenders = this.players.filter((p) => p.team === defTeam && !p.sentOff && p.slotIndex > 0);
    const wallCount = this.fkDistanceMeters < 34 ? 4 : 2;
    this.setPieceWallPlayerIds = [];
    const dx = oppGoalX - this.setPieceSpot.x;
    const dz = -this.setPieceSpot.z;
    const dist = Math.max(1, Math.hypot(dx, dz));
    const ux = dx / dist;
    const uz = dz / dist;
    const px = -uz;
    const pz = ux;
    const wallDist = Math.min(9.15, dist * 0.55);

    for (let i = 0; i < wallCount && i < defenders.length; i++) {
      const w = defenders[i];
      const lateral = (i - (wallCount - 1) / 2) * 0.85;
      w.x = this.setPieceSpot.x + ux * wallDist + px * lateral;
      w.z = this.setPieceSpot.z + uz * wallDist + pz * lateral;
      w.vx = 0;
      w.vz = 0;
      w.wallJumpY = 0;
      w.wallCrouch = false;
      w.facing = Math.atan2(this.setPieceSpot.z - w.z, this.setPieceSpot.x - w.x);
      this.setPieceWallPlayerIds.push(w.id);
    }

    // Move all non-wall defenders (including the tackler who committed the foul!) cleanly out of the 9.5m free-kick zone!
    const wallSet = new Set(this.setPieceWallPlayerIds);
    for (const d of defenders) {
      if (wallSet.has(d.id)) continue;
      const dToBall = Math.hypot(d.x - this.setPieceSpot.x, d.z - this.setPieceSpot.z);
      if (dToBall < 10.0) {
        const defLineup = defTeam === 'home' ? this.homeLineup : this.awayLineup;
        const base = this.ai.getFormationCoords(d.slotIndex, defLineup.team.formation, defTeam);
        // Place cleanly toward own goal / formation, guaranteed >= 10m away from ball
        d.x = Math.max(-HALF_LENGTH + 5, Math.min(HALF_LENGTH - 5, base.x * 0.65 + oppGoalX * 0.25));
        d.z = Math.max(-HALF_WIDTH + 4, Math.min(HALF_WIDTH - 4, base.z));
        if (Math.hypot(d.x - this.setPieceSpot.x, d.z - this.setPieceSpot.z) < 10.0) {
          d.x = this.setPieceSpot.x + ux * 11.5;
          d.z = Math.max(-HALF_WIDTH + 4, Math.min(HALF_WIDTH - 4, this.setPieceSpot.z + (d.slotIndex % 2 === 0 ? 6.5 : -6.5)));
        }
      }
      d.facing = Math.atan2(this.setPieceSpot.z - d.z, this.setPieceSpot.x - d.x);
    }

    // AI picks smart wall mind-game stance if defending
    if (!this.isHumanSide(defTeam)) {
      const picks: WallAction[] = ['stand', 'jump', 'crouch'];
      this.setPieceWallAction = picks[Math.floor(Math.random() * picks.length)];
    } else {
      this.setPieceWallAction = 'stand';
    }
    this.wallJumpAnimTimer = 0;
    this.setPieceAiTimer = 1.4;
    this.setPieceAimZ = 0;
    this.setPieceAimY = 1.35;
    this.setPhase(isIndirect ? 'indirect_free_kick' : 'free_kick');

    if (isIndirect) {
      this.callbacks.onHint(
        '✋ 간접 프리킥(IFK)! 직접 골인 무효 — [S] 옆 동료에게 내준 뒤 [D] 슛으로 득점하세요!'
      );
    } else if (this.isHumanSide(team)) {
      this.callbacks.onHint(
        `🎯 데드볼 프리킥 (${this.fkDistanceMeters.toFixed(1)}m) — ◀▶ 과녁 조준 후 [D] 강슛! (수비벽 넘기기 자동 보정)`
      );
    } else {
      this.callbacks.onHint(
        `🧱 상대 프리킥 (${this.fkDistanceMeters.toFixed(1)}m) — 하단 버튼으로 수비벽 [서기/점프/웅크리기]를 선택하세요!`
      );
    }
  }

  private setupPenaltyKick(team: TeamSide): void {
    this.setPieceTeam = team;
    this.rules.clearOffside();
    this.rules.isIndirectFreeKickActive = false;
    const dir = team === 'home' ? 1 : -1;
    const spotX = dir * (HALF_LENGTH - PENALTY_SPOT_DIST);
    this.setPieceSpot = { x: spotX, y: BALL_RADIUS, z: 0 };
    this.setPieceAimZ = 0;
    this.setPieceAimY = 1.15;

    this.ball = createInitialBall();
    this.ball.x = spotX;
    this.ball.z = 0;

    // Move other players outside penalty arc
    for (const p of this.players) {
      if (p.sentOff) continue;
      p.vx = 0;
      p.vz = 0;
      if (p.data.role === 'GK' && p.team !== team) {
        p.x = dir * (HALF_LENGTH - 0.8);
        p.z = 0;
        p.facing = dir === 1 ? Math.PI : 0;
      } else {
        p.x = dir * (HALF_LENGTH - 21 - (p.slotIndex % 3) * 2.5);
        p.z = ((p.slotIndex % 7) - 3) * 4.5;
      }
    }

    const kicker = this.players.find((p) => p.team === team && !p.sentOff && p.data.role === 'FW')
      ?? this.players.find((p) => p.team === team && !p.sentOff && p.slotIndex > 0);
    if (kicker) {
      kicker.x = spotX - dir * 1.4;
      kicker.z = 0;
      kicker.facing = dir === 1 ? 0 : Math.PI;
      this.ball.ownerId = kicker.id;
      if (team === 'home') this.activeHomeId = kicker.id;
      else this.activeAwayId = kicker.id;
    }

    this.setPieceAiTimer = 1.4;
    this.setPhase('penalty_kick');
    this.callbacks.onHint(
      this.isHumanSide(team)
        ? '🎯 페널티킥(PK)! ◀▶ 좌우 · ▲▼ 높이로 3D 과녁 조준 후 [D] 강슛! (하단 코너 버튼도 사용 가능)'
        : '🧤 상대 페널티킥! ◀▶ 방향키로 골키퍼 다이빙 방향을 선택하세요!'
    );
  }

  private setupCornerKick(team: TeamSide, zSign: number): void {
    this.setPieceTeam = team;
    this.rules.clearOffside();
    this.rules.isIndirectFreeKickActive = false;
    const dir = team === 'home' ? 1 : -1;
    const cx = dir * (HALF_LENGTH - 0.6);
    const cz = (zSign >= 0 ? 1 : -1) * (HALF_WIDTH - 0.6);
    this.setPieceSpot = { x: cx, y: BALL_RADIUS, z: cz };

    this.ball = createInitialBall();
    this.ball.x = cx;
    this.ball.z = cz;

    // Position attackers & defenders inside box for headers
    const attackers = this.players.filter((p) => p.team === team && !p.sentOff && p.slotIndex > 0);
    const kicker = attackers[0];
    if (kicker) {
      kicker.x = cx - dir * 0.6;
      kicker.z = cz;
      this.ball.ownerId = kicker.id;
      if (team === 'home') this.activeHomeId = kicker.id;
      else this.activeAwayId = kicker.id;
    }
    attackers.slice(1, 5).forEach((p, idx) => {
      p.x = dir * (HALF_LENGTH - 8.5 - (idx % 2) * 3.5);
      p.z = (idx - 1.5) * 3.8;
    });
    // Short option teammate
    if (attackers[5]) {
      attackers[5].x = cx - dir * 6.5;
      attackers[5].z = cz - Math.sign(cz) * 5.0;
    }

    const defenders = this.players.filter((p) => p.team !== team && !p.sentOff && p.slotIndex > 0);
    defenders.slice(0, 5).forEach((p, idx) => {
      p.x = dir * (HALF_LENGTH - 7.0 - (idx % 2) * 3.2);
      p.z = (idx - 2) * 3.4;
    });

    this.setPieceAiTimer = 1.25;
    this.setPhase('corner_kick');
    if (this.isHumanSide(team)) {
      this.callbacks.onHint('🚩 코너킥! 하단 3개 버튼(또는 숫자키 1·2·3)으로 즉시 실행!');
    } else {
      this.callbacks.onHint('상대 코너킥 준비 중...');
    }
  }

  private setupThrowIn(team: TeamSide, x: number, z: number): void {
    this.setPieceTeam = team;
    this.rules.clearOffside();
    this.rules.isIndirectFreeKickActive = false;
    const clampedZ = Math.sign(z || 1) * (HALF_WIDTH - 0.5);
    this.ball = createInitialBall();
    this.ball.x = x;
    this.ball.z = clampedZ;

    const thrower = this.findNearestPlayer(team, x, clampedZ, true);
    if (thrower) {
      thrower.x = x;
      thrower.z = clampedZ;
      thrower.facing = clampedZ > 0 ? -Math.PI / 2 : Math.PI / 2;
      this.ball.ownerId = thrower.id;
      if (team === 'home') this.activeHomeId = thrower.id;
      else this.activeAwayId = thrower.id;
    }

    this.setPieceAiTimer = 0.8;
    this.setPhase('throw_in');
    this.callbacks.onHint(this.isHumanSide(team) ? '스로인! [S] 또는 [A]로 던지세요' : '상대 스로인...');
  }

  private setupGoalKick(team: TeamSide): void {
    this.setPieceTeam = team;
    this.rules.clearOffside();
    this.rules.isIndirectFreeKickActive = false;
    const dir = team === 'home' ? 1 : -1;
    const gx = -dir * (HALF_LENGTH - 5.2);
    this.ball = createInitialBall();
    this.ball.x = gx;
    this.ball.z = 0;

    const gk = this.players.find((p) => p.team === team && p.slotIndex === 0);
    if (gk) {
      gk.x = gx - dir * 0.8;
      gk.z = 0;
      gk.facing = dir === 1 ? 0 : Math.PI;
      this.ball.ownerId = gk.id;
      if (team === 'home') this.activeHomeId = gk.id;
      else this.activeAwayId = gk.id;
    }

    this.setPieceAiTimer = 0.85;
    this.setPhase('goal_kick');
    this.callbacks.onHint(this.isHumanSide(team) ? '골킥! [S] 짧은 패스 또는 [D]/[A] 롱킥' : '상대 골킥...');
  }

  /**
   * Public UI hook: Corner Kick 1-Click selector ('near' | 'far' | 'short')
   */
  executeCornerKick(target: CornerTarget): void {
    if (this.phase !== 'corner_kick') return;
    const kicker = this.players.find((p) => p.id === this.ball.ownerId);
    if (!kicker) return;

    const dir = kicker.team === 'home' ? 1 : -1;
    const zSign = Math.sign(this.ball.z || 1);
    let tx = dir * (HALF_LENGTH - 8.5);
    let tz = 0;
    let vy = 8.4;
    let speed = 17.5;

    if (target === 'near') {
      tz = zSign * 4.5;
      vy = 7.4;
      speed = 16.5;
    } else if (target === 'far') {
      tz = -zSign * 5.2;
      vy = 9.2;
      speed = 19.2;
    } else {
      // Short pass to nearby teammate
      tx = this.ball.x - dir * 6.5;
      tz = this.ball.z - zSign * 5.0;
      vy = 1.0;
      speed = 13.5;
    }

    const dx = tx - this.ball.x;
    const dz = tz - this.ball.z;
    const dist = Math.max(1, Math.hypot(dx, dz));
    this.kickBall(kicker, (dx / dist) * speed, vy, (dz / dist) * speed, {
      intentionalPass: target === 'short',
      isQA: target !== 'short', // High whipped corner can test Raya's angle!
      isDeadball: true,
      spinY: target === 'short' ? 0 : -zSign * 1.6
    });
    if (target !== 'short') {
      this.ai.notifyRayaWrongFoot(kicker.team === 'home' ? 'away' : 'home', this.ball.z);
    }
    this.setPhase('playing');
    this.callbacks.onHint(null);
  }

  /**
   * Public UI hook: Penalty Kick quick corner preset (Divet touch & mouse friendly!)
   */
  setPenaltyPreset(screenXNorm: number, heightY: number): void {
    if (this.phase !== 'penalty_kick' && this.phase !== 'free_kick' && this.phase !== 'indirect_free_kick') return;
    const dir = this.setPieceTeam === 'home' ? 1 : -1;
    this.setPieceAimZ = Math.max(
      -GOAL_HALF_WIDTH + 0.30,
      Math.min(GOAL_HALF_WIDTH - 0.30, screenXNorm * dir * (GOAL_HALF_WIDTH - 0.35))
    );
    this.setPieceAimY = Math.max(0.30, Math.min(GOAL_HEIGHT - 0.20, heightY));
  }

  /**
   * Returns normalized 2D goal-frame coordinates (xNorm: -1 left..+1 right, yNorm: 0 bottom..1 top)
   * so the interactive 2D Mini Goal Pad stays 1:1 synced with keyboard arrow aiming!
   */
  getPenaltyAimNormalized(): { xNorm: number; yNorm: number } {
    const dir = this.setPieceTeam === 'home' ? 1 : -1;
    const xNorm = Math.max(-1, Math.min(1, (this.setPieceAimZ * dir) / (GOAL_HALF_WIDTH - 0.30)));
    const yNorm = Math.max(0, Math.min(1, (this.setPieceAimY - 0.30) / (GOAL_HEIGHT - 0.50)));
    return { xNorm, yNorm };
  }

  /**
   * Public UI hook: Fire Penalty Kick immediately into current 3D reticle!
   */
  firePenaltyNow(power = 0.8): void {
    if (this.phase !== 'penalty_kick') return;
    const kicker = this.players.find((p) => p.id === this.ball.ownerId);
    if (!kicker) return;
    this.executePenaltyShot(kicker, power);
  }

  getAimReticleState(): AimReticleState {
    const isAimPhase =
      this.phase === 'penalty_kick' ||
      this.phase === 'free_kick' ||
      this.phase === 'indirect_free_kick';
    if (!isAimPhase || !this.isHumanSide(this.setPieceTeam)) {
      return { visible: false, x: 0, y: 1, z: 0, power: 0 };
    }
    const dir = this.setPieceTeam === 'home' ? 1 : -1;
    return {
      visible: true,
      x: dir * (HALF_LENGTH - 0.15),
      y: this.setPieceAimY,
      z: this.setPieceAimZ,
      power: this.input.getP1ChargePower()
    };
  }

  /**
   * Public UI hook: Free Kick Wall Jump / Crouch toggle mind-game!
   */
  setWallAction(action: WallAction): void {
    this.setPieceWallAction = action;
    for (const id of this.setPieceWallPlayerIds) {
      const p = this.players.find((pl) => pl.id === id);
      if (p) {
        p.wallCrouch = action === 'crouch';
      }
    }
    this.callbacks.onHudUpdate();
  }

  /**
   * Public UI hook: Halftime skip -> immediately starts 2nd half!
   */
  startSecondHalf(): void {
    if (this.phase !== 'halftime') return;
    this.half = 2;
    this.clockSec = 0;
    this.accumulator = 0;
    this.paused = false;
    this.inAddedTime = false;
    this.addedTimeLimitSec = 0;
    this.addedTimeDisplayMin = 0;
    this.rules.resetHalf();
    this.setupKickoff('away');
    this.sound.playWhistle('short');
  }

  /**
   * Public UI hook: Skip active celebration or VAR replay.
   */
  skipCutscene(): void {
    if (this.phase === 'celebration') {
      this.celebrationTimer = 0;
    } else if (this.phase === 'replay') {
      this.finishReplay();
    }
  }

  /**
   * Public UI hook: 1-Click Substitution (and compact multiplayer SUB sync!).
   */
  performSubstitution(
    team: TeamSide,
    outPlayerId: string,
    inPlayerId: string,
    fromRemote = false
  ): boolean {
    const lineup = team === 'home' ? this.homeLineup : this.awayLineup;
    const used = team === 'home' ? this.stats.homeSubsUsed : this.stats.awaySubsUsed;
    if (used >= MAX_SUBS && !fromRemote) return false;

    const sim = this.players.find((p) => p.team === team && p.id === outPlayerId && !p.sentOff);
    const benchIdx = lineup.bench.findIndex((b) => b.id === inPlayerId);
    const startIdx = lineup.startingXI.findIndex((s) => s.id === outPlayerId);
    if (!sim || benchIdx === -1 || startIdx === -1) return false;

    const incoming = lineup.bench[benchIdx];
    const outgoing = lineup.startingXI[startIdx];

    lineup.startingXI[startIdx] = incoming;
    lineup.bench[benchIdx] = outgoing;
    lineup.synergy = calculateSynergy(lineup.startingXI);

    // Swap live PlayerSim seamlessly with full 100% stamina!
    sim.id = incoming.id;
    sim.data = incoming;
    sim.stamina = 100;
    sim.overpace = false;
    sim.yellowCards = 0;
    sim.stunTimer = 0;

    if (this.activeHomeId === outPlayerId) this.activeHomeId = incoming.id;
    if (this.activeAwayId === outPlayerId) this.activeAwayId = incoming.id;

    if (team === 'home') this.stats.homeSubsUsed += 1;
    else this.stats.awaySubsUsed += 1;

    this.rules.addStoppage('sub');
    this.renderer.applyTeamColors(this.players, this.homeLineup.team, this.awayLineup.team);

    this.emitAlert('🔄', '선수 교체', `OUT ${outgoing.name} → IN ${incoming.name} (체력 100%)`, 'cyan', 2200);

    if (!fromRemote && this.net.isMultiplayerActive()) {
      this.net.sendEvent('SUB', { team, outId: outPlayerId, inId: inPlayerId });
    }
    this.callbacks.onHudUpdate();
    return true;
  }

  /**
   * Divet Position-based Substitution Recommendation helper!
   */
  getRecommendedSub(team: TeamSide, starterId: string): PlayerRosterEntry | null {
    const lineup = team === 'home' ? this.homeLineup : this.awayLineup;
    const starter = lineup.startingXI.find((p) => p.id === starterId);
    if (!starter || lineup.bench.length === 0) return null;

    const sameRole = lineup.bench.filter((b) => b.role === starter.role).sort((a, b) => b.ovr - a.ovr);
    if (sameRole.length > 0) return sameRole[0];
    return [...lineup.bench].sort((a, b) => b.ovr - a.ovr)[0];
  }

  private handleQuickKey(code: string): void {
    if (this.phase === 'celebration' && (code === 'Space' || code === 'Enter')) {
      this.skipCutscene();
      return;
    }
    if (this.phase === 'replay' && (code === 'Space' || code === 'Enter')) {
      this.skipCutscene();
      return;
    }
    if (this.phase === 'corner_kick' && this.isHumanSide(this.setPieceTeam)) {
      if (code === 'Digit1') this.executeCornerKick('near');
      else if (code === 'Digit2') this.executeCornerKick('far');
      else if (code === 'Digit3') this.executeCornerKick('short');
    }
    if (this.phase === 'free_kick' || this.phase === 'indirect_free_kick') {
      if (code === 'KeyZ') this.setWallAction('stand');
      else if (code === 'KeyX') this.setWallAction('jump');
      else if (code === 'KeyC') this.setWallAction('crouch');
    }
  }

  private isHumanSide(side: TeamSide): boolean {
    if (this.net.isMultiplayerActive()) {
      const mySide: TeamSide = this.net.role === 'host' ? 'home' : 'away';
      return side === mySide;
    }
    if (this.settings.controlScheme === 'local_2p') return true;
    return side === 'home';
  }

  private fixedUpdate(dt: number): void {
    // Decrement utility timers
    for (const [id, t] of this.kickLockout) {
      if (t - dt <= 0) this.kickLockout.delete(id);
      else this.kickLockout.set(id, t - dt);
    }
    if (this.referee.cardTimer > 0) this.referee.cardTimer = Math.max(0, this.referee.cardTimer - dt);
    if (this.referee.sprayTimer > 0) this.referee.sprayTimer = Math.max(0, this.referee.sprayTimer - dt);
    if (this.offsideTrapTimer.home > 0) this.offsideTrapTimer.home = Math.max(0, this.offsideTrapTimer.home - dt);
    if (this.offsideTrapTimer.away > 0) this.offsideTrapTimer.away = Math.max(0, this.offsideTrapTimer.away - dt);
    if (this.offsideTrapCooldown.home > 0) this.offsideTrapCooldown.home = Math.max(0, this.offsideTrapCooldown.home - dt);
    if (this.offsideTrapCooldown.away > 0) this.offsideTrapCooldown.away = Math.max(0, this.offsideTrapCooldown.away - dt);
    if (this.crossTargetTimer > 0) {
      this.crossTargetTimer = Math.max(0, this.crossTargetTimer - dt);
      if (this.crossTargetTimer === 0) this.crossTargetId = null;
    }

    // Wall jump animation decay
    if (this.wallJumpAnimTimer > 0) {
      this.wallJumpAnimTimer = Math.max(0, this.wallJumpAnimTimer - dt);
      const jumpH = Math.sin((this.wallJumpAnimTimer / 0.65) * Math.PI) * 0.85;
      for (const id of this.setPieceWallPlayerIds) {
        const w = this.players.find((pl) => pl.id === id);
        if (w) w.wallJumpY = Math.max(0, jumpH);
      }
    }

    // 1. Replay Playback State
    if (this.phase === 'replay' && this.activeReplay) {
      // 0.48x dramatic slow motion!
      this.activeReplay.playbackIndex += dt * 30 * 0.48;
      if (this.activeReplay.playbackIndex >= this.activeReplay.frames.length - 1) {
        this.finishReplay();
      }
      return;
    }

    // 2. Auto Random Celebration State (3s, skippable)
    if (this.phase === 'celebration') {
      this.celebrationTimer -= dt;
      this.stepCelebrationAnimation(dt);
      stepBallPhysics(this.ball, dt, this.getEffectiveWeather(), false);
      if (this.celebrationTimer <= 0) {
        this.endCelebration();
      }
      return;
    }

    // Sample Inputs (Keyboard + Divet Touch + Remote MP Input)
    const p1Input = this.input.samplePlayer1(dt);
    let homeInput: InputState | null = null;
    let awayInput: InputState | null = null;

    if (this.net.isMultiplayerActive()) {
      if (this.net.role === 'host') {
        homeInput = p1Input;
        // If remote peer has high ping or packet drop, Ghost AI takes over seamlessly!
        awayInput = this.net.ghostAiActive ? null : this.net.consumeRemoteInput();
      } else {
        awayInput = p1Input;
        homeInput = null; // Host drives sim and sends 15Hz TICK
      }
    } else if (this.settings.controlScheme === 'local_2p') {
      homeInput = p1Input;
      awayInput = this.input.samplePlayer2(dt);
    } else {
      homeInput = p1Input;
      awayInput = null;
    }

    // Step Match Clock — IMMEDIATELY stop fixedUpdate if halftime or fulltime triggered!
    if (this.stepMatchClock(dt)) {
      this.accumulator = 0;
      return;
    }

    // Handle Set Piece Phases (Kickoff, Free Kick, Corner, Penalty, Throw-in, Goal Kick)
    if (this.phase !== 'playing') {
      this.stepSetPiecePhase(dt, homeInput, awayInput);
      this.updateRefereePosition(dt);
      this.replayBuf.capture(this.elapsed, this.ball, this.players, this.referee);
      return;
    }

    // Track possession
    if (this.ball.ownerId) {
      const owner = this.players.find((p) => p.id === this.ball.ownerId);
      if (owner) {
        if (owner.team === 'home') this.stats.homePossessionTicks += 1;
        else this.stats.awayPossessionTicks += 1;
      }
    }

    // Update Referee Advantage timer
    if (this.referee.advantageTimer > 0 && this.referee.advantageTeam) {
      this.referee.advantageTimer -= dt;
      const ballOwner = this.players.find((p) => p.id === this.ball.ownerId);
      if (ballOwner && ballOwner.team !== this.referee.advantageTeam) {
        // Advantage failed -> pull play back for free kick!
        const foulPos = this.referee.advantageFoulPos ?? { x: this.ball.x, y: BALL_RADIUS, z: this.ball.z };
        const team = this.referee.advantageTeam;
        this.referee.advantageTimer = 0;
        this.referee.advantageTeam = null;
        this.sound.playWhistle('short');
        this.emitAlert('🚩', '프리킥 (어드벤티지 종료)', '이점이 이어지지 않아 반칙 위치로 되돌립니다', 'yellow', 1800);
        this.setupFreeKick(team, foulPos, false);
        return;
      }
      if (this.referee.advantageTimer <= 0) {
        this.referee.advantageTeam = null;
      }
    }

    // Remember recent lateral aim (0.22s grace) so letting go of Up/Down just before releasing D still shoots corner!
    if (homeInput && Math.abs(homeInput.moveZ) > 0.12) {
      this.lastAimZ.home = { z: homeInput.moveZ, time: this.elapsed };
    }
    if (awayInput && Math.abs(awayInput.moveZ) > 0.12) {
      this.lastAimZ.away = { z: awayInput.moveZ, time: this.elapsed };
    }

    // Auto-select best controlled player for human sides
    this.updateActiveSelection('home', homeInput);
    if (awayInput) this.updateActiveSelection('away', awayInput);

    // Track previous ball coords for swept GK dive collision on 55m/s thunderbolts!
    this.prevBallX = this.ball.x;
    this.prevBallZ = this.ball.z;

    // Step all 22 Players (Human + AI + Goalkeepers)
    this.stepPlayers(dt, homeInput, awayInput);

    // Step Ball Physics (Woodwork, Goals, Out of Bounds)
    const phys = stepBallPhysics(this.ball, dt, this.getEffectiveWeather(), true);

    // Re-check GK swept fingertip collision after ball moves fast this tick!
    if (this.phase === 'playing' && this.ball.ownerId === null && !phys.scoredBy) {
      for (const gk of this.players) {
        if (gk.data.role !== 'GK' || gk.sentOff) continue;
        const gkRes = this.ai.updateGoalkeeper(
          gk,
          this.ball,
          0,
          this.elapsed,
          this.phase,
          this.prevBallX,
          this.prevBallZ
        );
        if (gkRes.saved) {
          this.handleGkSave(gk, gkRes.isRayaDecisiveSave, gkRes.caughtCleanly);
          if (this.phase !== 'playing') return;
        }
      }
    }

    // Woodwork (Post/Crossbar) clang + Second-Ball AI reaction!
    if (phys.woodworkHitBy) {
      this.sound.playWoodwork();
      this.renderer.triggerImpactEffect(0.32);
      if (phys.woodworkHitBy === 'home') this.stats.homeWoodwork += 1;
      else this.stats.awayWoodwork += 1;
      this.emitAlert('💥', '골대 강타!', '세컨드볼 집중!', 'white', 1500);
    }

    // Check Free-Kick Wall blocking collision right after dead-ball kick!
    this.checkWallBlockCollision();

    // Check 3D Separated Arm/Hand Handball Collision!
    const handball = checkHandballCollision(
      this.ball,
      this.players,
      this.elapsed,
      this.settings.refereeStrictness
    );
    if (handball) {
      this.handleHandballFoul(handball);
      return;
    }

    // Check Goal!
    if (phys.scoredBy) {
      this.handleGoalScored(phys.scoredBy);
      return;
    }

    // Check Out of Bounds (Throw-in / Corner / Goal Kick)
    if (phys.outOfBounds) {
      this.handleOutOfBounds(phys.outOfBounds);
      return;
    }

    this.updateRefereePosition(dt);

    // Record into -2s Ring Buffer
    this.replayBuf.capture(this.elapsed, this.ball, this.players, this.referee);

    // Network 15Hz Compact Sync
    const hc = this.players.find((p) => p.id === this.activeHomeId) ?? this.players[9];
    const ac = this.players.find((p) => p.id === this.activeAwayId) ?? this.players[20];
    this.net.stepNetwork(dt, p1Input, {
      time: this.clockSec,
      phase: this.phase,
      b: [this.ball.x, this.ball.y, this.ball.z, this.ball.vx, this.ball.vy, this.ball.vz],
      own: this.ball.ownerId,
      hc: [hc.id, hc.x, hc.z, hc.facing],
      ac: [ac.id, ac.x, ac.z, ac.facing],
      sc: [this.stats.homeGoals, this.stats.awayGoals]
    });
  }

  private getEffectiveWeather() {
    return this.activeChallenge ? this.activeChallenge.weather : this.settings.weather;
  }

  private getHalfLimitSec(): number {
    if (this.activeChallenge) return this.activeChallenge.durationSec;
    return this.settings.halfDurationSec;
  }

  private stepMatchClock(dt: number): boolean {
    if (this.phase === 'halftime' || this.phase === 'fulltime' || this.phase === 'menu') {
      return true;
    }

    this.clockSec += dt;
    const limit = this.getHalfLimitSec();

    if (!this.inAddedTime && this.clockSec >= limit) {
      const added = this.rules.computeAddedTime(this.half, limit);
      this.inAddedTime = true;
      this.addedTimeDisplayMin = added.minutes;
      this.addedTimeLimitSec = limit + added.realSeconds;
      const trailing =
        this.stats.homeGoals < this.stats.awayGoals
          ? this.homeLineup.team.shortName
          : this.stats.awayGoals < this.stats.homeGoals
            ? this.awayLineup.team.shortName
            : null;
      this.emitAlert(
        '⏱️',
        `추가시간 +${added.minutes}분`,
        trailing ? `${trailing} 전방 압박 총공세 돌입!` : '마지막 승부처!',
        'white',
        2000
      );
    }

    if (this.inAddedTime && this.clockSec >= this.addedTimeLimitSec) {
      if (this.half === 1 && !this.activeChallenge) {
        this.sound.playWhistle('short'); // Crisp single halftime whistle (never repeats!)
        this.setPhase('halftime');
        this.callbacks.onHalftime(this.stats);
        return true;
      } else {
        this.concludeMatch();
        return true;
      }
    }
    return false;
  }

  private concludeMatch(): void {
    this.sound.playWhistle('fulltime');
    this.setPhase('fulltime');
    this.callbacks.onHint(null);

    // Evaluate challenge completion
    if (this.activeChallenge) {
      const c = this.activeChallenge;
      if (c.objectiveType === 'score_vs_raya') {
        this.challengeCleared = this.stats.homeGoals >= 1;
      } else if (c.objectiveType === 'win_match' || c.objectiveType === 'comeback_win') {
        this.challengeCleared = this.stats.homeGoals > this.stats.awayGoals;
      } else if (c.objectiveType === 'score_free_kick') {
        this.challengeCleared = this.stats.homeGoals >= 1 && this.stats.homeGoals >= this.stats.awayGoals;
      }
    }

    // Persist to localStorage career & rivalry stats!
    StatsStorage.recordMatch(
      this.homeLineup.team.id,
      this.homeLineup.team.name,
      this.awayLineup.team.id,
      this.awayLineup.team.name,
      this.stats,
      this.challengeCleared && this.activeChallenge ? this.activeChallenge.id : undefined
    );

    this.callbacks.onMatchEnd(this.stats, this.challengeCleared);
  }

  private stepSetPiecePhase(
    dt: number,
    homeInput: InputState | null,
    awayInput: InputState | null
  ): void {
    // Strictly guard: ONLY handle actual set-piece phases (never overwrite halftime/fulltime/menu!)
    if (
      this.phase !== 'kickoff' &&
      this.phase !== 'corner_kick' &&
      this.phase !== 'free_kick' &&
      this.phase !== 'indirect_free_kick' &&
      this.phase !== 'penalty_kick' &&
      this.phase !== 'throw_in' &&
      this.phase !== 'goal_kick'
    ) {
      return;
    }

    const team = this.phase === 'kickoff' ? this.kickoffTeam : this.setPieceTeam;
    const inp = team === 'home' ? homeInput : awayInput;
    const kicker = this.players.find((p) => p.id === this.ball.ownerId);
    if (!kicker) {
      this.setPhase('playing');
      return;
    }

    // 1. KICKOFF — STRICTLY 'S' PASS ONLY!
    if (this.phase === 'kickoff') {
      if (inp) {
        if (inp.shootReleased || inp.lobReleased || inp.throughReleased) {
          this.emitAlert('⛔', '킥오프 패스 제한', '킥오프는 반드시 [S] 패스로만 시작할 수 있습니다!', 'yellow', 1800);
          return;
        }
        if (inp.passPressed) {
          const hasAim = Math.hypot(inp.moveX, inp.moveZ) > 0.15;
          const kx = hasAim ? inp.moveX : Math.cos(kicker.facing);
          const kz = hasAim ? inp.moveZ : Math.sin(kicker.facing);
          this.performPass(kicker, kx, kz, 'pass', 0.45);
          this.setPhase('playing');
          this.callbacks.onHint(null);
        }
      } else {
        this.setPieceAiTimer -= dt;
        if (this.setPieceAiTimer <= 0) {
          this.performPass(kicker, team === 'home' ? -0.5 : 0.5, 0.5, 'pass', 0.45);
          this.setPhase('playing');
          this.callbacks.onHint(null);
        }
      }
      return;
    }

    // 2. CORNER KICK (handled by 1-click UI buttons or AI auto-pick)
    if (this.phase === 'corner_kick') {
      if (!inp) {
        this.setPieceAiTimer -= dt;
        if (this.setPieceAiTimer <= 0) {
          const picks: CornerTarget[] = ['near', 'far', 'short'];
          this.executeCornerKick(picks[Math.floor(Math.random() * picks.length)]);
        }
      }
      return;
    }

    // 3. FREE KICK / INDIRECT FREE KICK (Deadball + 3D Reticle + Wall Jump/Crouch mind-game!)
    if (this.phase === 'free_kick' || this.phase === 'indirect_free_kick') {
      const dir = team === 'home' ? 1 : -1;
      if (inp) {
        this.setPieceAimZ = Math.max(
          -GOAL_HALF_WIDTH + 0.2,
          Math.min(GOAL_HALF_WIDTH - 0.2, this.setPieceAimZ + inp.moveX * dir * 9.0 * dt)
        );
        this.setPieceAimY = Math.max(
          0.35,
          Math.min(GOAL_HEIGHT - 0.15, this.setPieceAimY - inp.moveZ * 4.8 * dt)
        );
        kicker.facing = Math.atan2(this.setPieceAimZ - this.ball.z, dir * HALF_LENGTH - this.ball.x);

        if (inp.passPressed) {
          this.performPass(kicker, inp.moveX, inp.moveZ, 'pass', 0.45);
          this.setPhase('playing');
          this.callbacks.onHint(
            this.rules.isIndirectFreeKickActive ? '간접 프리킥 터치 완료! 이제 [D] 슛 득점 가능!' : null
          );
          return;
        }
        if (inp.shootReleased || inp.lobReleased) {
          this.executeFreeKickShot(kicker, inp.shootReleased ? inp.shootPower : inp.lobPower);
          return;
        }
      } else {
        this.setPieceAiTimer -= dt;
        if (this.setPieceAiTimer <= 0) {
          if (this.phase === 'indirect_free_kick') {
            this.performPass(kicker, 0, 1, 'pass', 0.42);
            this.setPhase('playing');
          } else {
            this.setPieceAimZ = (Math.random() - 0.5) * (GOAL_HALF_WIDTH * 1.6);
            this.setPieceAimY = 1.45;
            this.executeFreeKickShot(kicker, 0.72);
          }
        }
      }
      return;
    }

    // 4. PENALTY KICK — Persistent Smooth 3D Reticle + Laser Beam Aiming (◀▶ Left/Right, ▲▼ Up/Down, OR 2D Goal Pad!)
    if (this.phase === 'penalty_kick') {
      const dir = team === 'home' ? 1 : -1;
      const defTeam: TeamSide = team === 'home' ? 'away' : 'home';
      const defInp = defTeam === 'home' ? homeInput : awayInput;

      if (defInp && Math.abs(defInp.moveX) > 0.2) {
        const gk = this.players.find((p) => p.team === defTeam && p.slotIndex === 0);
        if (gk) {
          gk.z = Math.max(-2.2, Math.min(2.2, gk.z + defInp.moveX * dir * 4.5 * dt));
        }
      }

      if (inp) {
        this.setPieceAimZ = Math.max(
          -GOAL_HALF_WIDTH + 0.30,
          Math.min(GOAL_HALF_WIDTH - 0.30, this.setPieceAimZ + inp.moveX * dir * 9.5 * dt)
        );
        this.setPieceAimY = Math.max(
          0.30,
          Math.min(GOAL_HEIGHT - 0.20, this.setPieceAimY - inp.moveZ * 5.2 * dt)
        );
        kicker.facing = Math.atan2(this.setPieceAimZ - this.ball.z, dir * HALF_LENGTH - this.ball.x);

        if (inp.shootReleased || inp.passPressed) {
          const pwr = inp.shootReleased ? inp.shootPower : 0.8;
          this.executePenaltyShot(kicker, pwr);
        }
      } else {
        this.setPieceAiTimer -= dt;
        if (this.setPieceAiTimer <= 0) {
          this.setPieceAimZ = (Math.random() < 0.5 ? -1 : 1) * (GOAL_HALF_WIDTH - 0.65);
          this.setPieceAimY = 0.55 + Math.random() * 1.5;
          this.executePenaltyShot(kicker, 0.82);
        }
      }
      return;
    }

    // 5. THROW-IN & GOAL KICK
    if (this.phase === 'throw_in' || this.phase === 'goal_kick') {
      if (inp) {
        if (inp.passPressed || inp.shootReleased || inp.lobReleased) {
          const mode = inp.lobReleased || inp.shootReleased ? 'lob' : 'pass';
          this.performPass(kicker, inp.moveX, inp.moveZ, mode, 0.6);
          this.setPhase('playing');
          this.callbacks.onHint(null);
        }
      } else {
        this.setPieceAiTimer -= dt;
        if (this.setPieceAiTimer <= 0) {
          this.performPass(kicker, team === 'home' ? 1 : -1, 0, this.phase === 'goal_kick' ? 'lob' : 'pass', 0.6);
          this.setPhase('playing');
          this.callbacks.onHint(null);
        }
      }
    }
  }

  private executePenaltyShot(kicker: PlayerSim, power: number): void {
    const dir = kicker.team === 'home' ? 1 : -1;
    const goalX = dir * HALF_LENGTH;
    const overchargeLift = power > 0.95 ? (power - 0.95) * 4.2 : 0;
    const targetZ = this.setPieceAimZ;
    const targetY = this.setPieceAimY + overchargeLift;

    const dx = goalX - this.ball.x;
    const dz = targetZ - this.ball.z;
    const distXZ = Math.max(4, Math.hypot(dx, dz));
    // Super Cannonball Penalty Kick (62 ~ 90 m/s laser right into the 3D reticle!)
    const speedXZ = 62.0 + power * 28.0;
    const flightTime = distXZ / speedXZ;
    const vy = Math.max(0.3, (targetY - BALL_RADIUS + 0.5 * GRAVITY * flightTime * flightTime) / flightTime);

    this.kickBall(kicker, (dx / distXZ) * speedXZ, vy, (dz / distXZ) * speedXZ, {
      intentionalPass: false,
      isQA: true,
      isDeadball: true
    });

    // Immediately trigger committed GK dive so keeper visibly dives on every PK!
    const oppGk = this.players.find((p) => p.team !== kicker.team && p.slotIndex === 0);
    if (oppGk) {
      this.ai.triggerPenaltyDive(oppGk, targetZ);
    }

    if (kicker.team === 'home') {
      this.stats.homeShots += 1;
      this.stats.homeShotsOnTarget += 1;
    } else {
      this.stats.awayShots += 1;
      this.stats.awayShotsOnTarget += 1;
    }

    this.renderer.triggerImpactEffect(0.72);
    this.setPhase('playing');
    this.callbacks.onHint(null);
  }

  private executeFreeKickShot(kicker: PlayerSim, power: number): void {
    const dir = kicker.team === 'home' ? 1 : -1;
    const targetX = dir * HALF_LENGTH;
    const targetZ = this.setPieceAimZ;

    const dx = targetX - this.ball.x;
    const dz = targetZ - this.ball.z;
    const dist = Math.max(4, Math.hypot(dx, dz));

    // Only ultra-light tap (<0.34) drives a sneaky low daisy-cutter under a jumping wall;
    // normal & charged free kicks loft HIGH over the wall (y ~ 2.55m at 9.15m) and DIP with topspin into the corner!
    const lowDriven = power < 0.34;
    const speed = lowDriven ? 56.0 : 33.0 + power * 11.5;
    const flightTime = dist / speed;
    const topspinDip = lowDriven ? 0 : 17.5; // Magnus topspin dip brings ball sharply down under the crossbar!
    const gEff = GRAVITY + topspinDip;
    const targetY = lowDriven ? 0.36 : Math.max(1.15, Math.min(GOAL_HEIGHT - 0.25, this.setPieceAimY));

    // Ensure ball clears a standing 1.85m wall cleanly when lifted!
    const rawVy = (targetY - BALL_RADIUS + 0.5 * gEff * flightTime * flightTime) / flightTime;
    const wallDist = Math.min(9.15, dist * 0.55);
    const tWall = wallDist / speed;
    const minVyToClearStandingWall = (2.38 - BALL_RADIUS + 0.5 * gEff * tWall * tWall) / Math.max(0.12, tWall);
    const vy = lowDriven ? 0.65 : Math.max(rawVy, minVyToClearStandingWall);
    const spinY = -Math.sign(targetZ || 1) * (kicker.data.traits?.includes('DEADBALL') ? 3.4 : 2.2);

    this.kickBall(kicker, (dx / dist) * speed, vy, (dz / dist) * speed, {
      intentionalPass: false,
      isQA: false,
      isDeadball: true,
      spinX: topspinDip,
      spinY
    });

    if (this.setPieceWallAction === 'jump') {
      this.wallJumpAnimTimer = 0.65;
    }

    if (kicker.team === 'home') this.stats.homeShots += 1;
    else this.stats.awayShots += 1;

    this.renderer.triggerImpactEffect(0.72);
    this.setPhase('playing');
    this.callbacks.onHint(null);
  }

  private checkWallBlockCollision(): void {
    if (this.setPieceWallPlayerIds.length === 0 || this.ball.ownerId !== null) return;
    if (this.elapsed - this.ball.lastTouchTime > 1.2) {
      this.setPieceWallPlayerIds = [];
      return;
    }

    for (const id of this.setPieceWallPlayerIds) {
      const w = this.players.find((pl) => pl.id === id);
      if (!w) continue;
      const distXZ = Math.hypot(this.ball.x - w.x, this.ball.z - w.z);
      if (distXZ > 0.62) continue;

      // Height window depends on Wall Jump / Crouch!
      const minY = w.wallJumpY > 0.35 ? 0.58 : 0; // Low shots can slide UNDER a jumping wall!
      const maxY = w.wallCrouch ? 1.22 : 1.85 + w.wallJumpY; // Jumping wall blocks higher shots!

      if (this.ball.y >= minY && this.ball.y <= maxY) {
        this.ball.vx = -this.ball.vx * 0.42 + (Math.random() - 0.5) * 3;
        this.ball.vz = -this.ball.vz * 0.42 + (Math.random() - 0.5) * 3;
        this.ball.vy = Math.max(2.2, this.ball.vy * 0.5);
        this.ball.lastTouchTeam = w.team;
        this.ball.lastTouchPlayerId = w.id;
        this.ball.touchesSinceRestart += 1;
        this.sound.playKick(0.45);
        const actionMsg =
          this.setPieceWallAction === 'jump'
            ? '⬆️ 점프 수비벽이 프리킥을 막아냈습니다!'
            : this.setPieceWallAction === 'crouch'
              ? '⬇️ 웅크린 수비벽이 낮은 프리킥을 차단했습니다!'
              : '🧱 수비벽 차단!';
        this.emitAlert('🧱', '수비벽 블록!', actionMsg, 'cyan', 1600);
        this.setPieceWallPlayerIds = [];
        return;
      }
    }
  }

  private updateActiveSelection(side: TeamSide, input: InputState | null): void {
    const currentId = side === 'home' ? this.activeHomeId : this.activeAwayId;
    const owner = this.players.find((p) => p.id === this.ball.ownerId);

    // If our team owns the ball, always control the ball carrier!
    if (owner && owner.team === side) {
      if (side === 'home') this.activeHomeId = owner.id;
      else this.activeAwayId = owner.id;
      return;
    }

    // Otherwise auto-switch to nearest non-GK field player to the ball (or on Q switch)
    const nearest = this.findNearestPlayer(side, this.ball.x, this.ball.z, true);
    if (!nearest) return;

    const current = this.players.find((p) => p.id === currentId && !p.sentOff);
    if (!current || current.data.role === 'GK') {
      if (side === 'home') this.activeHomeId = nearest.id;
      else this.activeAwayId = nearest.id;
      return;
    }

    const curDist = Math.hypot(current.x - this.ball.x, current.z - this.ball.z);
    const nearDist = Math.hypot(nearest.x - this.ball.x, nearest.z - this.ball.z);
    if (nearDist + 2.8 < curDist || (input?.runPressed && nearest.id !== current.id)) {
      if (side === 'home') this.activeHomeId = nearest.id;
      else this.activeAwayId = nearest.id;
    }
  }

  private stepPlayers(
    dt: number,
    homeInput: InputState | null,
    awayInput: InputState | null
  ): void {
    const homeHighPress = this.inAddedTime && this.stats.homeGoals < this.stats.awayGoals;
    const awayHighPress = this.inAddedTime && this.stats.awayGoals < this.stats.homeGoals;

    // Handle Shift (Offside Trap) triggers for human teams
    if (homeInput?.offsideTrapPressed && this.offsideTrapCooldown.home <= 0) {
      this.offsideTrapTimer.home = OFFSIDE_TRAP_DURATION;
      this.offsideTrapCooldown.home = 7.0;
      this.emitAlert('⬆️', '오프사이드 트랩 발동!', '수비 라인 일제히 전진!', 'cyan', 1400);
    }
    if (awayInput?.offsideTrapPressed && this.offsideTrapCooldown.away <= 0) {
      this.offsideTrapTimer.away = OFFSIDE_TRAP_DURATION;
      this.offsideTrapCooldown.away = 7.0;
      this.emitAlert('⬆️', '원정팀 오프사이드 트랩!', '수비 라인 전진!', 'cyan', 1400);
    }

    for (const p of this.players) {
      if (p.sentOff) continue;

      // Decay anim timers
      if (p.kickAnim > 0) p.kickAnim = Math.max(0, p.kickAnim - dt * 3.5);
      if (p.tackleTimer > 0) p.tackleTimer = Math.max(0, p.tackleTimer - dt);
      if (p.stunTimer > 0) p.stunTimer = Math.max(0, p.stunTimer - dt);
      if (p.manualRunTimer > 0) p.manualRunTimer = Math.max(0, p.manualRunTimer - dt);

      // Goalkeepers use dedicated GK / David Raya 10ms overclock + full-stretch diving!
      if (p.data.role === 'GK') {
        const gkRes = this.ai.updateGoalkeeper(
          p,
          this.ball,
          dt,
          this.elapsed,
          this.phase,
          this.prevBallX,
          this.prevBallZ
        );
        if (gkRes.saved) {
          this.handleGkSave(p, gkRes.isRayaDecisiveSave, gkRes.caughtCleanly);
          if (this.phase !== 'playing') return;
        }
        // GK quick distribution if holding ball
        if (this.ball.ownerId === p.id) {
          this.ball.x = p.x + Math.cos(p.facing) * 0.55;
          this.ball.z = p.z + Math.sin(p.facing) * 0.55;
          this.ball.y = 0.85;
          if (!this.kickLockout.has(p.id)) {
            this.performPass(p, p.team === 'home' ? 1 : -1, (Math.random() - 0.5) * 0.9, 'lob', 0.58);
          }
        }
        continue;
      }

      const lineup = p.team === 'home' ? this.homeLineup : this.awayLineup;
      const isHumanControlled =
        (p.team === 'home' && homeInput !== null && p.id === this.activeHomeId) ||
        (p.team === 'away' && awayInput !== null && p.id === this.activeAwayId);

      let mx = 0;
      let mz = 0;
      let sprint = false;
      let reqAction: 'pass' | 'shoot' | 'lob' | 'through' | 'tackle' | undefined;
      let reqPower = 0.55;

      if (p.stunTimer > 0) {
        mx = 0;
        mz = 0;
      } else if (isHumanControlled) {
        const inp = p.team === 'home' ? homeInput! : awayInput!;
        mx = inp.moveX;
        mz = inp.moveZ;
        sprint = inp.sprint;

        // Q Manual Penetration Run Trigger!
        if (inp.runPressed) {
          this.triggerManualRun(p.team, p.id);
        }

        if (this.ball.ownerId === p.id) {
          if (inp.shootReleased) {
            reqAction = 'shoot';
            reqPower = inp.shootPower;
          } else if (inp.passPressed) {
            reqAction = 'pass';
            reqPower = 0.55;
          } else if (inp.lobReleased) {
            reqAction = 'lob';
            reqPower = inp.lobPower;
          } else if (inp.throughReleased) {
            reqAction = 'through';
            reqPower = inp.throughPower;
          }
        } else if (inp.tacklePressed) {
          reqAction = 'tackle';
        }
      } else if (this.crossTargetId === p.id && this.crossTargetTimer > 0 && this.ball.ownerId === null) {
        // Automatic cross receiver sprints straight onto exact cross drop zone!
        const cdx = this.crossTargetX - p.x;
        const cdz = this.crossTargetZ - p.z;
        const cd = Math.hypot(cdx, cdz);
        if (cd > 0.35) {
          mx = cdx / cd;
          mz = cdz / cd;
          sprint = true;
        }
      } else {
        const dec = this.ai.decideFieldPlayer(
          p,
          this.players,
          this.ball,
          lineup.team.formation,
          lineup.synergy,
          this.offsideTrapTimer[p.team] > 0,
          p.team === 'home' ? homeHighPress : awayHighPress,
          this.settings.aiDifficulty,
          dt,
          this.elapsed,
          this.net.ghostAiActive
        );
        mx = dec.moveX;
        mz = dec.moveZ;
        sprint = dec.sprint;
        reqAction = dec.action;
        reqPower = dec.power ?? 0.58;
      }

      // Move player & drain stamina (2nd half Overpace system!)
      const hasBall = this.ball.ownerId === p.id;
      const moveLen = Math.hypot(mx, mz);
      if (p.tackleTimer > 0) {
        // Short, controlled decelerating lunge (~0.65m total) so tackler stays cleanly in position!
        const lungeFrac = p.tackleTimer / 0.24;
        p.vx = Math.cos(p.facing) * 5.2 * lungeFrac;
        p.vz = Math.sin(p.facing) * 5.2 * lungeFrac;
        p.x += p.vx * dt;
        p.z += p.vz * dt;
      } else if (moveLen > 0.05) {
        const speed = this.ai.getPlayerMoveSpeed(p, sprint, hasBall);
        const nx = mx / moveLen;
        const nz = mz / moveLen;
        p.vx = nx * speed;
        p.vz = nz * speed;
        p.x += p.vx * dt;
        p.z += p.vz * dt;
        p.facing = Math.atan2(nz, nx);
        p.runPhase += dt * speed * 1.65;

        // Stamina drain (faster when sprinting; slightly heavier in 2nd half for realistic Overpace!)
        const halfMult = this.half === 2 ? 1.45 : 0.9;
        const drain = (sprint ? 5.2 : 1.2) * halfMult * dt;
        p.stamina = Math.max(0, p.stamina - drain);
      } else {
        p.vx *= 0.72;
        p.vz *= 0.72;
        p.stamina = Math.min(100, p.stamina + 2.4 * dt);
      }

      // Activate Overpace flag when stamina low (never stops movement!)
      p.overpace = p.stamina < 28;

      // Dynamic arm raise for natural vs unnatural handball posture
      // Sprinting/turning/jumping raises arm balance subtly; sliding or blocking raises higher!
      const targetArm =
        p.tackleTimer > 0
          ? 0.85
          : sprint && Math.hypot(this.ball.x - p.x, this.ball.z - p.z) < 5 && this.ball.y > 0.8
            ? 0.42
            : 0.12;
      p.armRaise += (targetArm - p.armRaise) * Math.min(1, dt * 6);

      // Clamp to stadium perimeter
      p.x = Math.max(-HALF_LENGTH - 1.5, Math.min(HALF_LENGTH + 1.5, p.x));
      p.z = Math.max(-HALF_WIDTH - 1.5, Math.min(HALF_WIDTH + 1.5, p.z));

      // Execute requested actions
      if (hasBall && reqAction) {
        if (reqAction === 'shoot') {
          this.performShot(p, mx, mz, reqPower);
        } else if (reqAction === 'pass' || reqAction === 'lob' || reqAction === 'through') {
          this.performPass(p, mx, mz, reqAction, reqPower);
        }
      } else if (!hasBall && reqAction === 'tackle' && p.tackleTimer <= 0) {
        this.performTackle(p);
        if (this.phase !== 'playing') return;
      }

      // Carry ball cleanly at feet if owner
      if (this.ball.ownerId === p.id) {
        const carryDist = 0.68;
        this.ball.x = p.x + Math.cos(p.facing) * carryDist;
        this.ball.z = p.z + Math.sin(p.facing) * carryDist;
        this.ball.y = BALL_RADIUS;
        this.ball.vx = p.vx;
        this.ball.vz = p.vz;
        this.ball.vy = 0;
      } else if (this.ball.ownerId === null && !this.kickLockout.has(p.id)) {
        // Never allow field players to magnetically glue/catch live Free-Kick / PK shots or blazing cannonball shots!
        const ballSpdXZ = Math.hypot(this.ball.vx, this.ball.vz);
        const isLiveDeadballShot =
          this.ball.lastKickWasDeadball &&
          !this.ball.lastKickIntentionalPass &&
          this.elapsed - this.ball.lastTouchTime < 1.35 &&
          ballSpdXZ > 14;
        const isLiveRocketShot =
          !this.ball.lastKickIntentionalPass &&
          ballSpdXZ > 24 &&
          this.elapsed - this.ball.lastTouchTime < 1.1;

        if (!isLiveDeadballShot && !isLiveRocketShot) {
          // Attempt ball control / interception
          const dist = Math.hypot(this.ball.x - p.x, this.ball.z - p.z);
          if (dist < PLAYER_RADIUS + BALL_RADIUS + 0.34 && this.ball.y < 1.35) {
            this.handleBallReceived(p);
            if (this.phase !== 'playing') return;
          }
        }
      }
    }

    // Light soft separation between overlapping players
    for (let i = 0; i < this.players.length; i++) {
      const a = this.players[i];
      if (a.sentOff) continue;
      for (let j = i + 1; j < this.players.length; j++) {
        const b = this.players[j];
        if (b.sentOff) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const d = Math.hypot(dx, dz);
        const minD = PLAYER_RADIUS * 1.75;
        if (d > 0.001 && d < minD) {
          const push = (minD - d) * 0.5;
          const nx = dx / d;
          const nz = dz / d;
          a.x -= nx * push;
          a.z -= nz * push;
          b.x += nx * push;
          b.z += nz * push;
        }
      }
    }
  }

  private triggerManualRun(team: TeamSide, callerId: string): void {
    const dir = team === 'home' ? 1 : -1;
    const candidates = this.players
      .filter((p) => p.team === team && p.id !== callerId && !p.sentOff && p.data.role !== 'GK')
      .sort((a, b) => (b.x - a.x) * dir);

    const runner = candidates[0];
    if (runner) {
      runner.manualRunTimer = 3.3;
      this.callbacks.onHint(`🏃 ${runner.data.name} 침투 시작! [A] 로빙 크로스로 연계하세요!`);
    }
  }

  private kickBall(
    kicker: PlayerSim,
    vx: number,
    vy: number,
    vz: number,
    opts: {
      intentionalPass: boolean;
      isQA: boolean;
      isDeadball: boolean;
      spinX?: number;
      spinY?: number;
    }
  ): void {
    this.ball.ownerId = null;
    this.ball.vx = vx;
    this.ball.vy = vy;
    this.ball.vz = vz;
    this.ball.spinX = opts.spinX ?? 0;
    this.ball.spinY = opts.spinY ?? 0;
    this.ball.lastTouchTeam = kicker.team;
    this.ball.lastTouchPlayerId = kicker.id;
    this.ball.lastTouchTime = this.elapsed;
    this.ball.lastKickPos = { x: this.ball.x, y: this.ball.y, z: this.ball.z };
    this.ball.lastKickIntentionalPass = opts.intentionalPass;
    this.ball.lastKickWasQA = opts.isQA;
    this.ball.lastKickWasDeadball = opts.isDeadball;
    this.ball.touchesSinceRestart += 1;
    kicker.kickAnim = 1.0;
    this.kickLockout.set(kicker.id, 0.28);
    this.sound.playKick(Math.min(1, Math.hypot(vx, vy, vz) / 28));
  }

  private performPass(
    kicker: PlayerSim,
    aimX: number,
    aimZ: number,
    mode: 'pass' | 'lob' | 'through',
    power: number
  ): void {
    const lineup = kicker.team === 'home' ? this.homeLineup : this.awayLineup;
    const attackDir = kicker.team === 'home' ? 1 : -1;
    const oppGoalX = attackDir * HALF_LENGTH;
    const hasAim = Math.hypot(aimX, aimZ) > 0.12;
    const dirX = hasAim ? aimX : Math.cos(kicker.facing);
    const dirZ = hasAim ? aimZ : Math.sin(kicker.facing);
    const dirLen = Math.max(0.01, Math.hypot(dirX, dirZ));
    const ux = dirX / dirLen;
    const uz = dirZ / dirLen;

    // Snapshot offside positions before releasing ball!
    this.rules.recordPassForOffside(kicker, this.ball, this.players, this.elapsed);

    // =========================================================================
    // AUTOMATIC CROSS-TO-TEAMMATE MODE ('A' Lob / Cross):
    // Always automatically locks onto the best attacking teammate (Q-runner,
    // box striker, or open forward) with exact ballistic landing — NEVER kicks blindly out!
    // =========================================================================
    if (mode === 'lob') {
      let bestCrossMate: PlayerSim | null = null;
      let bestCrossScore = -9999;

      for (const m of this.players) {
        if (m.team !== kicker.team || m.id === kicker.id || m.sentOff || m.data.role === 'GK') continue;
        const dist = Math.hypot(m.x - kicker.x, m.z - kicker.z);
        if (dist < 2.5 || dist > 68) continue;

        const distToOppGoal = Math.hypot(oppGoalX - m.x, m.z);
        const roleBonus = m.data.role === 'FW' ? 18 : m.data.role === 'MF' ? 9 : 0;
        const qRunBonus = m.manualRunTimer > 0 ? 120 : 0;
        const boxBonus = distToOppGoal < 24 && Math.abs(m.z) < 20 ? 32 : 0;
        const forwardBonus = (m.x - kicker.x) * attackDir > -8 ? 14 : -10;
        // Mild aim alignment bonus (never rejects sideways box strikers!)
        const dot = ((m.x - kicker.x) / dist) * ux + ((m.z - kicker.z) / dist) * uz;
        const score = qRunBonus + boxBonus + roleBonus + forwardBonus + (55 - distToOppGoal) * 0.65 + dot * 8;

        if (score > bestCrossScore) {
          bestCrossScore = score;
          bestCrossMate = m;
        }
      }

      if (bestCrossMate) {
        const rawDist = Math.max(4, Math.hypot(bestCrossMate.x - this.ball.x, bestCrossMate.z - this.ball.z));
        // Crisp ballistic arc flight time so cross lands right at volley/header height (1.05m)!
        const flightTime = Math.max(0.48, Math.min(1.15, rawDist / 24));
        const landX = Math.max(
          -HALF_LENGTH + 3,
          Math.min(HALF_LENGTH - 3, bestCrossMate.x + bestCrossMate.vx * flightTime * 0.55)
        );
        const landZ = Math.max(
          -HALF_WIDTH + 3,
          Math.min(HALF_WIDTH - 3, bestCrossMate.z + bestCrossMate.vz * flightTime * 0.55)
        );

        const vx = ((landX - this.ball.x) / flightTime) * 1.03;
        const vz = ((landZ - this.ball.z) / flightTime) * 1.03;
        const targetLandingY = 1.05;
        const vy = (targetLandingY - this.ball.y + 0.5 * GRAVITY * flightTime * flightTime) / flightTime;

        const isQACombo = bestCrossMate.manualRunTimer > 0 || Math.abs(kicker.z) > 10;
        if (isQACombo) {
          this.ai.notifyRayaWrongFoot(kicker.team === 'home' ? 'away' : 'home', kicker.z);
        }

        // Lock receiving teammate onto drop zone & auto-switch human control to them for instant volley!
        this.crossTargetId = bestCrossMate.id;
        this.crossTargetX = landX;
        this.crossTargetZ = landZ;
        this.crossTargetTimer = flightTime + 0.55;
        if (kicker.team === 'home' && this.isHumanSide('home')) {
          this.activeHomeId = bestCrossMate.id;
        } else if (kicker.team === 'away' && this.isHumanSide('away')) {
          this.activeAwayId = bestCrossMate.id;
        }

        this.callbacks.onHint(
          bestCrossMate.manualRunTimer > 0
            ? `⚡ Q+A 자동 크로스 → ${bestCrossMate.data.name}! [D] 원터치 강슛으로 라야를 뚫으세요!`
            : `🎯 ${bestCrossMate.data.name}에게 자동 크로스! 도착 시 [D] 발리 강슛!`
        );

        this.kickBall(kicker, vx, vy, vz, {
          intentionalPass: true,
          isQA: isQACombo,
          isDeadball: false,
          spinY: 0 // Exact ballistic accuracy straight to teammate!
        });
        return;
      }
    }

    // Standard Ground Pass ('S') & Through Pass ('W')
    let bestMate: PlayerSim | null = null;
    let bestScore = -999;

    for (const m of this.players) {
      if (m.team !== kicker.team || m.id === kicker.id || m.sentOff) continue;
      const dx = m.x - kicker.x;
      const dz = m.z - kicker.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 2.2 || dist > 55) continue;
      const dot = (dx / dist) * ux + (dz / dist) * uz;
      if (dot < 0.15) continue;
      const runBonus = m.manualRunTimer > 0 && mode === 'through' ? 1.1 : 0;
      const score = dot * 2.2 - dist * 0.025 + runBonus;
      if (score > bestScore) {
        bestScore = score;
        bestMate = m;
      }
    }

    // Compute Overpace accuracy error & Synergy +2% bonus!
    const baseErr = Math.max(0.01, (100 - kicker.data.passing) / 550);
    const overpaceErr = kicker.overpace ? 0.14 : 0;
    const synergyReduction = 1 - lineup.synergy.passBonus * 8;
    const errAngle = (Math.random() - 0.5) * (baseErr + overpaceErr) * synergyReduction;

    let tx = kicker.x + ux * (14 + power * 18);
    let tz = kicker.z + uz * (14 + power * 18);

    if (bestMate) {
      const leadTime = mode === 'through' ? 0.72 : 0.22;
      tx = bestMate.x + bestMate.vx * leadTime + (mode === 'through' ? attackDir * 3.8 : 0);
      tz = bestMate.z + bestMate.vz * leadTime;
    }

    const dx = tx - this.ball.x;
    const dz = tz - this.ball.z;
    const dist = Math.max(2, Math.hypot(dx, dz));
    const angle = Math.atan2(dz, dx) + errAngle;

    const speed =
      mode === 'through'
        ? Math.min(30, 17 + dist * 0.38 + power * 6)
        : Math.min(26, 15 + dist * 0.42);

    this.kickBall(kicker, Math.cos(angle) * speed, 0.45, Math.sin(angle) * speed, {
      intentionalPass: true,
      isQA: false,
      isDeadball: false,
      spinY: 0
    });
  }

  private performShot(kicker: PlayerSim, aimX: number, aimZ: number, power: number): void {
    const dir = kicker.team === 'home' ? 1 : -1;
    const goalX = dir * HALF_LENGTH;

    // Corner-seeking aiming:
    // 1) If holding Up/Down (or pressed within last 0.22s), fire sharply into that exact corner!
    // 2) If running straight without Up/Down, smartly place into the OPEN corner opposite the GK!
    let effectiveAimZ = aimZ;
    if (Math.abs(effectiveAimZ) <= 0.12) {
      const recent = this.lastAimZ[kicker.team];
      if (this.elapsed - recent.time <= 0.22 && Math.abs(recent.z) > 0.12) {
        effectiveAimZ = recent.z;
      }
    }

    const oppGk = this.players.find((p) => p.team !== kicker.team && p.slotIndex === 0);
    let aimCornerZ: number;
    if (Math.abs(effectiveAimZ) > 0.12) {
      // Explicit Up/Down corner aim -> sharp inside-the-post placement (safely inside post so it never rebounds out!)
      const strength = Math.min(1, Math.abs(effectiveAimZ) * 1.35);
      aimCornerZ = Math.sign(effectiveAimZ) * (GOAL_HALF_WIDTH - 0.50) * Math.max(0.76, strength);
    } else {
      // Smart open-corner finishing opposite GK position (never shoots straight into GK's chest!)
      const openSide = oppGk
        ? oppGk.z > 0.18
          ? -1
          : oppGk.z < -0.18
            ? 1
            : kicker.z >= 0
              ? -1
              : 1
        : kicker.z >= 0
          ? -1
          : 1;
      const precision = Math.min(0.95, 0.72 + (kicker.data.shooting / 100) * 0.22);
      aimCornerZ = openSide * (GOAL_HALF_WIDTH - 0.55) * precision;
    }

    aimCornerZ = Math.max(-GOAL_HALF_WIDTH + 0.48, Math.min(GOAL_HALF_WIDTH - 0.48, aimCornerZ));

    const dx = goalX - this.ball.x;
    const dz = aimCornerZ - this.ball.z;
    const dist = Math.max(3, Math.hypot(dx, dz));

    // Overpace increases shot inaccuracy; fresh star finishers stay laser-sharp into corners!
    const skillErr = (100 - kicker.data.shooting) / 680;
    const overpaceErr = kicker.overpace ? 0.13 : 0;
    const errAngle = (Math.random() - 0.5) * (skillErr + overpaceErr);

    const angle = Math.atan2(dz, dx) + errAngle;
    // SUPER CANNONBALL ROCKET SHOOTING POWER (64 m/s quick tap -> 100~106 m/s thunderbolt!!)
    const shootAttrBoost = (kicker.data.shooting - 75) * 0.28;
    const speed = 64.0 + power * 36.0 + shootAttrBoost;
    const flightT = Math.min(0.75, dist / speed);
    const targetH = Math.min(GOAL_HEIGHT - 0.34, 0.38 + power * 1.72);
    const ballisticVy = (targetH - BALL_RADIUS + 0.5 * GRAVITY * flightT * flightT) / Math.max(0.08, flightT);
    const vy = Math.min(12.0, Math.max(1.0, ballisticVy + (kicker.overpace ? Math.random() * 0.9 : 0)));

    // Preserve Q+A combo window if shooter volleys/finishes right after a Q+A cross!
    const inheritedQA = this.ball.lastKickWasQA && this.elapsed - this.ball.lastTouchTime < 2.4;

    this.kickBall(kicker, Math.cos(angle) * speed, vy, Math.sin(angle) * speed, {
      intentionalPass: false,
      isQA: inheritedQA,
      isDeadball: false,
      spinY: -Math.sign(aimCornerZ || 1) * power * 2.5
    });

    if (kicker.team === 'home') {
      this.stats.homeShots += 1;
      if (Math.abs(aimCornerZ) < GOAL_HALF_WIDTH) this.stats.homeShotsOnTarget += 1;
    } else {
      this.stats.awayShots += 1;
      if (Math.abs(aimCornerZ) < GOAL_HALF_WIDTH) this.stats.awayShotsOnTarget += 1;
    }

    // Punchy Cannonball Shot Impact Zoom-in + Camera Shake!
    this.renderer.triggerImpactEffect(0.55 + power * 0.4);
  }

  private performTackle(tackler: PlayerSim): void {
    // Orient tackler cleanly toward the ball/opponent before lunging so they never slide off sideways!
    const distToBall = Math.hypot(this.ball.x - tackler.x, this.ball.z - tackler.z);
    if (distToBall > 0.15) {
      tackler.facing = Math.atan2(this.ball.z - tackler.z, this.ball.x - tackler.x);
    }
    tackler.tackleTimer = 0.24;
    this.sound.playKick(0.32);

    const owner = this.players.find((p) => p.id === this.ball.ownerId);
    if (!owner || owner.team === tackler.team) return;

    const dist = Math.hypot(owner.x - tackler.x, owner.z - tackler.z);
    if (dist > 2.45) return;

    // Overpace physical duel: fatigued ball carriers get muscled off much more easily!
    const tacklerStr = tackler.data.defending + tackler.data.physical * 0.6;
    const carrierStr = (owner.data.dribbling + owner.data.physical * 0.6) * (owner.overpace ? 0.68 : 1.0);
    const winRatio = tacklerStr / Math.max(1, tacklerStr + carrierStr);

    // Check if tackling from behind (higher foul risk)
    const dotFacing = Math.cos(tackler.facing) * Math.cos(owner.facing) + Math.sin(tackler.facing) * Math.sin(owner.facing);
    const fromBehind = dotFacing > 0.55;

    if (Math.random() < winRatio + (owner.overpace ? 0.22 : 0.08) && !fromBehind) {
      // Clean dispossession — stop sliding immediately so tackler stays right on their feet with the ball!
      tackler.tackleTimer = 0;
      this.ball.ownerId = tackler.id;
      this.ball.lastTouchTeam = tackler.team;
      this.ball.lastTouchPlayerId = tackler.id;
      this.ball.touchesSinceRestart += 1;
      owner.stunTimer = owner.overpace ? 0.85 : 0.48;
      this.rules.clearOffside();
      return;
    }

    // Foul check (strictness influences foul probability)
    const foulBase = fromBehind ? 0.42 : 0.16;
    const strictMult =
      this.settings.refereeStrictness === 'strict'
        ? 1.45
        : this.settings.refereeStrictness === 'lenient'
          ? 0.6
          : 1.0;

    if (Math.random() < foulBase * strictMult) {
      this.rules.addStoppage('foul');
      owner.stunTimer = 0.75;

      // Advantage Rule if fouled team keeps ball in opponent half and not inside penalty box!
      const inBox = isInsidePenaltyBox(owner.x, owner.z, tackler.team);
      const inOppHalf = (owner.team === 'home' && owner.x > 0) || (owner.team === 'away' && owner.x < 0);
      if (!inBox && inOppHalf && Math.random() < 0.45) {
        this.rules.startAdvantage(this.referee, owner.team, { x: owner.x, y: 0, z: owner.z }, tackler.id);
        this.emitAlert('✋', '어드벤티지 적용!', '주심이 경기를 그대로 진행합니다', 'white', 1600);
        return;
      }

      // Stop play -> Card + Vanishing Spray Free Kick or PK!
      this.sound.playWhistle('long');
      const cardType: 'yellow' | 'red' = fromBehind && Math.random() < 0.22 ? 'red' : 'yellow';
      const issued = this.rules.issueCard(tackler, this.referee, cardType);
      this.recordCardStat(tackler.team, issued.finalCard);
      this.sound.playCard();

      const cardTitle = issued.secondYellow
        ? '🟨+🟨=🟥 경고 누적 퇴장!'
        : issued.finalCard === 'red'
          ? '🟥 다이렉트 레드카드!'
          : '🟨 옐로카드!';
      this.emitAlert(
        issued.finalCard === 'red' ? '🟥' : '🟨',
        cardTitle,
        `${tackler.data.name} 반칙`,
        issued.finalCard
      );

      if (this.net.isMultiplayerActive()) {
        this.net.sendEvent('CARD', { card: issued.finalCard, name: tackler.data.name });
      }

      const nextAction = () => {
        if (inBox) this.setupPenaltyKick(owner.team);
        else this.setupFreeKick(owner.team, { x: owner.x, y: BALL_RADIUS, z: owner.z }, false);
      };

      // Trigger -2s Replay on card!
      this.triggerReplay(
        issued.finalCard === 'red' ? 'red_card' : 'yellow_card',
        cardTitle,
        `${tackler.data.name} 거친 태클 (-2초 리플레이)`,
        { x: owner.x, y: 1, z: owner.z },
        undefined,
        nextAction
      );
    }
  }

  private handleBallReceived(receiver: PlayerSim): void {
    // 1. Check VAR Offside!
    const offside = this.rules.checkOffsideOnReceive(receiver, this.elapsed);
    if (offside) {
      this.sound.playWhistle('long');
      this.rules.addStoppage('var');
      if (receiver.team === 'home') this.stats.homeOffsides += 1;
      else this.stats.awayOffsides += 1;

      const oppTeam: TeamSide = receiver.team === 'home' ? 'away' : 'home';
      const spot: Vec3 = { x: receiver.x, y: BALL_RADIUS, z: receiver.z };
      this.emitAlert('🚩', 'VAR 오프사이드!', `${receiver.data.name} 오프사이드 라인 초과`, 'cyan', 2400);

      this.triggerReplay(
        'offside',
        '🚩 VAR 오프사이드 판독',
        `파란선(최종 수비수) vs 빨간선(${receiver.data.name})`,
        spot,
        { offsideDefenderX: offside.defenderX, offsideAttackerX: offside.attackerX },
        () => this.setupFreeKick(oppTeam, spot, false)
      );
      return;
    }

    // 2. Take clean possession
    this.ball.ownerId = receiver.id;
    this.ball.lastTouchTeam = receiver.team;
    this.ball.lastTouchPlayerId = receiver.id;
    this.ball.touchesSinceRestart += 1;
    // Clear Indirect Free Kick requirement once a 2nd player touches the ball
    if (this.rules.isIndirectFreeKickActive && this.ball.touchesSinceRestart >= 2) {
      this.callbacks.onHint(null);
    }
  }

  private handleGkSave(gk: PlayerSim, isRayaDecisive: boolean, caughtCleanly: boolean): void {
    // Check GK Backpass Mistake -> Indirect Free Kick (IFK)!
    if (
      caughtCleanly &&
      isInsidePenaltyBox(gk.x, gk.z, gk.team) &&
      this.rules.shouldTriggerBackpassMistake(gk, this.ball, this.settings.backpassFreq)
    ) {
      this.sound.playWhistle('double');
      this.rules.addStoppage('foul');
      const oppTeam: TeamSide = gk.team === 'home' ? 'away' : 'home';
      const dir = gk.team === 'home' ? 1 : -1;
      // Indirect free kick taken on 6-yard line edge if inside goal area
      const ifkSpot: Vec3 = {
        x: gk.team === 'home' ? Math.max(-HALF_LENGTH + 6.5, gk.x) : Math.min(HALF_LENGTH - 6.5, gk.x),
        y: BALL_RADIUS,
        z: Math.max(-9, Math.min(9, gk.z))
      };

      this.emitAlert(
        '🤦',
        '골키퍼 백패스 실수!',
        `${gk.data.name}이 아군 패스를 손으로 잡았습니다 → 간접 프리킥(IFK)!`,
        'yellow',
        2600
      );

      this.triggerReplay(
        'backpass_ifk',
        '🧤 백패스 핸들링 실수 — 간접 프리킥(IFK)',
        '키커 외 다른 선수를 한 번 거쳐야 득점이 인정됩니다',
        { x: gk.x, y: 1, z: gk.z },
        undefined,
        () => this.setupFreeKick(oppTeam, ifkSpot, true)
      );
      void dir;
      return;
    }

    this.sound.playSave();
    if (caughtCleanly) {
      this.ball.ownerId = gk.id;
      this.ball.lastTouchTeam = gk.team;
      this.ball.lastTouchPlayerId = gk.id;
      this.ball.touchesSinceRestart += 1;
      this.kickLockout.set(gk.id, 0.75);
    }

    // David Raya 10ms Decisive Diving Save -> -2s Instant Replay + Counter-Play Hint!
    if (isRayaDecisive) {
      if (gk.team === 'home') this.stats.homeRayaSaves += 1;
      else this.stats.awayRayaSaves += 1;
      this.rayaSaveStreak += 1;
      this.rules.addStoppage('var');

      const tip =
        this.rayaSaveStreak >= 2
          ? '💡 팁: 정면 강슛 대신 Q(침투) + A(로빙/크로스)로 라야의 역동작을 흔드세요!'
          : '10ms 반응속도 오버클럭 슈퍼세이브!';

      this.emitAlert('🧤', '다비드 라야 10ms 슈퍼세이브!', tip, 'emerald', 2400);
      this.triggerReplay(
        'raya_save',
        '🧤 다비드 라야 10ms 다이빙 선방!',
        tip,
        { x: gk.x, y: 1.2, z: gk.z },
        undefined,
        () => {
          this.setPhase('playing');
          if (this.rayaSaveStreak >= 2) {
            this.callbacks.onHint('💡 라야 공략 팁: [Q] 침투 지시 후 [A] 로빙 크로스로 역동작을 노려보세요!');
          }
        }
      );
    }
  }

  private handleHandballFoul(hit: {
    player: PlayerSim;
    pos: Vec3;
    inPenaltyBox: boolean;
    isDogso: boolean;
  }): void {
    this.sound.playWhistle('long');
    this.rules.addStoppage('handball');
    const oppTeam: TeamSide = hit.player.team === 'home' ? 'away' : 'home';

    let cardLabel = '';
    if (hit.isDogso) {
      const issued = this.rules.issueCard(hit.player, this.referee, hit.inPenaltyBox ? 'red' : 'yellow');
      this.recordCardStat(hit.player.team, issued.finalCard);
      this.sound.playCard();
      cardLabel = issued.finalCard === 'red' ? ' + 🟥 DOGSO 퇴장!' : ' + 🟨 옐로카드!';
    }

    const restartLabel = hit.inPenaltyBox ? '페널티킥(PK) 선언!' : '직접 프리킥 선언!';
    this.emitAlert(
      '✋',
      `핸들링 반칙!${cardLabel}`,
      `${hit.player.data.name} 팔/손 접촉 → ${restartLabel}`,
      hit.inPenaltyBox ? 'red' : 'yellow',
      2600
    );

    this.triggerReplay(
      'handball',
      `✋ VAR 핸들링 판독${cardLabel}`,
      `${hit.player.data.name} 부자연스러운 팔 위치 접촉 → ${restartLabel}`,
      hit.pos,
      { handballPos: hit.pos },
      () => {
        if (hit.inPenaltyBox) this.setupPenaltyKick(oppTeam);
        else this.setupFreeKick(oppTeam, hit.pos, false);
      }
    );
  }

  private handleGoalScored(scoringTeam: TeamSide): void {
    // Check Indirect Free Kick (IFK) Direct-Goal Rule!
    if (!this.rules.isGoalValidUnderIFK(this.ball)) {
      this.sound.playWhistle('double');
      const defTeam: TeamSide = scoringTeam === 'home' ? 'away' : 'home';
      this.emitAlert(
        '🚫',
        '간접 프리킥 직접 득점 무효!',
        '다른 선수 터치 없이 직접 골인 → 상대 골킥 처리',
        'cyan',
        2600
      );
      this.setupGoalKick(defTeam);
      return;
    }

    // Valid Goal!
    if (scoringTeam === 'home') this.stats.homeGoals += 1;
    else this.stats.awayGoals += 1;

    // Record Longest Free Kick Goal Distance!
    if (this.ball.lastKickWasDeadball && this.fkDistanceMeters > this.stats.longestFkGoalMeters) {
      this.stats.longestFkGoalMeters = Number(this.fkDistanceMeters.toFixed(1));
    }

    this.rules.addStoppage('goal');
    this.sound.playGoalCheer();
    this.renderer.stadium.triggerGoalCheer();
    this.renderer.triggerImpactEffect(0.65);
    this.rayaSaveStreak = 0;

    const scorer = this.players.find((p) => p.id === this.ball.lastTouchPlayerId && p.team === scoringTeam)
      ?? this.players.find((p) => p.team === scoringTeam && p.data.role === 'FW');

    const teamName = scoringTeam === 'home' ? this.homeLineup.team.name : this.awayLineup.team.name;
    const fkNote = this.ball.lastKickWasDeadball ? ` (프리킥 ${this.fkDistanceMeters.toFixed(1)}m!)` : '';

    this.emitAlert(
      '⚽',
      'GOAL!!',
      `${teamName} — ${scorer?.data.name ?? '득점'}${fkNote}`,
      'gold',
      3000
    );

    if (this.net.isMultiplayerActive()) {
      this.net.sendEvent('GOAL', { team: scoringTeam, scorer: scorer?.data.name ?? '' });
    }

    // Capture -2s Goal Replay BEFORE celebration overwrites ring buffer!
    this.pendingGoalReplay = this.replayBuf.buildReplay(
      'goal',
      `⚽ GOAL REPLAY — ${scorer?.data.name ?? teamName}`,
      `${this.homeLineup.team.shortName} ${this.stats.homeGoals} : ${this.stats.awayGoals} ${this.awayLineup.team.shortName}${fkNote}`,
      { x: this.ball.x, y: 1.2, z: this.ball.z }
    );

    // Trigger Automatic Random 3D Celebration (NO key selection!)
    const celeb = CELEBRATION_TYPES[Math.floor(Math.random() * CELEBRATION_TYPES.length)];
    this.celebrationLabel = CELEBRATION_LABELS[celeb];
    this.celebrationTimer = CELEBRATION_DURATION;
    this.celebrationScorerId = scorer?.id ?? null;

    for (const p of this.players) {
      if (p.sentOff) continue;
      if (p.id === this.celebrationScorerId) {
        p.celebrationPose = celeb;
      } else if (p.team === scoringTeam && celeb === 'team_huddle') {
        p.celebrationPose = 'team_huddle';
      } else {
        p.celebrationPose = null;
      }
    }

    const concededTeam: TeamSide = scoringTeam === 'home' ? 'away' : 'home';
    this.kickoffTeam = concededTeam;
    this.setPhase('celebration');
    this.callbacks.onHint(null);
  }

  private stepCelebrationAnimation(dt: number): void {
    const scorer = this.players.find((p) => p.id === this.celebrationScorerId);
    if (!scorer) return;

    scorer.runPhase += dt * 11;
    if (scorer.celebrationPose === 'knee_slide' || scorer.celebrationPose === 'airplane') {
      const slideSpd = scorer.celebrationPose === 'knee_slide' ? 3.2 : 5.2;
      scorer.x += Math.cos(scorer.facing) * slideSpd * dt;
      scorer.z += Math.sin(scorer.facing) * slideSpd * dt;
    }

    // Teammates rush toward scorer for team huddle celebration!
    if (scorer.celebrationPose === 'team_huddle') {
      for (const mate of this.players) {
        if (mate.team !== scorer.team || mate.id === scorer.id || mate.sentOff || mate.data.role === 'GK') continue;
        const dx = scorer.x - mate.x;
        const dz = scorer.z - mate.z;
        const d = Math.hypot(dx, dz);
        if (d > 2.2) {
          mate.x += (dx / d) * 6.5 * dt;
          mate.z += (dz / d) * 6.5 * dt;
          mate.facing = Math.atan2(dz, dx);
        }
        mate.runPhase += dt * 10;
      }
    }
  }

  private endCelebration(): void {
    for (const p of this.players) p.celebrationPose = null;

    // Instant Challenge Victory check for "Score 1 goal vs Raya within 3 minutes"!
    if (this.activeChallenge?.objectiveType === 'score_vs_raya' && this.stats.homeGoals >= 1) {
      this.concludeMatch();
      return;
    }

    if (this.pendingGoalReplay) {
      this.activeReplay = this.pendingGoalReplay;
      this.pendingGoalReplay = null;
      this.postReplayAction = () => this.setupKickoff(this.kickoffTeam);
      this.setPhase('replay');
    } else {
      this.setupKickoff(this.kickoffTeam);
    }
  }

  private triggerReplay(
    reason: ReplayContext['reason'],
    title: string,
    subtitle: string,
    focusPos: Vec3,
    extras: { offsideDefenderX?: number; offsideAttackerX?: number; handballPos?: Vec3 } | undefined,
    onDone: () => void
  ): void {
    const ctx = this.replayBuf.buildReplay(reason, title, subtitle, focusPos, extras);
    if (!ctx) {
      onDone();
      return;
    }
    this.activeReplay = ctx;
    this.postReplayAction = onDone;
    this.setPhase('replay');
  }

  private finishReplay(): void {
    const action = this.postReplayAction;
    this.activeReplay = null;
    this.postReplayAction = null;
    if (action) action();
    else this.setPhase('playing');
  }

  private handleOutOfBounds(out: {
    kind: 'touchline' | 'goalline';
    x: number;
    z: number;
    side: TeamSide;
  }): void {
    this.sound.playWhistle('short');
    const lastTeam = this.ball.lastTouchTeam ?? 'home';
    const otherTeam: TeamSide = lastTeam === 'home' ? 'away' : 'home';

    if (out.kind === 'touchline') {
      this.setupThrowIn(otherTeam, out.x, out.z);
      return;
    }

    // Goal line: if defending team touched it last -> Corner Kick for attacking team!
    // Otherwise -> Goal Kick for defending team!
    const defendingTeam = out.side;
    const attackingTeam: TeamSide = defendingTeam === 'home' ? 'away' : 'home';
    if (lastTeam === defendingTeam) {
      this.setupCornerKick(attackingTeam, out.z);
    } else {
      this.setupGoalKick(defendingTeam);
    }
  }

  private recordCardStat(team: TeamSide, card: 'yellow' | 'red'): void {
    if (team === 'home') {
      if (card === 'red') this.stats.homeReds += 1;
      else this.stats.homeYellows += 1;
    } else {
      if (card === 'red') this.stats.awayReds += 1;
      else this.stats.awayYellows += 1;
    }
  }

  private findNearestPlayer(
    team: TeamSide,
    x: number,
    z: number,
    excludeGk: boolean
  ): PlayerSim | null {
    let best: PlayerSim | null = null;
    let bestD = Infinity;
    for (const p of this.players) {
      if (p.team !== team || p.sentOff) continue;
      if (excludeGk && p.data.role === 'GK') continue;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }

  private updateRefereePosition(dt: number): void {
    const tx = Math.max(-HALF_LENGTH + 8, Math.min(HALF_LENGTH - 8, this.ball.x * 0.8));
    const tz = Math.max(-HALF_WIDTH + 6, Math.min(HALF_WIDTH - 6, this.ball.z - 8.5));
    const dx = tx - this.referee.x;
    const dz = tz - this.referee.z;
    const d = Math.hypot(dx, dz);
    if (d > 1.2) {
      this.referee.x += (dx / d) * 6.0 * dt;
      this.referee.z += (dz / d) * 6.0 * dt;
    }
    this.referee.facing = Math.atan2(this.ball.z - this.referee.z, this.ball.x - this.referee.x);
  }

  getActiveHomePlayer(): PlayerSim | null {
    return this.players.find((p) => p.id === this.activeHomeId) ?? null;
  }
}
