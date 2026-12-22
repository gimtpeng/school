import rawRosters from './rosters.json';
import type {
  PlayerRosterEntry,
  PlayerTrait,
  PositionRole,
  TeamLineup,
  TeamRoster,
  TeamSynergy
} from '../types/game';

type RawPlayerTuple = [string, number, PositionRole, number, string, PlayerTrait[]];

interface RawTeam {
  id: string;
  name: string;
  shortName: string;
  category: '26_27' | 'wb';
  year?: number;
  primaryColor: string;
  secondaryColor: string;
  shortsColor: string;
  gkColor: string;
  formation: [number, number, number];
  players: RawPlayerTuple[];
}

const SKIN_TONES = ['#f3cfb3', '#e2b28c', '#c68d63', '#8d5524', '#f7d8c0'];
const HAIR_COLORS = ['#18181b', '#3f2e21', '#78350f', '#d4a359', '#27272a'];

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function deriveAttributes(
  role: PositionRole,
  ovr: number,
  traits: PlayerTrait[],
  seed: number
): Pick<PlayerRosterEntry, 'pace' | 'shooting' | 'passing' | 'dribbling' | 'defending' | 'physical' | 'gkReflex'> {
  const jitter = (offset: number) => ((seed >> offset) % 7) - 3;
  const clamp = (v: number) => Math.max(45, Math.min(99, Math.round(v)));
  const speedBoost = traits.includes('SPEEDSTER') ? 6 : 0;
  const playBoost = traits.includes('PLAYMAKER') ? 5 : 0;
  const wallBoost = traits.includes('WALL') ? 5 : 0;
  const deadballBoost = traits.includes('DEADBALL') ? 4 : 0;

  if (role === 'GK') {
    const isRaya = traits.includes('RAYA_OVERCLOCK');
    return {
      pace: clamp(58 + jitter(1)),
      shooting: clamp(50 + jitter(2)),
      passing: clamp(ovr - 6 + playBoost + (isRaya ? 6 : 0)),
      dribbling: clamp(60 + jitter(3)),
      defending: clamp(ovr - 8),
      physical: clamp(ovr - 4),
      gkReflex: isRaya ? 99 : clamp(ovr + 1 + jitter(4))
    };
  }
  if (role === 'DF') {
    return {
      pace: clamp(ovr - 5 + speedBoost + jitter(1)),
      shooting: clamp(ovr - 22 + deadballBoost + jitter(2)),
      passing: clamp(ovr - 6 + playBoost + jitter(3)),
      dribbling: clamp(ovr - 10 + jitter(4)),
      defending: clamp(ovr + 2 + wallBoost + jitter(5)),
      physical: clamp(ovr + 1 + wallBoost + jitter(6))
    };
  }
  if (role === 'MF') {
    return {
      pace: clamp(ovr - 4 + speedBoost + jitter(1)),
      shooting: clamp(ovr - 5 + deadballBoost + jitter(2)),
      passing: clamp(ovr + 2 + playBoost + jitter(3)),
      dribbling: clamp(ovr + playBoost + jitter(4)),
      defending: clamp(ovr - 10 + wallBoost + jitter(5)),
      physical: clamp(ovr - 5 + wallBoost + jitter(6))
    };
  }
  // FW
  return {
    pace: clamp(ovr + 1 + speedBoost + jitter(1)),
    shooting: clamp(ovr + 2 + deadballBoost + jitter(2)),
    passing: clamp(ovr - 6 + playBoost + jitter(3)),
    dribbling: clamp(ovr + 1 + playBoost + jitter(4)),
    defending: clamp(46 + jitter(5)),
    physical: clamp(ovr - 6 + wallBoost + jitter(6))
  };
}

export const ALL_TEAMS: TeamRoster[] = (rawRosters.teams as unknown as RawTeam[]).map((raw) => {
  const eraLabel = raw.category === 'wb' ? `${raw.year} WB` : '26/27 시즌';
  const squad: PlayerRosterEntry[] = raw.players.map((tuple, idx) => {
    const [name, number, role, ovr, league, traits] = tuple;
    const id = `${raw.id}_p${idx}`;
    const h = hashStr(name + raw.id);
    const attrs = deriveAttributes(role, ovr, traits, h);
    return {
      id,
      name,
      number,
      role,
      ovr,
      ...attrs,
      skinTone: SKIN_TONES[h % SKIN_TONES.length],
      hairColor: HAIR_COLORS[(h >> 3) % HAIR_COLORS.length],
      league,
      era: eraLabel,
      traits
    };
  });

  // First 11 players are default startingXI; all remaining squad members auto-assigned to bench!
  const startingIds = squad.slice(0, 11).map((p) => p.id);

  return {
    id: raw.id,
    name: raw.name,
    shortName: raw.shortName,
    category: raw.category,
    year: raw.year,
    primaryColor: raw.primaryColor,
    secondaryColor: raw.secondaryColor,
    shortsColor: raw.shortsColor,
    gkColor: raw.gkColor,
    formation: raw.formation,
    startingIds,
    squad
  };
});

export function getTeamById(id: string): TeamRoster {
  return ALL_TEAMS.find((t) => t.id === id) ?? ALL_TEAMS[0];
}

/**
 * Computes WB/Club Synergy Mini-Badge:
 * Same year/era (>= 6 starters) OR same league (>= 5 starters) -> +2% passing & positioning bonus.
 */
export function calculateSynergy(startingXI: PlayerRosterEntry[]): TeamSynergy {
  const eraCounts = new Map<string, number>();
  const leagueCounts = new Map<string, number>();

  for (const p of startingXI) {
    eraCounts.set(p.era, (eraCounts.get(p.era) ?? 0) + 1);
    leagueCounts.set(p.league, (leagueCounts.get(p.league) ?? 0) + 1);
  }

  let bestEra = '';
  let bestEraCount = 0;
  eraCounts.forEach((c, k) => {
    if (c > bestEraCount) {
      bestEraCount = c;
      bestEra = k;
    }
  });

  let bestLeague = '';
  let bestLeagueCount = 0;
  leagueCounts.forEach((c, k) => {
    if (c > bestLeagueCount) {
      bestLeagueCount = c;
      bestLeague = k;
    }
  });

  if (bestEraCount >= 6 || bestLeagueCount >= 5) {
    const parts: string[] = [];
    if (bestEraCount >= 6) parts.push(`${bestEra} (${bestEraCount}명)`);
    if (bestLeagueCount >= 5) parts.push(`${bestLeague} (${bestLeagueCount}명)`);
    return {
      active: true,
      label: `${parts.join(' · ')} 케미 (+2% 패스/위치선정)`,
      badgeIcon: '⚡',
      passBonus: 0.02,
      positionBonus: 0.02
    };
  }

  return {
    active: false,
    label: '시너지 없음',
    badgeIcon: '',
    passBonus: 0,
    positionBonus: 0
  };
}

/**
 * Builds TeamLineup with automatic bench assignment:
 * Any squad player not listed in startingIds is automatically placed in bench (substitutes).
 */
export function buildTeamLineup(team: TeamRoster, customStartingIds?: string[]): TeamLineup {
  const chosenIds = new Set((customStartingIds ?? team.startingIds).slice(0, 11));
  const startingXI: PlayerRosterEntry[] = [];
  const bench: PlayerRosterEntry[] = [];

  for (const p of team.squad) {
    if (chosenIds.has(p.id) && startingXI.length < 11) {
      startingXI.push(p);
    } else {
      bench.push(p);
    }
  }

  // Ensure strictly 11 starters if custom list had fewer
  while (startingXI.length < 11 && bench.length > 0) {
    startingXI.push(bench.shift()!);
  }

  return {
    team,
    startingXI,
    bench,
    synergy: calculateSynergy(startingXI)
  };
}

/**
 * 1:1 swap between a starter and a bench player, recomputing synergy immediately.
 */
export function swapLineupPlayers(
  lineup: TeamLineup,
  starterId: string,
  benchId: string
): TeamLineup {
  const sIdx = lineup.startingXI.findIndex((p) => p.id === starterId);
  const bIdx = lineup.bench.findIndex((p) => p.id === benchId);
  if (sIdx === -1 || bIdx === -1) return lineup;

  const nextStart = [...lineup.startingXI];
  const nextBench = [...lineup.bench];
  const outPlayer = nextStart[sIdx];
  const inPlayer = nextBench[bIdx];
  nextStart[sIdx] = inPlayer;
  nextBench[bIdx] = outPlayer;

  return {
    team: lineup.team,
    startingXI: nextStart,
    bench: nextBench,
    synergy: calculateSynergy(nextStart)
  };
}

