import { GHOST_AI_PING_MS, GHOST_AI_SILENCE_MS, NET_SYNC_HZ } from '../engine/Constants';
import type { InputState, MatchPhase, NetMessage, WeatherPreset } from '../types/game';
import { InputManager } from '../input/InputManager';

export type NetConnectionStatus = 'offline' | 'connecting' | 'waiting' | 'connected' | 'error';

export class NetworkManager {
  private ws: WebSocket | null = null;
  status: NetConnectionStatus = 'offline';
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

  onStatusChange?: (status: NetConnectionStatus, info?: string) => void;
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

  connect(roomCode: string, teamId: string, customUrl?: string): void {
    this.disconnect();
    const code = roomCode.trim().toUpperCase() || 'GOAL';
    this.roomCode = code;
    this.status = 'connecting';
    this.onStatusChange?.('connecting', `${code} 룸 연결 중...`);

    const url = (customUrl && customUrl.trim()) || NetworkManager.getDefaultWsUrl();

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      const connectTimeout = window.setTimeout(() => {
        if (this.status === 'connecting') {
          this.disconnect();
          this.status = 'error';
          this.onStatusChange?.(
            'error',
            'WSS 서버에 연결할 수 없습니다. 오프라인 싱글/도전/로컬 대전으로 즉시 전환할 수 있어요!'
          );
        }
      }, 3500);

      ws.onopen = () => {
        window.clearTimeout(connectTimeout);
        this.lastRemotePacketAt = performance.now();
        this.send({ t: 'JOIN', room: code, teamId, name: 'Player' });
        this.pingIntervalId = window.setInterval(() => {
          this.send({ t: 'PING', ts: performance.now() });
        }, 1200);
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
        window.clearTimeout(connectTimeout);
        this.status = 'error';
        this.onStatusChange?.(
          'error',
          '학교 와이파이 또는 서버 연결 실패 — 오프라인 모드로 바로 플레이할 수 있습니다.'
        );
      };

      ws.onclose = () => {
        window.clearTimeout(connectTimeout);
        if (this.pingIntervalId !== null) {
          window.clearInterval(this.pingIntervalId);
          this.pingIntervalId = null;
        }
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

  private handleMessage(msg: NetMessage): void {
    if (msg.t === 'PONG') {
      this.pingMs = Math.round(performance.now() - msg.ts);
      return;
    }
    if (msg.t === 'ROOM_STATE') {
      this.role = msg.role;
      this.peers = msg.peers;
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

  /**
   * 15Hz Event-Driven Sync (NO 22-player full coordinate spam!).
   * Updates Ghost AI fault-tolerance state continuously.
   */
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
      // Keep movement continuous but clear edge-trigger flags after consumption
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

  disconnect(): void {
    if (this.pingIntervalId !== null) {
      window.clearInterval(this.pingIntervalId);
      this.pingIntervalId = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.status = 'offline';
    this.peers = 0;
    this.ghostAiActive = false;
    this.remoteInput = null;
  }
}

