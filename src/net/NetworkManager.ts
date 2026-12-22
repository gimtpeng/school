import { GHOST_AI_PING_MS, GHOST_AI_SILENCE_MS, NET_SYNC_HZ } from '../engine/Constants';
import type {
  IncomingChallenge,
  InputState,
  MatchPhase,
  NetMessage,
  OnlinePlayer,
  WeatherPreset
} from '../types/game';
import { InputManager } from '../input/InputManager';

export type NetConnectionStatus = 'offline' | 'connecting' | 'waiting' | 'connected' | 'error';

export class NetworkManager {
  private ws: WebSocket | null = null;
  status: NetConnectionStatus = 'offline';
  lobbyConnected = false;
  myId: string | null = null;
  myName = '';
  myTeamId = 'rma_2627';
  onlinePlayers: OnlinePlayer[] = [];
  opponentName = '';

  pendingOutgoing: { challengeId: string; targetName: string } | null = null;
  incomingChallenge: IncomingChallenge | null = null;

  role: 'host' | 'guest' = 'host';
  roomCode = '';
  peers = 0;
  pingMs = 0;
  ghostAiActive = false;

  private lastRemotePacketAt = 0;
  private seq = 0;
  private sendAccumulator = 0;
  private pingIntervalId: number | null = null;
  private remoteInput: InputState | null = null;
  private currentUrl = '';

  onStatusChange?: (status: NetConnectionStatus, info?: string) => void;
  onLobbyUpdate?: (players: OnlinePlayer[], connected: boolean) => void;
  onIncomingChallenge?: (challenge: IncomingChallenge | null) => void;
  onChallengeResult?: (msg: Extract<NetMessage, { t: 'CHALLENGE_RESULT' }>) => void;
  onStartMatch?: (msg: Extract<NetMessage, { t: 'START_MATCH' }>) => void;
  onTick?: (msg: Extract<NetMessage, { t: 'TICK' }>) => void;
  onEvent?: (msg: Extract<NetMessage, { t: 'EVENT' }>) => void;

  /**
   * Builds single-path WSS(443) or local dev WS URL.
   */
  static getDefaultWsUrl(): string {
    const isHttps = window.location.protocol === 'https:';
    const proto = isHttps ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }

  /**
   * Connects to the WebSocket lobby and registers the player's name so classmates
   * can search by name and send match challenges immediately!
   */
  connectLobby(name: string, teamId: string, customUrl?: string): void {
    this.myName = name.trim().slice(0, 16);
    this.myTeamId = teamId;
    const url = (customUrl && customUrl.trim()) || NetworkManager.getDefaultWsUrl();

    // If already connected to same server, just refresh registration!
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.currentUrl === url) {
      this.send({ t: 'REGISTER', name: this.myName, teamId: this.myTeamId });
      return;
    }

    this.closeSocketOnly();
    this.currentUrl = url;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.lobbyConnected = true;
        this.lastRemotePacketAt = performance.now();
        this.send({ t: 'REGISTER', name: this.myName, teamId: this.myTeamId });
        this.startPingLoop();
        this.onLobbyUpdate?.(this.onlinePlayers, true);
      };

      ws.onmessage = (ev) => {
        this.lastRemotePacketAt = performance.now();
        try {
          const msg = JSON.parse(String(ev.data)) as NetMessage;
          this.handleMessage(msg);
        } catch {
          // ignore malformed packet
        }
      };

      ws.onerror = () => {
        this.lobbyConnected = false;
        this.onLobbyUpdate?.([], false);
      };

      ws.onclose = () => {
        this.stopPingLoop();
        this.lobbyConnected = false;
        this.onlinePlayers = [];
        this.pendingOutgoing = null;
        this.incomingChallenge = null;
        this.onIncomingChallenge?.(null);
        this.onLobbyUpdate?.([], false);
        if (this.status === 'connected') {
          this.ghostAiActive = true;
          this.onStatusChange?.('error', '연결 끊김 — 유령 AI가 대신 플레이합니다!');
        }
      };
    } catch {
      this.lobbyConnected = false;
      this.onLobbyUpdate?.([], false);
    }
  }

  updatePresence(name: string, teamId: string): void {
    this.myName = name.trim().slice(0, 16);
    this.myTeamId = teamId;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({ t: 'REGISTER', name: this.myName, teamId: this.myTeamId });
    }
  }

  sendChallenge(targetId: string, fromTeamId: string, weather: WeatherPreset, halfSec: number): void {
    if (!this.lobbyConnected) return;
    this.send({ t: 'CHALLENGE_SEND', targetId, fromTeamId, weather, halfSec });
  }

  cancelChallenge(): void {
    if (!this.pendingOutgoing) return;
    this.send({ t: 'CHALLENGE_CANCEL', challengeId: this.pendingOutgoing.challengeId });
    this.pendingOutgoing = null;
  }

  respondChallenge(challengeId: string, accept: boolean, responderTeamId: string): void {
    this.send({ t: 'CHALLENGE_RESPOND', challengeId, accept, responderTeamId });
    this.incomingChallenge = null;
    this.onIncomingChallenge?.(null);
  }

  /**
   * Classic Room-Code Connect (still supported seamlessly over same socket!).
   */
  connect(roomCode: string, teamId: string, customUrl?: string): void {
    const code = roomCode.trim().toUpperCase() || 'GOAL';
    this.roomCode = code;
    this.myTeamId = teamId;
    this.status = 'connecting';
    this.onStatusChange?.('connecting', `${code} 룸 연결 중...`);

    const url = (customUrl && customUrl.trim()) || NetworkManager.getDefaultWsUrl();

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.currentUrl === url) {
      this.send({ t: 'JOIN', room: code, teamId, name: this.myName || 'Player' });
      return;
    }

    this.closeSocketOnly();
    this.currentUrl = url;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      const connectTimeout = window.setTimeout(() => {
        if (this.status === 'connecting') {
          this.status = 'error';
          this.onStatusChange?.(
            'error',
            'WSS 서버에 연결할 수 없습니다. 오프라인 싱글/도전/로컬 대전으로 즉시 전환할 수 있어요!'
          );
        }
      }, 3500);

      ws.onopen = () => {
        window.clearTimeout(connectTimeout);
        this.lobbyConnected = true;
        this.lastRemotePacketAt = performance.now();
        if (this.myName) {
          this.send({ t: 'REGISTER', name: this.myName, teamId });
        }
        this.send({ t: 'JOIN', room: code, teamId, name: this.myName || 'Player' });
        this.startPingLoop();
      };

      ws.onmessage = (ev) => {
        this.lastRemotePacketAt = performance.now();
        try {
          const msg = JSON.parse(String(ev.data)) as NetMessage;
          this.handleMessage(msg);
        } catch {
          // ignore
        }
      };

      ws.onerror = () => {
        window.clearTimeout(connectTimeout);
        this.status = 'error';
        this.lobbyConnected = false;
        this.onStatusChange?.(
          'error',
          '학교 와이파이 또는 서버 연결 실패 — 오프라인 모드로 바로 플레이할 수 있습니다.'
        );
      };

      ws.onclose = () => {
        window.clearTimeout(connectTimeout);
        this.stopPingLoop();
        this.lobbyConnected = false;
        if (this.status === 'connected') {
          this.ghostAiActive = true;
          this.onStatusChange?.('error', '연결 끊김 — 유령 AI가 대신 플레이합니다!');
        }
      };
    } catch {
      this.status = 'error';
      this.onStatusChange?.('error', 'WebSocket 초기화 실패 — 오프라인 모드를 이용하세요.');
    }
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingIntervalId = window.setInterval(() => {
      this.send({ t: 'PING', ts: performance.now() });
    }, 1200);
  }

  private stopPingLoop(): void {
    if (this.pingIntervalId !== null) {
      window.clearInterval(this.pingIntervalId);
      this.pingIntervalId = null;
    }
  }

  private handleMessage(msg: NetMessage): void {
    if (msg.t === 'PONG') {
      this.pingMs = Math.round(performance.now() - msg.ts);
      return;
    }
    if (msg.t === 'REGISTERED') {
      this.myId = msg.myId;
      this.myName = msg.name;
      this.onlinePlayers = msg.players;
      this.lobbyConnected = true;
      this.onLobbyUpdate?.(this.onlinePlayers, true);
      return;
    }
    if (msg.t === 'LOBBY_LIST') {
      this.onlinePlayers = msg.players;
      this.onLobbyUpdate?.(this.onlinePlayers, this.lobbyConnected);
      return;
    }
    if (msg.t === 'CHALLENGE_RECEIVED') {
      this.incomingChallenge = {
        challengeId: msg.challengeId,
        fromId: msg.fromId,
        fromName: msg.fromName,
        fromTeamId: msg.fromTeamId,
        weather: msg.weather,
        halfSec: msg.halfSec
      };
      this.onIncomingChallenge?.(this.incomingChallenge);
      return;
    }
    if (msg.t === 'CHALLENGE_RESULT') {
      if (msg.status === 'sent') {
        this.pendingOutgoing = {
          challengeId: msg.challengeId,
          targetName: msg.opponentName || '상대'
        };
      } else {
        if (this.pendingOutgoing?.challengeId === msg.challengeId || !msg.challengeId) {
          this.pendingOutgoing = null;
        }
        if (this.incomingChallenge?.challengeId === msg.challengeId) {
          this.incomingChallenge = null;
          this.onIncomingChallenge?.(null);
        }
        if (msg.status === 'accepted' && msg.room && msg.role) {
          this.roomCode = msg.room;
          this.role = msg.role;
          this.peers = 2;
          this.status = 'connected';
          this.opponentName = msg.opponentName || '';
          this.ghostAiActive = false;
          this.lastRemotePacketAt = performance.now();
        }
      }
      this.onChallengeResult?.(msg);
      return;
    }
    if (msg.t === 'ROOM_STATE') {
      this.role = msg.role;
      this.peers = msg.peers;
      this.roomCode = msg.room;
      this.status = msg.peers >= 2 ? 'connected' : 'waiting';
      this.onStatusChange?.(
        this.status,
        this.peers >= 2
          ? `룸 [${msg.room}] 2인 연결 완료 (${this.role === 'host' ? '홈/호스트' : '원정/게스트'})`
          : `룸 [${msg.room}] 상대 입장 대기 중... (코드 공유)`
      );
      return;
    }
    if (msg.t === 'START_MATCH') {
      this.onStartMatch?.(msg);
      return;
    }
    if (msg.t === 'INPUT') {
      this.remoteInput = InputManager.decodeMask(msg.mx, msg.mz, msg.mask, msg.pwr);
      return;
    }
    if (msg.t === 'TICK') {
      this.onTick?.(msg);
      return;
    }
    if (msg.t === 'EVENT') {
      this.onEvent?.(msg);
    }
  }

  send(msg: NetMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  sendStartMatch(homeTeamId: string, awayTeamId: string, weather: WeatherPreset, halfSec: number): void {
    this.send({ t: 'START_MATCH', homeTeamId, awayTeamId, weather, halfSec });
  }

  sendEvent(kind: Extract<NetMessage, { t: 'EVENT' }>['kind'], payload: Record<string, unknown>): void {
    if (this.status !== 'connected') return;
    this.send({ t: 'EVENT', kind, payload });
  }

  stepNetwork(
    dt: number,
    localInput: InputState,
    tickData?: {
      time: number;
      phase: MatchPhase;
      b: [number, number, number, number, number, number];
      own: string | null;
      hc: [string, number, number, number];
      ac: [string, number, number, number];
      sc: [number, number];
    }
  ): void {
    if (this.status !== 'connected') {
      this.ghostAiActive = false;
      return;
    }

    const silenceMs = performance.now() - this.lastRemotePacketAt;
    this.ghostAiActive = this.pingMs > GHOST_AI_PING_MS || silenceMs > GHOST_AI_SILENCE_MS;

    this.sendAccumulator += dt;
    const interval = 1 / NET_SYNC_HZ;
    if (this.sendAccumulator < interval) return;
    this.sendAccumulator = 0;
    this.seq += 1;

    if (this.role === 'guest') {
      const mask = InputManager.encodeMask(localInput);
      const pwr = Math.max(localInput.shootPower, localInput.lobPower, localInput.throughPower);
      this.send({
        t: 'INPUT',
        seq: this.seq,
        mx: Number(localInput.moveX.toFixed(2)),
        mz: Number(localInput.moveZ.toFixed(2)),
        mask,
        pwr: Number(pwr.toFixed(2))
      });
    } else if (this.role === 'host' && tickData) {
      this.send({
        t: 'TICK',
        seq: this.seq,
        time: Number(tickData.time.toFixed(2)),
        phase: tickData.phase,
        b: tickData.b.map((v) => Number(v.toFixed(2))) as [number, number, number, number, number, number],
        own: tickData.own,
        hc: [tickData.hc[0], Number(tickData.hc[1].toFixed(2)), Number(tickData.hc[2].toFixed(2)), Number(tickData.hc[3].toFixed(2))],
        ac: [tickData.ac[0], Number(tickData.ac[1].toFixed(2)), Number(tickData.ac[2].toFixed(2)), Number(tickData.ac[3].toFixed(2))],
        sc: tickData.sc
      });
    }
  }

  consumeRemoteInput(): InputState | null {
    const inp = this.remoteInput;
    if (inp) {
      this.remoteInput = {
        ...inp,
        shootReleased: false,
        passPressed: false,
        lobReleased: false,
        throughReleased: false,
        runPressed: false,
        tacklePressed: false,
        offsideTrapPressed: false
      };
    }
    return inp;
  }

  isMultiplayerActive(): boolean {
    return this.status === 'connected';
  }

  /**
   * Leaves an active match room while STAYING connected to the online lobby
   * so classmates can still search your name and challenge you!
   */
  leaveMatch(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({ t: 'LEAVE_MATCH' });
    }
    this.status = 'offline';
    this.roomCode = '';
    this.peers = 0;
    this.opponentName = '';
    this.ghostAiActive = false;
    this.remoteInput = null;
  }

  private closeSocketOnly(): void {
    this.stopPingLoop();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  disconnect(): void {
    this.leaveMatch();
    this.closeSocketOnly();
    this.lobbyConnected = false;
    this.onlinePlayers = [];
    this.pendingOutgoing = null;
    this.incomingChallenge = null;
  }
}
