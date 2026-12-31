import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CalendarPlus,
  Check,
  CheckCircle2,
  CheckSquare,
  Clock,
  Copy,
  Download,
  FileDown,
  FileText,
  Film,
  ListChecks,
  MapPin,
  MessageCircle,
  Pencil,
  Play,
  Plus,
  Repeat,
  Save,
  Send,
  Square,
  StickyNote,
  Trash2,
  UserCheck,
  Users,
  Video,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { ActionPoint, Department, Meeting, MeetingAttendance, MeetingNote, MeetingRecording, User } from '../types';
import { ColorPill, EscalationBadge, LayerBadge, PriorityBadge, StatusBadge, UserAvatar } from '../components/StatusBadges';
import { VideoCallRoom } from '../components/VideoCallRoom';

interface WhatsAppInviteItem {
  user_id: string;
  name: string;
  org_role: string;
  phone: string;
  status: 'sent' | 'ready' | 'no_phone' | 'failed';
  error?: string;
  wa_link: string;
}

interface WhatsAppInviteResult {
  configured: boolean;
  sent: number;
  failed: number;
  total: number;
  join_url: string;
  message: string;
  invites: WhatsAppInviteItem[];
}

interface MeetingDetailData {
  meeting: Meeting;
  notes: MeetingNote[];
  recordings?: MeetingRecording[];
  attendance?: MeetingAttendance[];
  tasks: ActionPoint[];
  escalatedItems: ActionPoint[];
  priorOpenTasks: ActionPoint[];
  recentClosedTasks: ActionPoint[];
}

interface Props {
  currentUser: User;
  users: User[];
  departments: Department[];
  refreshKey: number;
  initialMeetingId?: string | null;
  onChanged: () => void;
  onSelectAction: (id: string) => void;
}

const LAYER_META = [
  { layer: 1, name: 'Layer 1 · Management', sub: 'Board, Exec & GM · Weekly', badge: 'bg-slate-900 text-sky-300' },
  { layer: 2, name: 'Layer 2 · All-HODs Sync', sub: 'All HODs & GM · Monthly', badge: 'bg-blue-950 text-sky-200' },
  { layer: 3, name: 'Layer 3 · HOD & GM 1-on-1', sub: 'Individual HOD & GM · Monthly', badge: 'bg-sky-700 text-white' },
  { layer: 4, name: 'Layer 4 · Intra-Dept Team', sub: 'HOD & Team · Twice Monthly', badge: 'bg-teal-600 text-white' },
];

function toLocalDateTimeInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function getMeetingDurationMin(m: Meeting): number | null {
  if (m.duration_minutes !== undefined && m.duration_minutes !== null) {
    return Number(m.duration_minutes);
  }
  if (m.started_at && m.ended_at) {
    return Math.max(0, Math.round((new Date(m.ended_at).getTime() - new Date(m.started_at).getTime()) / 60000));
  }
  return null;
}

export function MeetingsPage({
  currentUser,
  users,
  departments,
  refreshKey,
  initialMeetingId,
  onChanged,
  onSelectAction,
}: Props) {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [layerFilter, setLayerFilter] = useState<number | 'all' | 'live' | 'offline'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(initialMeetingId || null);
  const [detail, setDetail] = useState<MeetingDetailData | null>(null);
  const [inVideoCall, setInVideoCall] = useState(Boolean(initialMeetingId));
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Live host forms inside meeting
  const [noteType, setNoteType] = useState<'Note' | 'Decision' | 'Blocker'>('Note');
  const [noteContent, setNoteContent] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskOwnerId, setTaskOwnerId] = useState(users[0]?.id || '');
  const [taskPriority, setTaskPriority] = useState<'High' | 'Medium' | 'Low'>('Medium');
  const [taskDue, setTaskDue] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 10);
    return d.toISOString().slice(0, 10);
  });
  const [endSummary, setEndSummary] = useState('');
  const [showEndBox, setShowEndBox] = useState(false);
  const [endStartInput, setEndStartInput] = useState('');
  const [endEndInput, setEndEndInput] = useState('');
  const [endDurationInput, setEndDurationInput] = useState('');
  const [showTimeEditor, setShowTimeEditor] = useState(false);
  const [editLocation, setEditLocation] = useState('');
  const [editStart, setEditStart] = useState('');
  const [editEnd, setEditEnd] = useState('');
  const [editDuration, setEditDuration] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [transcriptDrafts, setTranscriptDrafts] = useState<Record<string, string>>({});
  const [analyzingRecId, setAnalyzingRecId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [waModal, setWaModal] = useState<WhatsAppInviteResult | null>(null);
  const [waCopied, setWaCopied] = useState(false);

  // Create Meeting form
  const canScheduleAllHeads = ['Board', 'GM', 'Coordinator', 'HOD'].includes(currentUser.org_role);
  const [newLayer, setNewLayer] = useState<1 | 2 | 3 | 4>(2);
  const [newTitle, setNewTitle] = useState('');
  const [newDept, setNewDept] = useState(currentUser.department_id || departments[0]?.id || '');
  const [newHodOnly, setNewHodOnly] = useState(false);
  const [newGmHodOnly, setNewGmHodOnly] = useState(false);
  const [newMode, setNewMode] = useState<'online' | 'offline'>('online');
  const [newLocation, setNewLocation] = useState('');
  const [newDateTime, setNewDateTime] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 2);
    d.setHours(10, 0, 0, 0);
    return d.toISOString().slice(0, 16);
  });
  const [newHostId, setNewHostId] = useState(currentUser.id);
  const [newRecurrence, setNewRecurrence] = useState<'None' | 'Weekly' | 'Twice Monthly' | 'Monthly'>('None');
  const [newParticipantIds, setNewParticipantIds] = useState<string[]>([]);
  const [newAgendaRaw, setNewAgendaRaw] = useState('Review previous open action items\nKey operational updates & blockers\nDecisions & new action assignments');
  const [publishNow, setPublishNow] = useState(true);

  async function loadMeetings() {
    const res = await api.get<{ meetings: Meeting[] }>('/api/meetings');
    setMeetings(res.meetings);
  }

  async function loadDetail(id: string) {
    const res = await api.get<MeetingDetailData>(`/api/meetings/${id}`);
    setDetail(res);
  }

  useEffect(() => {
    loadMeetings();
    if (selectedId) loadDetail(selectedId);
  }, [refreshKey, selectedId]);

  useEffect(() => {
    const mtg = detail?.meeting;
    if (!mtg || mtg.status !== 'In Progress' || !mtg.started_at) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - new Date(mtg.started_at!).getTime()) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [detail?.meeting?.id, detail?.meeting?.status, detail?.meeting?.started_at]);

  async function createMeeting(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setBusy(true);
    try {
      const agenda_items = newAgendaRaw
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.post<{ id: string; whatsapp?: WhatsAppInviteResult | null }>('/api/meetings', {
        layer: newHodOnly ? 2 : newGmHodOnly ? 3 : newLayer,
        title: newTitle,
        department_id: newHodOnly ? null : newDept,
        hod_only: newHodOnly,
        gm_hod_only: newGmHodOnly,
        meeting_mode: newMode,
        location: newMode === 'offline' ? newLocation.trim() : '',
        recurrence: newRecurrence,
        scheduled_at: new Date(newDateTime).toISOString(),
        host_id: newHostId,
        participant_ids: newParticipantIds,
        agenda_items,
        publish_now: publishNow,
      });
      setShowCreateModal(false);
      setNewTitle('');
      setNewHodOnly(false);
      setNewGmHodOnly(false);
      setNewMode('online');
      setNewLocation('');
      setNewParticipantIds([]);
      setNewRecurrence('None');
      await loadMeetings();
      setSelectedId(res.id);
      if (res.whatsapp && res.whatsapp.invites?.length > 0) {
        setWaModal(res.whatsapp);
      }
      onChanged();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function runMeetingAction(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await fn();
      if (selectedId) await loadDetail(selectedId);
      await loadMeetings();
      onChanged();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // ==================== MEETING DETAIL VIEW ====================
  if (selectedId && detail) {
    const { meeting, notes, recordings = [], attendance = [], tasks, escalatedItems, priorOpenTasks } = detail;
    const isHostOrCoord =
      currentUser.id === meeting.host_id ||
      currentUser.id === meeting.coordinator_id ||
      ['Board', 'GM', 'Coordinator', 'HOD'].includes(currentUser.org_role);
    const isEnded = meeting.status === 'Ended';
    const isLive = meeting.status === 'In Progress';
    const isOffline = meeting.meeting_mode === 'offline';
    const savedDurationMin = getMeetingDurationMin(meeting);

    if (inVideoCall && !isEnded && !isOffline) {
      return (
        <VideoCallRoom
          meeting={meeting}
          notes={notes}
          tasks={tasks}
          escalatedItems={escalatedItems}
          currentUser={currentUser}
          users={users}
          onRefreshMeeting={async () => {
            await loadDetail(meeting.id);
            await loadMeetings();
            onChanged();
          }}
          onLeave={() => setInVideoCall(false)}
          onMeetingEnded={async () => {
            setInVideoCall(false);
            await loadDetail(meeting.id);
            await loadMeetings();
            onChanged();
          }}
          onSelectAction={onSelectAction}
        />
      );
    }

    return (
      <div className="space-y-5">
        <button
          onClick={() => {
            setSelectedId(null);
            setDetail(null);
            setShowEndBox(false);
            setShowTimeEditor(false);
          }}
          className="btn-tactile inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-600 shadow-2xs hover:bg-slate-50 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Meetings
        </button>

        {/* Redesigned Executive Meeting Header Card */}
        <div className="overflow-hidden rounded-[26px] border border-slate-200/70 bg-white shadow-[0_6px_28px_rgba(15,23,42,0.04)]">
          {/* Subtle top status accent line */}
          <div
            className={`h-1.5 w-full ${
              isLive
                ? 'bg-gradient-to-r from-emerald-500 via-teal-400 to-emerald-500'
                : isEnded
                ? 'bg-gradient-to-r from-slate-300 via-slate-200 to-slate-300'
                : 'bg-gradient-to-r from-[#0E72ED] via-[#3b82f6] to-[#0E72ED]'
            }`}
          />

          {/* Main Info + Primary Action Row */}
          <div className="flex flex-col gap-5 p-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0 space-y-2.5">
              {/* All status/type/recurrence pills neatly in one row */}
              <div className="flex flex-wrap items-center gap-1.5">
                <LayerBadge layer={meeting.layer} />
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                    isLive
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                      : isEnded
                      ? 'bg-slate-100 text-slate-600'
                      : 'bg-sky-50 text-sky-700 border border-sky-200/80'
                  }`}
                >
                  {isLive && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />}
                  {isLive ? 'LIVE · In Progress' : isEnded ? 'Ended · Archived' : 'Scheduled'}
                </span>
                {meeting.agenda_published_at ? (
                  <span className="rounded-full bg-emerald-50/70 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 border border-emerald-200/70">
                    Agenda Circulated {meeting.published_on_time_24h ? '· ≥24h SOP' : ''}
                  </span>
                ) : (
                  <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 border border-amber-200/80">
                    Draft Agenda
                  </span>
                )}
                {meeting.recurrence && meeting.recurrence !== 'None' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-bold text-[#0E72ED]">
                    <Repeat className="h-3 w-3" /> {meeting.recurrence}
                  </span>
                )}
                {Boolean(meeting.hod_only) && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                    All Department Heads Only
                  </span>
                )}
                {isOffline ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 border border-indigo-200/80">
                    <MapPin className="h-3 w-3" /> Offline · In-Person
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-sky-50/70 px-2.5 py-0.5 text-[11px] font-semibold text-[#0E72ED] border border-sky-200/70">
                    <Video className="h-3 w-3" /> Online Video
                  </span>
                )}
                {Boolean(meeting.gm_hod_only) && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2.5 py-0.5 text-[11px] font-bold text-violet-800">
                    GM &amp; HOD Only
                  </span>
                )}
              </div>

              <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
                {meeting.title}
              </h1>

              {/* Clean metadata strip */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-600">
                  <Calendar className="h-3.5 w-3.5 text-slate-400" />
                  {new Date(meeting.scheduled_at).toLocaleString()}
                  <span className="text-slate-400">({meeting.cadence})</span>
                </span>
                {isOffline && meeting.location && (
                  <>
                    <span className="hidden h-3 w-px bg-slate-200 sm:inline-block" />
                    <span className="inline-flex items-center gap-1 font-semibold text-indigo-700">
                      <MapPin className="h-3.5 w-3.5" /> {meeting.location}
                    </span>
                  </>
                )}
                {(meeting.started_at || savedDurationMin !== null) && (
                  <>
                    <span className="hidden h-3 w-px bg-slate-200 sm:inline-block" />
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                      <Clock className="h-3.5 w-3.5 text-slate-400" />
                      {meeting.started_at && (
                        <>
                          {new Date(meeting.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          {meeting.ended_at
                            ? ` – ${new Date(meeting.ended_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                            : ' – Ongoing'}
                        </>
                      )}
                      {savedDurationMin !== null && (
                        <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-bold text-slate-700">
                          {savedDurationMin} min
                        </span>
                      )}
                    </span>
                  </>
                )}
                <span className="hidden h-3 w-px bg-slate-200 sm:inline-block" />
                <span>
                  Host: <strong className="font-bold text-slate-800">{meeting.host?.name}</strong>
                </span>
                <span className="hidden h-3 w-px bg-slate-200 sm:inline-block" />
                <span>
                  Coordinator: <strong className="font-bold text-slate-800">{meeting.coordinator?.name}</strong>
                </span>
              </div>
            </div>

            {/* Primary Actions Only (clean hierarchy, never wraps awkwardly) */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {!isEnded && !isOffline && (
                <button
                  onClick={() => setInVideoCall(true)}
                  className="btn-tactile inline-flex items-center gap-2 rounded-full bg-[#0E72ED] px-5 py-2.5 text-xs font-extrabold text-white shadow-[0_6px_18px_rgba(14,114,237,0.28)] hover:bg-[#2681F2] transition"
                >
                  <Video className="h-4 w-4" />
                  {isLive ? 'Join Live Call' : isHostOrCoord ? 'Start Video Call' : 'Join Video Call'}
                </button>
              )}
              {isLive && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-extrabold text-emerald-700 tabular-nums">
                  <Clock className="h-3.5 w-3.5 animate-pulse" /> {fmtElapsed(elapsedSec)}
                </span>
              )}
              {!isEnded && (
                <button
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const res = await api.post<WhatsAppInviteResult>(`/api/meetings/${meeting.id}/whatsapp-invite`, {
                        send_now: true,
                      });
                      setWaModal(res);
                    } catch (e: any) {
                      setError(e.message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
                >
                  <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Invite
                </button>
              )}
              {isHostOrCoord && meeting.status === 'Scheduled' && (
                <button
                  disabled={busy}
                  onClick={() => runMeetingAction(() => api.post(`/api/meetings/${meeting.id}/start`))}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-700"
                >
                  <Play className="h-3.5 w-3.5" /> {isOffline ? 'Start Offline Meeting' : 'Mark Live'}
                </button>
              )}
              {isHostOrCoord && !isEnded && (
                <button
                  disabled={busy}
                  onClick={() => {
                    const next = !showEndBox;
                    setShowEndBox(next);
                    if (next) {
                      const sIso = meeting.started_at || meeting.scheduled_at;
                      const eIso = new Date().toISOString();
                      setEndStartInput(toLocalDateTimeInput(sIso));
                      setEndEndInput(toLocalDateTimeInput(eIso));
                      const diff = Math.max(
                        1,
                        Math.round((new Date(eIso).getTime() - new Date(sIso).getTime()) / 60000)
                      );
                      setEndDurationInput(meeting.duration_minutes != null ? String(meeting.duration_minutes) : String(diff));
                      setShowTimeEditor(false);
                    }
                  }}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800"
                >
                  <Square className="h-3.5 w-3.5" /> End Meeting
                </button>
              )}
            </div>
          </div>

          {/* Secondary Utility Footer Bar: Invited Users + Quiet Tool Actions */}
          <div className="flex flex-col gap-3 border-t border-slate-100 bg-[#f8f9fc]/80 px-6 py-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              {meeting.participants && meeting.participants.length > 0 ? (
                <>
                  <span className="mr-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                    Invited ({meeting.participants.length})
                  </span>
                  {meeting.participants.map((p) => (
                    <span
                      key={p.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/70 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 shadow-2xs"
                    >
                      <UserAvatar user={p} size="xs" /> {p.name}
                    </span>
                  ))}
                </>
              ) : (
                <span className="text-[11px] font-medium text-slate-400">
                  Open to authorized department members
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {!isEnded && (
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(`${window.location.origin}/?meeting=${meeting.id}`);
                    setCopiedId(meeting.id);
                    setTimeout(() => setCopiedId(null), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:border-slate-300 hover:text-slate-900"
                >
                  {copiedId === meeting.id ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === meeting.id ? 'Copied!' : 'Copy Link'}
                </button>
              )}
              {isHostOrCoord && (
                <button
                  onClick={() => {
                    const next = !showTimeEditor;
                    setShowTimeEditor(next);
                    if (next) {
                      setEditLocation(meeting.location || '');
                      setEditStart(toLocalDateTimeInput(meeting.started_at || meeting.scheduled_at));
                      setEditEnd(toLocalDateTimeInput(meeting.ended_at));
                      setEditDuration(savedDurationMin !== null ? String(savedDurationMin) : '');
                      setShowEndBox(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:border-slate-300 hover:text-slate-900"
                >
                  <Pencil className="h-3.5 w-3.5 text-indigo-600" /> {isOffline ? 'Edit Time & Venue' : 'Edit Time'}
                </button>
              )}
              <a
                href={`/api/meetings/${meeting.id}/calendar.ics`}
                download
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:border-slate-300 hover:text-slate-900"
              >
                <CalendarPlus className="h-3.5 w-3.5 text-[#0E72ED]" /> Calendar
              </a>
              <a
                href={`/api/meetings/${meeting.id}/minutes?print=1`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:border-slate-300 hover:text-slate-900"
              >
                <FileDown className="h-3.5 w-3.5 text-[#0E72ED]" /> PDF Minutes
              </a>
              {isHostOrCoord && !meeting.agenda_published_at && !isEnded && (
                <button
                  disabled={busy}
                  onClick={() => runMeetingAction(() => api.patch(`/api/meetings/${meeting.id}/agenda`, { publish: true }))}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] font-bold text-sky-700 hover:bg-sky-100"
                >
                  <Send className="h-3.5 w-3.5" /> Publish Agenda
                </button>
              )}
              <span className="mx-0.5 hidden h-4 w-px bg-slate-200 sm:inline-block" />
              <button
                disabled={busy}
                onClick={async () => {
                  if (!window.confirm(`Delete meeting "${meeting.title}" and its notes & recordings?`)) return;
                  await api.delete(`/api/meetings/${meeting.id}`);
                  setSelectedId(null);
                  setDetail(null);
                  await loadMeetings();
                  onChanged();
                }}
                title="Delete meeting"
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-slate-400 hover:bg-rose-50 hover:text-[#ef4444] transition"
              >
                <Trash2 className="h-3.5 w-3.5" /> Delete
              </button>
            </div>
          </div>

          {error && (
            <div className="mx-6 mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700">
              {error}
            </div>
          )}

          {showTimeEditor && (
            <div className="mx-6 mb-4 mt-2 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-indigo-900">
                  Save Actual Meeting Time {isOffline ? '& Venue' : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setShowTimeEditor(false)}
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="text-[11px] font-bold text-slate-700">Start Time</label>
                  <input
                    type="datetime-local"
                    value={editStart}
                    onChange={(e) => setEditStart(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-700">End Time</label>
                  <input
                    type="datetime-local"
                    value={editEnd}
                    onChange={(e) => setEditEnd(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-700">Duration (minutes)</label>
                  <input
                    type="number"
                    min={0}
                    value={editDuration}
                    onChange={(e) => setEditDuration(e.target.value)}
                    placeholder="Auto from start/end"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                {isOffline && (
                  <div>
                    <label className="text-[11px] font-bold text-slate-700">Location / Venue</label>
                    <input
                      type="text"
                      value={editLocation}
                      onChange={(e) => setEditLocation(e.target.value)}
                      placeholder="e.g. Board Room A"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  disabled={busy}
                  onClick={() =>
                    runMeetingAction(async () => {
                      await api.patch(`/api/meetings/${meeting.id}`, {
                        started_at: editStart ? new Date(editStart).toISOString() : null,
                        ended_at: editEnd ? new Date(editEnd).toISOString() : null,
                        duration_minutes: editDuration === '' ? undefined : Number(editDuration),
                        location: isOffline ? editLocation : undefined,
                      });
                      setShowTimeEditor(false);
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
                >
                  <Save className="h-3.5 w-3.5" /> Save Meeting Time
                </button>
                <button
                  type="button"
                  onClick={() => setShowTimeEditor(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {showEndBox && !isEnded && (
            <div className="mx-6 mb-4 mt-2 rounded-xl border border-slate-300 bg-slate-50 p-4 space-y-3">
              <div className="text-xs font-bold text-slate-900">
                End Meeting &amp; Save Time, Notes + Tasks Under This Meeting
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-700">Started At</label>
                  <input
                    type="datetime-local"
                    value={endStartInput}
                    onChange={(e) => setEndStartInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-700">Ended At</label>
                  <input
                    type="datetime-local"
                    value={endEndInput}
                    onChange={(e) => setEndEndInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-700">Duration (minutes)</label>
                  <input
                    type="number"
                    min={0}
                    value={endDurationInput}
                    onChange={(e) => setEndDurationInput(e.target.value)}
                    placeholder="Auto calculated"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
              <textarea
                value={endSummary}
                onChange={(e) => setEndSummary(e.target.value)}
                placeholder="Optional closing summary of key outcomes..."
                className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs"
                rows={2}
              />
              <div className="flex gap-2">
                <button
                  disabled={busy}
                  onClick={() =>
                    runMeetingAction(async () => {
                      await api.post(`/api/meetings/${meeting.id}/end`, {
                        summary: endSummary,
                        started_at: endStartInput ? new Date(endStartInput).toISOString() : undefined,
                        ended_at: endEndInput ? new Date(endEndInput).toISOString() : undefined,
                        duration_minutes: endDurationInput !== '' ? Number(endDurationInput) : undefined,
                      });
                      setShowEndBox(false);
                      setEndSummary('');
                    })
                  }
                  className="rounded-lg bg-[#0E72ED] px-4 py-2 text-xs font-bold text-white hover:bg-[#2681F2]"
                >
                  Confirm End Meeting
                </button>
                <button
                  onClick={() => setShowEndBox(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {meeting.summary && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5 text-sm text-slate-800">
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-800">Meeting Summary: </span>
              {meeting.summary}
            </div>
          )}

          {meeting.next_meeting_id && (
            <div className="mt-3 flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50/60 px-4 py-2.5 text-xs">
              <span className="font-semibold text-[#0E72ED]">
                Next recurring meeting in this series was scheduled automatically.
              </span>
              <button
                onClick={() => setSelectedId(meeting.next_meeting_id!)}
                className="rounded-full bg-[#0E72ED] px-3.5 py-1 font-bold text-white hover:bg-[#2681F2]"
              >
                Open Next Meeting →
              </button>
            </div>
          )}
        </div>

        {/* IN-PERSON ATTENDANCE CHECK-IN (OFFLINE) OR VIDEO CALL ATTENDANCE LOG */}
        {isOffline ? (
          (() => {
            const presentIds = new Set(attendance.map((a) => a.user_id));
            const eligibleRoster =
              meeting.participants && meeting.participants.length > 0
                ? meeting.participants
                : meeting.department_id
                ? users.filter(
                    (u) =>
                      u.department_id === meeting.department_id ||
                      ['Board', 'GM', 'Coordinator'].includes(u.org_role)
                  )
                : users;
            return (
              <div className="rounded-2xl border border-indigo-200/80 bg-white p-5 shadow-xs">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                    <UserCheck className="h-4 w-4 text-indigo-600" />
                    In-Person Attendance ({presentIds.size} present)
                  </h2>
                  {isHostOrCoord && (
                    <span className="text-[11px] font-medium text-slate-400">
                      Tap a member to mark Present / Absent
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {eligibleRoster.map((u) => {
                    const isPresent = presentIds.has(u.id);
                    return (
                      <button
                        key={u.id}
                        type="button"
                        disabled={!isHostOrCoord || busy}
                        onClick={() =>
                          runMeetingAction(() =>
                            api.post(`/api/meetings/${meeting.id}/attendance`, {
                              user_id: u.id,
                              present: !isPresent,
                            })
                          )
                        }
                        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                          isPresent
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border-slate-200 bg-[#f8f9fc] text-slate-600 hover:border-indigo-300'
                        } disabled:cursor-default`}
                      >
                        <UserAvatar user={u} size="xs" />
                        <span>{u.name}</span>
                        {isPresent && <Check className="h-3.5 w-3.5 text-emerald-600" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()
        ) : (
          attendance.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
                <UserCheck className="h-4 w-4 text-[#0E72ED]" />
                Video Call Attendance Log ({attendance.length} session{attendance.length === 1 ? '' : 's'})
              </h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {attendance.map((att) => (
                  <div
                    key={att.id}
                    className="flex items-center justify-between rounded-xl bg-[#f8f9fc] px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <UserAvatar user={att.user} size="xs" />
                      <div className="min-w-0">
                        <div className="truncate font-bold text-slate-900">{att.user?.name || 'Participant'}</div>
                        <div className="text-[10px] text-slate-500">
                          Joined {new Date(att.joined_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          {att.left_at
                            ? ` · Left ${new Date(att.left_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                            : ' · Live now'}
                        </div>
                      </div>
                    </div>
                    <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#0E72ED]">
                      {att.duration_sec > 0
                        ? `${Math.floor(att.duration_sec / 60)}m ${att.duration_sec % 60}s`
                        : 'Active'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )
        )}

        {/* Escalated Items Auto-Queued on Agenda */}
        {escalatedItems.length > 0 && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50/50 p-4">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-rose-800">
              <AlertTriangle className="h-4 w-4" /> Escalated Overdue &amp; Blocked Items Auto-Queued for Decision ({escalatedItems.length})
            </div>
            <div className="mt-2.5 space-y-2">
              {escalatedItems.map((a) => (
                <button
                  key={a.id}
                  onClick={() => onSelectAction(a.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-rose-200 bg-white px-3.5 py-2.5 text-left text-xs hover:border-rose-400"
                >
                  <div className="min-w-0">
                    <span className="font-mono font-bold text-rose-700">{a.id}</span>
                    <span className="ml-2 font-semibold text-slate-900">{a.description}</span>
                    {a.blocker_detail && <p className="mt-0.5 text-amber-800">Blocker: {a.blocker_detail}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <EscalationBadge level={a.escalation_level} />
                    <StatusBadge status={a.status} isOverdue={a.is_overdue} />
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* RECORDINGS SAVED UNDER THIS MEETING */}
        {recordings.length > 0 && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between mb-3.5">
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Film className="h-4 w-4 text-[#ef4444]" />
                Meeting Recordings ({recordings.length})
              </h2>
              <span className="text-[11px] font-medium text-slate-400">Manually recorded &amp; archived under this meeting</span>
            </div>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {recordings.map((r) => {
                const draftText = transcriptDrafts[r.id] !== undefined ? transcriptDrafts[r.id] : r.transcript || '';
                const sugg = r.ai_suggestions;
                return (
                  <div key={r.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-[#f8f9fc] flex flex-col">
                    <video src={r.file_path} controls className="aspect-video w-full bg-black" />
                    <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white p-3.5 text-xs">
                      <div className="min-w-0">
                        <div className="truncate font-bold text-slate-900">{r.title}</div>
                        <div className="text-[11px] text-slate-500">
                          Recorded by {r.recorded_by?.name || 'Host'} · {Math.floor(r.duration_sec / 60)}m {r.duration_sec % 60}s
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <a
                          href={r.file_path}
                          download
                          className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-[#0E72ED] border border-slate-200 hover:bg-blue-50"
                        >
                          <Download className="h-3.5 w-3.5" /> Download
                        </a>
                        <button
                          disabled={busy}
                          onClick={() => {
                            if (!window.confirm('Delete this recording permanently?')) return;
                            runMeetingAction(() => api.delete(`/api/meetings/${meeting.id}/recordings/${r.id}`));
                          }}
                          title="Delete recording"
                          className="inline-flex items-center justify-center rounded-full bg-rose-50 p-1.5 text-[#ef4444] hover:bg-rose-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Transcription & AI Summary Section */}
                    <div className="p-4 space-y-3 text-xs">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="font-bold text-slate-700">Recording Transcript</label>
                          <button
                            disabled={analyzingRecId === r.id}
                            onClick={async () => {
                              setAnalyzingRecId(r.id);
                              setError('');
                              try {
                                await api.post(`/api/meetings/${meeting.id}/recordings/${r.id}/analyze`, {
                                  transcript: draftText,
                                });
                                await loadDetail(meeting.id);
                              } catch (err: any) {
                                setError(err.message);
                              } finally {
                                setAnalyzingRecId(null);
                              }
                            }}
                            className="btn-tactile rounded-full bg-[#0E72ED] px-3.5 py-1 text-[11px] font-bold text-white hover:bg-[#2681F2] disabled:opacity-50"
                          >
                            {analyzingRecId === r.id ? 'Analyzing...' : 'Generate AI Summary & Tasks'}
                          </button>
                        </div>
                        <textarea
                          value={draftText}
                          onChange={(e) => setTranscriptDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                          placeholder="Live speech transcript appears here automatically when recorded in Chrome/Edge, or paste discussion text to auto-extract notes & tasks..."
                          rows={3}
                          className="w-full rounded-xl border border-slate-200 bg-white p-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
                        />
                      </div>

                      {r.ai_summary && (
                        <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-3">
                          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#0E72ED]">
                            <span>AI Summary</span>
                            {sugg?.engine && <span className="text-slate-400">{sugg.engine}</span>}
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-slate-800">{r.ai_summary}</p>
                        </div>
                      )}

                      {sugg?.suggested_notes && sugg.suggested_notes.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-bold text-slate-600">Suggested Notes &amp; Decisions</div>
                          {sugg.suggested_notes.map((sn, i) => (
                            <div key={i} className="flex items-start justify-between gap-2 rounded-xl bg-white p-2.5 border border-slate-100">
                              <div className="min-w-0">
                                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-[#0E72ED]">
                                  {sn.note_type}
                                </span>
                                <p className="mt-1 text-slate-700">{sn.content}</p>
                              </div>
                              <button
                                disabled={busy}
                                onClick={() =>
                                  runMeetingAction(() =>
                                    api.post(`/api/meetings/${meeting.id}/notes`, {
                                      note_type: sn.note_type,
                                      content: sn.content,
                                    })
                                  )
                                }
                                className="shrink-0 rounded-full bg-blue-50 px-2.5 py-1 text-[10px] font-bold text-[#0E72ED] hover:bg-blue-100"
                              >
                                + Add Note
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {sugg?.suggested_tasks && sugg.suggested_tasks.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-bold text-slate-600">Suggested Action Tasks</div>
                          {sugg.suggested_tasks.map((st, i) => (
                            <div key={i} className="flex items-start justify-between gap-2 rounded-xl bg-white p-2.5 border border-slate-100">
                              <div className="min-w-0">
                                <p className="font-semibold text-slate-800">{st.description}</p>
                                <p className="mt-0.5 text-[10px] text-slate-400">
                                  {st.priority} · Owner: {st.suggested_owner_name} · Due: {st.suggested_due_date}
                                </p>
                              </div>
                              <button
                                disabled={busy}
                                onClick={() =>
                                  runMeetingAction(() =>
                                    api.post(`/api/meetings/${meeting.id}/tasks`, {
                                      description: st.description,
                                      owner_id: st.suggested_owner_id || users[0]?.id,
                                      priority: st.priority,
                                      original_due_date: st.suggested_due_date,
                                    })
                                  )
                                }
                                className="shrink-0 rounded-full bg-[#0E72ED] px-2.5 py-1 text-[10px] font-bold text-white hover:bg-[#2681F2]"
                              >
                                + Assign Task
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* CORE WORKSPACE: NOTES & TASKS UNDER THIS MEETING */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* LEFT: MEETING NOTES & DECISIONS */}
          <div className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <StickyNote className="h-4 w-4 text-sky-600" />
                Meeting Notes &amp; Decisions ({notes.length})
              </h2>
              <span className="text-[11px] font-medium text-slate-500">
                {isEnded ? 'Saved under meeting' : 'Host captures live'}
              </span>
            </div>

            <div className="flex-1 p-5 space-y-4">
              {isHostOrCoord && !isEnded && (
                <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-3.5 space-y-2.5">
                  <div className="flex items-center gap-1.5">
                    {(['Note', 'Decision', 'Blocker'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setNoteType(t)}
                        className={`rounded-md px-2.5 py-1 text-xs font-bold ${
                          noteType === t
                            ? t === 'Decision'
                              ? 'bg-emerald-600 text-white'
                              : t === 'Blocker'
                              ? 'bg-amber-600 text-white'
                              : 'bg-[#0E72ED] text-white'
                            : 'bg-white text-slate-600 border border-slate-200'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                  <textarea
                    value={noteContent}
                    onChange={(e) => setNoteContent(e.target.value)}
                    placeholder={`Write a meeting ${noteType.toLowerCase()}...`}
                    className="w-full rounded-lg border border-sky-200 bg-white p-2.5 text-xs"
                    rows={2}
                  />
                  <button
                    disabled={busy || !noteContent.trim()}
                    onClick={() =>
                      runMeetingAction(async () => {
                        await api.post(`/api/meetings/${meeting.id}/notes`, {
                          note_type: noteType,
                          content: noteContent,
                        });
                        setNoteContent('');
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0E72ED] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#2681F2] disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" /> Add {noteType} to Meeting
                  </button>
                </div>
              )}

              {notes.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
                  No notes recorded for this meeting yet.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {notes.map((n) => (
                    <div
                      key={n.id}
                      className={`rounded-xl border p-3.5 text-xs ${
                        n.note_type === 'Decision'
                          ? 'border-emerald-200 bg-emerald-50/40'
                          : n.note_type === 'Blocker'
                          ? 'border-amber-200 bg-amber-50/40'
                          : 'border-slate-200 bg-slate-50/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                              n.note_type === 'Decision'
                                ? 'bg-emerald-600 text-white'
                                : n.note_type === 'Blocker'
                                ? 'bg-amber-600 text-white'
                                : 'bg-slate-700 text-white'
                            }`}
                          >
                            {n.note_type}
                          </span>
                          <span className="font-semibold text-slate-800">{n.author?.name}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] text-slate-400">
                            {new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                          <button
                            disabled={busy}
                            onClick={() => {
                              if (!window.confirm('Delete this meeting note?')) return;
                              runMeetingAction(() => api.delete(`/api/meetings/${meeting.id}/notes/${n.id}`));
                            }}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                            title="Delete note"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-2 text-sm text-slate-800 leading-relaxed">{n.content}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT: TASKS CREATED UNDER THIS MEETING */}
          <div className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <CheckSquare className="h-4 w-4 text-emerald-600" />
                Tasks Under This Meeting ({tasks.length})
              </h2>
              <span className="text-[11px] font-medium text-slate-500">
                {isEnded ? 'Live status linked to owners' : 'Host assigns single-owner tasks'}
              </span>
            </div>

            <div className="flex-1 p-5 space-y-4">
              {isHostOrCoord && !isEnded && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5 space-y-2.5">
                  <div className="text-xs font-bold text-emerald-900">
                    Create &amp; Assign Task Live (Auto-pins to Owner's Open Alerts)
                  </div>
                  <textarea
                    value={taskDesc}
                    onChange={(e) => setTaskDesc(e.target.value)}
                    placeholder="What must be done? (Write as a verifiable deliverable)..."
                    className="w-full rounded-lg border border-emerald-200 bg-white p-2.5 text-xs"
                    rows={2}
                  />
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <select
                      value={taskOwnerId}
                      onChange={(e) => setTaskOwnerId(e.target.value)}
                      className="rounded-lg border border-emerald-200 bg-white px-2.5 py-2 text-xs"
                    >
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.org_role})
                        </option>
                      ))}
                    </select>
                    <select
                      value={taskPriority}
                      onChange={(e) => setTaskPriority(e.target.value as any)}
                      className="rounded-lg border border-emerald-200 bg-white px-2.5 py-2 text-xs"
                    >
                      <option value="High">High Priority</option>
                      <option value="Medium">Medium Priority</option>
                      <option value="Low">Low Priority</option>
                    </select>
                    <input
                      type="date"
                      value={taskDue}
                      onChange={(e) => setTaskDue(e.target.value)}
                      className="rounded-lg border border-emerald-200 bg-white px-2.5 py-2 text-xs"
                    />
                  </div>
                  <button
                    disabled={busy || !taskDesc.trim() || !taskOwnerId || !taskDue}
                    onClick={() =>
                      runMeetingAction(async () => {
                        await api.post(`/api/meetings/${meeting.id}/tasks`, {
                          description: taskDesc,
                          owner_id: taskOwnerId,
                          priority: taskPriority,
                          original_due_date: taskDue,
                        });
                        setTaskDesc('');
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" /> Create &amp; Assign Task
                  </button>
                </div>
              )}

              {tasks.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
                  No tasks created in this meeting yet.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {tasks.map((t) => (
                    <div
                      key={t.id}
                      onClick={() => onSelectAction(t.id)}
                      role="button"
                      className="w-full rounded-xl border border-slate-200 bg-white p-3.5 text-left transition hover:border-sky-400 hover:shadow-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-sky-700">{t.id}</span>
                          <PriorityBadge priority={t.priority} />
                        </div>
                        <div className="flex items-center gap-1.5">
                          <ColorPill state={t.color_state} daysToDue={t.days_to_due} daysOverdue={t.days_overdue} />
                          <button
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!window.confirm(`Delete task ${t.id}?`)) return;
                              runMeetingAction(() => api.delete(`/api/actions/${t.id}`));
                            }}
                            title="Delete task"
                            className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-1.5 text-sm font-semibold text-slate-900">{t.description}</p>
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <UserAvatar user={t.owner} size="xs" />
                          <span className="font-medium text-slate-700">{t.owner?.name}</span>
                          <span className="text-slate-400">·</span>
                          <span className="text-slate-600">Due {t.effective_due_date}</span>
                        </div>
                        <StatusBadge status={t.status} isOverdue={t.is_overdue} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Agenda & Pre-Meeting Open Actions Review */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <ListChecks className="h-4 w-4 text-slate-600" /> Meeting Agenda ({meeting.agenda_items.length})
            </h3>
            <div className="mt-3 space-y-2">
              {meeting.agenda_items.map((ag, idx) => (
                <label
                  key={ag.id}
                  className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                >
                  <span className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={ag.done}
                      disabled={!isHostOrCoord || isEnded}
                      onChange={() => {
                        const updated = meeting.agenda_items.map((x, i) =>
                          i === idx ? { ...x, done: !x.done } : x
                        );
                        runMeetingAction(() =>
                          api.patch(`/api/meetings/${meeting.id}/agenda`, { agenda_items: updated })
                        );
                      }}
                      className="h-4 w-4 rounded accent-sky-600"
                    />
                    <span className={ag.done ? 'line-through text-slate-400' : 'font-medium text-slate-800'}>
                      {ag.title}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-400">{ag.durationMin} min</span>
                </label>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <FileText className="h-4 w-4 text-slate-600" /> Prior Layer {meeting.layer} Open Actions ({priorOpenTasks.length})
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              SOP Pre-Meeting Rule: Owners update status of prior tasks before the meeting starts.
            </p>
            <div className="mt-3 space-y-2">
              {priorOpenTasks.length === 0 ? (
                <p className="text-xs text-slate-400">No open actions carried over from earlier Layer {meeting.layer} meetings.</p>
              ) : (
                priorOpenTasks.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => onSelectAction(t.id)}
                    className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:border-sky-300"
                  >
                    <div className="min-w-0 pr-2">
                      <span className="font-mono font-bold text-sky-700">{t.id}</span>
                      <span className="ml-2 text-slate-800">{t.description}</span>
                    </div>
                    <ColorPill state={t.color_state} daysToDue={t.days_to_due} daysOverdue={t.days_overdue} />
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== MEETINGS DIRECTORY ====================
  const liveMeetingsCount = meetings.filter((m) => m.status === 'In Progress').length;
  const offlineMeetingsCount = meetings.filter((m) => m.meeting_mode === 'offline').length;
  const filtered =
    layerFilter === 'all'
      ? meetings
      : layerFilter === 'live'
      ? meetings.filter((m) => m.status === 'In Progress')
      : layerFilter === 'offline'
      ? meetings.filter((m) => m.meeting_mode === 'offline')
      : meetings.filter((m) => m.layer === layerFilter);

  return (
    <div className="space-y-6">
      {/* Clean Gamified Video Rooms Hero Banner */}
      <div className="relative overflow-hidden rounded-[26px] bg-gradient-to-r from-[#0E72ED] via-[#2681F2] to-[#0B5CFF] p-6 text-white shadow-[0_12px_30px_rgba(14,114,237,0.24)]">
        <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/15 blur-2xl" />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold">
              Online Video &amp; Offline In-Person
            </span>
            <h1 className="mt-2 text-2xl font-extrabold tracking-tight">Meetings Hub</h1>
            <p className="mt-1 text-sm text-blue-100">
              Host video calls or log physical offline meetings — capture notes, save meeting time, and assign tasks in one place.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await api.post<{ id: string }>('/api/meetings', {
                    layer: 4,
                    title: `Instant Video Meeting (${new Date().toLocaleDateString()})`,
                    department_id: currentUser.department_id || 'dept-exec',
                    meeting_mode: 'online',
                    scheduled_at: new Date().toISOString(),
                    host_id: currentUser.id,
                    agenda_items: ['Live discussion & decisions', 'Action point assignments'],
                    publish_now: true,
                  });
                  await api.post(`/api/meetings/${res.id}/start`);
                  await loadMeetings();
                  setSelectedId(res.id);
                  setInVideoCall(true);
                  onChanged();
                } finally {
                  setBusy(false);
                }
              }}
              className="btn-tactile inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-xs font-extrabold text-[#0E72ED] shadow-md hover:bg-blue-50"
            >
              <Video className="h-4 w-4" /> Start Instant Call
            </button>
            <button
              onClick={() => {
                setNewHodOnly(false);
                setNewGmHodOnly(false);
                setNewMode('offline');
                setNewLocation('');
                setShowCreateModal(true);
              }}
              className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-indigo-950/90 border border-white/20 px-5 py-3 text-xs font-extrabold text-white shadow-md hover:bg-indigo-950"
            >
              <MapPin className="h-4 w-4" /> Offline Meeting
            </button>
            {canScheduleAllHeads && (
              <>
                <button
                  onClick={() => {
                    setNewHodOnly(true);
                    setNewGmHodOnly(false);
                    setNewLayer(2);
                    setNewTitle('All Department Heads Sync');
                    setShowCreateModal(true);
                  }}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-amber-400 px-5 py-3 text-xs font-extrabold text-slate-900 shadow-md hover:bg-amber-300"
                >
                  <Users className="h-4 w-4" /> All Heads Meeting
                </button>
                <button
                  onClick={() => {
                    setNewHodOnly(false);
                    setNewGmHodOnly(true);
                    setNewLayer(3);
                    const deptLabel = departments.find((d) => d.id === newDept)?.name;
                    setNewTitle(deptLabel ? `GM & ${deptLabel} Head Meeting` : 'GM & HOD Meeting');
                    setShowCreateModal(true);
                  }}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-violet-500 px-5 py-3 text-xs font-extrabold text-white shadow-md hover:bg-violet-400"
                >
                  <Users className="h-4 w-4" /> GM &amp; HOD Meeting
                </button>
              </>
            )}
            <button
              onClick={() => {
                setNewHodOnly(false);
                setNewGmHodOnly(false);
                setNewMode('online');
                setShowCreateModal(true);
              }}
              className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-white/15 border border-white/25 px-5 py-3 text-xs font-bold text-white hover:bg-white/25"
            >
              <Plus className="h-4 w-4" /> Schedule Meeting
            </button>
          </div>
        </div>
      </div>

      {/* Simple Playful 4-Tier Pill Filter Strip */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => setLayerFilter('all')}
          className={`btn-tactile rounded-full px-4 py-2 text-xs font-bold transition ${
            layerFilter === 'all'
              ? 'bg-[#0E72ED] text-white shadow-sm'
              : 'bg-[#f3f5fa] text-slate-600 hover:bg-slate-200/70'
          }`}
        >
          All Rooms ({meetings.length})
        </button>
        {liveMeetingsCount > 0 && (
          <button
            onClick={() => setLayerFilter(layerFilter === 'live' ? 'all' : 'live')}
            className={`btn-tactile inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold transition ${
              layerFilter === 'live'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-current animate-pulse" />
            Live Now ({liveMeetingsCount})
          </button>
        )}
        <button
          onClick={() => setLayerFilter(layerFilter === 'offline' ? 'all' : 'offline')}
          className={`btn-tactile inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold transition ${
            layerFilter === 'offline'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
          }`}
        >
          <MapPin className="h-3.5 w-3.5" /> In-Person ({offlineMeetingsCount})
        </button>
        {LAYER_META.map((l) => {
          const count = meetings.filter((m) => m.layer === l.layer).length;
          const active = layerFilter === l.layer;
          return (
            <button
              key={l.layer}
              onClick={() => setLayerFilter(active ? 'all' : l.layer)}
              className={`btn-tactile rounded-full px-4 py-2 text-xs font-bold transition ${
                active
                  ? 'bg-[#0E72ED] text-white shadow-sm'
                  : 'bg-[#f3f5fa] text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              {l.name.replace(`Layer ${l.layer} · `, '')} ({count})
            </button>
          );
        })}
      </div>

      {/* Clean Playful Meeting Cards */}
      {filtered.length === 0 ? (
        <div className="rounded-[22px] bg-[#f8f9fc] py-14 text-center">
          <p className="text-sm font-bold text-slate-800">No meetings yet</p>
          <p className="mt-1 text-xs text-slate-400">
            Click <strong>Start Instant Call</strong> or <strong>Schedule Meeting</strong> above to create your first video meeting.
          </p>
        </div>
      ) : (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {filtered.map((m) => (
          <div
            key={m.id}
            onClick={() => setSelectedId(m.id)}
            role="button"
            className="card-playful rounded-[22px] border border-slate-100 bg-[#f8f9fc]/70 p-5 shadow-[0_2px_12px_rgba(15,23,42,0.03)] hover:bg-white"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <LayerBadge layer={m.layer} />
                {Boolean(m.hod_only) && (
                  <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                    Heads Only
                  </span>
                )}
                {m.meeting_mode === 'offline' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 border border-indigo-200/70">
                    <MapPin className="h-3 w-3" /> In-Person
                  </span>
                )}
                {Boolean(m.gm_hod_only) && (
                  <span className="rounded-full bg-violet-100 px-2.5 py-0.5 text-[11px] font-bold text-violet-800">
                    GM &amp; HOD Only
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    m.status === 'In Progress'
                      ? 'bg-emerald-100 text-emerald-800'
                      : m.status === 'Ended'
                      ? 'bg-slate-100 text-slate-700'
                      : 'bg-sky-50 text-sky-700'
                  }`}
                >
                  {m.status === 'In Progress' && <span className="h-2 w-2 rounded-full bg-emerald-600 animate-pulse" />}
                  {m.status === 'In Progress' ? 'LIVE Now' : m.status}
                </span>
                <button
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (!window.confirm(`Delete meeting "${m.title}" and its notes & recordings?`)) return;
                    await api.delete(`/api/meetings/${m.id}`);
                    await loadMeetings();
                    onChanged();
                  }}
                  title="Delete meeting"
                  className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <h3 className="mt-2.5 text-base font-bold text-slate-900">{m.title}</h3>
            <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-slate-500">
              <span className="flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5" /> {new Date(m.scheduled_at).toLocaleString()}
              </span>
              {m.meeting_mode === 'offline' && m.location && (
                <span className="flex items-center gap-1 font-semibold text-indigo-700">
                  <MapPin className="h-3.5 w-3.5" /> {m.location}
                </span>
              )}
              {getMeetingDurationMin(m) !== null && (
                <span className="flex items-center gap-1 font-semibold text-slate-600">
                  <Clock className="h-3.5 w-3.5" /> {getMeetingDurationMin(m)} min
                </span>
              )}
              <span>Host: <strong className="text-slate-700">{m.host?.name}</strong></span>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1 font-semibold text-slate-700">
                <StickyNote className="h-3.5 w-3.5 text-sky-600" /> {m.notes_count || 0} Notes
              </span>
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1 font-semibold text-slate-700">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> {m.tasks_count || 0} Tasks ({m.open_tasks_count || 0} open)
              </span>
              {(m.recordings_count || 0) > 0 && (
                <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2.5 py-1 font-semibold text-[#ef4444]">
                  <Film className="h-3.5 w-3.5" /> {m.recordings_count} Recording{m.recordings_count === 1 ? '' : 's'}
                </span>
              )}
              {(m.live_participants_count || 0) > 0 && (
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2.5 py-1 font-bold text-emerald-800">
                  <Users className="h-3.5 w-3.5" /> {m.live_participants_count} in call
                </span>
              )}
              {(m.escalated_count || 0) > 0 && (
                <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2.5 py-1 font-bold text-rose-700">
                  <AlertTriangle className="h-3.5 w-3.5" /> {m.escalated_count} Escalated
                </span>
              )}
              {m.status !== 'Ended' && m.meeting_mode !== 'offline' ? (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedId(m.id);
                    setInVideoCall(true);
                  }}
                  className="btn-tactile ml-auto inline-flex items-center gap-1.5 rounded-full bg-[#0E72ED] px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-[#2681F2] transition"
                >
                  <Video className="h-3.5 w-3.5" /> Join Video Call
                </button>
              ) : (
                <span className={`ml-auto font-bold ${m.meeting_mode === 'offline' ? 'text-indigo-700' : 'text-sky-700'}`}>
                  {m.meeting_mode === 'offline' && m.status !== 'Ended' ? 'Open Notes & Tasks →' : 'View Notes & Tasks →'}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
      )}

      {/* Create Meeting Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form onSubmit={createMeeting} className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                {newMode === 'offline' ? 'Schedule Offline / In-Person Meeting' : 'Schedule New Meeting'}
              </h2>
              <button type="button" onClick={() => setShowCreateModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Meeting Mode Toggle: Online vs Offline */}
            <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setNewMode('online')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
                  newMode === 'online'
                    ? 'bg-white text-[#0E72ED] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Video className="h-3.5 w-3.5" /> Online (Video Call)
              </button>
              <button
                type="button"
                onClick={() => setNewMode('offline')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
                  newMode === 'offline'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MapPin className="h-3.5 w-3.5" /> Offline (In-Person)
              </button>
            </div>

            {newMode === 'offline' && (
              <div>
                <label className="text-xs font-bold text-slate-700">Location / Meeting Room (Optional)</label>
                <input
                  value={newLocation}
                  onChange={(e) => setNewLocation(e.target.value)}
                  placeholder="e.g., Main Conference Room, 2nd Floor / Site Office"
                  className="mt-1 w-full rounded-lg border border-indigo-200 bg-indigo-50/30 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                />
                <p className="mt-1 text-[10.5px] text-slate-500">
                  No video call needed — take notes, save exact start/end time, mark attendance, and assign tasks directly.
                </p>
              </div>
            )}

            {canScheduleAllHeads && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5">
                  <div>
                    <div className="text-xs font-bold text-amber-900">All Department Heads Only</div>
                    <div className="text-[10px] text-amber-700">
                      All HODs included · Employees blocked
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={newHodOnly}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setNewHodOnly(checked);
                      if (checked) {
                        setNewGmHodOnly(false);
                        setNewLayer(2);
                      }
                    }}
                    className="h-4 w-4 accent-amber-600"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2.5">
                  <div>
                    <div className="text-xs font-bold text-violet-900">GM &amp; HOD Only (1-on-1)</div>
                    <div className="text-[10px] text-violet-700">
                      GM + selected dept Head only · Employees blocked
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={newGmHodOnly}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setNewGmHodOnly(checked);
                      if (checked) {
                        setNewHodOnly(false);
                        setNewLayer(3);
                      }
                    }}
                    className="h-4 w-4 accent-violet-600"
                  />
                </label>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-700">Meeting Layer</label>
                <select
                  value={newHodOnly ? 2 : newGmHodOnly ? 3 : newLayer}
                  disabled={newHodOnly || newGmHodOnly}
                  onChange={(e) => setNewLayer(Number(e.target.value) as any)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs disabled:bg-slate-100 disabled:text-slate-500"
                >
                  <option value={1}>Layer 1 · Management/Board (Weekly)</option>
                  <option value={2}>Layer 2 · All-HODs &amp; GM (Monthly)</option>
                  <option value={3}>Layer 3 · HOD &amp; GM 1-on-1 (Monthly)</option>
                  <option value={4}>Layer 4 · Intra-Dept Team (2×/Mo)</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700">Department</label>
                {newHodOnly ? (
                  <div className="mt-1 flex h-[34px] items-center rounded-lg border border-amber-200 bg-amber-50 px-3 text-xs font-bold text-amber-800">
                    All Department Heads (HODs Only)
                  </div>
                ) : (
                  <select
                    value={newDept}
                    onChange={(e) => {
                      const nextDeptId = e.target.value;
                      setNewDept(nextDeptId);
                      setNewParticipantIds((prev) =>
                        prev.filter((pid) => {
                          const pu = users.find((u) => u.id === pid);
                          return Boolean(
                            pu &&
                              (!nextDeptId ||
                                pu.department_id === nextDeptId ||
                                ['Board', 'GM', 'Coordinator'].includes(pu.org_role))
                          );
                        })
                      );
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  >
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700">Meeting Title</label>
              <input
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g., Q1 Sales & Operations Alignment Sync"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-700">Scheduled Date &amp; Time</label>
                <input
                  type="datetime-local"
                  required
                  value={newDateTime}
                  onChange={(e) => setNewDateTime(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700">Auto-Repeat</label>
                <select
                  value={newRecurrence}
                  onChange={(e) => setNewRecurrence(e.target.value as any)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                >
                  <option value="None">One-time</option>
                  <option value="Weekly">Weekly</option>
                  <option value="Twice Monthly">Twice Monthly (14d)</option>
                  <option value="Monthly">Monthly</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700">Meeting Host / Chair</label>
                <select
                  value={newHostId}
                  onChange={(e) => setNewHostId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.org_role})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {!newHodOnly && !newGmHodOnly && users.length > 1 && (() => {
              const eligibleUsers = newDept
                ? users.filter(
                    (u) =>
                      u.department_id === newDept ||
                      ['Board', 'GM', 'Coordinator'].includes(u.org_role)
                  )
                : users;
              const selectedDeptName = departments.find((d) => d.id === newDept)?.name;
              return (
                <div>
                  <label className="text-xs font-bold text-slate-700">
                    {newDept
                      ? `Invite Participants (${selectedDeptName || 'Selected department'} & leadership only)`
                      : 'Invite Participants (Only selected users can view or join)'}
                  </label>
                  <div className="mt-1.5 flex flex-wrap gap-1.5 max-h-24 overflow-y-auto rounded-lg border border-slate-200 bg-[#f8f9fc] p-2">
                    {eligibleUsers.map((u) => {
                      const selected = newParticipantIds.includes(u.id);
                      return (
                        <button
                          type="button"
                          key={u.id}
                          onClick={() =>
                            setNewParticipantIds((prev) =>
                              selected ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                            )
                          }
                          className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                            selected
                              ? 'bg-[#0E72ED] text-white'
                              : 'bg-white text-slate-600 border border-slate-200 hover:border-[#0E72ED]'
                          }`}
                        >
                          {u.name} ({u.org_role})
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            <div>
              <label className="text-xs font-bold text-slate-700">Agenda Items (one per line)</label>
              <textarea
                value={newAgendaRaw}
                onChange={(e) => setNewAgendaRaw(e.target.value)}
                rows={3}
                className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-xs"
              />
            </div>

            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={publishNow}
                onChange={(e) => setPublishNow(e.target.checked)}
                className="h-4 w-4 rounded accent-sky-600"
              />
              Circulate agenda immediately (meets SOP ≥24h pre-meeting rule)
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-full bg-[#0E72ED] px-5 py-2 text-xs font-bold text-white hover:bg-[#2681F2]"
              >
                Create Meeting
              </button>
            </div>
          </form>
        </div>
      )}

      {/* WhatsApp Meeting Join Invites Modal */}
      {waModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-xl rounded-2xl bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
                  <MessageCircle className="h-5 w-5 text-emerald-600" /> WhatsApp Meeting Invites
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {waModal.configured
                    ? `Auto-sent ${waModal.sent} of ${waModal.total} WhatsApp message(s)${waModal.failed ? ` (${waModal.failed} failed)` : ''}.`
                    : 'Click "Send via WhatsApp" next to each participant to open WhatsApp with the join link pre-filled (configure Meta Cloud API in Settings for automatic sending).'}
                </p>
              </div>
              <button onClick={() => setWaModal(null)} className="text-slate-400 hover:text-slate-700">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">Message Preview</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(waModal.message);
                    setWaCopied(true);
                    setTimeout(() => setWaCopied(false), 2000);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-700 border border-emerald-200 hover:bg-emerald-100"
                >
                  {waCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {waCopied ? 'Copied!' : 'Copy Message'}
                </button>
              </div>
              <pre className="whitespace-pre-wrap font-sans text-xs text-slate-700 leading-relaxed">{waModal.message}</pre>
            </div>

            <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
              {waModal.invites.map((inv) => (
                <div
                  key={inv.user_id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-[#f8f9fc] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-bold text-slate-900">
                      {inv.name} <span className="text-[10px] font-semibold text-slate-400">({inv.org_role})</span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {inv.phone ? `+${inv.phone}` : 'No WhatsApp number saved'}
                      {inv.error ? ` · ${inv.error}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {inv.status === 'sent' ? (
                      <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-[10px] font-bold text-emerald-800">
                        Sent ✓
                      </span>
                    ) : inv.status === 'failed' ? (
                      <span className="rounded-full bg-rose-100 px-2.5 py-1 text-[10px] font-bold text-rose-700">
                        Failed
                      </span>
                    ) : inv.status === 'no_phone' ? (
                      <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-bold text-amber-800">
                        Add Phone
                      </span>
                    ) : null}
                    <a
                      href={inv.wa_link}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                    >
                      <MessageCircle className="h-3 w-3" /> {inv.phone ? 'Send via WhatsApp' : 'Share'}
                    </a>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setWaModal(null)}
                className="rounded-full bg-slate-900 px-5 py-2 text-xs font-bold text-white hover:bg-slate-800"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
