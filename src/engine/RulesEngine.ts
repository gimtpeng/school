import { ADVANTAGE_DURATION, HALF_LENGTH } from './Constants';
import type {
  BackpassMistakeFreq,
  BallSim,
  PlayerSim,
  RefereeSim,
  TeamSide,
  Vec3
} from '../types/game';

export interface OffsideSnapshot {
  passerTeam: TeamSide;
  defenderLineX: number;
  flaggedPlayerIds: Map<string, number>; // playerId -> attackerX at moment of pass
  createdTime: number;
}

export class RulesEngine {
  private pendingOffside: OffsideSnapshot | null = null;
  private injuryStoppagePoints = 0; // accumulates from VAR, subs, handballs, fouls, goals
  private addedMinutesDisplayed = 0;
  private addedSecondsReal = 0;
  private addedTimeComputedForHalf = 0;

  // Track if current restart is an Indirect Free Kick (IFK)
  isIndirectFreeKickActive = false;

  resetMatch(): void {
    this.pendingOffside = null;
    this.injuryStoppagePoints = 0;
    this.addedMinutesDisplayed = 0;
    this.addedSecondsReal = 0;
    this.addedTimeComputedForHalf = 0;
    this.isIndirectFreeKickActive = false;
  }

  resetHalf(): void {
    this.pendingOffside = null;
    this.injuryStoppagePoints = 0;
    this.addedMinutesDisplayed = 0;
    this.addedSecondsReal = 0;
    this.isIndirectFreeKickActive = false;
  }

  clearOffside(): void {
    this.pendingOffside = null;
  }

  addStoppage(kind: 'var' | 'sub' | 'foul' | 'handball' | 'goal'): void {
    const weights: Record<typeof kind, number> = {
      var: 1.0,
      sub: 0.7,
      foul: 0.45,
      handball: 0.85,
      goal: 0.6
    };
    this.injuryStoppagePoints += weights[kind];
  }

  /**
   * Computes 1~3 minutes displayed added time based on stoppage accumulation,
   * scaled cleanly to short classroom matches (8~18 real seconds).
   */
  computeAddedTime(half: 1 | 2, halfDurationSec: number): { minutes: number; realSeconds: number } {
    if (this.addedTimeComputedForHalf === half && this.addedMinutesDisplayed > 0) {
      return { minutes: this.addedMinutesDisplayed, realSeconds: this.addedSecondsReal };
    }
    this.addedTimeComputedForHalf = half;
    const mins = Math.max(1, Math.min(3, Math.round(1 + this.injuryStoppagePoints * 0.48)));
    this.addedMinutesDisplayed = mins;
    // Scale proportionally to halfDurationSec (e.g. 90s half -> 6s per added min = 6~18s)
    this.addedSecondsReal = Math.max(5, Math.round((halfDurationSec / 45) * mins * 3.2));
    return { minutes: this.addedMinutesDisplayed, realSeconds: this.addedSecondsReal };
  }

  getAddedMinutes(): number {
    return this.addedMinutesDisplayed;
  }

  /**
   * Snapshot offside positions at the exact moment a teammate passes / through-balls / lobs.
   */
  recordPassForOffside(passer: PlayerSim, ball: BallSim, players: PlayerSim[], now: number): void {
    const team = passer.team;
    const attackDir = team === 'home' ? 1 : -1;

    // Collect opponents sorted by proximity to their own goal (2nd-last defender sets offside line)
    const opponents = players
      .filter((p) => p.team !== team && !p.sentOff)
      .sort((a, b) => (attackDir === 1 ? b.x - a.x : a.x - b.x));

    const secondLastDef = opponents[1] ?? opponents[0];
    if (!secondLastDef) return;

    const lineX = secondLastDef.x;
    const flagged = new Map<string, number>();

    for (const mate of players) {
      if (mate.team !== team || mate.id === passer.id || mate.sentOff) continue;
      // Must be in opponent half
      const inOppHalf = attackDir === 1 ? mate.x > 0.5 : mate.x < -0.5;
      if (!inOppHalf) continue;

      const aheadOfBall = attackDir === 1 ? mate.x > ball.x + 0.45 : mate.x < ball.x - 0.45;
      const aheadOfDef = attackDir === 1 ? mate.x > lineX + 0.55 : mate.x < lineX - 0.55;
      if (aheadOfBall && aheadOfDef) {
        flagged.set(mate.id, mate.x);
      }
    }

    if (flagged.size > 0) {
      this.pendingOffside = {
        passerTeam: team,
        defenderLineX: lineX,
        flaggedPlayerIds: flagged,
        createdTime: now
      };
    } else {
      this.pendingOffside = null;
    }
  }

  /**
   * Called when a player receives/touches the ball. Returns VAR offside info if offside!
   */
  checkOffsideOnReceive(
    receiver: PlayerSim,
    now: number
  ): { defenderX: number; attackerX: number } | null {
    if (!this.pendingOffside) return null;
    if (now - this.pendingOffside.createdTime > 4.5) {
      this.pendingOffside = null;
      return null;
    }

    // If opponent intercepts, offside resets
    if (receiver.team !== this.pendingOffside.passerTeam) {
      this.pendingOffside = null;
      return null;
    }

    const attackerX = this.pendingOffside.flaggedPlayerIds.get(receiver.id);
    if (attackerX !== undefined) {
      const res = { defenderX: this.pendingOffside.defenderLineX, attackerX };
      this.pendingOffside = null;
      return res;
    }

    // Legal teammate received it -> clear
    this.pendingOffside = null;
    return null;
  }

  /**
   * Evaluates whether a GK accidentally handles an intentional teammate backpass.
   */
  shouldTriggerBackpassMistake(
    gk: PlayerSim,
    ball: BallSim,
    freq: BackpassMistakeFreq
  ): boolean {
    if (freq === 'off') return false;
    if (!ball.lastKickIntentionalPass) return false;
    if (ball.lastTouchTeam !== gk.team) return false;
    if (ball.lastTouchPlayerId === gk.id) return false;

    const prob = freq === 'slightly_high' ? 0.22 : 0.05; // default very_low = 5%
    return Math.random() < prob;
  }

  /**
   * Indirect Free Kick (IFK) direct goal validation:
   * Must be touched by at least 2 players (kicker + another player) to count as a goal!
   */
  isGoalValidUnderIFK(ball: BallSim): boolean {
    if (!this.isIndirectFreeKickActive) return true;
    return ball.touchesSinceRestart >= 2;
  }

  /**
   * Advantage rule helper: starts a 2.5s advantage window instead of immediately stopping play.
   */
  startAdvantage(
    referee: RefereeSim,
    benefitingTeam: TeamSide,
    foulPos: Vec3,
    offenderId: string
  ): void {
    referee.advantageTeam = benefitingTeam;
    referee.advantageTimer = ADVANTAGE_DURATION;
    referee.advantageFoulPos = { ...foulPos };
    referee.advantageFoulPlayerId = offenderId;
  }

  /**
   * Places white vanishing spray at the free kick spot & wall line.
   */
  applyVanishingSpray(referee: RefereeSim, spot: Vec3, attackTeam: TeamSide): void {
    const goalX = attackTeam === 'home' ? HALF_LENGTH : -HALF_LENGTH;
    const dx = goalX - spot.x;
    const dz = -spot.z;
    const dist = Math.max(1, Math.hypot(dx, dz));
    const wallDist = Math.min(9.15, dist * 0.65);

    referee.sprayPos = { x: spot.x, y: 0.05, z: spot.z };
    referee.sprayWallPos = {
      x: spot.x + (dx / dist) * wallDist,
      y: 0.05,
      z: spot.z + (dz / dist) * wallDist
    };
    referee.sprayTimer = 11.0;
  }

  /**
   * Issues a yellow or red card; 2nd yellow automatically becomes red!
   */
  issueCard(
    player: PlayerSim,
    referee: RefereeSim,
    requested: 'yellow' | 'red'
  ): { finalCard: 'yellow' | 'red'; secondYellow: boolean } {
    if (requested === 'red') {
      player.sentOff = true;
      referee.cardRaised = 'red';
      referee.cardTimer = 2.6;
      return { finalCard: 'red', secondYellow: false };
    }
    player.yellowCards += 1;
    if (player.yellowCards >= 2) {
      player.sentOff = true;
      referee.cardRaised = 'red';
      referee.cardTimer = 2.8;
      return { finalCard: 'red', secondYellow: true };
    }
    referee.cardRaised = 'yellow';
    referee.cardTimer = 2.2;
    return { finalCard: 'yellow', secondYellow: false };
  }
}

