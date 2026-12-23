import { MAX_SUBS } from '../engine/Constants';
import { MatchEngine } from '../engine/MatchEngine';
import { SINGLE_CHALLENGES } from '../data/challenges';
import {
  ALL_TEAMS,
  LEAGUE_GROUPS,
  buildTeamLineup,
  getTeamById,
  getTeamsByLeague,
  swapLineupPlayers
} from '../data/rosters';
import { NetworkManager } from '../net/NetworkManager';
import { StatsStorage } from '../storage/StatsStorage';
import type {
  AudioMode,
  CornerTarget,
  IncomingChallenge,
  LeagueGroup,
  MatchPhase,
  MatchSettings,
  MatchStats,
  TeamLineup,
  TeamSide,
  VisualAlert,
  WallAction
} from '../types/game';

export class UIManager {
  private engine: MatchEngine;
  private modalRoot: HTMLElement;
  private hudLayer: HTMLElement;
  private screenFlash: HTMLElement;
  private challengeToast: HTMLElement;

  homeLineup: TeamLineup;
  awayLineup: TeamLineup;
  playerName = '';

  private alertTimeout: number | null = null;
  private flashTimeout: number | null = null;
  private mpRoomInput = this.randomRoomCode();
  private mpServerUrl = '';
  private mpSearchQuery = '';
  private mpActiveTab: 'friends' | 'room' = 'friends';
  private mpStatusText = '이름으로 접속 중인 친구를 검색해 바로 대전 요청을 보낼 수 있습니다.';
  private activeModalKind: string | null = null;
  private teamSearchQuery = '';

  constructor(engine: MatchEngine) {
    this.engine = engine;
    this.modalRoot = document.getElementById('modal-root')!;
    this.hudLayer = document.getElementById('hud-layer')!;
    this.screenFlash = document.getElementById('screen-flash')!;
    this.challengeToast = document.getElementById('challenge-toast')!;

    // Default exciting matchup: Real Madrid 26/27 vs Arsenal 26/27 (with David Raya!)
    this.homeLineup = buildTeamLineup(getTeamById('rma_2627'));
    this.awayLineup = buildTeamLineup(getTeamById('ars_2627'));

    this.bindStaticHudButtons();
    this.bindGlobalNetworkCallbacks();
    this.updateAudioButtonIcon();
  }

  private randomRoomCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  private bindStaticHudButtons(): void {
    document.getElementById('btn-audio-cycle')?.addEventListener('click', () => {
      const next = this.engine.sound.cycleMode();
      this.engine.settings.audioMode = next;
      this.updateAudioButtonIcon();
      const label =
        next === 'classroom_silent'
          ? '🔇 교실 무음 모드 (시각 테두리 알림 활성화)'
          : next === 'low'
          ? '🔉 저볼륨 모드 (25%)'
          : '🔊 일반 사운드 모드';
      this.showVisualAlert({
        id: Date.now(),
        icon: next === 'classroom_silent' ? '🔇' : next === 'low' ? '🔉' : '🔊',
        text: label,
        color: 'cyan',
        durationMs: 1500
      });
    });

    document.getElementById('btn-touch-toggle')?.addEventListener('click', () => {
      const enabled = this.engine.input.toggleTouch();
      this.engine.settings.touchControlsEnabled = enabled;
      const btn = document.getElementById('btn-touch-toggle');
      if (btn) btn.style.borderColor = enabled ? '#22c55e' : '';
    });

    document.getElementById('btn-open-sub')?.addEventListener('click', () => {
      if (this.engine.phase === 'menu' || this.engine.phase === 'fulltime') return;
      this.engine.setPaused(true);
      this.showSubModal('home');
    });

    document.getElementById('btn-pause')?.addEventListener('click', () => {
      if (this.engine.phase === 'menu' || this.engine.phase === 'fulltime') return;
      this.engine.setPaused(true);
      this.showPauseModal();
    });

    document.getElementById('btn-skip-replay')?.addEventListener('click', () => {
      this.engine.skipCutscene();
    });
    document.getElementById('btn-skip-celeb')?.addEventListener('click', () => {
      this.engine.skipCutscene();
    });

    // Corner kick 1-click buttons
    document.querySelectorAll<HTMLButtonElement>('#corner-bar .sp-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.corner as CornerTarget | undefined;
        if (target) this.engine.executeCornerKick(target);
      });
    });

    // Free kick wall Jump/Crouch mind-game toggle buttons + Camera angle switcher
    document.querySelectorAll<HTMLButtonElement>('#wall-bar .sp-btn[data-wall]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.wall as WallAction | undefined;
        if (action) {
          this.engine.setWallAction(action);
          document.querySelectorAll('#wall-bar .sp-btn[data-wall]').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          btn.blur();
        }
      });
    });

    document.getElementById('btn-fk-cam')?.addEventListener('click', (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      const preset = this.engine.renderer.cycleFreeKickCamera();
      btn.textContent =
        preset === 'shoulder'
          ? '🎥 시점: 숄더뷰'
          : preset === 'high_tactical'
            ? '🎥 시점: 전술 탑뷰'
            : '🎥 시점: 중계뷰';
      btn.blur();
    });

    // Penalty Kick Interactive 2D Goal Aim Pad (click OR drag anywhere!) + Quick Corner buttons
    const pkPad = document.getElementById('pk-goal-pad');
    if (pkPad) {
      let draggingPad = false;
      const aimFromPointer = (clientX: number, clientY: number) => {
        const rect = pkPad.getBoundingClientRect();
        const fx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
        const fy = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / Math.max(1, rect.height)));
        const xNorm = fx * 2 - 1; // -1 left .. +1 right
        const heightY = 0.30 + fy * 1.94;
        this.engine.setPenaltyPreset(xNorm, heightY);
        this.syncPkPadDot();
      };
      pkPad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        draggingPad = true;
        pkPad.setPointerCapture(e.pointerId);
        aimFromPointer(e.clientX, e.clientY);
      });
      pkPad.addEventListener('pointermove', (e) => {
        if (!draggingPad) return;
        e.preventDefault();
        aimFromPointer(e.clientX, e.clientY);
      });
      const stopDrag = () => {
        draggingPad = false;
      };
      pkPad.addEventListener('pointerup', stopDrag);
      pkPad.addEventListener('pointercancel', stopDrag);
    }

    document.querySelectorAll<HTMLButtonElement>('#pk-bar [data-pk-x]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const x = Number(btn.dataset.pkX);
        const y = Number(btn.dataset.pkY);
        this.engine.setPenaltyPreset(x, y);
        document.querySelectorAll('#pk-bar [data-pk-x]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        btn.blur();
        this.syncPkPadDot();
      });
    });
    document.getElementById('btn-pk-fire')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.engine.firePenaltyNow(0.86);
    });
  }

  private syncPkPadDot(): void {
    const dot = document.getElementById('pk-pad-dot');
    if (!dot) return;
    const { xNorm, yNorm } = this.engine.getPenaltyAimNormalized();
    const leftPct = Math.max(4, Math.min(96, ((xNorm + 1) / 2) * 100));
    const topPct = Math.max(6, Math.min(94, (1 - yNorm) * 100));
    dot.style.left = `${leftPct}%`;
    dot.style.top = `${topPct}%`;
  }

  private bindGlobalNetworkCallbacks(): void {
    const net = this.engine.net;

    net.onLobbyUpdate = () => {
      if (this.activeModalKind === 'multiplayer' && this.mpActiveTab === 'friends') {
        this.refreshFriendListDOM();
      } else if (this.activeModalKind === 'menu') {
        const pill = document.getElementById('menu-online-pill');
        if (pill) {
          pill.textContent = net.lobbyConnected
            ? `🟢 온라인 ${net.onlinePlayers.length}명`
            : '⚪ 오프라인';
        }
      }
    };

    net.onIncomingChallenge = (ch) => {
      this.renderIncomingChallengeToast(ch);
    };

    net.onChallengeResult = (msg) => {
      if (msg.status === 'accepted' && msg.homeTeamId && msg.awayTeamId) {
        this.renderIncomingChallengeToast(null);
        this.homeLineup = buildTeamLineup(getTeamById(msg.homeTeamId));
        this.awayLineup = buildTeamLineup(getTeamById(msg.awayTeamId));
        if (msg.weather) this.engine.settings.weather = msg.weather;
        if (msg.halfSec) this.engine.settings.halfDurationSec = msg.halfSec;
        this.clearModal();
        this.engine.startMatch(this.homeLineup, this.awayLineup, null);
        this.showVisualAlert({
          id: Date.now(),
          icon: '⚔️',
          text: `${msg.opponentName ?? '친구'}님과 온라인 대전 시작!`,
          subtext: msg.role === 'host' ? '홈 팀(왼쪽 → 오른쪽 공격)' : '원정 팀(오른쪽 → 왼쪽 공격)',
          color: 'cyan',
          durationMs: 2600
        });
        return;
      }

      this.mpStatusText = msg.message ?? this.mpStatusText;
      if (this.activeModalKind === 'multiplayer') {
        const box = document.getElementById('mp-status-box');
        if (box) box.textContent = this.mpStatusText;
        this.refreshFriendListDOM();
      } else if (msg.message) {
        this.showVisualAlert({
          id: Date.now(),
          icon: msg.status === 'declined' ? '❌' : '🔔',
          text: msg.message,
          color: msg.status === 'declined' ? 'yellow' : 'cyan',
          durationMs: 2400
        });
      }
    };

    net.onStartMatch = (msg) => {
      this.homeLineup = buildTeamLineup(getTeamById(msg.homeTeamId));
      this.awayLineup = buildTeamLineup(getTeamById(msg.awayTeamId));
      this.engine.settings.weather = msg.weather;
      this.engine.settings.halfDurationSec = msg.halfSec;
      this.clearModal();
      this.engine.startMatch(this.homeLineup, this.awayLineup, null);
    };
  }

  private renderIncomingChallengeToast(ch: IncomingChallenge | null): void {
    if (!ch) {
      this.challengeToast.classList.add('hidden');
      this.challengeToast.innerHTML = '';
      return;
    }
    const reqTeam = getTeamById(ch.fromTeamId);
    const totalMin = Math.max(1, Math.round((ch.halfSec * 2) / 60));
    this.challengeToast.innerHTML = `
      <div class="ct-title">⚔️ ${this.escapeHtml(ch.fromName)}님의 대전 요청!</div>
      <div class="ct-sub">
        상대 팀: <b>${this.escapeHtml(reqTeam.name)}</b> · 총 ${totalMin}분 경기<br/>
        수락하면 내 팀(<b>${this.escapeHtml(this.homeLineup.team.name)}</b>)으로 바로 온라인 경기가 시작됩니다!
      </div>
      <div class="ct-actions">
        <button id="ct-accept" class="btn btn-primary btn-sm">✅ 수락하고 시작</button>
        <button id="ct-decline" class="btn btn-danger btn-sm">❌ 거절</button>
      </div>
    `;
    this.challengeToast.classList.remove('hidden');

    document.getElementById('ct-accept')?.addEventListener('click', () => {
      this.engine.net.respondChallenge(ch.challengeId, true, this.homeLineup.team.id);
    });
    document.getElementById('ct-decline')?.addEventListener('click', () => {
      this.engine.net.respondChallenge(ch.challengeId, false, this.homeLineup.team.id);
    });
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private updateAudioButtonIcon(): void {
    const btn = document.getElementById('btn-audio-cycle');
    if (!btn) return;
    const mode: AudioMode = this.engine.sound.getMode();
    btn.textContent = mode === 'classroom_silent' ? '🔇교실' : mode === 'low' ? '🔉저음' : '🔊일반';
  }

  clearModal(): void {
    this.activeModalKind = null;
    this.modalRoot.innerHTML = '';
  }

  showVisualAlert(alert: VisualAlert): void {
    const box = document.getElementById('hud-alert');
    const icon = document.getElementById('hud-alert-icon');
    const title = document.getElementById('hud-alert-title');
    const sub = document.getElementById('hud-alert-sub');
    if (box && icon && title && sub) {
      icon.textContent = alert.icon;
      title.textContent = alert.text;
      sub.textContent = alert.subtext ?? '';
      box.classList.remove('hidden');
      box.style.borderColor =
        alert.color === 'red'
          ? '#ef4444'
          : alert.color === 'yellow'
          ? '#facc15'
          : alert.color === 'cyan'
          ? '#38bdf8'
          : alert.color === 'emerald'
          ? '#10b981'
          : alert.color === 'white'
          ? '#e2e8f0'
          : '#facc15';
    }

    // Screen border flash (essential for Classroom Silent Mode!)
    this.screenFlash.className = `screen-flash active flash-${alert.color}`;

    if (this.alertTimeout !== null) window.clearTimeout(this.alertTimeout);
    if (this.flashTimeout !== null) window.clearTimeout(this.flashTimeout);

    const flashMs = this.engine.sound.getMode() === 'classroom_silent' ? 950 : 520;
    this.flashTimeout = window.setTimeout(() => {
      this.screenFlash.classList.remove('active');
    }, flashMs);

    this.alertTimeout = window.setTimeout(() => {
      box?.classList.add('hidden');
    }, alert.durationMs);
  }

  showHint(text: string | null): void {
    const el = document.getElementById('hud-hint');
    if (!el) return;
    if (!text) {
      el.classList.add('hidden');
    } else {
      el.textContent = text;
      el.classList.remove('hidden');
    }
  }

  onPhaseChange(phase: MatchPhase): void {
    this.hudLayer.classList.toggle('hidden', phase === 'menu');

    // Toggle set-piece overlays cleanly
    const cornerBar = document.getElementById('corner-bar');
    const wallBar = document.getElementById('wall-bar');
    const pkBar = document.getElementById('pk-bar');
    const replayOverlay = document.getElementById('replay-overlay');
    const celebBar = document.getElementById('celebration-bar');

    const isLocalPlayerTakingSetPiece = this.engine.net.isMultiplayerActive()
      ? (this.engine.net.role === 'host' && this.engine.setPieceTeam === 'home') ||
        (this.engine.net.role === 'guest' && this.engine.setPieceTeam === 'away')
      : this.engine.setPieceTeam === 'home' || this.engine.settings.controlScheme === 'local_2p';

    const showCorner = phase === 'corner_kick' && isLocalPlayerTakingSetPiece;
    cornerBar?.classList.toggle('hidden', !showCorner);

    const showPk = phase === 'penalty_kick' && isLocalPlayerTakingSetPiece;
    pkBar?.classList.toggle('hidden', !showPk);
    if (showPk) {
      document.querySelectorAll('#pk-bar [data-pk-x]').forEach((b) => b.classList.remove('active'));
    }

    const showWall = phase === 'free_kick' || phase === 'indirect_free_kick';
    wallBar?.classList.toggle('hidden', !showWall);
    if (showWall) {
      const title = document.getElementById('wall-bar-title');
      if (title) {
        title.textContent = `🧱 수비벽 심리전 (${this.engine.fkDistanceMeters.toFixed(1)}m · Z서기/X점프/C웅크리기)`;
      }
      document.querySelectorAll<HTMLButtonElement>('#wall-bar .sp-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.wall === this.engine.setPieceWallAction);
      });
    }

    replayOverlay?.classList.toggle('hidden', phase !== 'replay');
    if (phase === 'replay' && this.engine.activeReplay) {
      const rTitle = document.getElementById('replay-title');
      const rSub = document.getElementById('replay-sub');
      const rLabel = document.getElementById('replay-label');
      if (rTitle) rTitle.textContent = this.engine.activeReplay.title;
      if (rSub) rSub.textContent = this.engine.activeReplay.subtitle;
      if (rLabel) {
        rLabel.textContent =
          this.engine.activeReplay.reason === 'raya_save'
            ? '🧤 RAYA 10ms SAVE REPLAY (-2.0s)'
            : this.engine.activeReplay.reason === 'offside'
            ? '🚩 VAR OFFSIDE LINE (-2.0s)'
            : '🎥 VAR / INSTANT REPLAY (-2.0s)';
      }
    }

    celebBar?.classList.toggle('hidden', phase !== 'celebration');
    if (phase === 'celebration') {
      const ct = document.getElementById('celebration-text');
      if (ct) ct.textContent = this.engine.celebrationLabel;
    }

    const chBar = document.getElementById('hud-challenge-bar');
    if (chBar) {
      if (this.engine.activeChallenge && phase !== 'menu') {
        chBar.textContent = `🏆 ${this.engine.activeChallenge.objectiveText}`;
        chBar.classList.remove('hidden');
      } else {
        chBar.classList.add('hidden');
      }
    }
  }

  syncHud(): void {
    if (this.engine.phase === 'menu') return;

    const hl = this.engine.homeLineup;
    const al = this.engine.awayLineup;
    const st = this.engine.stats;

    const setText = (id: string, val: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    const hc = document.getElementById('sb-home-color');
    const ac = document.getElementById('sb-away-color');
    if (hc) hc.style.background = hl.team.primaryColor;
    if (ac) ac.style.background = al.team.primaryColor;

    setText('sb-home-name', hl.team.shortName);
    setText('sb-away-name', al.team.shortName);
    setText('sb-home-score', String(st.homeGoals));
    setText('sb-away-score', String(st.awayGoals));

    // Synergy mini badges
    const hs = document.getElementById('sb-home-synergy');
    if (hs) {
      hs.classList.toggle('hidden', !hl.synergy.active);
      hs.title = hl.synergy.label;
    }
    const as = document.getElementById('sb-away-synergy');
    if (as) {
      as.classList.toggle('hidden', !al.synergy.active);
      as.title = al.synergy.label;
    }

    // 1-line Yellow/Red card icon strip
    setText('sb-home-cards', '🟨'.repeat(st.homeYellows) + '🟥'.repeat(st.homeReds));
    setText('sb-away-cards', '🟨'.repeat(st.awayYellows) + '🟥'.repeat(st.awayReds));

    // Clock & Added time (+1' ~ +3')
    setText('sb-half', `${this.engine.half}H`);
    const secs = Math.floor(this.engine.clockSec);
    const mm = String(Math.floor(secs / 60)).padStart(2, '0');
    const ss = String(secs % 60).padStart(2, '0');
    setText('sb-clock', `${mm}:${ss}`);

    const addedEl = document.getElementById('sb-added');
    if (addedEl) {
      if (this.engine.inAddedTime && this.engine.addedTimeDisplayMin > 0) {
        addedEl.textContent = `+${this.engine.addedTimeDisplayMin}'`;
        addedEl.classList.remove('hidden');
      } else {
        addedEl.classList.add('hidden');
      }
    }

    // Status sublabel
    const statusMap: Record<MatchPhase, string> = {
      menu: 'MENU',
      kickoff: 'KICKOFF (S)',
      playing: this.engine.rules.isIndirectFreeKickActive ? 'IFK 간접프리킥' : 'LIVE',
      free_kick: 'FREE KICK',
      indirect_free_kick: 'IFK (간접)',
      corner_kick: 'CORNER',
      throw_in: 'THROW-IN',
      goal_kick: 'GOAL KICK',
      penalty_kick: 'PENALTY',
      celebration: 'GOAL!',
      replay: 'VAR REPLAY',
      halftime: 'HALF TIME',
      fulltime: 'FULL TIME'
    };
    setText('sb-status', statusMap[this.engine.phase]);

    // FPS & <30fps Static Blocking LOD indicator
    const fpsEl = document.getElementById('hud-fps');
    if (fpsEl) {
      const fps = this.engine.renderer.getCurrentFps();
      const lod = this.engine.renderer.isAutoLodActive();
      fpsEl.textContent = lod ? `${fps} FPS · ⚡정적LOD` : `${fps} FPS`;
      fpsEl.classList.toggle('lod-warn', lod);
    }

    // Network Ping & Ghost AI indicator
    const netEl = document.getElementById('hud-net');
    if (netEl) {
      if (this.engine.net.isMultiplayerActive()) {
        netEl.classList.remove('hidden');
        if (this.engine.net.ghostAiActive) {
          netEl.textContent = `👻 유령AI 대행 (${this.engine.net.pingMs}ms)`;
          netEl.classList.add('ghost-active');
        } else {
          netEl.textContent = `🌐 ${this.engine.net.roomCode} · ${this.engine.net.pingMs}ms`;
          netEl.classList.remove('ghost-active');
        }
      } else {
        netEl.classList.add('hidden');
      }
    }

    // Active Player Card (Name, Number, Stamina/Overpace, Power Gauge, Offside Trap!)
    const active = this.engine.getActiveHomePlayer();
    if (active) {
      setText('pch-num', String(active.data.number));
      setText('pch-name', active.data.name);
      setText('pch-role', active.data.role);

      const stamFill = document.getElementById('pch-stamina-fill');
      if (stamFill) {
        stamFill.style.width = `${Math.round(active.stamina)}%`;
        stamFill.classList.toggle('warn', active.stamina < 50 && active.stamina >= 28);
        stamFill.classList.toggle('danger', active.stamina < 28);
      }

      const overTag = document.getElementById('pch-overpace');
      overTag?.classList.toggle('hidden', !active.overpace);

      const trapTag = document.getElementById('pch-trap');
      trapTag?.classList.toggle('hidden', this.engine.offsideTrapTimer.home <= 0);
    }

    const pwrFill = document.getElementById('pch-power-fill');
    if (pwrFill) {
      const pwr = this.engine.input.getP1ChargePower();
      pwrFill.style.width = `${Math.round(pwr * 100)}%`;
    }

    if (this.engine.phase === 'penalty_kick') {
      this.syncPkPadDot();
    }

    const hintBar = document.getElementById('pch-keys-hint');
    if (hintBar) {
      if (this.engine.settings.controlScheme === 'wasd_alt') {
        hintBar.innerHTML = '이동: <b>WASD</b> · <b>J</b>슛 · <b>K</b>패스 · <b>L</b>크로스 · <b>I</b>스루 · <b>U</b>침투 · <b>O</b>달리기 · <b>Space</b>태클 · <b>H</b>트랩';
      } else if (this.engine.settings.controlScheme === 'local_2p') {
        hintBar.innerHTML = '<b>1P:</b> WASD + F패스/G슛/H크로스/Space태클 · <b>2P:</b> 방향키 + Enter패스/.슛/,크로스/Slash태클';
      } else {
        hintBar.innerHTML = '이동: <b>방향키</b> · <b>D</b>슛 · <b>S</b>패스 · <b>A</b>크로스 · <b>W</b>스루 · <b>Q</b>침투 · <b>E</b>달리기 · <b>Space</b>태클 · <b>Shift</b>트랩';
      }
    }
  }

  // =========================================================================
  // FIRST-TIME STARTUP PLAYER NAME PROMPT (이름 등록)
  // =========================================================================
  showNamePromptModal(isRename = false): void {
    this.activeModalKind = 'name_prompt';
    const current = this.playerName || StatsStorage.getPlayerName() || '';

    this.modalRoot.innerHTML = `
      <div class="modal-card compact">
        <div class="modal-header">
          <div>
            <div class="modal-title">👤 ${isRename ? '내 이름 변경' : '반가워요! 이름을 알려주세요'}</div>
            <div class="modal-subtitle">입력한 이름으로 친구가 나를 검색해 바로 대전 요청을 보낼 수 있어요</div>
          </div>
          ${isRename ? '<button id="np-cancel" class="btn btn-sm btn-ghost">취소</button>' : ''}
        </div>

        <div class="section-box" style="margin-bottom:14px">
          <label style="display:block;font-size:12px;font-weight:800;color:#cbd5e1;margin-bottom:8px">
            사용할 이름 (닉네임, 1~16자)
          </label>
          <input
            id="np-input"
            class="search-input"
            type="text"
            maxlength="16"
            placeholder="예: 김민수, 시우, 손흥민7"
            value="${this.escapeHtml(current)}"
            autocomplete="off"
          />
          <div id="np-error" style="color:#f87171;font-size:12px;margin-top:6px;min-height:16px"></div>
        </div>

        <button id="np-submit" class="btn btn-primary" style="width:100%;padding:13px;font-size:15px">
          ✅ ${isRename ? '이름 저장하기' : '이름 등록하고 시작하기'}
        </button>
      </div>
    `;

    const inputEl = document.getElementById('np-input') as HTMLInputElement;
    const errEl = document.getElementById('np-error')!;
    inputEl?.focus();
    inputEl?.select();

    const submit = () => {
      const val = inputEl.value.trim();
      if (!val) {
        errEl.textContent = '이름을 한 글자 이상 입력해주세요!';
        inputEl.focus();
        return;
      }
      this.playerName = StatsStorage.setPlayerName(val);
      this.engine.net.connectLobby(this.playerName, this.homeLineup.team.id, this.mpServerUrl || undefined);
      this.showMainMenu();
    };

    document.getElementById('np-submit')?.addEventListener('click', submit);
    document.getElementById('np-cancel')?.addEventListener('click', () => this.showMainMenu());
    inputEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  }

  // =========================================================================
  // MAIN MENU
  // =========================================================================
  showMainMenu(): void {
    this.activeModalKind = 'menu';
    const s = this.engine.settings;
    const career = StatsStorage.load();
    const net = this.engine.net;

    this.modalRoot.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <div>
            <div class="modal-title">⚽ 3D Soccer League 11v11 <span class="util-badge" style="color:#4ade80;border-color:#22c55e">v24</span></div>
            <div class="modal-subtitle">학교 디벗 60fps 로우폴리 3D 축구 · PWA 오프라인 지원 · 26/27 & 2010~2026 WB 로스터</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end">
            <span id="menu-online-pill" class="util-badge">${net.lobbyConnected ? `🟢 온라인 ${net.onlinePlayers.length}명` : '⚪ 오프라인'}</span>
            <button id="m-edit-name" class="util-btn" title="내 이름 변경">👤 ${this.escapeHtml(this.playerName || '이름 설정')} ✏️</button>
            <span class="util-badge">통산 ${career.wins}승 ${career.draws}무 ${career.losses}패</span>
          </div>
        </div>

        <div class="hero-grid">
          <div>
            <div class="matchup-preview">
              <div class="mp-team">
                <span class="mp-dot" style="background:${this.homeLineup.team.primaryColor}"></span>
                <div>
                  <div>${this.homeLineup.team.name}</div>
                  <div style="font-size:11px;color:#94a3b8">${this.homeLineup.synergy.active ? '⚡ ' + this.homeLineup.synergy.label : '선발 11 + 벤치 ' + this.homeLineup.bench.length}</div>
                </div>
              </div>
              <span class="mp-vs">VS</span>
              <div class="mp-team" style="text-align:right">
                <div>
                  <div>${this.awayLineup.team.name}</div>
                  <div style="font-size:11px;color:#94a3b8">${this.awayLineup.synergy.active ? '⚡ ' + this.awayLineup.synergy.label : '선발 11 + 벤치 ' + this.awayLineup.bench.length}</div>
                </div>
                <span class="mp-dot" style="background:${this.awayLineup.team.primaryColor}"></span>
              </div>
            </div>

            <div class="menu-actions">
              <button id="m-quick-play" class="btn btn-primary btn-span-2" style="padding:14px;font-size:16px">
                ⚽ 빠른 경기 시작 (쉬는시간 5분 컷)
              </button>
              <button id="m-multiplayer" class="btn btn-cyan btn-span-2">⚔️ 친구 이름으로 검색 & 대전 요청하기 (온라인)</button>
              <button id="m-team-lineup" class="btn">👕 팀 선택 & 교체 명단</button>
              <button id="m-challenges" class="btn btn-gold">🏆 싱글 도전 모드 (${SINGLE_CHALLENGES.length})</button>
              <button id="m-local-2p" class="btn">👥 로컬 2인 대전</button>
              <button id="m-stats" class="btn btn-ghost">📊 전적 · 라이벌</button>
            </div>
          </div>

          <div class="section-box">
            <div class="section-label">경기 및 교실 편의 설정</div>
            <div class="settings-grid">
              <div class="setting-item">
                <label>총 경기 시간 (1분 ~ 10분)</label>
                <select id="set-half">
                  ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
                    .map((mins) => {
                      const halfSec = mins * 30;
                      const halfLabel = mins % 2 === 0 ? `각 ${mins / 2}분` : mins === 1 ? '각 30초' : `각 ${mins / 2}분`;
                      const tag = mins === 3 ? ' · 쉬는시간 기본' : mins === 5 ? ' · 5분 컷' : mins === 10 ? ' · 풀매치' : '';
                      return `<option value="${halfSec}" ${s.halfDurationSec === halfSec ? 'selected' : ''}>총 ${mins}분 (전·후반 ${halfLabel}${tag})</option>`;
                    })
                    .join('')}
                </select>
              </div>
              <div class="setting-item">
                <label>날씨 · 시간대</label>
                <select id="set-weather">
                  <option value="day" ${s.weather === 'day' ? 'selected' : ''}>☀️ 낮 경기 (맑음)</option>
                  <option value="night" ${s.weather === 'night' ? 'selected' : ''}>🌙 야간 경기 (조명)</option>
                  <option value="fog" ${s.weather === 'fog' ? 'selected' : ''}>🌫️ 안개 경기</option>
                  <option value="rain" ${s.weather === 'rain' ? 'selected' : ''}>🌧️ 비 (공 구름 저항↑)</option>
                </select>
              </div>
              <div class="setting-item">
                <label>교실 오디오 모드</label>
                <select id="set-audio">
                  <option value="normal" ${s.audioMode === 'normal' ? 'selected' : ''}>🔊 일반 사운드</option>
                  <option value="low" ${s.audioMode === 'low' ? 'selected' : ''}>🔉 저볼륨 (25%)</option>
                  <option value="classroom_silent" ${s.audioMode === 'classroom_silent' ? 'selected' : ''}>🔇 교실 무음 + 시각 플래시</option>
                </select>
              </div>
              <div class="setting-item">
                <label>심판 관대도 (핸들링/태클)</label>
                <select id="set-ref">
                  <option value="lenient" ${s.refereeStrictness === 'lenient' ? 'selected' : ''}>관대함</option>
                  <option value="normal" ${s.refereeStrictness === 'normal' ? 'selected' : ''}>보통 (권장)</option>
                  <option value="strict" ${s.refereeStrictness === 'strict' ? 'selected' : ''}>엄격함</option>
                </select>
              </div>
              <div class="setting-item">
                <label>GK 백패스 실수 빈도 (IFK)</label>
                <select id="set-backpass">
                  <option value="very_low" ${s.backpassFreq === 'very_low' ? 'selected' : ''}>매우 낮음 (기본)</option>
                  <option value="off" ${s.backpassFreq === 'off' ? 'selected' : ''}>끔</option>
                  <option value="slightly_high" ${s.backpassFreq === 'slightly_high' ? 'selected' : ''}>살짝 높음 (꿀잼)</option>
                </select>
              </div>
              <div class="setting-item">
                <label>그래픽 / 자동 LOD</label>
                <select id="set-quality">
                  <option value="auto" ${s.qualityMode === 'auto' ? 'selected' : ''}>자동 (&lt;30fps 정적 블로킹)</option>
                  <option value="high" ${s.qualityMode === 'high' ? 'selected' : ''}>고화질 (관중 애니메이션)</option>
                  <option value="low_divet" ${s.qualityMode === 'low_divet' ? 'selected' : ''}>디벗 초경량 (정적 스탠드)</option>
                </select>
              </div>
              <div class="setting-item">
                <label>조작키 프리셋</label>
                <select id="set-controls">
                  <option value="fifa_arrows" ${s.controlScheme === 'fifa_arrows' ? 'selected' : ''}>방향키 + D/S/A/W/Q/E (기본)</option>
                  <option value="wasd_alt" ${s.controlScheme === 'wasd_alt' ? 'selected' : ''}>WASD 이동 + J/K/L/I/U</option>
                </select>
              </div>
              <div class="setting-item">
                <label>AI 난이도</label>
                <select id="set-ai">
                  <option value="easy" ${s.aiDifficulty === 'easy' ? 'selected' : ''}>쉬움</option>
                  <option value="normal" ${s.aiDifficulty === 'normal' ? 'selected' : ''}>보통</option>
                  <option value="hard" ${s.aiDifficulty === 'hard' ? 'selected' : ''}>어려움</option>
                </select>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    // Bind Settings
    const bindSel = (id: string, fn: (val: string) => void) => {
      document.getElementById(id)?.addEventListener('change', (e) => {
        fn((e.target as HTMLSelectElement).value);
      });
    };
    bindSel('set-half', (v) => (s.halfDurationSec = Number(v)));
    bindSel('set-weather', (v) => {
      s.weather = v as MatchSettings['weather'];
      this.engine.renderer.setWeather(s.weather);
    });
    bindSel('set-audio', (v) => {
      s.audioMode = v as AudioMode;
      this.engine.sound.setMode(s.audioMode);
      this.updateAudioButtonIcon();
    });
    bindSel('set-ref', (v) => (s.refereeStrictness = v as MatchSettings['refereeStrictness']));
    bindSel('set-backpass', (v) => (s.backpassFreq = v as MatchSettings['backpassFreq']));
    bindSel('set-quality', (v) => {
      s.qualityMode = v as MatchSettings['qualityMode'];
      this.engine.renderer.setQualityMode(s.qualityMode);
    });
    bindSel('set-controls', (v) => {
      s.controlScheme = v as MatchSettings['controlScheme'];
      this.engine.input.setScheme(s.controlScheme);
    });
    bindSel('set-ai', (v) => (s.aiDifficulty = v as MatchSettings['aiDifficulty']));

    // Bind Buttons
    document.getElementById('m-quick-play')?.addEventListener('click', () => {
      if (s.controlScheme === 'local_2p') {
        s.controlScheme = 'fifa_arrows';
        this.engine.input.setScheme('fifa_arrows');
      }
      this.clearModal();
      this.engine.startMatch(this.homeLineup, this.awayLineup, null);
    });
    document.getElementById('m-local-2p')?.addEventListener('click', () => {
      s.controlScheme = 'local_2p';
      this.engine.input.setScheme('local_2p');
      this.clearModal();
      this.engine.startMatch(this.homeLineup, this.awayLineup, null);
    });
    document.getElementById('m-edit-name')?.addEventListener('click', () => this.showNamePromptModal(true));
    document.getElementById('m-team-lineup')?.addEventListener('click', () =>
      this.showTeamLineupModal('home', this.homeLineup.team.leagueGroup)
    );
    document.getElementById('m-challenges')?.addEventListener('click', () => this.showChallengesModal());
    document.getElementById('m-multiplayer')?.addEventListener('click', () => this.showMultiplayerModal());
    document.getElementById('m-stats')?.addEventListener('click', () => this.showStatsModal());
  }

  // =========================================================================
  // TEAM SELECTOR + PRE-MATCH 1:1 LINEUP/BENCH SWAP EDITOR (ALL LEAGUES + NATIONAL + WB)
  // =========================================================================
  showTeamLineupModal(
    editingSide: TeamSide,
    leagueFilter: LeagueGroup,
    selectedStarterId: string | null = null
  ): void {
    this.activeModalKind = 'lineup';
    const lineup = editingSide === 'home' ? this.homeLineup : this.awayLineup;

    this.modalRoot.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <div>
            <div class="modal-title">👕 팀 선택 & 선발/벤치 1:1 라인업 편집 (${ALL_TEAMS.length}개 팀)</div>
            <div class="modal-subtitle">EPL·라리가·분데스리가·세리에A·리그1·K리그1 전 팀 + 국가대표팀 24개국 + 2010~2026 WB</div>
          </div>
          <button id="btn-back-menu" class="btn btn-sm btn-ghost">← 돌아가기</button>
        </div>

        <div class="tab-row">
          <button class="tab-btn ${editingSide === 'home' ? 'active' : ''}" id="tab-home">
            🏠 홈 팀: ${this.escapeHtml(this.homeLineup.team.name)}
          </button>
          <button class="tab-btn ${editingSide === 'away' ? 'active' : ''}" id="tab-away">
            ✈️ 원정 팀: ${this.escapeHtml(this.awayLineup.team.name)}
          </button>
        </div>

        <div class="tab-row">
          ${LEAGUE_GROUPS.map((g) => {
            const count = getTeamsByLeague(g.id).length;
            return `<button class="tab-btn ${leagueFilter === g.id ? 'active' : ''}" data-league-tab="${g.id}">${g.label} (${count})</button>`;
          }).join('')}
        </div>

        <div style="margin-bottom:8px">
          <input
            id="team-search-input"
            class="search-input"
            type="text"
            placeholder="🔍 전체 ${ALL_TEAMS.length}개 팀 이름 검색 (예: 토트넘, 스페인, 울산, 브라이튼, 2010...)"
            value="${this.escapeHtml(this.teamSearchQuery)}"
            autocomplete="off"
          />
        </div>

        <div id="team-chips-wrap" class="pill-list" style="max-height:140px;overflow-y:auto;padding-right:4px"></div>

        <div class="info-banner" style="margin-bottom:12px">
          <b>${this.escapeHtml(lineup.team.name)}</b> (${lineup.team.leagueGroup}) · 포메이션 ${lineup.team.formation.join('-')} ·
          ${lineup.synergy.active ? `<span style="color:#fde047">⚡ ${this.escapeHtml(lineup.synergy.label)}</span>` : '시너지 조건: 동일 연도 6명+ 또는 동일 리그 5명+'}
        </div>

        <div class="lineup-cols">
          <div class="section-box">
            <div class="section-label">선발 11명 (Starting XI) — 클릭 후 벤치와 1:1 스왑</div>
            <div class="roster-list">
              ${lineup.startingXI
                .map(
                  (p) => `
                <div class="player-row ${selectedStarterId === p.id ? 'selected' : ''}" data-starter-id="${p.id}">
                  <span class="role-tag role-${p.role}">${p.role}</span>
                  <span>#${p.number} <b>${this.escapeHtml(p.name)}</b></span>
                  ${p.traits?.includes('RAYA_OVERCLOCK') ? '<span class="rec-badge">10ms 라야</span>' : ''}
                  <span style="font-size:11px;color:#94a3b8">${this.escapeHtml(p.league)}</span>
                  <span class="ovr-badge">${p.ovr}</span>
                </div>
              `
                )
                .join('')}
            </div>
          </div>

          <div class="section-box">
            <div class="section-label">자동 배정 교체 명단 (Bench / Substitutes)</div>
            <div class="roster-list">
              ${lineup.bench
                .map(
                  (p) => `
                <div class="player-row" data-bench-id="${p.id}">
                  <span class="role-tag role-${p.role}">${p.role}</span>
                  <span>#${p.number} <b>${this.escapeHtml(p.name)}</b></span>
                  ${p.traits?.includes('RAYA_OVERCLOCK') ? '<span class="rec-badge">10ms 라야</span>' : ''}
                  <span style="font-size:11px;color:#94a3b8">${this.escapeHtml(p.league)}</span>
                  <span class="ovr-badge">${p.ovr}</span>
                </div>
              `
                )
                .join('')}
            </div>
          </div>
        </div>

        <div style="margin-top:14px;display:flex;justify-content:flex-end;gap:10px">
          <button id="btn-play-from-lineup" class="btn btn-primary">⚽ 이 라인업으로 경기 시작</button>
        </div>
      </div>
    `;

    const renderTeamChips = () => {
      const wrap = document.getElementById('team-chips-wrap');
      if (!wrap) return;
      const q = this.teamSearchQuery.trim().toLowerCase();
      const teams = q
        ? ALL_TEAMS.filter(
            (t) =>
              t.name.toLowerCase().includes(q) ||
              t.shortName.toLowerCase().includes(q) ||
              t.leagueGroup.toLowerCase().includes(q)
          )
        : getTeamsByLeague(leagueFilter);

      if (teams.length === 0) {
        wrap.innerHTML = '<div style="font-size:12px;color:#94a3b8;padding:6px">검색된 팀이 없습니다.</div>';
        return;
      }

      wrap.innerHTML = teams
        .map(
          (t) => `
          <button class="team-chip ${lineup.team.id === t.id ? 'active' : ''}" data-team-id="${t.id}">
            <span class="chip-dot" style="background:${t.primaryColor}"></span>
            ${this.escapeHtml(t.name)}
          </button>
        `
        )
        .join('');

      wrap.querySelectorAll<HTMLButtonElement>('[data-team-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const team = getTeamById(btn.dataset.teamId!);
          const built = buildTeamLineup(team);
          if (editingSide === 'home') {
            this.homeLineup = built;
            if (this.playerName) this.engine.net.updatePresence(this.playerName, built.team.id);
          } else {
            this.awayLineup = built;
          }
          this.showTeamLineupModal(editingSide, team.leagueGroup, null);
        });
      });
    };

    renderTeamChips();

    const searchInput = document.getElementById('team-search-input') as HTMLInputElement;
    searchInput?.addEventListener('input', () => {
      this.teamSearchQuery = searchInput.value;
      renderTeamChips();
    });

    document.getElementById('btn-back-menu')?.addEventListener('click', () => this.showMainMenu());
    document.getElementById('tab-home')?.addEventListener('click', () =>
      this.showTeamLineupModal('home', this.homeLineup.team.leagueGroup)
    );
    document.getElementById('tab-away')?.addEventListener('click', () =>
      this.showTeamLineupModal('away', this.awayLineup.team.leagueGroup)
    );

    this.modalRoot.querySelectorAll<HTMLButtonElement>('[data-league-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.teamSearchQuery = '';
        this.showTeamLineupModal(editingSide, btn.dataset.leagueTab as LeagueGroup);
      });
    });

    this.modalRoot.querySelectorAll<HTMLElement>('[data-starter-id]').forEach((row) => {
      row.addEventListener('click', () => {
        const sid = row.dataset.starterId!;
        this.showTeamLineupModal(editingSide, leagueFilter, selectedStarterId === sid ? null : sid);
      });
    });

    this.modalRoot.querySelectorAll<HTMLElement>('[data-bench-id]').forEach((row) => {
      row.addEventListener('click', () => {
        const bid = row.dataset.benchId!;
        if (!selectedStarterId) {
          const benchP = lineup.bench.find((b) => b.id === bid);
          const sameRoleStarter = lineup.startingXI.find((s) => s.role === benchP?.role) ?? lineup.startingXI[10];
          if (sameRoleStarter) {
            const swapped = swapLineupPlayers(lineup, sameRoleStarter.id, bid);
            if (editingSide === 'home') this.homeLineup = swapped;
            else this.awayLineup = swapped;
            this.showTeamLineupModal(editingSide, leagueFilter, null);
          }
          return;
        }
        const swapped = swapLineupPlayers(lineup, selectedStarterId, bid);
        if (editingSide === 'home') this.homeLineup = swapped;
        else this.awayLineup = swapped;
        this.showTeamLineupModal(editingSide, leagueFilter, null);
      });
    });

    document.getElementById('btn-play-from-lineup')?.addEventListener('click', () => {
      this.clearModal();
      this.engine.startMatch(this.homeLineup, this.awayLineup, null);
    });
  }

  // =========================================================================
  // SINGLE CHALLENGE MODE (OFFLINE-READY FIXED BALANCE)
  // =========================================================================
  showChallengesModal(): void {
    const career = StatsStorage.load();
    this.modalRoot.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <div>
            <div class="modal-title">🏆 싱글 도전 모드 (오프라인 지원)</div>
            <div class="modal-subtitle">고정 밸런스 특수 미션 — 다비드 라야 저격 루프 & 2010 vs 2026 WB 세대 대결</div>
          </div>
          <button id="btn-ch-back" class="btn btn-sm btn-ghost">← 메인 메뉴</button>
        </div>
        <div class="challenge-grid">
          ${SINGLE_CHALLENGES.map((c) => {
            const cleared = career.challengesCleared.includes(c.id);
            return `
              <div class="challenge-card ${cleared ? 'cleared' : ''}">
                <div style="display:flex;justify-content:space-between;align-items:center">
                  <span class="rec-badge">${c.badge}</span>
                  ${cleared ? '<span style="color:#4ade80;font-weight:800;font-size:12px">✅ 클리어!</span>' : ''}
                </div>
                <div style="font-size:16px;font-weight:900">${c.title}</div>
                <div style="font-size:12px;color:#cbd5e1;line-height:1.45">${c.subtitle}</div>
                <div style="font-size:11px;color:#facc15">${c.objectiveText}</div>
                <button class="btn btn-gold btn-sm" style="margin-top:auto" data-challenge-id="${c.id}">▶ 도전 시작</button>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;

    document.getElementById('btn-ch-back')?.addEventListener('click', () => this.showMainMenu());
    this.modalRoot.querySelectorAll<HTMLButtonElement>('[data-challenge-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ch = SINGLE_CHALLENGES.find((x) => x.id === btn.dataset.challengeId);
        if (!ch) return;
        const hLineup = buildTeamLineup(getTeamById(ch.homeTeamId));
        const aLineup = buildTeamLineup(getTeamById(ch.awayTeamId));
        this.clearModal();
        this.engine.startMatch(hLineup, aLineup, ch);
      });
    });
  }

  // =========================================================================
  // IN-MATCH SUBSTITUTION MODAL (DIVET 1-CLICK + POSITION RECOMMENDATION)
  // =========================================================================
  showSubModal(side: TeamSide, selectedOutId: string | null = null): void {
    const lineup = side === 'home' ? this.engine.homeLineup : this.engine.awayLineup;
    const used = side === 'home' ? this.engine.stats.homeSubsUsed : this.engine.stats.awaySubsUsed;
    const remaining = Math.max(0, MAX_SUBS - used);
    const livePlayers = this.engine.players.filter((p) => p.team === side);

    this.modalRoot.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <div>
            <div class="modal-title">🔄 선수 교체 (${lineup.team.name})</div>
            <div class="modal-subtitle">남은 교체 카드: <b>${remaining}장</b> · 체력 소진(오버페이스) 선수를 원클릭으로 교체하세요!</div>
          </div>
          <button id="btn-sub-close" class="btn btn-primary btn-sm">▶ 경기 재개</button>
        </div>

        <div class="lineup-cols">
          <div class="section-box">
            <div class="section-label">경기 중인 선수 (체력 & 추천 교체)</div>
            <div class="roster-list">
              ${livePlayers
                .map((sim) => {
                  const rec = this.engine.getRecommendedSub(side, sim.id);
                  const stam = Math.round(sim.stamina);
                  return `
                    <div class="player-row ${sim.overpace ? 'fatigued' : ''} ${selectedOutId === sim.id ? 'selected' : ''}" data-out-id="${sim.id}">
                      <span class="role-tag role-${sim.data.role}">${sim.data.role}</span>
                      <div style="flex:1">
                        <div><b>${sim.data.name}</b> ${sim.sentOff ? '🟥퇴장' : ''} ${sim.overpace ? '<span style="color:#f87171;font-size:11px">⚠오버페이스</span>' : ''}</div>
                        <div style="font-size:11px;color:${stam < 30 ? '#f87171' : '#94a3b8'}">체력 ${stam}%</div>
                      </div>
                      ${
                        !sim.sentOff && remaining > 0 && rec
                          ? `<button class="btn btn-sm btn-primary" data-quick-out="${sim.id}" data-quick-in="${rec.id}" title="포지션 추천 원클릭 교체">⭐ ${rec.name}</button>`
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>

          <div class="section-box">
            <div class="section-label">벤치 대기 선수 (수동 1:1 선택)</div>
            <div class="roster-list">
              ${lineup.bench
                .map(
                  (b) => `
                <div class="player-row" data-in-id="${b.id}">
                  <span class="role-tag role-${b.role}">${b.role}</span>
                  <span>#${b.number} <b>${b.name}</b></span>
                  <span class="ovr-badge">${b.ovr}</span>
                </div>
              `
                )
                .join('')}
            </div>
          </div>
        </div>
      </div>
    `;

    document.getElementById('btn-sub-close')?.addEventListener('click', () => {
      this.clearModal();
      if (this.engine.phase === 'halftime') {
        this.engine.startSecondHalf();
      } else {
        this.engine.setPaused(false);
      }
    });

    // 1-Click Recommended Swap!
    this.modalRoot.querySelectorAll<HTMLButtonElement>('[data-quick-out]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const outId = btn.dataset.quickOut!;
        const inId = btn.dataset.quickIn!;
        if (this.engine.performSubstitution(side, outId, inId)) {
          this.showSubModal(side, null);
        }
      });
    });

    // Manual selection
    this.modalRoot.querySelectorAll<HTMLElement>('[data-out-id]').forEach((row) => {
      row.addEventListener('click', () => {
        this.showSubModal(side, row.dataset.outId!);
      });
    });
    this.modalRoot.querySelectorAll<HTMLElement>('[data-in-id]').forEach((row) => {
      row.addEventListener('click', () => {
        if (!selectedOutId || remaining <= 0) return;
        if (this.engine.performSubstitution(side, selectedOutId, row.dataset.inId!)) {
          this.showSubModal(side, null);
        }
      });
    });
  }

  // =========================================================================
  // PAUSE & HALFTIME (WITH HALFTIME SKIP!)
  // =========================================================================
  showPauseModal(): void {
    this.modalRoot.innerHTML = `
      <div class="modal-card compact">
        <div class="modal-header">
          <div class="modal-title">⏸ 일시정지</div>
          <span class="util-badge">${this.engine.homeLineup.team.shortName} ${this.engine.stats.homeGoals} : ${this.engine.stats.awayGoals} ${this.engine.awayLineup.team.shortName}</span>
        </div>
        <div class="menu-actions">
          <button id="p-resume" class="btn btn-primary btn-span-2">▶ 경기 계속하기</button>
          <button id="p-sub" class="btn">🔄 선수 교체</button>
          <button id="p-restart" class="btn">🔁 경기 다시 시작</button>
          <button id="p-menu" class="btn btn-danger btn-span-2">🏠 메인 메뉴로 나가기</button>
        </div>
      </div>
    `;

    document.getElementById('p-resume')?.addEventListener('click', () => {
      this.clearModal();
      this.engine.setPaused(false);
    });
    document.getElementById('p-sub')?.addEventListener('click', () => this.showSubModal('home'));
    document.getElementById('p-restart')?.addEventListener('click', () => {
      this.clearModal();
      this.engine.startMatch(this.homeLineup, this.awayLineup, this.engine.activeChallenge);
    });
    document.getElementById('p-menu')?.addEventListener('click', () => {
      this.engine.net.leaveMatch();
      this.engine.returnToMenu();
      this.showMainMenu();
    });
  }

  showHalftimeModal(stats: MatchStats): void {
    const totalPos = Math.max(1, stats.homePossessionTicks + stats.awayPossessionTicks);
    const homePos = Math.round((stats.homePossessionTicks / totalPos) * 100);
    this.modalRoot.innerHTML = `
      <div class="modal-card compact">
        <div class="modal-header">
          <div>
            <div class="modal-title">⏱️ 하프타임 (HALF TIME)</div>
            <div class="modal-subtitle">쉬는시간 단축 프리셋 — 버튼 하나로 후반전 즉시 시작!</div>
          </div>
        </div>
        <div class="summary-score-banner">
          <div class="summary-team"><div class="summary-team-name">${this.engine.homeLineup.team.name}</div></div>
          <div class="summary-big-score">${stats.homeGoals} - ${stats.awayGoals}</div>
          <div class="summary-team"><div class="summary-team-name">${this.engine.awayLineup.team.name}</div></div>
        </div>
        <div class="stat-table">
          <div class="stat-row"><span class="stat-val">${homePos}%</span><span class="stat-lbl">점유율</span><span class="stat-val">${100 - homePos}%</span></div>
          <div class="stat-row"><span class="stat-val">${stats.homeShots}</span><span class="stat-lbl">슈팅</span><span class="stat-val">${stats.awayShots}</span></div>
          <div class="stat-row"><span class="stat-val">${stats.homeWoodwork}</span><span class="stat-lbl">골대 강타</span><span class="stat-val">${stats.awayWoodwork}</span></div>
        </div>
        <div class="menu-actions">
          <button id="ht-skip" class="btn btn-primary btn-span-2">⚡ 하프타임 스킵 — 후반전 바로 시작</button>
          <button id="ht-sub" class="btn btn-span-2">🔄 후반전 전 선수 교체하기</button>
        </div>
      </div>
    `;

    document.getElementById('ht-skip')?.addEventListener('click', () => {
      this.clearModal();
      this.engine.startSecondHalf();
    });
    document.getElementById('ht-sub')?.addEventListener('click', () => {
      this.showSubModal('home');
    });
  }

  // =========================================================================
  // END-OF-MATCH ONE-PAGE SUMMARY CARD (한 장 요약 카드)
  // =========================================================================
  showSummaryModal(stats: MatchStats, challengeCleared: boolean): void {
    const totalPos = Math.max(1, stats.homePossessionTicks + stats.awayPossessionTicks);
    const homePos = Math.round((stats.homePossessionTicks / totalPos) * 100);
    const awayPos = 100 - homePos;
    const ch = this.engine.activeChallenge;

    this.modalRoot.innerHTML = `
      <div class="modal-card compact">
        <div class="modal-header">
          <div>
            <div class="modal-title">🏁 경기 종료 — 한 장 요약 카드</div>
            <div class="modal-subtitle">전적 및 라이벌 기록이 브라우저(localStorage)에 자동 저장되었습니다</div>
          </div>
        </div>

        ${
          ch
            ? `<div class="info-banner" style="margin-bottom:12px;border-color:${challengeCleared ? '#22c55e' : '#f59e0b'};color:${challengeCleared ? '#86efac' : '#fde68a'}">
                ${challengeCleared ? '🏆 도전 모드 클리어 성공!' : '🔥 도전 미션 아쉽게 실패 — 다시 도전해보세요!'} (${ch.title})
              </div>`
            : ''
        }

        <div class="summary-score-banner">
          <div class="summary-team">
            <div class="summary-team-name">${this.engine.homeLineup.team.name}</div>
          </div>
          <div class="summary-big-score">${stats.homeGoals} : ${stats.awayGoals}</div>
          <div class="summary-team">
            <div class="summary-team-name">${this.engine.awayLineup.team.name}</div>
          </div>
        </div>

        <div class="stat-table">
          <div class="stat-row"><span class="stat-val">${homePos}%</span><span class="stat-lbl">점유율</span><span class="stat-val">${awayPos}%</span></div>
          <div class="stat-row"><span class="stat-val">${stats.homeShots} (${stats.homeShotsOnTarget})</span><span class="stat-lbl">슛 (유효)</span><span class="stat-val">${stats.awayShots} (${stats.awayShotsOnTarget})</span></div>
          <div class="stat-row"><span class="stat-val">${stats.homeWoodwork}</span><span class="stat-lbl">💥 골대 강타</span><span class="stat-val">${stats.awayWoodwork}</span></div>
          <div class="stat-row"><span class="stat-val">${stats.homeOffsides}</span><span class="stat-lbl">🚩 오프사이드</span><span class="stat-val">${stats.awayOffsides}</span></div>
          <div class="stat-row"><span class="stat-val">${stats.homeRayaSaves}</span><span class="stat-lbl">🧤 다비드 라야 선방</span><span class="stat-val">${stats.awayRayaSaves}</span></div>
          <div class="stat-row"><span class="stat-val">🟨${stats.homeYellows} 🟥${stats.homeReds}</span><span class="stat-lbl">경고 / 퇴장</span><span class="stat-val">🟨${stats.awayYellows} 🟥${stats.awayReds}</span></div>
          ${
            stats.longestFkGoalMeters > 0
              ? `<div class="stat-row"><span class="stat-val">🎯</span><span class="stat-lbl">최장 프리킥 득점 거리</span><span class="stat-val">${stats.longestFkGoalMeters}m</span></div>`
              : ''
          }
        </div>

        <div class="menu-actions">
          <button id="sum-rematch" class="btn btn-primary">🔁 다시 하기</button>
          <button id="sum-teams" class="btn btn-cyan">👕 팀 바꾸기</button>
          <button id="sum-menu" class="btn btn-ghost btn-span-2">🏠 메인 메뉴</button>
        </div>
      </div>
    `;

    document.getElementById('sum-rematch')?.addEventListener('click', () => {
      this.clearModal();
      this.engine.startMatch(this.homeLineup, this.awayLineup, this.engine.activeChallenge);
    });
    document.getElementById('sum-teams')?.addEventListener('click', () => {
      this.engine.returnToMenu();
      this.showTeamLineupModal('home', this.homeLineup.team.leagueGroup);
    });
    document.getElementById('sum-menu')?.addEventListener('click', () => {
      this.engine.net.leaveMatch();
      this.engine.returnToMenu();
      this.showMainMenu();
    });
  }

  // =========================================================================
  // LOCAL CAREER STATS & RIVALRY RECORDS (localStorage)
  // =========================================================================
  showStatsModal(): void {
    const c = StatsStorage.load();
    const rivalries = Object.values(c.rivalries).sort((a, b) => b.matches - a.matches).slice(0, 6);

    this.modalRoot.innerHTML = `
      <div class="modal-card compact">
        <div class="modal-header">
          <div>
            <div class="modal-title">📊 내 전적 및 라이벌 기록</div>
            <div class="modal-subtitle">localStorage에 자동 누적되는 교실 리그 기록</div>
          </div>
          <button id="st-back" class="btn btn-sm btn-ghost">← 돌아가기</button>
        </div>

        <div class="stat-table">
          <div class="stat-row"><span class="stat-val">${c.matchesPlayed}경기</span><span class="stat-lbl">통산 전적</span><span class="stat-val">${c.wins}승 ${c.draws}무 ${c.losses}패</span></div>
          <div class="stat-row"><span class="stat-val">${c.goalsScored}득</span><span class="stat-lbl">득점 / 실점</span><span class="stat-val">${c.goalsConceded}실</span></div>
          <div class="stat-row"><span class="stat-val">🧤</span><span class="stat-lbl">다비드 라야 선방 목격</span><span class="stat-val">${c.rayaSavesTotal}회</span></div>
          <div class="stat-row"><span class="stat-val">🎯</span><span class="stat-lbl">최장 프리킥 득점 거리</span><span class="stat-val">${c.longestFreeKickMeters}m</span></div>
          <div class="stat-row"><span class="stat-val">💥 ${c.woodworkTotal}</span><span class="stat-lbl">골대 강타 / 레드카드</span><span class="stat-val">🟥 ${c.redCardsTotal}</span></div>
          <div class="stat-row"><span class="stat-val">🏆</span><span class="stat-lbl">클리어한 싱글 도전</span><span class="stat-val">${c.challengesCleared.length} / ${SINGLE_CHALLENGES.length}</span></div>
        </div>

        <div class="section-box" style="margin-bottom:14px">
          <div class="section-label">자주 붙는 라이벌 매치 상대 전적</div>
          ${
            rivalries.length === 0
              ? '<div style="font-size:12px;color:#94a3b8">아직 기록된 라이벌 매치가 없습니다. 경기를 플레이해보세요!</div>'
              : rivalries
                  .map(
                    (r) => `
                  <div style="display:flex;justify-content:space-between;padding:5px 0;font-size:12px;border-bottom:1px solid rgba(255,255,255,0.06)">
                    <span><b>${r.teamAName}</b> vs <b>${r.teamBName}</b></span>
                    <span style="color:#fde047;font-weight:800">${r.teamAWins}승 ${r.draws}무 ${r.teamBWins}패 (${r.matches}전)</span>
                  </div>
                `
                  )
                  .join('')
          }
        </div>

        <div style="display:flex;justify-content:flex-end">
          <button id="st-reset" class="btn btn-sm btn-danger">기록 초기화</button>
        </div>
      </div>
    `;

    document.getElementById('st-back')?.addEventListener('click', () => this.showMainMenu());
    document.getElementById('st-reset')?.addEventListener('click', () => {
      StatsStorage.reset();
      this.showStatsModal();
    });
  }

  // =========================================================================
  // MULTIPLAYER: NAME SEARCH + DIRECT CHALLENGE & CLASSIC WSS(443) ROOM CODE
  // =========================================================================
  showMultiplayerModal(): void {
    this.activeModalKind = 'multiplayer';
    const net = this.engine.net;
    const defaultUrl = NetworkManager.getDefaultWsUrl();

    if (!net.lobbyConnected && this.playerName) {
      net.connectLobby(this.playerName, this.homeLineup.team.id, this.mpServerUrl || undefined);
    }

    this.modalRoot.innerHTML = `
      <div class="modal-card compact">
        <div class="modal-header">
          <div>
            <div class="modal-title">⚔️ 온라인 친구 대전 (WSS 443)</div>
            <div class="modal-subtitle">내 이름: <b>${this.escapeHtml(this.playerName)}</b> · 15Hz 경량 동기화 · 고지연 시 유령 AI 대행</div>
          </div>
          <button id="mp-back" class="btn btn-sm btn-ghost">← 돌아가기</button>
        </div>

        <div class="tab-row">
          <button id="mp-tab-friends" class="tab-btn ${this.mpActiveTab === 'friends' ? 'active' : ''}">
            🔍 이름으로 검색 & 대전 요청
          </button>
          <button id="mp-tab-room" class="tab-btn ${this.mpActiveTab === 'room' ? 'active' : ''}">
            🔑 룸 코드로 입장
          </button>
        </div>

        <div class="info-banner" id="mp-status-box" style="margin-bottom:12px">${this.escapeHtml(this.mpStatusText)}</div>

        ${
          this.mpActiveTab === 'friends'
            ? `
          <div style="display:flex;gap:8px;margin-bottom:8px">
            <input
              id="mp-search-input"
              class="search-input"
              type="text"
              placeholder="🔍 친구 이름을 입력하세요 (예: 김민수)"
              value="${this.escapeHtml(this.mpSearchQuery)}"
              autocomplete="off"
            />
            <button id="mp-reconnect" class="btn btn-sm" title="서버 다시 연결">🔄</button>
          </div>
          <div id="mp-friend-list" class="friend-list"></div>
          <div class="setting-item" style="margin-bottom:12px">
            <label>WSS 서버 URL (기본값 사용 시 비워두세요: ${defaultUrl})</label>
            <input id="mp-server-url" type="text" placeholder="${defaultUrl}" value="${this.escapeHtml(this.mpServerUrl)}" />
          </div>
        `
            : `
          <div class="settings-grid" style="margin-bottom:12px">
            <div class="setting-item">
              <label>룸 코드 (친구와 같은 코드 입력)</label>
              <input id="mp-room-code" type="text" maxlength="8" value="${this.escapeHtml(this.mpRoomInput)}" />
            </div>
            <div class="setting-item">
              <label>WSS 서버 URL (기본 443 /ws)</label>
              <input id="mp-server-url" type="text" placeholder="${defaultUrl}" value="${this.escapeHtml(this.mpServerUrl)}" />
            </div>
          </div>
          <div class="menu-actions" style="margin-bottom:10px">
            <button id="mp-connect" class="btn btn-cyan">🔗 룸 입장 / 생성</button>
            <button id="mp-start" class="btn btn-primary" ${net.status === 'connected' && net.role === 'host' ? '' : 'disabled style="opacity:0.45;cursor:not-allowed"'}>⚽ 멀티 경기 시작</button>
          </div>
        `
        }

        <div class="menu-actions">
          <button id="mp-fallback-single" class="btn btn-ghost">🤖 오프라인 싱글로 전환</button>
          <button id="mp-fallback-2p" class="btn btn-ghost">👥 로컬 2인 대전으로 전환</button>
        </div>
      </div>
    `;

    net.onStatusChange = (status, info) => {
      this.mpStatusText = info ?? status;
      const box = document.getElementById('mp-status-box');
      if (box) box.textContent = this.mpStatusText;
      const startBtn = document.getElementById('mp-start') as HTMLButtonElement | null;
      if (startBtn) {
        const canStart = status === 'connected' && net.role === 'host';
        startBtn.disabled = !canStart;
        startBtn.style.opacity = canStart ? '1' : '0.45';
        startBtn.style.cursor = canStart ? 'pointer' : 'not-allowed';
      }
    };

    document.getElementById('mp-back')?.addEventListener('click', () => {
      net.cancelChallenge();
      this.showMainMenu();
    });
    document.getElementById('mp-tab-friends')?.addEventListener('click', () => {
      this.mpActiveTab = 'friends';
      this.showMultiplayerModal();
    });
    document.getElementById('mp-tab-room')?.addEventListener('click', () => {
      this.mpActiveTab = 'room';
      this.showMultiplayerModal();
    });

    if (this.mpActiveTab === 'friends') {
      const searchEl = document.getElementById('mp-search-input') as HTMLInputElement;
      searchEl?.addEventListener('input', () => {
        this.mpSearchQuery = searchEl.value;
        this.refreshFriendListDOM();
      });
      document.getElementById('mp-reconnect')?.addEventListener('click', () => {
        const urlEl = document.getElementById('mp-server-url') as HTMLInputElement;
        this.mpServerUrl = urlEl?.value.trim() || '';
        net.connectLobby(this.playerName, this.homeLineup.team.id, this.mpServerUrl || undefined);
        this.mpStatusText = '서버에 다시 연결하는 중...';
        const box = document.getElementById('mp-status-box');
        if (box) box.textContent = this.mpStatusText;
      });
      this.refreshFriendListDOM();
    } else {
      document.getElementById('mp-connect')?.addEventListener('click', () => {
        const codeEl = document.getElementById('mp-room-code') as HTMLInputElement;
        const urlEl = document.getElementById('mp-server-url') as HTMLInputElement;
        this.mpRoomInput = codeEl.value.trim().toUpperCase() || 'GOAL';
        this.mpServerUrl = urlEl.value.trim();
        net.connect(this.mpRoomInput, this.homeLineup.team.id, this.mpServerUrl || undefined);
      });

      document.getElementById('mp-start')?.addEventListener('click', () => {
        if (net.status !== 'connected' || net.role !== 'host') return;
        net.sendStartMatch(
          this.homeLineup.team.id,
          this.awayLineup.team.id,
          this.engine.settings.weather,
          this.engine.settings.halfDurationSec
        );
        this.clearModal();
        this.engine.startMatch(this.homeLineup, this.awayLineup, null);
      });
    }

    document.getElementById('mp-fallback-single')?.addEventListener('click', () => {
      net.leaveMatch();
      this.clearModal();
      this.engine.startMatch(this.homeLineup, this.awayLineup, null);
    });
    document.getElementById('mp-fallback-2p')?.addEventListener('click', () => {
      net.leaveMatch();
      this.engine.settings.controlScheme = 'local_2p';
      this.engine.input.setScheme('local_2p');
      this.clearModal();
      this.engine.startMatch(this.homeLineup, this.awayLineup, null);
    });
  }

  private refreshFriendListDOM(): void {
    const listEl = document.getElementById('mp-friend-list');
    if (!listEl) return;

    const net = this.engine.net;
    if (!net.lobbyConnected) {
      listEl.innerHTML = `
        <div class="friend-row" style="justify-content:center;color:#94a3b8;font-size:12px;padding:18px">
          서버에 연결되지 않았습니다. 🔄 재연결을 누르거나 오프라인 모드를 이용하세요.
        </div>
      `;
      return;
    }

    const q = this.mpSearchQuery.trim().toLowerCase();
    const others = net.onlinePlayers.filter(
      (p) => p.id !== net.myId && (!q || p.name.toLowerCase().includes(q))
    );

    if (others.length === 0) {
      listEl.innerHTML = `
        <div class="friend-row" style="justify-content:center;color:#94a3b8;font-size:12px;padding:18px;text-align:center">
          ${
            q
              ? `'${this.escapeHtml(this.mpSearchQuery)}' 이름으로 접속 중인 친구가 없습니다.`
              : `현재 대기 중인 다른 친구가 없습니다.<br/>친구가 접속해 이름을 입력하면 자동으로 목록에 표시됩니다! (현재 전체 접속: ${net.onlinePlayers.length}명)`
          }
        </div>
      `;
      return;
    }

    listEl.innerHTML = others
      .map((p) => {
        const team = getTeamById(p.teamId);
        const isPendingToThis = net.pendingOutgoing?.targetName === p.name;
        return `
          <div class="friend-row">
            <div class="friend-meta">
              <div class="friend-name">
                <span class="status-dot ${p.status === 'idle' ? 'status-idle' : 'status-busy'}"></span>
                ${this.escapeHtml(p.name)}
              </div>
              <div class="friend-sub">
                <span>${this.escapeHtml(team.name)}</span>
                <span>·</span>
                <span>${p.status === 'idle' ? '대전 가능' : '경기 중'}</span>
              </div>
            </div>
            ${
              isPendingToThis
                ? `<button class="btn btn-sm btn-danger" data-cancel-ch="1">⏳ 요청 취소</button>`
                : `<button class="btn btn-sm btn-cyan" data-challenge-target="${p.id}" ${p.status !== 'idle' ? 'disabled style="opacity:0.45"' : ''}>⚔️ 대전 요청하기</button>`
            }
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll<HTMLButtonElement>('[data-challenge-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.challengeTarget!;
        net.sendChallenge(
          targetId,
          this.homeLineup.team.id,
          this.engine.settings.weather,
          this.engine.settings.halfDurationSec
        );
      });
    });

    listEl.querySelectorAll<HTMLButtonElement>('[data-cancel-ch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        net.cancelChallenge();
        this.refreshFriendListDOM();
      });
    });
  }
}
