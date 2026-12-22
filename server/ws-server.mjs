/**
 * Ultra-Lightweight Room-Code & Name-Challenge WebSocket Relay Server (WSS / Port 443 compatible)
 * Designed for school Wi-Fi firewalls (single HTTPS/WSS 443 path, zero WebRTC/UDP).
 *
 * Features:
 * - Online Player Name Directory (REGISTER / LOBBY_LIST)
 * - Direct Friend Match Challenge by Name (CHALLENGE_SEND / RECEIVED / RESPOND / CANCEL)
 * - Classic Room-Code Join (JOIN / ROOM_STATE)
 * - 15Hz Compact Event-Driven Relay (TICK / INPUT / EVENT / PING-PONG)
 *
 * Usage:
 *   Local dev:  node server/ws-server.mjs                 (listens on ws://0.0.0.0:8080/ws)
 *   Prod WSS:   PORT=443 TLS_KEY=key.pem TLS_CERT=cert.pem node server/ws-server.mjs
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 8080);
const TLS_KEY = process.env.TLS_KEY;
const TLS_CERT = process.env.TLS_CERT;

const rooms = new Map();       // roomCode -> { host: ws|null, guest: ws|null, hostTeamId, guestTeamId }
const clients = new Map();     // ws -> { id, name, teamId, status: 'idle'|'in_match', room: string|null, role: 'host'|'guest'|null }
const clientsById = new Map(); // id -> ws
const challenges = new Map();  // challengeId -> { id, fromId, targetId, fromTeamId, weather, halfSec }

let nextClientSeq = 1;
let nextChallengeSeq = 1;

function sendJson(ws, obj) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(obj));
  }
}

function getLobbyPlayers() {
  const list = [];
  for (const info of clients.values()) {
    if (!info.name) continue;
    list.push({
      id: info.id,
      name: info.name,
      teamId: info.teamId || 'rma_2627',
      status: info.status
    });
  }
  return list;
}

function broadcastLobbyList() {
  const payload = JSON.stringify({ t: 'LOBBY_LIST', players: getLobbyPlayers() });
  for (const ws of clients.keys()) {
    if (ws.readyState === 1) ws.send(payload);
  }
}

function broadcastRoomState(code) {
  const room = rooms.get(code);
  if (!room) return;
  const peers = (room.host ? 1 : 0) + (room.guest ? 1 : 0);
  if (room.host) {
    sendJson(room.host, {
      t: 'ROOM_STATE',
      room: code,
      role: 'host',
      peers,
      hostTeamId: room.hostTeamId,
      guestTeamId: room.guestTeamId
    });
  }
  if (room.guest) {
    sendJson(room.guest, {
      t: 'ROOM_STATE',
      room: code,
      role: 'guest',
      peers,
      hostTeamId: room.hostTeamId,
      guestTeamId: room.guestTeamId
    });
  }
}

function removeFromCurrentRoom(ws) {
  const info = clients.get(ws);
  if (!info || !info.room) return;
  const code = info.room;
  const room = rooms.get(code);
  info.room = null;
  info.role = null;
  info.status = 'idle';

  if (room) {
    if (room.host === ws) room.host = null;
    if (room.guest === ws) room.guest = null;
    if (!room.host && !room.guest) {
      rooms.delete(code);
    } else {
      broadcastRoomState(code);
    }
  }
}

const requestHandler = (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      ok: true,
      service: 'school-soccer-3d-ws',
      onlinePlayers: getLobbyPlayers().length,
      activeRooms: rooms.size
    })
  );
};

const server =
  TLS_KEY && TLS_CERT
    ? https.createServer({ key: fs.readFileSync(TLS_KEY), cert: fs.readFileSync(TLS_CERT) }, requestHandler)
    : http.createServer(requestHandler);

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  const id = `u${nextClientSeq++}`;
  const info = {
    id,
    name: '',
    teamId: 'rma_2627',
    status: 'idle',
    room: null,
    role: null
  };
  clients.set(ws, info);
  clientsById.set(id, ws);

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.t === 'PING') {
      sendJson(ws, { t: 'PONG', ts: msg.ts });
      return;
    }

    // Register / Update Player Name in Live Online Lobby
    if (msg.t === 'REGISTER') {
      const cleaned = String(msg.name || '').trim().slice(0, 16);
      if (cleaned) info.name = cleaned;
      if (msg.teamId) info.teamId = String(msg.teamId);
      sendJson(ws, {
        t: 'REGISTERED',
        myId: info.id,
        name: info.name,
        players: getLobbyPlayers()
      });
      broadcastLobbyList();
      return;
    }

    // Send Friend Match Challenge by target player ID
    if (msg.t === 'CHALLENGE_SEND') {
      const targetWs = clientsById.get(msg.targetId);
      const targetInfo = targetWs ? clients.get(targetWs) : null;
      if (!targetWs || !targetInfo || targetWs === ws) {
        sendJson(ws, {
          t: 'CHALLENGE_RESULT',
          challengeId: '',
          status: 'offline',
          message: '상대가 오프라인이거나 접속이 끊겼습니다.'
        });
        return;
      }
      if (targetInfo.status === 'in_match') {
        sendJson(ws, {
          t: 'CHALLENGE_RESULT',
          challengeId: '',
          status: 'busy',
          message: `${targetInfo.name}님은 현재 다른 경기 중입니다.`
        });
        return;
      }

      const challengeId = `ch${nextChallengeSeq++}`;
      const ch = {
        id: challengeId,
        fromId: info.id,
        targetId: targetInfo.id,
        fromTeamId: String(msg.fromTeamId || info.teamId || 'rma_2627'),
        weather: msg.weather || 'day',
        halfSec: Number(msg.halfSec || 90)
      };
      challenges.set(challengeId, ch);

      sendJson(ws, {
        t: 'CHALLENGE_RESULT',
        challengeId,
        status: 'sent',
        opponentName: targetInfo.name,
        message: `${targetInfo.name}님에게 대전 요청을 보냈습니다! 수락 대기 중...`
      });

      sendJson(targetWs, {
        t: 'CHALLENGE_RECEIVED',
        challengeId,
        fromId: info.id,
        fromName: info.name || '친구',
        fromTeamId: ch.fromTeamId,
        weather: ch.weather,
        halfSec: ch.halfSec
      });
      return;
    }

    // Cancel pending challenge
    if (msg.t === 'CHALLENGE_CANCEL') {
      const ch = challenges.get(msg.challengeId);
      if (!ch || ch.fromId !== info.id) return;
      challenges.delete(ch.id);
      const targetWs = clientsById.get(ch.targetId);
      if (targetWs) {
        sendJson(targetWs, {
          t: 'CHALLENGE_RESULT',
          challengeId: ch.id,
          status: 'cancelled',
          message: `${info.name}님이 대전 요청을 취소했습니다.`
        });
      }
      sendJson(ws, {
        t: 'CHALLENGE_RESULT',
        challengeId: ch.id,
        status: 'cancelled',
        message: '대전 요청을 취소했습니다.'
      });
      return;
    }

    // Respond (Accept or Decline) to an incoming challenge!
    if (msg.t === 'CHALLENGE_RESPOND') {
      const ch = challenges.get(msg.challengeId);
      if (!ch || ch.targetId !== info.id) return;
      challenges.delete(ch.id);

      const fromWs = clientsById.get(ch.fromId);
      const fromInfo = fromWs ? clients.get(fromWs) : null;
      if (!fromWs || !fromInfo) {
        sendJson(ws, {
          t: 'CHALLENGE_RESULT',
          challengeId: ch.id,
          status: 'offline',
          message: '요청을 보낸 상대가 이미 나갔습니다.'
        });
        return;
      }

      if (!msg.accept) {
        sendJson(fromWs, {
          t: 'CHALLENGE_RESULT',
          challengeId: ch.id,
          status: 'declined',
          message: `${info.name}님이 대전 요청을 거절했습니다.`
        });
        return;
      }

      // ACCEPTED! Create private match room and pair both players immediately!
      removeFromCurrentRoom(fromWs);
      removeFromCurrentRoom(ws);

      const roomCode = `M_${ch.id.toUpperCase()}`;
      const awayTeamId = String(msg.responderTeamId || info.teamId || 'ars_2627');
      rooms.set(roomCode, {
        host: fromWs,
        guest: ws,
        hostTeamId: ch.fromTeamId,
        guestTeamId: awayTeamId
      });

      fromInfo.room = roomCode;
      fromInfo.role = 'host';
      fromInfo.status = 'in_match';

      info.room = roomCode;
      info.role = 'guest';
      info.status = 'in_match';

      broadcastRoomState(roomCode);
      broadcastLobbyList();

      sendJson(fromWs, {
        t: 'CHALLENGE_RESULT',
        challengeId: ch.id,
        status: 'accepted',
        room: roomCode,
        role: 'host',
        homeTeamId: ch.fromTeamId,
        awayTeamId,
        opponentName: info.name,
        weather: ch.weather,
        halfSec: ch.halfSec
      });
      sendJson(ws, {
        t: 'CHALLENGE_RESULT',
        challengeId: ch.id,
        status: 'accepted',
        room: roomCode,
        role: 'guest',
        homeTeamId: ch.fromTeamId,
        awayTeamId,
        opponentName: fromInfo.name,
        weather: ch.weather,
        halfSec: ch.halfSec
      });
      return;
    }

    if (msg.t === 'LEAVE_MATCH') {
      removeFromCurrentRoom(ws);
      broadcastLobbyList();
      return;
    }

    // Classic Room-Code Join
    if (msg.t === 'JOIN') {
      removeFromCurrentRoom(ws);
      const code = String(msg.room || 'GOAL').toUpperCase().slice(0, 12);
      if (msg.name) info.name = String(msg.name).trim().slice(0, 16);
      if (msg.teamId) info.teamId = String(msg.teamId);

      let room = rooms.get(code);
      if (!room) {
        room = { host: null, guest: null, hostTeamId: info.teamId, guestTeamId: null };
        rooms.set(code, room);
      }
      if (!room.host) {
        room.host = ws;
        room.hostTeamId = info.teamId;
        info.role = 'host';
      } else if (!room.guest) {
        room.guest = ws;
        room.guestTeamId = info.teamId;
        info.role = 'guest';
      } else {
        sendJson(ws, {
          t: 'CHALLENGE_RESULT',
          challengeId: '',
          status: 'busy',
          message: '해당 룸이 이미 가득 찼습니다.'
        });
        return;
      }
      info.room = code;
      info.status = 'in_match';
      broadcastRoomState(code);
      broadcastLobbyList();
      return;
    }

    // Relay compact INPUT / TICK / EVENT / START_MATCH directly to peer
    if (!info.room) return;
    const room = rooms.get(info.room);
    if (!room) return;
    const peer = info.role === 'host' ? room.guest : room.host;
    if (peer && peer.readyState === 1) {
      peer.send(raw.toString());
    }
  });

  ws.on('close', () => {
    // Clean up any pending challenges sent by or to this client
    for (const [cid, ch] of challenges.entries()) {
      if (ch.fromId === info.id) {
        challenges.delete(cid);
        const tWs = clientsById.get(ch.targetId);
        if (tWs) {
          sendJson(tWs, { t: 'CHALLENGE_RESULT', challengeId: cid, status: 'cancelled' });
        }
      } else if (ch.targetId === info.id) {
        challenges.delete(cid);
        const fWs = clientsById.get(ch.fromId);
        if (fWs) {
          sendJson(fWs, {
            t: 'CHALLENGE_RESULT',
            challengeId: cid,
            status: 'offline',
            message: `${info.name || '상대'}님이 오프라인이 되었습니다.`
          });
        }
      }
    }

    removeFromCurrentRoom(ws);
    clients.delete(ws);
    clientsById.delete(info.id);
    broadcastLobbyList();
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const proto = TLS_KEY && TLS_CERT ? 'wss' : 'ws';
  console.log(`[3D Soccer Relay] Listening on ${proto}://0.0.0.0:${PORT}/ws`);
});
