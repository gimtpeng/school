import type { CareerStats, MatchStats, RivalryRecord } from '../types/game';

const STORAGE_KEY = 'school_soccer_3d_career_v18';
const NAME_STORAGE_KEY = 'school_soccer_3d_player_name';

function createDefaultCareer(): CareerStats {
  return {
    matchesPlayed: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    goalsScored: 0,
    goalsConceded: 0,
    rayaSavesTotal: 0,
    longestFreeKickMeters: 0,
    redCardsTotal: 0,
    woodworkTotal: 0,
    challengesCleared: [],
    rivalries: {}
  };
}

export class StatsStorage {
  static load(): CareerStats {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultCareer();
      const parsed = JSON.parse(raw) as Partial<CareerStats>;
      return {
        ...createDefaultCareer(),
        ...parsed,
        challengesCleared: Array.isArray(parsed.challengesCleared) ? parsed.challengesCleared : [],
        rivalries: parsed.rivalries ?? {}
      };
    } catch {
      return createDefaultCareer();
    }
  }

  static save(stats: CareerStats): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
    } catch {
      // Ignore quota errors in private mode
    }
  }

  static recordMatch(
    homeTeamId: string,
    homeTeamName: string,
    awayTeamId: string,
    awayTeamName: string,
    matchStats: MatchStats,
    clearedChallengeId?: string
  ): CareerStats {
    const career = this.load();
    career.matchesPlayed += 1;
    career.goalsScored += matchStats.homeGoals;
    career.goalsConceded += matchStats.awayGoals;
    career.rayaSavesTotal += matchStats.homeRayaSaves + matchStats.awayRayaSaves;
    career.redCardsTotal += matchStats.homeReds + matchStats.awayReds;
    career.woodworkTotal += matchStats.homeWoodwork + matchStats.awayWoodwork;

    if (matchStats.longestFkGoalMeters > career.longestFreeKickMeters) {
      career.longestFreeKickMeters = Number(matchStats.longestFkGoalMeters.toFixed(1));
    }

    if (matchStats.homeGoals > matchStats.awayGoals) career.wins += 1;
    else if (matchStats.homeGoals < matchStats.awayGoals) career.losses += 1;
    else career.draws += 1;

    if (clearedChallengeId && !career.challengesCleared.includes(clearedChallengeId)) {
      career.challengesCleared.push(clearedChallengeId);
    }

    // Track head-to-head rivalry for team pairing
    const pair = [
      { id: homeTeamId, name: homeTeamName, goals: matchStats.homeGoals },
      { id: awayTeamId, name: awayTeamName, goals: matchStats.awayGoals }
    ].sort((a, b) => a.id.localeCompare(b.id));

    const key = `${pair[0].id}__vs__${pair[1].id}`;
    const existing: RivalryRecord = career.rivalries[key] ?? {
      key,
      teamAName: pair[0].name,
      teamBName: pair[1].name,
      teamAWins: 0,
      teamBWins: 0,
      draws: 0,
      matches: 0
    };
    existing.matches += 1;
    if (pair[0].goals > pair[1].goals) existing.teamAWins += 1;
    else if (pair[1].goals > pair[0].goals) existing.teamBWins += 1;
    else existing.draws += 1;
    career.rivalries[key] = existing;

    this.save(career);
    return career;
  }

  static reset(): CareerStats {
    const fresh = createDefaultCareer();
    this.save(fresh);
    return fresh;
  }

  static getPlayerName(): string | null {
    try {
      const n = localStorage.getItem(NAME_STORAGE_KEY);
      return n && n.trim() ? n.trim() : null;
    } catch {
      return null;
    }
  }

  static setPlayerName(name: string): string {
    const cleaned = name.trim().slice(0, 16);
    try {
      if (cleaned) localStorage.setItem(NAME_STORAGE_KEY, cleaned);
    } catch {
      // ignore
    }
    return cleaned;
  }
}

