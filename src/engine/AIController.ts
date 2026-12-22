import {
  BASE_RUN_SPEED,
  GOAL_HALF_WIDTH,
  GRAVITY,
  HALF_LENGTH,
  HALF_WIDTH,
  NORMAL_GK_REACTION_SEC,
  PENALTY_AREA_LENGTH,
  RAYA_REACTION_SEC,
  SPRINT_MULTIPLIER
} from './Constants';
import type {
  BallSim,
  MatchPhase,
  PlayerSim,
  TeamSide,
  TeamSynergy
} from '../types/game';

export interface AIDecision {
  moveX: number;
  moveZ: number;
  sprint: boolean;
  action?: 'pass' | 'shoot' | 'lob' | 'through' | 'tackle';
  power?: number;
}

interface GkTrackState {
  reactionTimer: number;
  targetZ: number;
  targetY: number;
  diving: boolean;
  wrongFootOffset: number;
  wrongFootTimer: number;
  lastShotTimestamp: number;
}

export class AIController {
  private gkState: Record<TeamSide, GkTrackState> = {
    home: this.freshGk(),
    away: this.freshGk()
  };

  private aiActionCooldown = new Map<string, number>();

  private freshGk(): GkTrackState {
    return {
      reactionTimer: 0,
      targetZ: 0,
      targetY: 1.0,
      diving: false,
      wrongFootOffset: 0,
      wrongFootTimer: 0,
      lastShotTimestamp: -10
    };
  }

  reset(): void {
    this.gkState.home = this.freshGk();
    this.gkState.away = this.freshGk();
    this.aiActionCooldown.clear();
  }

  /**
   * Called when an attacker uses Q (manual run) + A (cross/lob),
   * subtly shifting David Raya's anticipation weight (the '라야 저격' counter-play loop!).
   */
  notifyRayaWrongFoot(defendingSide: TeamSide, crossOriginZ: number): void {
    const st = this.gkState[defendingSide];
    st.wrongFootTimer = 2.4;
    // Raya leans subtly toward cross origin, leaving slight opposite-angle gap
    st.wrongFootOffset = Math.sign(crossOriginZ || 1) * (0.85 + Math.random() * 0.4);
  }

  /**
   * Computes dynamic tactical formation targets for all 11 slots of a team.
   */
  getFormationCoords(
    slotIndex: number,
    formation: [number, number, number],
    team: TeamSide
  ): { x: number; z: number } {
    const dir = team === 'home' ? 1 : -1;
    if (slotIndex === 0) {
      return { x: -dir * (HALF_LENGTH - 2.2), z: 0 };
    }

    const [nDef, nMid, nFwd] = formation;
    const spreadZ = (idx: number, count: number, width: number) => {
      if (count <= 1) return 0;
      const frac = idx / (count - 1);
      return (frac - 0.5) * width;
    };

    if (slotIndex <= nDef) {
      return {
        x: -dir * 31,
        z: spreadZ(slotIndex - 1, nDef, 42)
      };
    }
    if (slotIndex <= nDef + nMid) {
      return {
        x: -dir * 10,
        z: spreadZ(slotIndex - 1 - nDef, nMid, 38)
      };
    }
    return {
      x: dir * 13,
      z: spreadZ(slotIndex - 1 - nDef - nMid, nFwd, 34)
    };
  }

  /**
   * Updates goalkeeper movement & diving saves (including David Raya 10ms overclock!).
   * Returns save event info if GK intercepts/parries a shot!
   */
  updateGoalkeeper(
    gk: PlayerSim,
    ball: BallSim,
    dt: number,
    now: number,
    phase: MatchPhase
  ): { saved: boolean; isRayaDecisiveSave: boolean; caughtCleanly: boolean } {
    const st = this.gkState[gk.team];
    const isRaya = gk.data.traits?.includes('RAYA_OVERCLOCK') ?? false;
    const ownGoalX = gk.team === 'home' ? -HALF_LENGTH : HALF_LENGTH;
    const dirToPitch = gk.team === 'home' ? 1 : -1;

    if (st.wrongFootTimer > 0) {
      st.wrongFootTimer = Math.max(0, st.wrongFootTimer - dt);
      if (st.wrongFootTimer === 0) st.wrongFootOffset = 0;
    }

    if (gk.diveTimer > 0) {
      gk.diveTimer = Math.max(0, gk.diveTimer - dt);
    }

    // If GK already owns the ball, prepare quick distribution
    if (ball.ownerId === gk.id) {
      gk.vx *= 0.85;
      gk.vz *= 0.85;
      gk.facing = dirToPitch === 1 ? 0 : Math.PI;
      return { saved: false, isRayaDecisiveSave: false, caughtCleanly: false };
    }

    const ballSpeed = Math.hypot(ball.vx, ball.vz);
    const movingTowardGoal =
      (gk.team === 'home' && ball.vx < -3.5) || (gk.team === 'away' && ball.vx > 3.5);
    const distToGoal = Math.abs(ball.x - ownGoalX);

    // Base goalkeeper positioning (tracking ball Z within goal frame)
    const desiredX = ownGoalX + dirToPitch * Math.min(4.8, 1.8 + Math.max(0, (35 - distToGoal) * 0.08));
    let desiredZ = Math.max(-GOAL_HALF_WIDTH + 0.5, Math.min(GOAL_HALF_WIDTH - 0.5, ball.z * 0.42));

    // Predict incoming shot intercept!
    if (phase === 'playing' && ball.ownerId === null && movingTowardGoal && distToGoal < 38) {
      const timeToLine = (desiredX - ball.x) / ball.vx;
      if (timeToLine > 0 && timeToLine < 2.2) {
        const predictedZ = ball.z + ball.vz * timeToLine;
        const predictedY = Math.max(0.25, ball.y + ball.vy * timeToLine - 0.5 * GRAVITY * timeToLine * timeToLine);

        // New shot detected -> start reaction delay (Raya = 10ms, Normal = 160ms)
        if (ball.lastTouchTime > st.lastShotTimestamp + 0.05) {
          st.lastShotTimestamp = ball.lastTouchTime;
          st.reactionTimer = isRaya ? RAYA_REACTION_SEC : NORMAL_GK_REACTION_SEC;
          st.diving = false;
        }

        if (st.reactionTimer > 0) {
          st.reactionTimer = Math.max(0, st.reactionTimer - dt);
        } else {
          // Raya counter-play: only wobbles save angle slightly on Q+A cross/wrong-foot!
          const wobble = isRaya
            ? (ball.lastKickWasQA || st.wrongFootTimer > 0 ? st.wrongFootOffset : 0)
            : (Math.random() - 0.5) * 0.45;

          const clampedTargetZ = Math.max(
            -GOAL_HALF_WIDTH - 0.3,
            Math.min(GOAL_HALF_WIDTH + 0.3, predictedZ + wobble)
          );
          desiredZ = clampedTargetZ;
          st.targetZ = clampedTargetZ;
          st.targetY = predictedY;

          // Trigger flying dive when shot is fast & near!
          if (timeToLine < 0.55 && Math.abs(predictedZ - gk.z) > 0.75 && gk.diveTimer <= 0 && ballSpeed > 11) {
            gk.diveTimer = 0.58;
            gk.diveDir = predictedZ > gk.z ? 1 : -1;
            st.diving = true;
          }
        }
      }
    }

    // Move GK (Raya gets explosive overclock agility!)
    const reflexFactor = (gk.data.gkReflex ?? 84) / 88;
    const gkMoveSpeed = (isRaya ? 11.8 : 7.8) * reflexFactor * (gk.diveTimer > 0 ? 1.28 : 1.0);
    const dx = desiredX - gk.x;
    const dz = desiredZ - gk.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.08) {
      const step = Math.min(d, gkMoveSpeed * dt);
      gk.vx = (dx / d) * (step / dt);
      gk.vz = (dz / d) * (step / dt);
      gk.x += (dx / d) * step;
      gk.z += (dz / d) * step;
      gk.runPhase += dt * 10;
    } else {
      gk.vx *= 0.6;
      gk.vz *= 0.6;
    }
    gk.facing = Math.atan2(ball.z - gk.z, ball.x - gk.x);

    // Check actual save collision!
    if (phase === 'playing' && ball.ownerId === null && ball.lastTouchTeam !== null) {
      const reachXZ = isRaya ? (gk.diveTimer > 0 ? 1.95 : 1.38) : (gk.diveTimer > 0 ? 1.48 : 1.08);
      const reachY = isRaya ? 2.55 : 2.28;

      const distXZ = Math.hypot(ball.x - gk.x, ball.z - gk.z);
      if (distXZ < reachXZ && ball.y < reachY) {
        // Ignore if GK just kicked it
        if (ball.lastTouchPlayerId === gk.id && now - ball.lastTouchTime < 0.3) {
          return { saved: false, isRayaDecisiveSave: false, caughtCleanly: false };
        }

        const isShotByOpponent = ball.lastTouchTeam !== gk.team && ballSpeed > 10.5;
        // If Q+A wrong-footed Raya AND ball is in extreme corner, give attackers a fair window!
        if (isRaya && (ball.lastKickWasQA || st.wrongFootTimer > 0) && distXZ > 1.28 && ballSpeed > 15) {
          return { saved: false, isRayaDecisiveSave: false, caughtCleanly: false };
        }

        const isRayaDecisiveSave = isRaya && isShotByOpponent && (ballSpeed > 13.5 || gk.diveTimer > 0);

        if (ballSpeed > 15 || gk.diveTimer > 0) {
          // Dramatic diving parry away from goal!
          ball.vx = dirToPitch * (8 + Math.random() * 5);
          ball.vz = (ball.z >= 0 ? 1 : -1) * (6 + Math.random() * 5);
          ball.vy = 3.8 + Math.random() * 2.2;
          ball.ownerId = null;
          ball.lastTouchTeam = gk.team;
          ball.lastTouchPlayerId = gk.id;
          ball.lastTouchTime = now;
          ball.touchesSinceRestart += 1;
          ball.secondBallBoostTimer = 1.6;
          return { saved: true, isRayaDecisiveSave, caughtCleanly: false };
        } else {
          // Clean catch!
          return { saved: true, isRayaDecisiveSave, caughtCleanly: true };
        }
      }
    }

    return { saved: false, isRayaDecisiveSave: false, caughtCleanly: false };
  }

  /**
   * Computes AI movement & decisions for any field player (non-human, teammates, or Ghost AI!).
   */
  decideFieldPlayer(
    p: PlayerSim,
    allPlayers: PlayerSim[],
    ball: BallSim,
    formation: [number, number, number],
    synergy: TeamSynergy,
    offsideTrapActive: boolean,
    highPressActive: boolean,
    difficulty: 'easy' | 'normal' | 'hard',
    dt: number,
    now: number,
    isGhostControlled = false
  ): AIDecision {
    const dir = p.team === 'home' ? 1 : -1;
    const oppGoalX = dir * HALF_LENGTH;
    const teamHasBall = ball.lastTouchTeam === p.team && ball.ownerId !== null &&
      allPlayers.find((x) => x.id === ball.ownerId)?.team === p.team;
    const isOwner = ball.ownerId === p.id;

    // Cooldown decrement
    const cd = Math.max(0, (this.aiActionCooldown.get(p.id) ?? 0) - dt);
    this.aiActionCooldown.set(p.id, cd);

    // 1. If this AI player OWNS the ball -> attack / pass / cross / shoot!
    if (isOwner) {
      const distToGoal = Math.hypot(oppGoalX - p.x, 0 - p.z);
      const diffMult = difficulty === 'hard' ? 1.15 : difficulty === 'easy' ? 0.8 : 1.0;

      // Shoot when within range
      if (distToGoal < 24 && cd <= 0 && (Math.abs(p.z) < 16 || distToGoal < 15)) {
        this.aiActionCooldown.set(p.id, 0.75);
        return {
          moveX: dir,
          moveZ: -Math.sign(p.z) * 0.25,
          sprint: false,
          action: 'shoot',
          power: Math.min(0.95, 0.52 + (distToGoal / 32) * 0.42 * diffMult)
        };
      }

      // Cross from wide wing
      if (Math.abs(p.x - oppGoalX) < 18 && Math.abs(p.z) > 15 && cd <= 0) {
        this.aiActionCooldown.set(p.id, 0.9);
        return {
          moveX: dir * 0.4,
          moveZ: -Math.sign(p.z),
          sprint: false,
          action: 'lob',
          power: 0.68
        };
      }

      // Check pressure from nearest opponent
      let nearestOppDist = 99;
      for (const o of allPlayers) {
        if (o.team === p.team || o.sentOff) continue;
        const d = Math.hypot(o.x - p.x, o.z - p.z);
        if (d < nearestOppDist) nearestOppDist = d;
      }

      if ((nearestOppDist < 4.5 || Math.random() < (isGhostControlled ? 0.04 : 0.025)) && cd <= 0) {
        // Find forward open teammate
        const mates = allPlayers.filter(
          (m) =>
            m.team === p.team &&
            m.id !== p.id &&
            !m.sentOff &&
            m.data.role !== 'GK' &&
            (m.x - p.x) * dir > -4
        );
        if (mates.length > 0) {
          this.aiActionCooldown.set(p.id, 0.65);
          const pick = mates[Math.floor(Math.random() * mates.length)];
          const dx = pick.x - p.x;
          const dz = pick.z - p.z;
          const dist = Math.max(0.1, Math.hypot(dx, dz));
          const useThrough = (pick.x - p.x) * dir > 8 && Math.random() < 0.4;
          return {
            moveX: dx / dist,
            moveZ: dz / dist,
            sprint: false,
            action: useThrough ? 'through' : 'pass',
            power: 0.55
          };
        }
      }

      // Dribble toward opponent goal while weaving subtly around defenders
      const toGoalX = oppGoalX - p.x;
      const toGoalZ = (Math.abs(p.z) > 14 ? -p.z * 0.35 : Math.sin(now * 2 + p.slotIndex) * 4) - p.z;
      const len = Math.max(0.1, Math.hypot(toGoalX, toGoalZ));
      return {
        moveX: toGoalX / len,
        moveZ: toGoalZ / len,
        sprint: p.stamina > 32 && nearestOppDist > 3.5
      };
    }

    // 2. Manual Q Penetration Run!
    if (p.manualRunTimer > 0) {
      const targetX = Math.max(-HALF_LENGTH + 4, Math.min(HALF_LENGTH - 4, p.x + dir * 16));
      const targetZ = p.z * 0.72;
      const dx = targetX - p.x;
      const dz = targetZ - p.z;
      const d = Math.max(0.1, Math.hypot(dx, dz));
      return { moveX: dx / d, moveZ: dz / d, sprint: true };
    }

    // 3. Determine if this player is the closest teammate to press the ball (or rush second ball!)
    let myDist = Math.hypot(ball.x - p.x, ball.z - p.z);
    let closerCount = 0;
    for (const mate of allPlayers) {
      if (mate.team !== p.team || mate.id === p.id || mate.sentOff || mate.data.role === 'GK') continue;
      if (Math.hypot(ball.x - mate.x, ball.z - mate.z) < myDist) closerCount++;
    }

    const rushLimit = ball.secondBallBoostTimer > 0 ? 2 : highPressActive ? 2 : 1;
    if (!teamHasBall && closerCount < rushLimit && (myDist < 26 || ball.secondBallBoostTimer > 0)) {
      const dx = ball.x - p.x;
      const dz = ball.z - p.z;
      const d = Math.max(0.1, Math.hypot(dx, dz));
      // Attempt tackle if close to opponent ball carrier
      const tryTackle =
        ball.ownerId !== null &&
        d < 2.2 &&
        cd <= 0 &&
        Math.random() < (difficulty === 'hard' ? 0.06 : 0.032);
      if (tryTackle) this.aiActionCooldown.set(p.id, 1.4);
      return {
        moveX: dx / d,
        moveZ: dz / d,
        sprint: d > 4.5 || ball.secondBallBoostTimer > 0,
        action: tryTackle ? 'tackle' : undefined
      };
    }

    // 4. Tactical Formation Movement + Offside Trap + High Press + Synergy +2% Positioning!
    const base = this.getFormationCoords(p.slotIndex, formation, p.team);
    const ballShiftX = ball.x * 0.48;
    const ballShiftZ = ball.z * 0.34;
    const synergyMult = 1 + synergy.positionBonus; // +2% sharper positioning!

    let tx = base.x + ballShiftX * synergyMult;
    let tz = base.z + ballShiftZ * 0.85;

    // Attacking push when team has ball
    if (teamHasBall) {
      tx += dir * (p.data.role === 'FW' ? 11 : p.data.role === 'MF' ? 7 : 4);
    } else {
      tx -= dir * (p.data.role === 'DF' ? 5 : 3);
    }

    // Shift Key: Offside Trap (All defenders surge forward in unison!)
    if (offsideTrapActive && !teamHasBall && p.data.role === 'DF') {
      tx += dir * 9.5;
    }

    // Added-time trailing team High Press!
    if (highPressActive) {
      tx += dir * 13.5;
    }

    // Keep within pitch boundaries
    tx = Math.max(-HALF_LENGTH + 4, Math.min(HALF_LENGTH - 4, tx));
    tz = Math.max(-HALF_WIDTH + 3, Math.min(HALF_WIDTH - 3, tz));

    const dx = tx - p.x;
    const dz = tz - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.1) {
      return { moveX: 0, moveZ: 0, sprint: false };
    }

    return {
      moveX: dx / dist,
      moveZ: dz / dist,
      sprint: dist > 11 || offsideTrapActive || highPressActive
    };
  }

  getPlayerMoveSpeed(p: PlayerSim, sprint: boolean, hasBall: boolean): number {
    const paceFactor = 0.84 + (p.data.pace / 100) * 0.32;
    // Overpace NEVER stops the player; only subtly tapers top sprint burst while adding error penalties
    const overpaceFactor = p.overpace ? 0.93 : 1.0;
    let spd = BASE_RUN_SPEED * paceFactor * overpaceFactor;
    if (sprint && p.stamina > 2) {
      spd *= SPRINT_MULTIPLIER;
    }
    if (hasBall) {
      spd *= 0.91 + (p.data.dribbling / 1000);
    }
    return spd;
  }
}

