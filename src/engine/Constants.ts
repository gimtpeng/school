// Standard Pitch Dimensions (scaled cleanly to real FIFA proportions: 105m x 68m)
export const PITCH_LENGTH = 105; // X axis: -52.5 (home goal) to +52.5 (away goal)
export const PITCH_WIDTH = 68;   // Z axis: -34 to +34
export const HALF_LENGTH = PITCH_LENGTH / 2; // 52.5
export const HALF_WIDTH = PITCH_WIDTH / 2;   // 34.0

export const GOAL_WIDTH = 7.32;
export const GOAL_HALF_WIDTH = GOAL_WIDTH / 2; // 3.66
export const GOAL_HEIGHT = 2.44;
export const GOAL_DEPTH = 2.4;
export const POST_RADIUS = 0.09;

export const PENALTY_AREA_LENGTH = 16.5;
export const PENALTY_AREA_WIDTH = 40.32;
export const PENALTY_AREA_HALF_W = PENALTY_AREA_WIDTH / 2; // 20.16
export const GOAL_AREA_LENGTH = 5.5;
export const GOAL_AREA_HALF_W = 9.16;
export const PENALTY_SPOT_DIST = 11.0;
export const CENTER_CIRCLE_RADIUS = 9.15;

export const BALL_RADIUS = 0.24; // slightly stylized for crisp low-poly readability
export const GRAVITY = 15.8;     // crisp punchy trajectory for thunderbolt corner shots
export const BALL_BOUNCE = 0.58;
export const BALL_GROUND_FRICTION = 0.990;
export const BALL_RAIN_FRICTION = 0.982; // Rain increases ball rolling resistance!
export const BALL_AIR_DRAG = 0.9988;

export const PLAYER_RADIUS = 0.45;
export const PLAYER_HEIGHT = 1.82;
export const HAND_SPHERE_RADIUS = 0.20;

export const BASE_RUN_SPEED = 6.9;
export const SPRINT_MULTIPLIER = 1.34;
export const DRIBBLE_SPEED_FACTOR = 0.91;

export const FIXED_DT = 1 / 60;
export const REPLAY_FPS = 30;
export const REPLAY_SECONDS = 2.3; // Captures full -2s window cleanly
export const REPLAY_MAX_FRAMES = Math.ceil(REPLAY_FPS * REPLAY_SECONDS);

export const RAYA_REACTION_SEC = 0.01;     // 10ms reaction overclock!
export const NORMAL_GK_REACTION_SEC = 0.16;
export const WALL_DISTANCE = 9.15;
export const OFFSIDE_TRAP_DURATION = 2.2;
export const ADVANTAGE_DURATION = 2.5;
export const CELEBRATION_DURATION = 3.0;
export const MAX_SUBS = 5;

// Network Ghost AI thresholds
export const GHOST_AI_PING_MS = 280;
export const GHOST_AI_SILENCE_MS = 480;
export const NET_SYNC_HZ = 15;

