import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { db } from './db.mjs';
import { parseCookies, SESSION_COOKIE, verifySessionToken } from './auth.mjs';
import { canUserAccessMeeting } from './meetings_extra.mjs';

// rooms: Map<meetingId, {
//   peers: Map<peerId, PeerObj>,
//   waiting: Map<peerId, WaitingObj>,
//   waitingRoomEnabled: boolean,
//   locked: boolean,
//   chat: Array
// }>
const rooms = new Map();

function getOrCreateRoom(meetingId) {
  if (!rooms.has(meetingId)) {
    rooms.set(meetingId, {
      peers: new Map(),
      waiting: new Map(),
      waitingRoomEnabled: false,
      locked: false,
      chat: [],
    });
  }
  return rooms.get(meetingId);
}

function sendJson(ws, data) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(data));
  }
}

function serializePeer(p) {
  return {
    peerId: p.peerId,
    user: p.user,
    micOn: p.micOn,
    camOn: p.camOn,
    screenSharing: p.screenSharing,
    handRaised: p.handRaised,
  };
}

function serializeWaiting(room) {
  return [...room.waiting.values()].map((w) => ({
    peerId: w.peerId,
    user: w.user,
    requestedAt: w.requestedAt,
  }));
}

function isModeratorUser(dbUser, meeting) {
  if (!dbUser || !meeting) return false;
  return (
    dbUser.id === meeting.host_id ||
    dbUser.id === meeting.coordinator_id ||
    ['Board', 'GM', 'Coordinator'].includes(dbUser.org_role)
  );
}

export function getRoomParticipantCount(meetingId) {
  const room = rooms.get(meetingId);
  return room ? room.peers.size : 0;
}

export function getRoomParticipants(meetingId) {
  const room = rooms.get(meetingId);
  if (!room) return [];
  return [...room.peers.values()].map(serializePeer);
}

export function broadcastRoomEvent(meetingId, payload, excludePeerId = null) {
  const room = rooms.get(meetingId);
  if (!room) return;
  for (const peer of room.peers.values()) {
    if (peer.peerId !== excludePeerId) {
      sendJson(peer.ws, payload);
    }
  }
}

function broadcastToModerators(room, meeting, payload) {
  for (const peer of room.peers.values()) {
    if (isModeratorUser(peer.user, meeting)) {
      sendJson(peer.ws, payload);
    }
  }
}

export function attachSignaling(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 64 * 1024 });

  wss.on('connection', (ws, req) => {
    const peerId = `peer-${crypto.randomBytes(5).toString('hex')}`;
    const cookies = parseCookies(req.headers.cookie || '');
    const authedUserId = verifySessionToken(cookies[SESSION_COOKIE]);

    let joinedMeetingId = null;
    let currentMeeting = null;
    let currentDbUser = null;
    let attendanceId = null;
    let joinedAtMs = null;

    const closeAttendance = () => {
      if (!attendanceId || !joinedAtMs) return;
      const nowIso = new Date().toISOString();
      const durationSec = Math.max(1, Math.round((Date.now() - joinedAtMs) / 1000));
      try {
        db.prepare('UPDATE meeting_attendance SET left_at = ?, duration_sec = ? WHERE id = ?').run(
          nowIso,
          durationSec,
          attendanceId
        );
      } catch {}
      attendanceId = null;
      joinedAtMs = null;
    };

    const admitPeerToRoom = (room, meeting, peerObj) => {
      const existingPeers = [...room.peers.values()].map(serializePeer);

      // Start attendance tracking upon admission
      const attId = `att-${crypto.randomBytes(5).toString('hex')}`;
      const startMs = Date.now();
      peerObj.onAdmitted?.(attId, startMs);
      try {
        db.prepare(
          'INSERT INTO meeting_attendance (id, meeting_id, user_id, joined_at, left_at, duration_sec) VALUES (?, ?, ?, ?, NULL, 0)'
        ).run(attId, meeting.id, peerObj.user.id, new Date(startMs).toISOString());
      } catch {}

      room.peers.set(peerObj.peerId, peerObj);

      sendJson(peerObj.ws, {
        type: 'room-state',
        peerId: peerObj.peerId,
        peers: existingPeers,
        chat: room.chat.slice(-50),
        waitingRoomEnabled: room.waitingRoomEnabled,
        locked: room.locked,
        waitingGuests: isModeratorUser(peerObj.user, meeting) ? serializeWaiting(room) : [],
      });

      broadcastRoomEvent(
        meeting.id,
        { type: 'peer-joined', peer: serializePeer(peerObj) },
        peerObj.peerId
      );
      broadcastRoomEvent(meeting.id, { type: 'meeting-sync', area: 'attendance' });
    };

    const cleanup = () => {
      closeAttendance();
      if (!joinedMeetingId) return;
      const mid = joinedMeetingId;
      const room = rooms.get(mid);
      if (room) {
        const wasWaiting = room.waiting.delete(peerId);
        const wasPeer = room.peers.delete(peerId);
        if (wasWaiting && currentMeeting) {
          broadcastToModerators(room, currentMeeting, {
            type: 'waiting-room-update',
            waitingGuests: serializeWaiting(room),
          });
        }
        if (wasPeer) {
          broadcastRoomEvent(mid, { type: 'peer-left', peerId });
          broadcastRoomEvent(mid, { type: 'meeting-sync', area: 'attendance' });
        }
        if (room.peers.size === 0 && room.waiting.size === 0) {
          rooms.delete(mid);
        }
      }
      joinedMeetingId = null;
      currentMeeting = null;
    };

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }

      if (msg.type === 'join' && msg.meetingId) {
        cleanup();
        const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(String(msg.meetingId));
        if (!meeting) {
          sendJson(ws, { type: 'error', message: 'Meeting not found.' });
          return;
        }

        const resolvedUserId = authedUserId;
        if (!resolvedUserId) {
          sendJson(ws, { type: 'error', message: 'Authentication required to join this meeting.' });
          return;
        }
        const dbUser = db
          .prepare(
            'SELECT id, name, title, org_role, department_id, avatar_color, avatar_url FROM users WHERE id = ?'
          )
          .get(resolvedUserId);

        if (!dbUser || !canUserAccessMeeting(dbUser, meeting)) {
          sendJson(ws, { type: 'error', message: 'You do not have permission to join this private meeting.' });
          return;
        }

        const room = getOrCreateRoom(String(msg.meetingId));
        const isMod = isModeratorUser(dbUser, meeting);

        if (room.locked && !isMod) {
          sendJson(ws, { type: 'error', message: 'This meeting room has been locked by the Host.' });
          return;
        }

        joinedMeetingId = String(msg.meetingId);
        currentMeeting = meeting;
        currentDbUser = dbUser;

        const selfPeer = {
          ws,
          peerId,
          user: {
            id: dbUser.id,
            name: dbUser.name,
            title: dbUser.title,
            org_role: dbUser.org_role,
            avatar_color: dbUser.avatar_color,
            avatar_url: dbUser.avatar_url || null,
          },
          micOn: Boolean(msg.micOn),
          camOn: Boolean(msg.camOn),
          screenSharing: false,
          handRaised: false,
          requestedAt: new Date().toISOString(),
          onAdmitted: (attId, startMs) => {
            attendanceId = attId;
            joinedAtMs = startMs;
          },
        };

        // If Waiting Room is enabled and user is NOT host/moderator -> park in Waiting Room!
        if (room.waitingRoomEnabled && !isMod) {
          room.waiting.set(peerId, selfPeer);
          sendJson(ws, {
            type: 'waiting-room',
            peerId,
            message: 'The meeting host will let you in soon.',
          });
          broadcastToModerators(room, meeting, {
            type: 'waiting-room-update',
            waitingGuests: serializeWaiting(room),
          });
          return;
        }

        admitPeerToRoom(room, meeting, selfPeer);
        return;
      }

      if (!joinedMeetingId || !currentMeeting) return;
      const room = rooms.get(joinedMeetingId);
      if (!room) return;
      const isMod = isModeratorUser(currentDbUser, currentMeeting);

      // ==================== ZOOM HOST MODERATION COMMANDS ====================
      if (msg.type === 'host-toggle-waiting-room' && isMod) {
        room.waitingRoomEnabled = Boolean(msg.enabled);
        broadcastRoomEvent(joinedMeetingId, {
          type: 'moderation-settings',
          waitingRoomEnabled: room.waitingRoomEnabled,
          locked: room.locked,
        });
        return;
      }

      if (msg.type === 'host-toggle-lock' && isMod) {
        room.locked = Boolean(msg.locked);
        broadcastRoomEvent(joinedMeetingId, {
          type: 'moderation-settings',
          waitingRoomEnabled: room.waitingRoomEnabled,
          locked: room.locked,
        });
        return;
      }

      if (msg.type === 'host-admit-guest' && isMod && msg.targetPeerId) {
        const guest = room.waiting.get(msg.targetPeerId);
        if (guest) {
          room.waiting.delete(msg.targetPeerId);
          admitPeerToRoom(room, currentMeeting, guest);
          broadcastToModerators(room, currentMeeting, {
            type: 'waiting-room-update',
            waitingGuests: serializeWaiting(room),
          });
        }
        return;
      }

      if (msg.type === 'host-admit-all' && isMod) {
        for (const [gId, guest] of [...room.waiting.entries()]) {
          room.waiting.delete(gId);
          admitPeerToRoom(room, currentMeeting, guest);
        }
        broadcastToModerators(room, currentMeeting, {
          type: 'waiting-room-update',
          waitingGuests: [],
        });
        return;
      }

      if (msg.type === 'host-deny-guest' && isMod && msg.targetPeerId) {
        const guest = room.waiting.get(msg.targetPeerId);
        if (guest) {
          room.waiting.delete(msg.targetPeerId);
          sendJson(guest.ws, {
            type: 'waiting-denied',
            message: 'The meeting host declined your request to join.',
          });
          broadcastToModerators(room, currentMeeting, {
            type: 'waiting-room-update',
            waitingGuests: serializeWaiting(room),
          });
        }
        return;
      }

      if (msg.type === 'host-mute-all' && isMod) {
        for (const peer of room.peers.values()) {
          if (peer.peerId !== peerId) {
            peer.micOn = false;
            sendJson(peer.ws, {
              type: 'force-mute',
              byName: currentDbUser?.name || 'Host',
            });
            broadcastRoomEvent(
              joinedMeetingId,
              { type: 'peer-updated', peer: serializePeer(peer) },
              peer.peerId
            );
          }
        }
        return;
      }

      if (msg.type === 'host-mute-peer' && isMod && msg.targetPeerId) {
        const target = room.peers.get(msg.targetPeerId);
        if (target) {
          target.micOn = false;
          sendJson(target.ws, {
            type: 'force-mute',
            byName: currentDbUser?.name || 'Host',
          });
          broadcastRoomEvent(
            joinedMeetingId,
            { type: 'peer-updated', peer: serializePeer(target) },
            target.peerId
          );
        }
        return;
      }

      if (msg.type === 'host-remove-peer' && isMod && msg.targetPeerId) {
        const target = room.peers.get(msg.targetPeerId);
        if (target && target.peerId !== peerId) {
          room.peers.delete(msg.targetPeerId);
          sendJson(target.ws, {
            type: 'removed-by-host',
            message: `You were removed from the meeting by ${currentDbUser?.name || 'the Host'}.`,
          });
          broadcastRoomEvent(joinedMeetingId, { type: 'peer-left', peerId: msg.targetPeerId });
        }
        return;
      }

      // ==================== STANDARD SIGNALING & CHAT ====================
      if (msg.type === 'signal' && msg.targetPeerId) {
        const target = room.peers.get(msg.targetPeerId);
        if (target) {
          sendJson(target.ws, {
            type: 'signal',
            fromPeerId: peerId,
            signalType: msg.signalType,
            payload: msg.payload,
          });
        }
        return;
      }

      if (msg.type === 'media-state') {
        const self = room.peers.get(peerId);
        if (!self) return;
        if (typeof msg.micOn === 'boolean') self.micOn = msg.micOn;
        if (typeof msg.camOn === 'boolean') self.camOn = msg.camOn;
        if (typeof msg.screenSharing === 'boolean') self.screenSharing = msg.screenSharing;
        if (typeof msg.handRaised === 'boolean') self.handRaised = msg.handRaised;

        broadcastRoomEvent(
          joinedMeetingId,
          { type: 'peer-updated', peer: serializePeer(self) },
          peerId
        );
        return;
      }

      if (msg.type === 'chat' && msg.text && String(msg.text).trim()) {
        const self = room.peers.get(peerId);
        if (!self) return;
        const entry = {
          id: `chat-${crypto.randomBytes(4).toString('hex')}`,
          sender: self.user,
          text: String(msg.text).trim(),
          created_at: new Date().toISOString(),
        };
        room.chat.push(entry);
        if (room.chat.length > 100) room.chat.splice(0, room.chat.length - 100);
        if (room.chat.length > 100) room.chat.shift();
        broadcastRoomEvent(joinedMeetingId, { type: 'chat-message', message: entry });
        return;
      }

      if (msg.type === 'recording-state') {
        const self = room.peers.get(peerId);
        broadcastRoomEvent(
          joinedMeetingId,
          {
            type: 'recording-state',
            isRecording: Boolean(msg.isRecording),
            byName: self?.user?.name || 'Host',
          },
          peerId
        );
        return;
      }

      if (msg.type === 'leave') {
        cleanup();
      }
    });

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  return wss;
}
