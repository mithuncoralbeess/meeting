import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckSquare,
  Circle,
  Copy,
  Hand,
  LayoutGrid,
  ListChecks,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  Pin,
  Plus,
  Send,
  ShieldCheck,
  Square,
  SquareUser,
  StickyNote,
  Trash2,
  Unlock,
  UserMinus,
  Users,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { ActionPoint, Meeting, MeetingNote, User } from '../types';
import { ColorPill, LayerBadge, PriorityBadge, StatusBadge, UserAvatar } from './StatusBadges';

interface PeerUser {
  id: string;
  name: string;
  title: string;
  org_role: string;
  avatar_color: string;
}

interface RemotePeer {
  peerId: string;
  user: PeerUser;
  micOn: boolean;
  camOn: boolean;
  screenSharing: boolean;
  handRaised: boolean;
  stream: MediaStream | null;
}

interface ChatMessage {
  id: string;
  sender: PeerUser;
  text: string;
  created_at: string;
}

interface WaitingGuest {
  peerId: string;
  user: PeerUser;
  requestedAt: string;
}

interface Props {
  meeting: Meeting;
  notes: MeetingNote[];
  tasks: ActionPoint[];
  escalatedItems: ActionPoint[];
  currentUser: User;
  users: User[];
  onRefreshMeeting: () => Promise<void>;
  onLeave: () => void;
  onMeetingEnded: () => void;
  onSelectAction: (id: string) => void;
}

type SideTab = 'notes' | 'tasks' | 'chat' | 'participants' | 'agenda';
type ViewMode = 'gallery' | 'speaker';

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

function ZoomVideoTile({
  stream,
  name,
  subtitle,
  avatarColor,
  isHost,
  isSelf,
  micOn,
  camOn,
  screenSharing,
  handRaised,
  isActiveSpeaker,
  compact = false,
  onPin,
}: {
  stream: MediaStream | null;
  name: string;
  subtitle: string;
  avatarColor: string;
  isHost: boolean;
  isSelf?: boolean;
  micOn: boolean;
  camOn: boolean;
  screenSharing: boolean;
  handRaised: boolean;
  isActiveSpeaker?: boolean;
  compact?: boolean;
  onPin?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (videoRef.current && stream) videoRef.current.srcObject = stream;
    if (audioRef.current && stream && !isSelf) audioRef.current.srcObject = stream;
  }, [stream, camOn, screenSharing, isSelf]);

  const hasVideo = Boolean(stream && stream.getVideoTracks().length > 0 && (camOn || screenSharing));
  const initials = name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div
      onClick={onPin}
      className={`group relative flex w-full items-center justify-center overflow-hidden rounded-xl bg-[#24262b] transition ${
        compact ? 'h-32 cursor-pointer' : 'h-full min-h-[240px]'
      } ${
        isActiveSpeaker
          ? 'ring-2 ring-[#26d07c]'
          : 'ring-1 ring-white/10 hover:ring-white/25'
      }`}
    >
      {!isSelf && stream && <audio ref={audioRef} autoPlay playsInline />}

      {hasVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={isSelf}
          className={`h-full w-full ${screenSharing ? 'object-contain bg-black' : 'object-cover'} ${
            isSelf && !screenSharing ? '-scale-x-100' : ''
          }`}
        />
      ) : (
        <div className="flex flex-col items-center justify-center p-4 text-center">
          <div
            className={`flex items-center justify-center rounded-full font-bold text-white shadow-lg ${
              compact ? 'h-12 w-12 text-sm' : 'h-24 w-24 text-3xl'
            }`}
            style={{ backgroundColor: avatarColor || '#2d8cff' }}
          >
            {initials}
          </div>
          {!compact && (
            <>
              <div className="mt-3 text-base font-semibold text-white">{name}</div>
              <div className="text-xs text-neutral-400">{subtitle}</div>
            </>
          )}
        </div>
      )}

      {/* Top-left raised hand / presenting pill */}
      <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
        {handRaised && (
          <span className="inline-flex items-center gap-1 rounded-md bg-amber-400 px-2 py-0.5 text-[11px] font-bold text-slate-950 shadow">
            <Hand className="h-3.5 w-3.5" /> Raised Hand
          </span>
        )}
        {screenSharing && (
          <span className="rounded-md bg-[#22c55e] px-2 py-0.5 text-[11px] font-bold text-slate-950 shadow">
            You are screen sharing
          </span>
        )}
      </div>

      {/* Hover pin button */}
      {onPin && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onPin();
          }}
          title="Pin speaker"
          className="absolute right-2.5 top-2.5 hidden items-center gap-1 rounded-md bg-black/65 px-2 py-1 text-[11px] font-medium text-white backdrop-blur-xs group-hover:inline-flex hover:bg-black/85"
        >
          <Pin className="h-3 w-3" /> Pin
        </button>
      )}

      {/* Classic Zoom bottom-left name tag + muted red mic */}
      <div className="absolute bottom-2.5 left-2.5 flex items-center gap-1.5 rounded bg-black/65 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
        {!micOn && <MicOff className="h-3.5 w-3.5 text-[#ef4444]" />}
        <span className="truncate max-w-[180px]">
          {name}
          {isSelf ? ' (You)' : ''}
          {isHost ? ' · Host' : ''}
        </span>
      </div>
    </div>
  );
}

export function VideoCallRoom({
  meeting,
  notes,
  tasks,
  escalatedItems,
  currentUser,
  users,
  onRefreshMeeting,
  onLeave,
  onMeetingEnded,
  onSelectAction,
}: Props) {
  const [joined, setJoined] = useState(false);
  const [inWaitingRoom, setInWaitingRoom] = useState(false);
  const [waitingMessage, setWaitingMessage] = useState('');
  const [waitingRoomEnabled, setWaitingRoomEnabled] = useState(false);
  const [roomLocked, setRoomLocked] = useState(false);
  const [waitingGuests, setWaitingGuests] = useState<WaitingGuest[]>([]);
  const [moderationNotice, setModerationNotice] = useState('');
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [screenSharing, setScreenSharing] = useState(false);
  const [handRaised, setHandRaised] = useState(false);
  const [mediaNotice, setMediaNotice] = useState('');
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remotePeers, setRemotePeers] = useState<RemotePeer[]>([]);
  const [viewMode, setViewMode] = useState<ViewMode>('gallery');
  const [pinnedId, setPinnedId] = useState<string>('self');
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sideOpen, setSideOpen] = useState(true);
  const [sideTab, setSideTab] = useState<SideTab>('notes');
  const [copiedLink, setCopiedLink] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [isRecording, setIsRecording] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const [remoteRecordingBy, setRemoteRecordingBy] = useState<string | null>(null);
  const [recordToast, setRecordToast] = useState('');
  const [showEndMenu, setShowEndMenu] = useState(false);
  const [showEndSummaryModal, setShowEndSummaryModal] = useState(false);
  const [endSummary, setEndSummary] = useState('');

  // Host Note & Task forms
  const [noteType, setNoteType] = useState<'Note' | 'Decision' | 'Blocker'>('Note');
  const [noteContent, setNoteContent] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskOwnerId, setTaskOwnerId] = useState(users[0]?.id || '');
  const [taskPriority, setTaskPriority] = useState<'High' | 'Medium' | 'Low'>('Medium');
  const [taskDue, setTaskDue] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  });
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordSecRef = useRef<number>(0);
  const fallbackCanvasTimerRef = useRef<number | null>(null);
  const compressorVideoRef = useRef<HTMLVideoElement | null>(null);
  const compressorTracksRef = useRef<MediaStreamTrack[]>([]);
  const speechRecRef = useRef<any>(null);
  const liveTranscriptRef = useRef<string>('');
  const iceServersRef = useRef<RTCIceServer[]>(ICE_CONFIG.iceServers || []);

  useEffect(() => {
    api
      .get<{ iceServers: RTCIceServer[] }>('/api/rtc/config')
      .then((r) => {
        if (Array.isArray(r.iceServers) && r.iceServers.length > 0) {
          iceServersRef.current = r.iceServers;
        }
      })
      .catch(() => {});
  }, []);

  const isHostOrCoord =
    currentUser.id === meeting.host_id ||
    currentUser.id === meeting.coordinator_id ||
    ['Board', 'GM', 'Coordinator', 'HOD'].includes(currentUser.org_role);

  useEffect(() => {
    let cancelled = false;
    async function initPreview() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCamOn(false);
        setMicOn(false);
        setMediaNotice('Camera/mic unavailable in this browser — joining in Avatar mode.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        localStreamRef.current = stream;
        setLocalStream(stream);
      } catch {
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
          if (cancelled) {
            audioOnly.getTracks().forEach((t) => t.stop());
            return;
          }
          localStreamRef.current = audioOnly;
          setLocalStream(audioOnly);
          setCamOn(false);
          setMediaNotice('No camera detected — joining with microphone & avatar.');
        } catch {
          setCamOn(false);
          setMicOn(false);
          setMediaNotice('Camera/mic unavailable — joining in Avatar & Listen mode.');
        }
      }
    }
    initPreview();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (previewVideoRef.current && localStream && !joined) {
      previewVideoRef.current.srcObject = localStream;
    }
  }, [localStream, joined, camOn]);

  useEffect(() => {
    if (!joined) return;
    const t = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [joined]);

  useEffect(() => {
    if (!isRecording) return;
    const t = setInterval(() => {
      recordSecRef.current += 1;
      setRecordSec(recordSecRef.current);
    }, 1000);
    return () => clearInterval(t);
  }, [isRecording]);

  const sendWs = useCallback((payload: unknown) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  }, []);

  const cleanupCall = useCallback(() => {
    if (speechRecRef.current) {
      try {
        speechRecRef.current.stop();
      } catch {}
      speechRecRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {}
    }
    if (fallbackCanvasTimerRef.current) {
      clearInterval(fallbackCanvasTimerRef.current);
      fallbackCanvasTimerRef.current = null;
    }
    if (compressorVideoRef.current) {
      try {
        compressorVideoRef.current.pause();
        compressorVideoRef.current.srcObject = null;
      } catch {}
      compressorVideoRef.current = null;
    }
    for (const t of compressorTracksRef.current) {
      try {
        t.stop();
      } catch {}
    }
    compressorTracksRef.current = [];
    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'leave' }));
        }
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }
    for (const pc of pcsRef.current.values()) {
      try {
        pc.close();
      } catch {}
    }
    pcsRef.current.clear();
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => cleanupCall();
  }, [cleanupCall]);

  function createPeerConnection(targetPeerId: string) {
    const existing = pcsRef.current.get(targetPeerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    pcsRef.current.set(targetPeerId, pc);

    const activeStream = screenStreamRef.current || localStreamRef.current;
    if (activeStream) {
      for (const track of activeStream.getTracks()) {
        pc.addTrack(track, activeStream);
      }
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        sendWs({ type: 'signal', targetPeerId, signalType: 'ice-candidate', payload: e.candidate });
      }
    };

    pc.ontrack = (e) => {
      const [remoteStream] = e.streams;
      if (!remoteStream) return;
      setRemotePeers((prev) =>
        prev.map((p) => (p.peerId === targetPeerId ? { ...p, stream: remoteStream } : p))
      );
    };

    return pc;
  }

  async function joinCall() {
    if (meeting.status === 'Scheduled' && isHostOrCoord) {
      await api.post(`/api/meetings/${meeting.id}/start`).catch(() => {});
      await onRefreshMeeting();
    }

    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => (t.enabled = micOn));
      localStreamRef.current.getVideoTracks().forEach((t) => (t.enabled = camOn));
    }

    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'join',
          meetingId: meeting.id,
          user: {
            id: currentUser.id,
            name: currentUser.name,
            title: currentUser.title,
            org_role: currentUser.org_role,
            avatar_color: currentUser.avatar_color,
          },
          micOn,
          camOn,
        })
      );
      setJoined(true);
    };

    ws.onmessage = async (event) => {
      let msg: any;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'waiting-room') {
        setInWaitingRoom(true);
        setWaitingMessage(msg.message || 'Please wait, the meeting host will let you in soon.');
        return;
      }

      if (msg.type === 'waiting-denied') {
        window.alert(msg.message || 'The host declined your join request.');
        cleanupCall();
        onLeave();
        return;
      }

      if (msg.type === 'waiting-room-update') {
        setWaitingGuests(msg.waitingGuests || []);
        return;
      }

      if (msg.type === 'moderation-settings') {
        setWaitingRoomEnabled(Boolean(msg.waitingRoomEnabled));
        setRoomLocked(Boolean(msg.locked));
        return;
      }

      if (msg.type === 'force-mute') {
        setMicOn(false);
        if (localStreamRef.current) {
          localStreamRef.current.getAudioTracks().forEach((t) => (t.enabled = false));
        }
        setModerationNotice(`${msg.byName || 'Host'} muted your microphone.`);
        setTimeout(() => setModerationNotice(''), 4000);
        return;
      }

      if (msg.type === 'removed-by-host') {
        window.alert(msg.message || 'You were removed from the meeting by the Host.');
        cleanupCall();
        onLeave();
        return;
      }

      if (msg.type === 'error' && msg.message) {
        window.alert(msg.message);
        cleanupCall();
        onLeave();
        return;
      }

      if (msg.type === 'room-state') {
        setInWaitingRoom(false);
        setJoined(true);
        setWaitingRoomEnabled(Boolean(msg.waitingRoomEnabled));
        setRoomLocked(Boolean(msg.locked));
        setWaitingGuests(msg.waitingGuests || []);
        const peers: RemotePeer[] = (msg.peers || []).map((p: any) => ({ ...p, stream: null }));
        setRemotePeers(peers);
        if (peers.length > 0) setPinnedId(peers[0].peerId);
        setChat(msg.chat || []);

        for (const peer of peers) {
          const pc = createPeerConnection(peer.peerId);
          try {
            const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
            await pc.setLocalDescription(offer);
            sendWs({ type: 'signal', targetPeerId: peer.peerId, signalType: 'offer', payload: offer });
          } catch {}
        }
        return;
      }

      if (msg.type === 'peer-joined' && msg.peer) {
        setRemotePeers((prev) => {
          if (prev.some((p) => p.peerId === msg.peer.peerId)) return prev;
          return [...prev, { ...msg.peer, stream: null }];
        });
        return;
      }

      if (msg.type === 'peer-updated' && msg.peer) {
        setRemotePeers((prev) =>
          prev.map((p) => (p.peerId === msg.peer.peerId ? { ...p, ...msg.peer } : p))
        );
        return;
      }

      if (msg.type === 'peer-left' && msg.peerId) {
        const pc = pcsRef.current.get(msg.peerId);
        if (pc) {
          pc.close();
          pcsRef.current.delete(msg.peerId);
        }
        setRemotePeers((prev) => prev.filter((p) => p.peerId !== msg.peerId));
        setPinnedId((cur) => (cur === msg.peerId ? 'self' : cur));
        return;
      }

      if (msg.type === 'signal' && msg.fromPeerId) {
        const pc = createPeerConnection(msg.fromPeerId);
        try {
          if (msg.signalType === 'offer') {
            await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            sendWs({ type: 'signal', targetPeerId: msg.fromPeerId, signalType: 'answer', payload: answer });
          } else if (msg.signalType === 'answer') {
            await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
          } else if (msg.signalType === 'ice-candidate' && msg.payload) {
            await pc.addIceCandidate(new RTCIceCandidate(msg.payload));
          }
        } catch {}
        return;
      }

      if (msg.type === 'chat-message' && msg.message) {
        setChat((prev) => [...prev, msg.message]);
        return;
      }

      if (msg.type === 'recording-state') {
        setRemoteRecordingBy(msg.isRecording ? msg.byName || 'Host' : null);
        return;
      }

      if (msg.type === 'meeting-sync') {
        await onRefreshMeeting();
        return;
      }

      if (msg.type === 'meeting-ended') {
        cleanupCall();
        onMeetingEnded();
      }
    };
  }

  function toggleMic() {
    const next = !micOn;
    setMicOn(next);
    if (localStreamRef.current) localStreamRef.current.getAudioTracks().forEach((t) => (t.enabled = next));
    sendWs({ type: 'media-state', micOn: next });
  }

  function toggleCam() {
    const next = !camOn;
    setCamOn(next);
    if (localStreamRef.current) localStreamRef.current.getVideoTracks().forEach((t) => (t.enabled = next));
    sendWs({ type: 'media-state', camOn: next });
  }

  function toggleHand() {
    const next = !handRaised;
    setHandRaised(next);
    sendWs({ type: 'media-state', handRaised: next });
  }

  async function toggleScreenShare() {
    if (screenSharing) {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      const camTrack = localStreamRef.current?.getVideoTracks()[0] || null;
      for (const pc of pcsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender && camTrack) await sender.replaceTrack(camTrack);
      }
      setLocalStream(localStreamRef.current);
      setScreenSharing(false);
      sendWs({ type: 'media-state', screenSharing: false, camOn });
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) return;
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = display.getVideoTracks()[0];
      screenStreamRef.current = display;

      for (const pc of pcsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) await sender.replaceTrack(screenTrack);
        else pc.addTrack(screenTrack, display);
      }
      setLocalStream(display);
      setScreenSharing(true);
      setViewMode('speaker');
      setPinnedId('self');
      sendWs({ type: 'media-state', screenSharing: true });

      screenTrack.onended = () => {
        screenStreamRef.current = null;
        const camTrack = localStreamRef.current?.getVideoTracks()[0] || null;
        for (const pc of pcsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (sender && camTrack) sender.replaceTrack(camTrack);
        }
        setLocalStream(localStreamRef.current);
        setScreenSharing(false);
        sendWs({ type: 'media-state', screenSharing: false, camOn });
      };
    } catch {}
  }

  function openSideTab(tab: SideTab) {
    if (sideOpen && sideTab === tab) {
      setSideOpen(false);
    } else {
      setSideTab(tab);
      setSideOpen(true);
    }
  }

  function sendChat(e: React.FormEvent) {
    e.preventDefault();
    if (!chatInput.trim()) return;
    sendWs({ type: 'chat', text: chatInput.trim() });
    setChatInput('');
  }

  function copyInviteLink() {
    const url = `${window.location.origin}/?meeting=${meeting.id}`;
    navigator.clipboard?.writeText(url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  }

  async function addNoteInCall(e: React.FormEvent) {
    e.preventDefault();
    if (!noteContent.trim()) return;
    setBusy(true);
    setFormErr('');
    try {
      await api.post(`/api/meetings/${meeting.id}/notes`, { note_type: noteType, content: noteContent });
      setNoteContent('');
      await onRefreshMeeting();
    } catch (err: any) {
      setFormErr(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function addTaskInCall(e: React.FormEvent) {
    e.preventDefault();
    if (!taskDesc.trim() || !taskOwnerId || !taskDue) return;
    setBusy(true);
    setFormErr('');
    try {
      await api.post(`/api/meetings/${meeting.id}/tasks`, {
        description: taskDesc,
        owner_id: taskOwnerId,
        priority: taskPriority,
        original_due_date: taskDue,
      });
      setTaskDesc('');
      await onRefreshMeeting();
    } catch (err: any) {
      setFormErr(err.message);
    } finally {
      setBusy(false);
    }
  }

  function cleanupCompressor() {
    if (fallbackCanvasTimerRef.current) {
      clearInterval(fallbackCanvasTimerRef.current);
      fallbackCanvasTimerRef.current = null;
    }
    if (compressorVideoRef.current) {
      try {
        compressorVideoRef.current.pause();
        compressorVideoRef.current.srcObject = null;
      } catch {}
      compressorVideoRef.current = null;
    }
    for (const t of compressorTracksRef.current) {
      try {
        t.stop();
      } catch {}
    }
    compressorTracksRef.current = [];
  }

  function formatBytes(bytes: number) {
    if (!bytes || bytes <= 0) return '0 KB';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function startRecording() {
    if (isRecording) return;
    if (typeof MediaRecorder === 'undefined') {
      setFormErr('Video recording is not supported in this browser.');
      return;
    }

    cleanupCompressor();

    const activeSource = screenStreamRef.current || localStreamRef.current;
    const hasVideoTrack = Boolean(activeSource && activeSource.getVideoTracks().length > 0);
    const audioTracks = [
      ...(screenStreamRef.current?.getAudioTracks() || []),
      ...(localStreamRef.current?.getAudioTracks() || []),
    ];

    // Highly compressed recording canvas (max 640x360 @ 10 fps => ~60-95 MB/hr instead of ~1 GB/hr)
    const MAX_W = 640;
    const MAX_H = 360;
    const canvas = document.createElement('canvas');
    canvas.width = MAX_W;
    canvas.height = MAX_H;
    const ctx = canvas.getContext('2d');

    let streamToRecord: MediaStream;

    if (hasVideoTrack && ctx) {
      const hiddenVideo = document.createElement('video');
      hiddenVideo.muted = true;
      hiddenVideo.playsInline = true;
      hiddenVideo.autoplay = true;
      hiddenVideo.srcObject = activeSource;
      hiddenVideo.play().catch(() => {});
      compressorVideoRef.current = hiddenVideo;

      let currentSrcStream = activeSource;
      const drawCompressedFrame = () => {
        const desired = screenStreamRef.current || localStreamRef.current;
        if (desired && desired !== currentSrcStream && desired.getVideoTracks().length > 0) {
          currentSrcStream = desired;
          hiddenVideo.srcObject = desired;
          hiddenVideo.play().catch(() => {});
        }
        ctx.fillStyle = '#111827';
        ctx.fillRect(0, 0, MAX_W, MAX_H);
        const vw = hiddenVideo.videoWidth;
        const vh = hiddenVideo.videoHeight;
        if (vw > 0 && vh > 0) {
          const scale = Math.min(MAX_W / vw, MAX_H / vh);
          const dw = Math.round(vw * scale);
          const dh = Math.round(vh * scale);
          const dx = Math.round((MAX_W - dw) / 2);
          const dy = Math.round((MAX_H - dh) / 2);
          ctx.drawImage(hiddenVideo, dx, dy, dw, dh);
        } else {
          ctx.fillStyle = '#e2e8f0';
          ctx.font = 'bold 20px Segoe UI, sans-serif';
          ctx.fillText(meeting.title.slice(0, 40), 28, 175);
        }
      };

      drawCompressedFrame();
      fallbackCanvasTimerRef.current = window.setInterval(drawCompressedFrame, 100); // 10 fps
      const canvasStream = canvas.captureStream(10);
      const canvasVideoTracks = canvasStream.getVideoTracks();
      compressorTracksRef.current = canvasVideoTracks;
      streamToRecord = new MediaStream([...canvasVideoTracks, ...audioTracks.slice(0, 1)]);
    } else if (audioTracks.length > 0 && ctx) {
      // Audio-only call with lightweight 1 fps title slate (~12-20 MB/hr)
      const drawSlate = () => {
        ctx.fillStyle = '#18191c';
        ctx.fillRect(0, 0, MAX_W, MAX_H);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 22px Segoe UI, sans-serif';
        ctx.fillText(meeting.title.slice(0, 42), 32, 150);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '14px Segoe UI, sans-serif';
        ctx.fillText(`Audio Call · ${currentUser.name} · ${new Date().toLocaleTimeString()}`, 32, 185);
      };
      drawSlate();
      fallbackCanvasTimerRef.current = window.setInterval(drawSlate, 1000);
      const canvasStream = canvas.captureStream(1);
      const canvasVideoTracks = canvasStream.getVideoTracks();
      compressorTracksRef.current = canvasVideoTracks;
      streamToRecord = new MediaStream([...canvasVideoTracks, ...audioTracks.slice(0, 1)]);
    } else {
      // Fallback avatar slate (640x360 @ 1 fps)
      const drawFrame = () => {
        if (!ctx) return;
        ctx.fillStyle = '#18191c';
        ctx.fillRect(0, 0, MAX_W, MAX_H);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 22px Segoe UI, sans-serif';
        ctx.fillText(meeting.title.slice(0, 42), 32, 150);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '14px Segoe UI, sans-serif';
        ctx.fillText(`Recorded by ${currentUser.name} · ${new Date().toLocaleTimeString()}`, 32, 185);
      };
      drawFrame();
      fallbackCanvasTimerRef.current = window.setInterval(drawFrame, 1000);
      const canvasStream = canvas.captureStream(1);
      compressorTracksRef.current = canvasStream.getVideoTracks();
      streamToRecord = canvasStream;
    }

    const mimeCandidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'audio/webm'];
    const supportedMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));

    try {
      // High-compression bitrate profile: ~180 kbps video (VP9) + ~24 kbps speech audio (Opus) => ~60-95 MB / hour
      const recorderOptions: MediaRecorderOptions = {
        videoBitsPerSecond: 180_000,
        audioBitsPerSecond: 24_000,
        ...(supportedMime ? { mimeType: supportedMime } : {}),
      };
      const recorder = new MediaRecorder(streamToRecord, recorderOptions);

      recordedChunksRef.current = [];
      recordSecRef.current = 0;
      setRecordSec(0);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };

      // 5s chunks reduce container overhead & memory churn for long recordings
      recorder.start(5000);
      recorderRef.current = recorder;
      setIsRecording(true);
      setRecordToast('');
      sendWs({ type: 'recording-state', isRecording: true });

      // Start live browser Speech-to-Text capture alongside recording (Chrome/Edge)
      liveTranscriptRef.current = '';
      const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRec) {
        try {
          const rec = new SpeechRec();
          rec.continuous = true;
          rec.interimResults = false;
          rec.lang = 'en-US';
          rec.onresult = (event: any) => {
            for (let i = event.resultIndex; i < event.results.length; i++) {
              if (event.results[i].isFinal) {
                const phrase = String(event.results[i][0]?.transcript || '').trim();
                if (phrase) {
                  liveTranscriptRef.current = liveTranscriptRef.current
                    ? `${liveTranscriptRef.current}. ${phrase}`
                    : phrase;
                }
              }
            }
          };
          rec.start();
          speechRecRef.current = rec;
        } catch {}
      }
    } catch (err: any) {
      setFormErr(err?.message || 'Could not start recording.');
    }
  }

  function stopAndSaveRecording(): Promise<void> {
    return new Promise((resolve) => {
      const recorder = recorderRef.current;
      if (!recorder || recorder.state === 'inactive') {
        setIsRecording(false);
        resolve();
        return;
      }

      const finalDuration = Math.max(1, recordSecRef.current);
      if (speechRecRef.current) {
        try {
          speechRecRef.current.stop();
        } catch {}
        speechRecRef.current = null;
      }
      recorder.onstop = async () => {
        cleanupCompressor();
        setIsRecording(false);
        sendWs({ type: 'recording-state', isRecording: false });

        const chunks = recordedChunksRef.current;
        recordedChunksRef.current = [];
        recorderRef.current = null;

        if (chunks.length > 0) {
          try {
            const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
            const fd = new FormData();
            fd.append('recording', blob, `meeting-${meeting.id}-${Date.now()}.webm`);
            fd.append('duration_sec', String(finalDuration));
            fd.append('title', `${meeting.title} — Recording (${formatTimer(finalDuration)})`);
            if (liveTranscriptRef.current.trim()) {
              fd.append('transcript', liveTranscriptRef.current.trim());
            }
            const saved = await api.post<{ size_bytes?: number; server_compressed?: boolean }>(
              `/api/meetings/${meeting.id}/recordings`,
              fd
            );
            await onRefreshMeeting();
            const sizeLabel = formatBytes(saved?.size_bytes || blob.size);
            setRecordToast(
              `Recording saved (${sizeLabel} · high compression${saved?.server_compressed ? ' + server' : ''})!`
            );
            setTimeout(() => setRecordToast(''), 5000);
          } catch (err: any) {
            setFormErr(err?.message || 'Failed to upload recording.');
          }
        }
        resolve();
      };

      recorder.stop();
    });
  }

  async function endMeetingForAll() {
    setBusy(true);
    try {
      if (isRecording) {
        await stopAndSaveRecording();
      }
      await api.post(`/api/meetings/${meeting.id}/end`, { summary: endSummary });
      cleanupCall();
      onMeetingEnded();
    } catch (err: any) {
      setFormErr(err.message);
    } finally {
      setBusy(false);
    }
  }

  function leaveCallOnly() {
    cleanupCall();
    onLeave();
  }

  const formatTimer = (sec: number) => {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  };

  // ==================== ZOOM WAITING ROOM SCREEN (FOR GUESTS) ====================
  if (inWaitingRoom) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#18191c] p-6 text-white">
        <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#222429] p-8 text-center shadow-2xl space-y-4">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#0E72ED]/20 text-[#2d8cff]">
            <ShieldCheck className="h-7 w-7 animate-pulse" />
          </div>
          <h2 className="text-lg font-bold text-white">{meeting.title}</h2>
          <p className="text-sm text-neutral-300">{waitingMessage}</p>
          <p className="text-xs text-neutral-500">
            Waiting Room is enabled by the Host. You will enter automatically once admitted.
          </p>
          <button
            onClick={leaveCallOnly}
            className="rounded-xl border border-white/15 bg-white/5 px-5 py-2.5 text-xs font-bold text-neutral-200 hover:bg-white/10"
          >
            Leave Waiting Room
          </button>
        </div>
      </div>
    );
  }

  // ==================== ZOOM PRE-JOIN PREVIEW ====================
  if (!joined) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#18191c] p-6 text-white">
        <div className="w-full rounded-2xl border border-white/10 bg-[#222429] p-6 shadow-2xl md:p-8">
          <div className="flex items-center justify-between border-b border-white/10 pb-4">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-5 w-5 text-[#26d07c]" />
              <span className="text-sm font-bold text-white">{meeting.title}</span>
              <LayerBadge layer={meeting.layer} />
            </div>
            <button onClick={leaveCallOnly} className="rounded-lg p-1.5 text-neutral-400 hover:bg-white/10 hover:text-white">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-5 items-center">
            <div className="md:col-span-3 space-y-3">
              <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-[#141518] ring-1 ring-white/10 flex items-center justify-center">
                {localStream && camOn && localStream.getVideoTracks().length > 0 ? (
                  <video ref={previewVideoRef} autoPlay playsInline muted className="h-full w-full object-cover -scale-x-100" />
                ) : (
                  <div className="flex flex-col items-center">
                    <div
                      className="flex h-20 w-20 items-center justify-center rounded-full text-2xl font-bold text-white"
                      style={{ backgroundColor: currentUser.avatar_color }}
                    >
                      {currentUser.name.slice(0, 2).toUpperCase()}
                    </div>
                    <p className="mt-2.5 text-sm font-medium text-neutral-300">{currentUser.name}</p>
                    <p className="text-xs text-neutral-500">Video is off</p>
                  </div>
                )}

                <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex gap-2.5">
                  <button
                    onClick={toggleMic}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                      micOn ? 'bg-[#2f3239] text-white hover:bg-[#3c4049]' : 'bg-[#e02828] text-white'
                    }`}
                  >
                    {micOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
                    {micOn ? 'Mute' : 'Unmute'}
                  </button>
                  <button
                    onClick={toggleCam}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                      camOn ? 'bg-[#2f3239] text-white hover:bg-[#3c4049]' : 'bg-[#e02828] text-white'
                    }`}
                  >
                    {camOn ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
                    {camOn ? 'Stop Video' : 'Start Video'}
                  </button>
                </div>
              </div>
              {mediaNotice && <p className="text-xs text-amber-300">{mediaNotice}</p>}
            </div>

            <div className="md:col-span-2 space-y-4">
              <div>
                <h3 className="text-xl font-bold text-white">Join Meeting</h3>
                <p className="mt-1 text-xs text-neutral-400">
                  Host: <strong className="text-white">{meeting.host?.name}</strong> · Joining as{' '}
                  <strong className="text-[#2d8cff]">{currentUser.name}</strong>
                </p>
              </div>
              <div className="rounded-xl bg-[#18191c] p-3.5 text-xs space-y-1.5 text-neutral-300">
                <div className="flex justify-between">
                  <span>Participants in room</span>
                  <strong className="text-[#26d07c]">{meeting.live_participants_count || 0} live</strong>
                </div>
                <div className="flex justify-between">
                  <span>In-call Notes &amp; Tasks</span>
                  <strong className="text-[#2d8cff]">Enabled</strong>
                </div>
              </div>
              <button
                onClick={joinCall}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0e72ed] px-5 py-3 text-sm font-bold text-white hover:bg-[#2681f2] transition"
              >
                <Video className="h-4 w-4" />
                {isHostOrCoord && meeting.status === 'Scheduled' ? 'Start Meeting' : 'Join with Video'}
              </button>
              <button
                onClick={copyInviteLink}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-transparent px-4 py-2.5 text-xs font-semibold text-neutral-200 hover:bg-white/5"
              >
                {copiedLink ? <Check className="h-4 w-4 text-[#26d07c]" /> : <Copy className="h-4 w-4" />}
                {copiedLink ? 'Invite Link Copied!' : 'Copy Invite Link'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== AUTHENTIC ZOOM MEETING CALL UI ====================
  const allPeers = [
    {
      id: 'self',
      name: currentUser.name,
      subtitle: currentUser.title,
      avatarColor: currentUser.avatar_color,
      isHost: currentUser.id === meeting.host_id,
      isSelf: true,
      stream: localStream,
      micOn,
      camOn,
      screenSharing,
      handRaised,
    },
    ...remotePeers.map((p) => ({
      id: p.peerId,
      name: p.user.name,
      subtitle: p.user.title,
      avatarColor: p.user.avatar_color,
      isHost: p.user.id === meeting.host_id,
      isSelf: false,
      stream: p.stream,
      micOn: p.micOn,
      camOn: p.camOn,
      screenSharing: p.screenSharing,
      handRaised: p.handRaised,
    })),
  ];

  const totalParticipants = allPeers.length;
  const activeSpeaker = allPeers.find((p) => p.id === pinnedId) || allPeers[0];
  const otherPeers = allPeers.filter((p) => p.id !== activeSpeaker.id);

  const galleryCols =
    totalParticipants === 1
      ? 'grid-cols-1'
      : totalParticipants === 2
      ? 'grid-cols-1 md:grid-cols-2'
      : totalParticipants <= 4
      ? 'grid-cols-2'
      : 'grid-cols-2 lg:grid-cols-3';

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#16171a] text-white select-none">
      {/* ZOOM TOP HEADER BAR */}
      <div className="flex items-center justify-between gap-3 bg-[#121316] px-4 py-2.5 border-b border-white/5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            title="Encrypted Meeting Room"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/5 text-[#26d07c]"
          >
            <ShieldCheck className="h-4 w-4" />
          </div>
          {isRecording || remoteRecordingBy ? (
            <span className="inline-flex items-center gap-1.5 rounded bg-[#e02828]/25 border border-[#ef4444]/50 px-2.5 py-0.5 text-[11px] font-bold text-rose-200">
              <span className="h-2 w-2 rounded-full bg-[#ef4444] animate-pulse" />
              Recording {isRecording ? formatTimer(recordSec) : `(${remoteRecordingBy})`}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded bg-white/10 px-2 py-0.5 text-[11px] font-medium text-neutral-300">
              {formatTimer(elapsedSec)}
            </span>
          )}
          <h1 className="truncate text-sm font-semibold text-neutral-100">{meeting.title}</h1>
          {recordToast && (
            <span className="rounded-md bg-emerald-500/20 border border-emerald-400/40 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              {recordToast}
            </span>
          )}
          {moderationNotice && (
            <span className="rounded-md bg-amber-500/20 border border-amber-400/40 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
              {moderationNotice}
            </span>
          )}
          {waitingGuests.length > 0 && isHostOrCoord && (
            <button
              onClick={() => {
                setSideTab('participants');
                setSideOpen(true);
              }}
              className="rounded-md bg-[#0E72ED] px-2.5 py-1 text-[11px] font-bold text-white animate-pulse"
            >
              {waitingGuests.length} Waiting in Lobby — Admit
            </button>
          )}
          <span className="hidden md:inline-block">
            <LayerBadge layer={meeting.layer} />
          </span>
        </div>

        {/* Zoom Top-Right View Switcher + Copy Link */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={copyInviteLink}
            className="inline-flex items-center gap-1.5 rounded-md bg-white/10 px-2.5 py-1.5 text-xs font-medium text-neutral-200 hover:bg-white/15"
          >
            {copiedLink ? <Check className="h-3.5 w-3.5 text-[#26d07c]" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedLink ? 'Copied' : 'Copy Invite Link'}
          </button>

          <button
            onClick={() => setViewMode(viewMode === 'gallery' ? 'speaker' : 'gallery')}
            className="inline-flex items-center gap-1.5 rounded-md bg-white/10 px-2.5 py-1.5 text-xs font-medium text-neutral-200 hover:bg-white/15"
          >
            {viewMode === 'gallery' ? (
              <>
                <SquareUser className="h-3.5 w-3.5" /> Speaker View
              </>
            ) : (
              <>
                <LayoutGrid className="h-3.5 w-3.5" /> Gallery View
              </>
            )}
          </button>
        </div>
      </div>

      {/* MAIN ZOOM STAGE + WHITE RIGHT PANEL */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Dark Zoom Video Stage */}
        <div className="flex min-w-0 flex-1 flex-col p-3.5 overflow-y-auto">
          {viewMode === 'speaker' && totalParticipants > 1 ? (
            <div className="flex h-full flex-col gap-3">
              {/* Top horizontal thumbnail filmstrip (classic Zoom Speaker View!) */}
              <div className="flex justify-center gap-2.5 overflow-x-auto pb-1">
                {otherPeers.map((p) => (
                  <div key={p.id} className="w-48 shrink-0">
                    <ZoomVideoTile
                      {...p}
                      compact
                      onPin={() => setPinnedId(p.id)}
                    />
                  </div>
                ))}
              </div>
              <div className="min-h-0 flex-1">
                <ZoomVideoTile {...activeSpeaker} isActiveSpeaker />
              </div>
            </div>
          ) : (
            /* Classic Zoom Gallery Grid */
            <div className={`grid h-full w-full gap-3 ${galleryCols}`}>
              {allPeers.map((p) => (
                <ZoomVideoTile
                  key={p.id}
                  {...p}
                  isActiveSpeaker={p.id === activeSpeaker.id && p.micOn}
                  onPin={
                    totalParticipants > 1
                      ? () => {
                          setPinnedId(p.id);
                          setViewMode('speaker');
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          )}
        </div>

        {/* Classic Zoom Clean White Right Side Drawer */}
        {sideOpen && (
          <aside className="flex w-[350px] shrink-0 flex-col border-l border-neutral-800 bg-white text-slate-900 select-text">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <h2 className="text-sm font-bold text-slate-900">
                {sideTab === 'notes'
                  ? `Meeting Notes (${notes.length})`
                  : sideTab === 'tasks'
                  ? `Meeting Tasks (${tasks.length})`
                  : sideTab === 'chat'
                  ? `Meeting Chat (${chat.length})`
                  : sideTab === 'participants'
                  ? `Participants (${totalParticipants})`
                  : `Agenda (${meeting.agenda_items.length})`}
              </h2>
              <button
                onClick={() => setSideOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {formErr && (
              <div className="mx-3 mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-600">{formErr}</div>
            )}

            {/* NOTES PANEL */}
            {sideTab === 'notes' && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
                  {notes.length === 0 ? (
                    <p className="py-10 text-center text-xs text-slate-400">
                      No notes yet. Notes &amp; decisions stay saved under this meeting after the call ends.
                    </p>
                  ) : (
                    notes.map((n) => (
                      <div
                        key={n.id}
                        className={`rounded-xl border p-3 text-xs ${
                          n.note_type === 'Decision'
                            ? 'border-emerald-200 bg-emerald-50/50'
                            : n.note_type === 'Blocker'
                            ? 'border-amber-200 bg-amber-50/50'
                            : 'border-slate-200 bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold uppercase text-[10px] text-[#0e72ed]">{n.note_type}</span>
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] text-slate-400">{n.author?.name}</span>
                            <button
                              type="button"
                              onClick={async () => {
                                if (!window.confirm('Delete this note?')) return;
                                await api.delete(`/api/meetings/${meeting.id}/notes/${n.id}`);
                                await onRefreshMeeting();
                              }}
                              title="Delete note"
                              className="rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                        <p className="mt-1.5 text-slate-800 leading-relaxed">{n.content}</p>
                      </div>
                    ))
                  )}
                </div>

                {isHostOrCoord && (
                  <form onSubmit={addNoteInCall} className="border-t border-slate-200 bg-slate-50 p-3 space-y-2">
                    <div className="flex gap-1">
                      {(['Note', 'Decision', 'Blocker'] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setNoteType(t)}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-bold ${
                            noteType === t ? 'bg-[#0e72ed] text-white' : 'bg-white border border-slate-200 text-slate-600'
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                    <textarea
                      value={noteContent}
                      onChange={(e) => setNoteContent(e.target.value)}
                      placeholder={`Add a ${noteType.toLowerCase()}...`}
                      rows={2}
                      className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs focus:border-[#0e72ed] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy || !noteContent.trim()}
                      className="flex w-full items-center justify-center gap-1 rounded-lg bg-[#0e72ed] py-2 text-xs font-bold text-white hover:bg-[#2681f2] disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" /> Save {noteType}
                    </button>
                  </form>
                )}
              </div>
            )}

            {/* TASKS PANEL */}
            {sideTab === 'tasks' && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
                  {tasks.length === 0 ? (
                    <p className="py-10 text-center text-xs text-slate-400">
                      No tasks created yet. Assigned tasks appear under this meeting and in each owner's open alerts.
                    </p>
                  ) : (
                    tasks.map((t) => (
                      <div
                        key={t.id}
                        onClick={() => onSelectAction(t.id)}
                        role="button"
                        className="w-full rounded-xl border border-slate-200 bg-white p-3 text-left text-xs hover:border-[#0e72ed]"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-mono font-bold text-[#0e72ed]">{t.id}</span>
                          <div className="flex items-center gap-1">
                            <ColorPill state={t.color_state} daysToDue={t.days_to_due} daysOverdue={t.days_overdue} />
                            <button
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                if (!window.confirm(`Delete task ${t.id}?`)) return;
                                await api.delete(`/api/actions/${t.id}`);
                                await onRefreshMeeting();
                              }}
                              title="Delete task"
                              className="rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                        <p className="mt-1 font-semibold text-slate-900">{t.description}</p>
                        <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                          <span className="flex items-center gap-1.5">
                            <UserAvatar user={t.owner} size="xs" /> {t.owner?.name}
                          </span>
                          <span>Due {t.effective_due_date}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {isHostOrCoord && (
                  <form onSubmit={addTaskInCall} className="border-t border-slate-200 bg-slate-50 p-3 space-y-2">
                    <div className="text-[11px] font-bold text-slate-700">Create &amp; Assign Single-Owner Task</div>
                    <textarea
                      value={taskDesc}
                      onChange={(e) => setTaskDesc(e.target.value)}
                      placeholder="Verifiable task description..."
                      rows={2}
                      className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs focus:border-[#0e72ed] focus:outline-none"
                    />
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        value={taskOwnerId}
                        onChange={(e) => setTaskOwnerId(e.target.value)}
                        className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      >
                        {users.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={taskPriority}
                        onChange={(e) => setTaskPriority(e.target.value as any)}
                        className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      >
                        <option value="High">High</option>
                        <option value="Medium">Medium</option>
                        <option value="Low">Low</option>
                      </select>
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        type="date"
                        value={taskDue}
                        onChange={(e) => setTaskDue(e.target.value)}
                        className="w-36 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busy || !taskDesc.trim()}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[#0e72ed] py-1.5 text-xs font-bold text-white hover:bg-[#2681f2] disabled:opacity-50"
                      >
                        <Plus className="h-3.5 w-3.5" /> Assign
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* CHAT PANEL */}
            {sideTab === 'chat' && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
                  {chat.length === 0 ? (
                    <p className="py-10 text-center text-xs text-slate-400">No messages yet. Say hello to everyone!</p>
                  ) : (
                    chat.map((c) => {
                      const isMe = c.sender.id === currentUser.id;
                      return (
                        <div key={c.id} className="text-xs">
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span className="font-semibold text-slate-800">{isMe ? 'You' : c.sender.name}</span>
                            <span>
                              {new Date(c.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <div
                            className={`mt-1 rounded-xl px-3 py-2 ${
                              isMe ? 'bg-[#0e72ed] text-white' : 'bg-slate-100 text-slate-800'
                            }`}
                          >
                            {c.text}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
                <form onSubmit={sendChat} className="flex gap-2 border-t border-slate-200 p-3">
                  <input
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Type message here..."
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0e72ed] focus:outline-none"
                  />
                  <button type="submit" className="rounded-lg bg-[#0e72ed] px-3 py-2 text-white hover:bg-[#2681f2]">
                    <Send className="h-4 w-4" />
                  </button>
                </form>
              </div>
            )}

            {/* PARTICIPANTS & ZOOM HOST MODERATION PANEL */}
            {sideTab === 'participants' && (
              <div className="flex min-h-0 flex-1 flex-col">
                {isHostOrCoord && (
                  <div className="border-b border-slate-200 bg-slate-50 p-3 space-y-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Host Security &amp; Moderation
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => sendWs({ type: 'host-toggle-waiting-room', enabled: !waitingRoomEnabled })}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition ${
                          waitingRoomEnabled
                            ? 'bg-[#0E72ED] text-white'
                            : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <ShieldCheck className="h-3.5 w-3.5" /> Waiting Room: {waitingRoomEnabled ? 'ON' : 'OFF'}
                      </button>
                      <button
                        type="button"
                        onClick={() => sendWs({ type: 'host-toggle-lock', locked: !roomLocked })}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition ${
                          roomLocked
                            ? 'bg-[#e02828] text-white'
                            : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {roomLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                        {roomLocked ? 'Locked' : 'Lock Room'}
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
                  {/* Waiting Room Queue (Host Admit / Deny) */}
                  {isHostOrCoord && waitingGuests.length > 0 && (
                    <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[#0E72ED]">
                          Waiting Room ({waitingGuests.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => sendWs({ type: 'host-admit-all' })}
                          className="rounded-md bg-[#0E72ED] px-2.5 py-1 text-[10px] font-bold text-white hover:bg-[#2681F2]"
                        >
                          Admit All
                        </button>
                      </div>
                      {waitingGuests.map((g) => (
                        <div
                          key={g.peerId}
                          className="flex items-center justify-between gap-2 rounded-lg bg-white p-2 text-xs shadow-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-bold text-slate-900">{g.user.name}</div>
                            <div className="truncate text-[10px] text-slate-400">{g.user.title}</div>
                          </div>
                          <div className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              onClick={() => sendWs({ type: 'host-admit-guest', targetPeerId: g.peerId })}
                              className="rounded-md bg-emerald-600 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-emerald-700"
                            >
                              Admit
                            </button>
                            <button
                              type="button"
                              onClick={() => sendWs({ type: 'host-deny-guest', targetPeerId: g.peerId })}
                              className="rounded-md bg-rose-50 px-2 py-1 text-[10px] font-bold text-[#ef4444] hover:bg-rose-100"
                            >
                              Deny
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Active Participants */}
                  <div className="space-y-2">
                    {allPeers.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
                            style={{ backgroundColor: p.avatarColor }}
                          >
                            {p.name.slice(0, 2).toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-slate-900">
                              {p.name} {p.isSelf ? '(You)' : ''}
                            </div>
                            <div className="truncate text-[10px] text-slate-500">
                              {p.isHost ? 'Host · ' : ''}
                              {p.subtitle}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {p.handRaised && <Hand className="h-3.5 w-3.5 text-amber-500" />}
                          {isHostOrCoord && !p.isSelf && (
                            <>
                              {p.micOn && (
                                <button
                                  type="button"
                                  onClick={() => sendWs({ type: 'host-mute-peer', targetPeerId: p.id })}
                                  title="Mute participant"
                                  className="rounded bg-white border border-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
                                >
                                  Mute
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  if (!window.confirm(`Remove ${p.name} from this meeting?`)) return;
                                  sendWs({ type: 'host-remove-peer', targetPeerId: p.id });
                                }}
                                title="Remove participant"
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                              >
                                <UserMinus className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                          {p.micOn ? (
                            <Mic className="h-3.5 w-3.5 text-slate-500" />
                          ) : (
                            <MicOff className="h-3.5 w-3.5 text-[#ef4444]" />
                          )}
                          {p.camOn ? (
                            <Video className="h-3.5 w-3.5 text-slate-500" />
                          ) : (
                            <VideoOff className="h-3.5 w-3.5 text-[#ef4444]" />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Host Mute All Footer */}
                {isHostOrCoord && (
                  <div className="flex gap-2 border-t border-slate-200 bg-slate-50 p-3">
                    <button
                      type="button"
                      onClick={() => {
                        sendWs({ type: 'host-mute-all' });
                        setModerationNotice('Muted all participants.');
                        setTimeout(() => setModerationNotice(''), 3000);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0E72ED] py-2 text-xs font-bold text-white hover:bg-[#2681F2]"
                    >
                      <MicOff className="h-3.5 w-3.5" /> Mute All
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* AGENDA PANEL */}
            {sideTab === 'agenda' && (
              <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
                {meeting.agenda_items.map((ag, idx) => (
                  <label
                    key={ag.id}
                    className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={ag.done}
                        disabled={!isHostOrCoord}
                        onChange={async () => {
                          const updated = meeting.agenda_items.map((x, i) => (i === idx ? { ...x, done: !x.done } : x));
                          await api.patch(`/api/meetings/${meeting.id}/agenda`, { agenda_items: updated });
                          await onRefreshMeeting();
                        }}
                        className="h-4 w-4 accent-[#0e72ed]"
                      />
                      <span className={ag.done ? 'line-through text-slate-400' : 'font-medium text-slate-800'}>
                        {ag.title}
                      </span>
                    </span>
                    <span className="text-[10px] text-slate-400">{ag.durationMin}m</span>
                  </label>
                ))}

                {escalatedItems.length > 0 && (
                  <div className="pt-2 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[#ef4444]">
                      <AlertTriangle className="h-3.5 w-3.5" /> Escalated Items ({escalatedItems.length})
                    </div>
                    {escalatedItems.map((a) => (
                      <button
                        key={a.id}
                        onClick={() => onSelectAction(a.id)}
                        className="w-full rounded-xl border border-rose-200 bg-rose-50/50 p-2.5 text-left text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-bold text-[#ef4444]">{a.id}</span>
                          <PriorityBadge priority={a.priority} />
                        </div>
                        <p className="mt-1 font-medium text-slate-900">{a.description}</p>
                        <div className="mt-1">
                          <StatusBadge status={a.status} isOverdue={a.is_overdue} />
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </aside>
        )}
      </div>

      {/* SIGNATURE ZOOM BOTTOM CONTROL BAR (Icon + Label Underneath) */}
      <div className="relative flex items-center justify-between gap-2 border-t border-white/10 bg-[#121316] px-4 py-2">
        {/* Left: Mute & Stop Video */}
        <div className="flex items-center gap-1">
          <ZoomToolbarButton
            icon={micOn ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5 text-[#ef4444]" />}
            label={micOn ? 'Mute' : 'Unmute'}
            onClick={toggleMic}
          />
          <ZoomToolbarButton
            icon={camOn ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5 text-[#ef4444]" />}
            label={camOn ? 'Stop Video' : 'Start Video'}
            onClick={toggleCam}
          />
        </div>

        {/* Center: Zoom Meeting Controls + Green Share Screen + Notes/Tasks */}
        <div className="flex flex-wrap items-center justify-center gap-1">
          <ZoomToolbarButton
            icon={<Users className="h-5 w-5" />}
            label="Participants"
            badge={totalParticipants + waitingGuests.length}
            active={sideOpen && sideTab === 'participants'}
            onClick={() => openSideTab('participants')}
          />
          <ZoomToolbarButton
            icon={<MessageSquare className="h-5 w-5" />}
            label="Chat"
            badge={chat.length || undefined}
            active={sideOpen && sideTab === 'chat'}
            onClick={() => openSideTab('chat')}
          />
          <ZoomToolbarButton
            icon={<MonitorUp className="h-5 w-5 text-[#22c55e]" />}
            label={screenSharing ? 'Stop Share' : 'Share Screen'}
            active={screenSharing}
            onClick={toggleScreenShare}
          />
          <ZoomToolbarButton
            icon={
              isRecording ? (
                <Square className="h-5 w-5 fill-[#ef4444] text-[#ef4444]" />
              ) : (
                <Circle className="h-5 w-5 fill-[#ef4444] text-[#ef4444]" />
              )
            }
            label={isRecording ? 'Stop Recording' : 'Start Recording'}
            active={isRecording}
            onClick={() => (isRecording ? void stopAndSaveRecording() : startRecording())}
          />
          <ZoomToolbarButton
            icon={<StickyNote className="h-5 w-5 text-sky-400" />}
            label="Notes"
            badge={notes.length || undefined}
            active={sideOpen && sideTab === 'notes'}
            onClick={() => openSideTab('notes')}
          />
          <ZoomToolbarButton
            icon={<CheckSquare className="h-5 w-5 text-emerald-400" />}
            label="Tasks"
            badge={tasks.length || undefined}
            active={sideOpen && sideTab === 'tasks'}
            onClick={() => openSideTab('tasks')}
          />
          <ZoomToolbarButton
            icon={<ListChecks className="h-5 w-5" />}
            label="Agenda"
            active={sideOpen && sideTab === 'agenda'}
            onClick={() => openSideTab('agenda')}
          />
          <ZoomToolbarButton
            icon={<Hand className={`h-5 w-5 ${handRaised ? 'text-amber-400' : ''}`} />}
            label={handRaised ? 'Lower Hand' : 'Raise Hand'}
            active={handRaised}
            onClick={toggleHand}
          />
        </div>

        {/* Right: Classic Zoom Red "End" / "Leave" Button + Popover */}
        <div className="relative">
          <button
            onClick={() => (isHostOrCoord ? setShowEndMenu((v) => !v) : leaveCallOnly())}
            className="rounded-lg bg-[#e02828] px-5 py-2 text-xs font-bold text-white hover:bg-[#f03636] transition"
          >
            {isHostOrCoord ? 'End' : 'Leave'}
          </button>

          {showEndMenu && isHostOrCoord && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowEndMenu(false)} />
              <div className="absolute bottom-12 right-0 z-50 w-56 rounded-xl border border-white/10 bg-[#23252a] p-2 shadow-2xl space-y-1.5">
                <button
                  onClick={() => {
                    setShowEndMenu(false);
                    setShowEndSummaryModal(true);
                  }}
                  className="w-full rounded-lg bg-[#e02828] px-3 py-2.5 text-xs font-bold text-white hover:bg-[#f03636]"
                >
                  End Meeting for All
                </button>
                <button
                  onClick={leaveCallOnly}
                  className="w-full rounded-lg bg-white/10 px-3 py-2 text-xs font-semibold text-neutral-200 hover:bg-white/15"
                >
                  Leave Meeting
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* End Meeting Summary Modal */}
      {showEndSummaryModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 text-slate-900 shadow-2xl space-y-4">
            <h3 className="text-lg font-bold">End Meeting for All Participants?</h3>
            <p className="text-xs leading-relaxed text-slate-500">
              All <strong>{notes.length} Notes</strong> and <strong>{tasks.length} Tasks</strong> created during this
              Zoom call will stay neatly displayed under this meeting record.
            </p>
            <textarea
              value={endSummary}
              onChange={(e) => setEndSummary(e.target.value)}
              placeholder="Optional closing meeting summary..."
              rows={3}
              className="w-full rounded-xl border border-slate-200 p-3 text-xs focus:border-[#0e72ed] focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowEndSummaryModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                disabled={busy}
                onClick={endMeetingForAll}
                className="rounded-lg bg-[#e02828] px-5 py-2 text-xs font-bold text-white hover:bg-[#f03636]"
              >
                End Meeting for All
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ZoomToolbarButton({
  icon,
  label,
  badge,
  active,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  badge?: number;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`relative flex min-w-[66px] flex-col items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 transition ${
        active ? 'bg-white/15 text-white' : 'text-neutral-300 hover:bg-white/10 hover:text-white'
      }`}
    >
      <div className="relative">
        {icon}
        {badge !== undefined && badge > 0 && (
          <span className="absolute -right-2.5 -top-1.5 rounded-full bg-[#0e72ed] px-1.5 py-0.2 text-[9px] font-bold text-white">
            {badge}
          </span>
        )}
      </div>
      <span className="text-[11px] font-medium whitespace-nowrap">{label}</span>
    </button>
  );
}
