import type { ChallengeDefinition } from '../types/game';

export const SINGLE_CHALLENGES: ChallengeDefinition[] = [
  {
    id: 'raya_3min_goal',
    title: '🧤 라야의 10ms 벽을 뚫어라!',
    subtitle: '다비드 라야(아스널 26/27) 상대로 3분 안에 1골 넣기',
    badge: '라야 저격',
    homeTeamId: 'rma_2627',
    awayTeamId: 'ars_2627',
    weather: 'night',
    durationSec: 180,
    startHalf: 2,
    startScoreHome: 0,
    startScoreAway: 0,
    objectiveType: 'score_vs_raya',
    objectiveText: '목표: 3분 안에 다비드 라야 상대로 1골! (팁: Q 침투 + A 로빙/크로스로 역동작 노리기)'
  },
  {
    id: 'wb2010_vs_wb2026',
    title: '🏆 세대 대결: 2010 WB vs 2026 WB',
    subtitle: '메시·사비·이니에스타의 2010 WB로 라야·야말·음바페의 2026 WB 꺾기',
    badge: 'WB 클래식',
    homeTeamId: 'wb_2010',
    awayTeamId: 'wb_2026',
    weather: 'day',
    durationSec: 90,
    startHalf: 1,
    startScoreHome: 0,
    startScoreAway: 0,
    objectiveType: 'win_match',
    objectiveText: '목표: 2010 WB 팀으로 2026 WB 상대로 승리하세요!'
  },
  {
    id: 'late_comeback_sub',
    title: '🔥 후반 막판 대역전극 (오버페이스 & 교체)',
    subtitle: '0-1로 뒤진 후반전, 체력 교체와 추가시간 전방 압박으로 역전승',
    badge: '전술 교체',
    homeTeamId: 'kor_2627',
    awayTeamId: 'mci_2627',
    weather: 'rain',
    durationSec: 90,
    startHalf: 2,
    startScoreHome: 0,
    startScoreAway: 1,
    objectiveType: 'comeback_win',
    objectiveText: '목표: 0-1 열세에서 교체 카드를 활용해 2골 이상 넣어 역전승!'
  },
  {
    id: 'deadball_freekick_master',
    title: '🎯 데드볼 프리킥 마스터',
    subtitle: '24m 정면 프리킥에서 수비벽 점프/웅크리기 심리전을 뚫고 득점',
    badge: '데드볼',
    homeTeamId: 'bar_2627',
    awayTeamId: 'bay_2627',
    weather: 'fog',
    durationSec: 90,
    startHalf: 2,
    startScoreHome: 0,
    startScoreAway: 0,
    startPhase: 'free_kick',
    objectiveType: 'score_free_kick',
    objectiveText: '목표: 데드볼 프리킥(◀▶ 과녁 조준 + D 강슛)으로 득점해 승리하세요!'
  },
  {
    id: 'penalty_kick_duel',
    title: '⚡ 페널티킥 정밀 조준 챌린지',
    subtitle: '3D 과녁으로 상·하·좌·우 코너를 정밀 조준해 다비드 라야 상대로 PK 성공!',
    badge: 'PK 조준',
    homeTeamId: 'kor_2627',
    awayTeamId: 'ars_2627',
    weather: 'night',
    durationSec: 90,
    startHalf: 2,
    startScoreHome: 0,
    startScoreAway: 0,
    startPhase: 'penalty_kick',
    objectiveType: 'score_vs_raya',
    objectiveText: '목표: ◀▶▲▼(또는 하단 코너 버튼)으로 3D 과녁을 맞추고 [D] 강슛으로 PK 득점!'
  }
];

