import {
  BALL_AIR_DRAG,
  BALL_BOUNCE,
  BALL_GROUND_FRICTION,
  BALL_RADIUS,
  BALL_RAIN_FRICTION,
  GOAL_DEPTH,
  GOAL_HALF_WIDTH,
  GOAL_HEIGHT,
  GRAVITY,
  HALF_LENGTH,
  HALF_WIDTH,
  HAND_SPHERE_RADIUS,
  PENALTY_AREA_HALF_W,
  PENALTY_AREA_LENGTH,
  POST_RADIUS
} from './Constants';
import type {
  BallSim,
  PlayerSim,
  RefereeStrictness,
  TeamSide,
  Vec3,
  WeatherPreset
} from '../types/game';

export interface BallStepResult {
  scoredBy: TeamSide | null;
  woodworkHitBy: TeamSide | null;
  outOfBounds: {
    kind: 'touchline' | 'goalline';
    x: number;
    z: number;
    side: TeamSide; // which end for goalline
  } | null;
}

export interface HandballHit {
  player: PlayerSim;
  pos: Vec3;
  inPenaltyBox: boolean;
  isDogso: boolean;
}

export function createInitialBall(): BallSim {
  return {
    x: 0,
    y: BALL_RADIUS,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    spinX: 0,
    spinY: 0,
    spinZ: 0,
    ownerId: null,
    lastTouchTeam: null,
    lastTouchPlayerId: null,
    lastTouchTime: -10,
    lastKickPos: { x: 0, y: BALL_RADIUS, z: 0 },
    lastKickIntentionalPass: false,
    lastKickWasQA: false,
    lastKickWasDeadball: false,
    touchesSinceRestart: 0,
    woodworkHitCooldown: 0,
    secondBallBoostTimer: 0
  };
}

export function stepBallPhysics(
  ball: BallSim,
  dt: number,
  weather: WeatherPreset,
  allowOutOfBounds: boolean
): BallStepResult {
  const result: BallStepResult = {
    scoredBy: null,
    woodworkHitBy: null,
    outOfBounds: null
  };

  if (ball.woodworkHitCooldown > 0) ball.woodworkHitCooldown = Math.max(0, ball.woodworkHitCooldown - dt);
  if (ball.secondBallBoostTimer > 0) ball.secondBallBoostTimer = Math.max(0, ball.secondBallBoostTimer - dt);

  // Owned ball stays glued cleanly at dribbler's feet (positioned by MatchEngine)
  if (ball.ownerId !== null) {
    return result;
  }

  // Sub-step super cannonball rockets (up to 110 m/s) at 6x rate (360Hz) so zero tunneling ever occurs!
  const speed3D = Math.hypot(ball.vx, ball.vy, ball.vz);
  const subSteps = speed3D > 20 ? 6 : 1;
  const subDt = dt / subSteps;
  const groundFriction = Math.pow(weather === 'rain' ? BALL_RAIN_FRICTION : BALL_GROUND_FRICTION, 1 / subSteps);
  const airDrag = Math.pow(BALL_AIR_DRAG, 1 / subSteps);
  const spinDecay = Math.pow(0.985, 1 / subSteps);

  for (let step = 0; step < subSteps; step++) {
    // Gravity + Magnus Topspin Dip (ball.spinX dips curled free kicks cleanly over the wall & under the crossbar!)
    ball.vy -= (GRAVITY + Math.max(0, ball.spinX)) * subDt;
    if (Math.abs(ball.spinY) > 0.01) {
      const speedXZ = Math.hypot(ball.vx, ball.vz);
      if (speedXZ > 1.0) {
        const nx = -ball.vz / speedXZ;
        const nz = ball.vx / speedXZ;
        ball.vx += nx * ball.spinY * subDt * 4.2;
        ball.vz += nz * ball.spinY * subDt * 4.2;
      }
      ball.spinY *= spinDecay;
    }

    // Integrate position (keep previous X for swept woodwork collision!)
    const prevX = ball.x;
    ball.x += ball.vx * subDt;
    ball.y += ball.vy * subDt;
    ball.z += ball.vz * subDt;

    // Ground bounce & friction (Rain increases rolling resistance!)
    if (ball.y <= BALL_RADIUS) {
      ball.y = BALL_RADIUS;
      ball.spinX = 0;
      if (ball.vy < -1.3) {
        ball.vy = -ball.vy * BALL_BOUNCE;
      } else {
        ball.vy = 0;
      }
      ball.vx *= groundFriction;
      ball.vz *= groundFriction;
    } else {
      ball.vx *= airDrag;
      ball.vz *= airDrag;
    }

    // 1. Check Goal Line FIRST when ball is cleanly inside the goal frame (never bounces out!)
    const inGoalMouthZ = Math.abs(ball.z) < GOAL_HALF_WIDTH - 0.14;
    const underCrossbar = ball.y < GOAL_HEIGHT - 0.10;

    if (allowOutOfBounds && ball.x > HALF_LENGTH + BALL_RADIUS * 0.35 && inGoalMouthZ && underCrossbar) {
      result.scoredBy = 'home'; // Home attacks +X
      ball.x = Math.min(ball.x, HALF_LENGTH + GOAL_DEPTH - BALL_RADIUS - 0.15);
      ball.vx = Math.min(ball.vx * 0.18, 2.2);
      ball.vz *= 0.18;
      ball.vy = Math.min(ball.vy * 0.25, 0.5);
      return result;
    }
    if (allowOutOfBounds && ball.x < -(HALF_LENGTH + BALL_RADIUS * 0.35) && inGoalMouthZ && underCrossbar) {
      result.scoredBy = 'away'; // Away attacks -X
      ball.x = Math.max(ball.x, -(HALF_LENGTH + GOAL_DEPTH - BALL_RADIUS - 0.15));
      ball.vx = Math.max(ball.vx * 0.18, -2.2);
      ball.vz *= 0.18;
      ball.vy = Math.min(ball.vy * 0.25, 0.5);
      return result;
    }

    // During goal celebration (allowOutOfBounds = false), keep scored ball softly trapped inside the goal net!
    if (!allowOutOfBounds && Math.abs(ball.x) > HALF_LENGTH - 0.1 && Math.abs(ball.z) < GOAL_HALF_WIDTH) {
      const sign = Math.sign(ball.x);
      ball.x = sign * Math.max(HALF_LENGTH + 0.5, Math.min(HALF_LENGTH + GOAL_DEPTH - 0.35, Math.abs(ball.x)));
      ball.z = Math.max(-(GOAL_HALF_WIDTH - 0.35), Math.min(GOAL_HALF_WIDTH - 0.35, ball.z));
      ball.vx *= 0.72;
      ball.vz *= 0.72;
      continue;
    }

    // 2. Woodwork (Goal Posts & Crossbar) — tight realistic hitbox (only OUTER frame rebounds out;
    // inner-edge grazes deflect INTO the goal instead of bouncing back out onto the pitch!)
    if (allowOutOfBounds && ball.woodworkHitCooldown <= 0) {
      for (const sign of [-1, 1]) {
        const gx = sign * HALF_LENGTH;
        const crossedPlane = (prevX - gx) * (ball.x - gx) <= 0;
        if (!crossedPlane && Math.abs(ball.x - gx) > 0.7) continue;

        const hitDist = POST_RADIUS + 0.08; // Crisp 0.17m frame hitbox (no giant invisible wall!)
        const incomingSide = prevX < gx ? -1 : 1;

        // Left & Right vertical posts (only outer graze rebounds; inside post goes in!)
        for (const pz of [-GOAL_HALF_WIDTH, GOAL_HALF_WIDTH]) {
          if (ball.y <= GOAL_HEIGHT + 0.12) {
            const dx = ball.x - gx;
            const dz = ball.z - pz;
            const d = Math.hypot(dx, dz);
            const sweptHit = crossedPlane && Math.abs(ball.z - pz) < hitDist;
            if ((d < hitDist || sweptHit) && Math.abs(ball.z) >= GOAL_HALF_WIDTH - 0.14) {
              const nx = sweptHit ? incomingSide : (d > 0.0001 ? dx / d : incomingSide);
              const nz = sweptHit ? Math.sign(ball.z - pz || 1) * 0.35 : (d > 0.0001 ? dz / d : 0);
              const nLen = Math.hypot(nx, nz) || 1;
              const unx = nx / nLen;
              const unz = nz / nLen;
              ball.x = gx + unx * hitDist;
              ball.z = pz + unz * hitDist;
              const dot = ball.vx * unx + ball.vz * unz;
              if (dot < 0 || sweptHit) {
                const effDot = Math.min(dot, -Math.abs(ball.vx) * 0.7);
                ball.vx = (ball.vx - 2 * effDot * unx) * 0.55;
                ball.vz = (ball.vz - 2 * effDot * unz) * 0.55;
                ball.vy = Math.max(ball.vy, 1.8);
                ball.woodworkHitCooldown = 0.35;
                ball.secondBallBoostTimer = 2.6;
                result.woodworkHitBy = sign === 1 ? 'home' : 'away';
              }
            }
          }
        }

        // Horizontal crossbar (only top/outer crossbar rebounds; underside goes in!)
        if (Math.abs(ball.z) <= GOAL_HALF_WIDTH + 0.12) {
          const dx = ball.x - gx;
          const dy = ball.y - GOAL_HEIGHT;
          const d = Math.hypot(dx, dy);
          const sweptHit = crossedPlane && Math.abs(dy) < hitDist;
          if ((d < hitDist || sweptHit) && ball.y >= GOAL_HEIGHT - 0.10) {
            const nx = sweptHit ? incomingSide : (d > 0.0001 ? dx / d : incomingSide);
            const ny = sweptHit ? 0.55 : (d > 0.0001 ? dy / d : 0.45);
            const nLen = Math.hypot(nx, ny) || 1;
            const unx = nx / nLen;
            const uny = ny / nLen;
            ball.x = gx + unx * hitDist;
            ball.y = GOAL_HEIGHT + uny * hitDist;
            const dot = ball.vx * unx + ball.vy * uny;
            if (dot < 0 || sweptHit) {
              const effDot = Math.min(dot, -Math.abs(ball.vx) * 0.7);
              ball.vx = (ball.vx - 2 * effDot * unx) * 0.58;
              ball.vy = (ball.vy - 2 * effDot * uny) * 0.58;
              ball.woodworkHitCooldown = 0.35;
              ball.secondBallBoostTimer = 2.6;
              result.woodworkHitBy = sign === 1 ? 'home' : 'away';
            }
          }
        }
      }
    }

    // Out-of-bounds checks
    if (allowOutOfBounds) {
      if (Math.abs(ball.z) > HALF_WIDTH + BALL_RADIUS * 1.4) {
        result.outOfBounds = {
          kind: 'touchline',
          x: Math.max(-HALF_LENGTH + 1, Math.min(HALF_LENGTH - 1, ball.x)),
          z: Math.sign(ball.z) * HALF_WIDTH,
          side: ball.x >= 0 ? 'away' : 'home'
        };
        return result;
      }
      if (Math.abs(ball.x) > HALF_LENGTH + BALL_RADIUS * 1.4) {
        result.outOfBounds = {
          kind: 'goalline',
          x: Math.sign(ball.x) * HALF_LENGTH,
          z: ball.z,
          side: ball.x > 0 ? 'away' : 'home' // defending end
        };
        return result;
      }
    } else {
      ball.x = Math.max(-(HALF_LENGTH + GOAL_DEPTH), Math.min(HALF_LENGTH + GOAL_DEPTH, ball.x));
      ball.z = Math.max(-(HALF_WIDTH + 3), Math.min(HALF_WIDTH + 3, ball.z));
    }
  }

  return result;
}

/**
 * Checks field players' separated 3D left/right arm & hand spheres against an airborne ball.
 * Handles natural tucked-arm exceptions, close-range reflex contact exceptions,
 * penalty-box PK vs outside DFK, and DOGSO card detection.
 */
export function checkHandballCollision(
  ball: BallSim,
  players: PlayerSim[],
  elapsed: number,
  strictness: RefereeStrictness
): HandballHit | null {
  if (ball.ownerId !== null) return null;
  if (ball.y < 0.42 || ball.y > 2.3) return null;
  const ballSpeed = Math.hypot(ball.vx, ball.vy, ball.vz);
  if (ballSpeed < 4.5) return null;

  // Arm extension threshold depends on referee strictness option
  const minUnnaturalArm = strictness === 'lenient' ? 0.52 : strictness === 'strict' ? 0.16 : 0.30;
  const reflexDist = strictness === 'lenient' ? 3.2 : strictness === 'strict' ? 1.2 : 2.2;
  const reflexTime = strictness === 'lenient' ? 0.24 : strictness === 'strict' ? 0.10 : 0.17;

  const distFromKick = Math.hypot(
    ball.x - ball.lastKickPos.x,
    ball.z - ball.lastKickPos.z
  );
  const timeSinceKick = elapsed - ball.lastTouchTime;

  for (const p of players) {
    if (p.sentOff || p.data.role === 'GK') continue;
    // Ignore kicking player right after kicking
    if (p.id === ball.lastTouchPlayerId && timeSinceKick < 0.25) continue;

    // Check both separated hand spheres!
    const hands = [p.leftHandWorld, p.rightHandWorld];
    for (const h of hands) {
      const dist = Math.hypot(ball.x - h.x, ball.y - h.y, ball.z - h.z);
      if (dist > BALL_RADIUS + HAND_SPHERE_RADIUS) continue;

      // Determine if ball was heading toward this player's own goal (DOGSO check)
      const ownGoalX = p.team === 'home' ? -HALF_LENGTH : HALF_LENGTH;
      const movingTowardOwnGoal = (ownGoalX - ball.x) * ball.vx > 0;
      const inOwnPenaltyBox =
        Math.abs(p.x - ownGoalX) <= PENALTY_AREA_LENGTH &&
        Math.abs(p.z) <= PENALTY_AREA_HALF_W;

      const isGoalDirectThreat =
        movingTowardOwnGoal &&
        inOwnPenaltyBox &&
        Math.abs(ball.z) < GOAL_HALF_WIDTH + 1.8 &&
        ballSpeed > 11;

      // Exception 1: natural arm tucked close to body (unless direct goal-line block)
      if (p.armRaise < minUnnaturalArm && !isGoalDirectThreat) {
        return null;
      }

      // Exception 2: close-range reflex shot (unless strict AND direct goal threat)
      if (distFromKick < reflexDist && timeSinceKick < reflexTime && !isGoalDirectThreat) {
        return null;
      }

      // Deflect ball off hand physically
      ball.vx = -ball.vx * 0.35 + (Math.random() - 0.5) * 2;
      ball.vz = -ball.vz * 0.35 + (Math.random() - 0.5) * 2;
      ball.vy = Math.max(1.5, ball.vy * 0.4);

      return {
        player: p,
        pos: { x: h.x, y: h.y, z: h.z },
        inPenaltyBox: inOwnPenaltyBox,
        isDogso: isGoalDirectThreat
      };
    }
  }

  return null;
}

export function isInsidePenaltyBox(x: number, z: number, defendingSide: TeamSide): boolean {
  const gx = defendingSide === 'home' ? -HALF_LENGTH : HALF_LENGTH;
  return Math.abs(x - gx) <= PENALTY_AREA_LENGTH && Math.abs(z) <= PENALTY_AREA_HALF_W;
}

