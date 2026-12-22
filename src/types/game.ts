export type TeamSide = 'home' | 'away';

export type PositionRole = 'GK' | 'DF' | 'MF' | 'FW';

export type WeatherPreset = 'day' | 'night' | 'fog' | 'rain';

export type AudioMode = 'normal' | 'low' | 'classroom_silent';

export type RefereeStrictness = 'lenient' | 'normal' | 'strict';

export type BackpassMistakeFreq = 'off' | 'very_low' | 'slightly_high';

export type QualityMode = 'auto' | 'high' | 'low_divet';

export type ControlScheme = 'fifa_arrows' | 'wasd_alt' | 'local_2p';

export type WallAction = 'stand' | 'jump' | 'crouch';

export type CornerTarget = 'near' | 'far' | 'short';

export type CelebrationType = 'knee_slide' | 'airplane' | 'fist_pump' | 'team_huddle';

export type MatchPhase =
  | 'menu'
  | 'kickoff'
  | 'playing'
  | 'free_kick'
  | 'indirect_free_kick'
  | 'corner_kick'
  | 'throw_in'
  | 'goal_kick'
  | 'penalty_kick'
  | 'celebration'
  | 'replay'
  | 'halftime'
  | 'fulltime';

export type ReplayReason =
  | 'goal'
  | 'offside'
  | 'yellow_card'
  | 'red_card'
  | 'handball'
  | 'backpass_ifk'
  | 'raya_save';

export type PlayerTrait = 'RAYA_OVERCLOCK' | 'DEADBALL' | 'SPEEDSTER' | 'PLAYMAKER' | 'WALL';

export interface PlayerRosterEntry {
  id: string;
  name: string;
  number: number;
  role: PositionRole;
  ovr: number;
  pace: number;       // 60-99
  shooting: number;   // 40-99
  passing: number;    // 50-99
  dribbling: number;  // 50-99
  defending: number;  // 35-99
  physical: number;   // 50-99
  gkReflex?: number;  // 70-99
  skinTone: string;
  hairColor: string;
  league: string;
  era: string;
  traits?: PlayerTrait[];
}

export type LeagueGroup =
  | 'EPL'
  | '라리가'
  | '분데스리가'
  | '세리에A'
  | '리그1'
  | 'K리그1'
  | '국가대표'
  | '월드베스트';

export interface TeamRoster {
  id: string;
  name: string;
  shortName: string;
  category: '26_27' | 'national' | 'wb';
  leagueGroup: LeagueGroup;
  year?: number;
  primaryColor: string;
  secondaryColor: string;
  shortsColor: string;
  gkColor: string;
  formation: [number, number, number]; // e.g. [4, 3, 3]
  startingIds: string[];               // 11 ids; everyone else auto-assigned to bench!
  squad: PlayerRosterEntry[];
}

export interface TeamSynergy {
  active: boolean;
  label: string;
  badgeIcon: string;
  passBonus: number;       // e.g. 0.02 (+2%)
  positionBonus: number;   // e.g. 0.02 (+2%)
}

export interface TeamLineup {
  team: TeamRoster;
  startingXI: PlayerRosterEntry[];
  bench: PlayerRosterEntry[];
  synergy: TeamSynergy;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PlayerSim {
  id: string;
  slotIndex: number; // 0..10 on pitch
  team: TeamSide;
  data: PlayerRosterEntry;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;       // radians, 0 = +X
  stamina: number;      // 0..100
  overpace: boolean;    // fatigued in 2nd half -> accuracy & physical drop, never stops moving
  yellowCards: number;
  sentOff: boolean;
  homePosX: number;     // base tactical X
  homePosZ: number;     // base tactical Z
  runPhase: number;
  kickAnim: number;     // 0..1
  tackleTimer: number;  // >0 sliding/tackling
  diveTimer: number;    // >0 GK diving
  diveDir: number;      // -1 left, +1 right
  stunTimer: number;    // brief stagger after body duel
  manualRunTimer: number; // Q manual penetration run
  armRaise: number;     // 0..1 arm extension (for handball physics & celebration)
  celebrationPose: CelebrationType | null;
  // Computed live world arm positions for exact handball checks
  leftHandWorld: Vec3;
  rightHandWorld: Vec3;
  // Wall state during free kicks
  wallJumpY: number;
  wallCrouch: boolean;
}

export interface BallSim {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  ownerId: string | null;
  lastTouchTeam: TeamSide | null;
  lastTouchPlayerId: string | null;
  lastTouchTime: number;
  lastKickPos: Vec3;
  lastKickIntentionalPass: boolean;
  lastKickWasQA: boolean;       // Q+A counter-play against David Raya
  lastKickWasDeadball: boolean; // Free kick for distance tracking & zoom VFX
  touchesSinceRestart: number;  // For Indirect Free Kick (IFK) rule
  woodworkHitCooldown: number;
  secondBallBoostTimer: number; // Boost AI rush after hitting post/crossbar
}

export interface RefereeSim {
  x: number;
  z: number;
  facing: number;
  cardRaised: 'none' | 'yellow' | 'red';
  cardTimer: number;
  sprayPos: Vec3 | null;
  sprayWallPos: Vec3 | null;
  sprayTimer: number;
  advantageTeam: TeamSide | null;
  advantageTimer: number;
  advantageFoulPos: Vec3 | null;
  advantageFoulPlayerId: string | null;
}

export interface ReplayPlayerFrame {
  id: string;
  team: TeamSide;
  x: number;
  y: number;
  z: number;
  facing: number;
  runPhase: number;
  kickAnim: number;
  diveTimer: number;
  diveDir: number;
  tackleTimer: number;
  armRaise: number;
  sentOff: boolean;
}

export interface ReplayFrame {
  time: number;
  ballX: number;
  ballY: number;
  ballZ: number;
  players: ReplayPlayerFrame[];
  refX: number;
  refZ: number;
  refFacing: number;
}

export interface ReplayContext {
  reason: ReplayReason;
  title: string;
  subtitle: string;
  frames: ReplayFrame[];
  playbackIndex: number;
  focusPos: Vec3;
  offsideDefenderX?: number;
  offsideAttackerX?: number;
  handballPos?: Vec3;
}

export interface MatchStats {
  homeGoals: number;
  awayGoals: number;
  homePossessionTicks: number;
  awayPossessionTicks: number;
  homeShots: number;
  awayShots: number;
  homeShotsOnTarget: number;
  awayShotsOnTarget: number;
  homeWoodwork: number;
  awayWoodwork: number;
  homeOffsides: number;
  awayOffsides: number;
  homeRayaSaves: number;
  awayRayaSaves: number;
  homeYellows: number;
  awayYellows: number;
  homeReds: number;
  awayReds: number;
  homeSubsUsed: number;
  awaySubsUsed: number;
  longestFkGoalMeters: number;
}

export interface MatchSettings {
  halfDurationSec: number; // 60, 90 (default 1.5min), 120, 180
  weather: WeatherPreset;
  audioMode: AudioMode;
  refereeStrictness: RefereeStrictness;
  backpassFreq: BackpassMistakeFreq;
  qualityMode: QualityMode;
  controlScheme: ControlScheme;
  touchControlsEnabled: boolean;
  aiDifficulty: 'easy' | 'normal' | 'hard';
}

export interface ChallengeDefinition {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  homeTeamId: string;
  awayTeamId: string;
  weather: WeatherPreset;
  durationSec: number;
  startHalf: 1 | 2;
  startScoreHome: number;
  startScoreAway: number;
  startPhase?: MatchPhase;
  objectiveType: 'score_vs_raya' | 'win_match' | 'comeback_win' | 'score_free_kick';
  objectiveText: string;
}

export interface InputState {
  moveX: number; // -1..1
  moveZ: number; // -1..1
  shoot: boolean;       // D
  pass: boolean;        // S
  lob: boolean;         // A
  through: boolean;     // W
  runTrigger: boolean;  // Q
  sprint: boolean;      // E
  tackle: boolean;      // Space
  offsideTrap: boolean; // Shift
  // Edge triggers (consumed each tick)
  shootReleased: boolean;
  shootPower: number;   // 0..1
  passPressed: boolean;
  lobReleased: boolean;
  lobPower: number;
  throughReleased: boolean;
  throughPower: number;
  runPressed: boolean;
  tacklePressed: boolean;
  offsideTrapPressed: boolean;
}

export interface VisualAlert {
  id: number;
  icon: string;
  text: string;
  subtext?: string;
  color: 'gold' | 'red' | 'yellow' | 'cyan' | 'emerald' | 'white';
  durationMs: number;
}

export interface RivalryRecord {
  key: string; // sorted team pair e.g. "wb_2010__vs__wb_2026"
  teamAName: string;
  teamBName: string;
  teamAWins: number;
  teamBWins: number;
  draws: number;
  matches: number;
}

export interface CareerStats {
  matchesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
  goalsScored: number;
  goalsConceded: number;
  rayaSavesTotal: number;
  longestFreeKickMeters: number;
  redCardsTotal: number;
  woodworkTotal: number;
  challengesCleared: string[];
  rivalries: Record<string, RivalryRecord>;
}

export interface OnlinePlayer {
  id: string;
  name: string;
  teamId: string;
  status: 'idle' | 'in_match';
}

export interface IncomingChallenge {
  challengeId: string;
  fromId: string;
  fromName: string;
  fromTeamId: string;
  weather: WeatherPreset;
  halfSec: number;
}

export interface AimReticleState {
  visible: boolean;
  x: number;
  y: number;
  z: number;
  power: number; // 0..1 for color feedback
}

// Compact Network Protocol (10-20Hz Event-Driven Sync + Online Lobby Challenge)
export type NetMessage =
  | { t: 'REGISTER'; name: string; teamId: string }
  | { t: 'REGISTERED'; myId: string; name: string; players: OnlinePlayer[] }
  | { t: 'LOBBY_LIST'; players: OnlinePlayer[] }
  | {
      t: 'CHALLENGE_SEND';
      targetId: string;
      fromTeamId: string;
      weather: WeatherPreset;
      halfSec: number;
    }
  | {
      t: 'CHALLENGE_RECEIVED';
      challengeId: string;
      fromId: string;
      fromName: string;
      fromTeamId: string;
      weather: WeatherPreset;
      halfSec: number;
    }
  | { t: 'CHALLENGE_RESPOND'; challengeId: string; accept: boolean; responderTeamId: string }
  | { t: 'CHALLENGE_CANCEL'; challengeId: string }
  | {
      t: 'CHALLENGE_RESULT';
      challengeId: string;
      status: 'sent' | 'accepted' | 'declined' | 'cancelled' | 'busy' | 'offline';
      message?: string;
      room?: string;
      role?: 'host' | 'guest';
      homeTeamId?: string;
      awayTeamId?: string;
      opponentName?: string;
      weather?: WeatherPreset;
      halfSec?: number;
    }
  | { t: 'LEAVE_MATCH' }
  | { t: 'JOIN'; room: string; teamId: string; name: string }
  | { t: 'ROOM_STATE'; room: string; role: 'host' | 'guest'; peers: number; hostTeamId?: string; guestTeamId?: string }
  | { t: 'START_MATCH'; homeTeamId: string; awayTeamId: string; weather: WeatherPreset; halfSec: number }
  | { t: 'INPUT'; seq: number; mx: number; mz: number; mask: number; pwr: number }
  | {
      t: 'TICK';
      seq: number;
      time: number;
      phase: MatchPhase;
      b: [number, number, number, number, number, number]; // ball x,y,z,vx,vy,vz
      own: string | null;
      hc: [string, number, number, number]; // home active id, x, z, facing
      ac: [string, number, number, number]; // away active id, x, z, facing
      sc: [number, number];
    }
  | { t: 'EVENT'; kind: 'GOAL' | 'CARD' | 'OFFSIDE' | 'HANDBALL' | 'BACKPASS_IFK' | 'SUB' | 'SET_PIECE' | 'WHISTLE'; payload: Record<string, unknown> }
  | { t: 'PING'; ts: number }
  | { t: 'PONG'; ts: number };

