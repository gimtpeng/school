import { REPLAY_MAX_FRAMES } from './Constants';
import type {
  BallSim,
  PlayerSim,
  RefereeSim,
  ReplayContext,
  ReplayFrame,
  ReplayReason,
  Vec3
} from '../types/game';

export class ReplayBuffer {
  private buffer: ReplayFrame[] = [];
  private tickParity = 0;

  clear(): void {
    this.buffer = [];
    this.tickParity = 0;
  }

  /**
   * Captures at 30Hz (every 2nd 60Hz sim tick) into a compact ring buffer (~2.3s).
   */
  capture(time: number, ball: BallSim, players: PlayerSim[], referee: RefereeSim): void {
    this.tickParity = (this.tickParity + 1) & 1;
    if (this.tickParity !== 0) return;

    const frame: ReplayFrame = {
      time,
      ballX: ball.x,
      ballY: ball.y,
      ballZ: ball.z,
      players: players.map((p) => ({
        id: p.id,
        team: p.team,
        x: p.x,
        y: p.y + p.wallJumpY,
        z: p.z,
        facing: p.facing,
        runPhase: p.runPhase,
        kickAnim: p.kickAnim,
        diveTimer: p.diveTimer,
        diveDir: p.diveDir,
        tackleTimer: p.tackleTimer,
        armRaise: p.armRaise,
        sentOff: p.sentOff
      })),
      refX: referee.x,
      refZ: referee.z,
      refFacing: referee.facing
    };

    this.buffer.push(frame);
    if (this.buffer.length > REPLAY_MAX_FRAMES) {
      this.buffer.shift();
    }
  }

  buildReplay(
    reason: ReplayReason,
    title: string,
    subtitle: string,
    focusPos: Vec3,
    extras?: {
      offsideDefenderX?: number;
      offsideAttackerX?: number;
      handballPos?: Vec3;
    }
  ): ReplayContext | null {
    if (this.buffer.length < 10) return null;
    // Take up to last 60 frames (~2.0 seconds)
    const slice = this.buffer.slice(-60);
    return {
      reason,
      title,
      subtitle,
      frames: slice,
      playbackIndex: 0,
      focusPos: { ...focusPos },
      offsideDefenderX: extras?.offsideDefenderX,
      offsideAttackerX: extras?.offsideAttackerX,
      handballPos: extras?.handballPos ? { ...extras.handballPos } : undefined
    };
  }
}

