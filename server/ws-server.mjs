/**
 * Ultra-Lightweight Room-Code WebSocket Relay Server (WSS / Port 443 compatible)
 * Designed for school Wi-Fi firewalls (single HTTPS/WSS 443 path, zero WebRTC/UDP).
 *
 * Usage:
 *   Local dev:  node server/ws-server.mjs                 (listens on ws://0.0.0.0:8080/ws)
 *   Prod WSS:   PORT=443 TLS_KEY=key.pem TLS_CERT=cert.pem node server/ws-server.mjs
 *   Or deploy behind Cloudflare/Render/Railway TLS proxy on port 443.
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 8080);
const TLS_KEY = process.env.TLS_KEY;
const TLS_CERT = process.env.TLS_CERT;

const rooms = new Map(); // roomCode -> { host: ws|null, guest: ws|null, hostTeamId, guestTeamId }

const requestHandler = (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, service: 'school-soccer-3d-ws', activeRooms: rooms.size }));
};

const server =
  TLS_KEY && TLS_CERT
    ? https.createServer({ key: fs.readFileSync(TLS_KEY), cert: fs.readFileSync(TLS_CERT) }, requestHandler)
    : http.createServer(requestHandler);

const wss = new WebSocketServer({ server, path: '/ws' });

function broadcastRoomState(code) {
  const room = rooms.get(code);
  if (!room) return;
  const peers = (room.host ? 1 : 0) + (room.guest ? 1 : 0);
  if (room.host && room.host.readyState === 1) {
    room.host.send(
      JSON.stringify({
        t: 'ROOM_STATE',
        room: code,
        role: 'host',
        peers,
        hostTeamId: room.hostTeamId,
        guestTeamId: room.guestTeamId
      })
    );
  }
  if (room.guest && room.guest.readyState === 1) {
    room.guest.send(
      JSON.stringify({
        t: 'ROOM_STATE',
        room: code,
        role: 'guest',
        peers,
        hostTeamId: room.hostTeamId,
        guestTeamId: room.guestTeamId
      })
    );
  }
}

wss.on('connection', (ws) => {
  let joinedRoom = null;
  let myRole = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.t === 'PING') {
      ws.send(JSON.stringify({ t: 'PONG', ts: msg.ts }));
      return;
    }

    if (msg.t === 'JOIN') {
      const code = String(msg.room || 'GOAL').toUpperCase().slice(0, 8);
      let room = rooms.get(code);
      if (!room) {
        room = { host: null, guest: null, hostTeamId: msg.teamId, guestTeamId: null };
        rooms.set(code, room);
      }
      if (!room.host) {
        room.host = ws;
        room.hostTeamId = msg.teamId;
        myRole = 'host';
      } else if (!room.guest) {
        room.guest = ws;
        room.guestTeamId = msg.teamId;
        myRole = 'guest';
      } else {
        ws.close(4001, 'Room is full');
        return;
      }
      joinedRoom = code;
      broadcastRoomState(code);
      return;
    }

    // Relay compact INPUT / TICK / EVENT / START_MATCH directly to peer
    if (!joinedRoom) return;
    const room = rooms.get(joinedRoom);
    if (!room) return;
    const peer = myRole === 'host' ? room.guest : room.host;
    if (peer && peer.readyState === 1) {
      peer.send(raw.toString());
    }
  });

  ws.on('close', () => {
    if (!joinedRoom) return;
    const room = rooms.get(joinedRoom);
    if (!room) return;
    if (room.host === ws) room.host = null;
    if (room.guest === ws) room.guest = null;
    if (!room.host && !room.guest) {
      rooms.delete(joinedRoom);
    } else {
      broadcastRoomState(joinedRoom);
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const proto = TLS_KEY && TLS_CERT ? 'wss' : 'ws';
  console.log(`[3D Soccer Relay] Listening on ${proto}://0.0.0.0:${PORT}/ws`);
});

