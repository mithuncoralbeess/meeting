import { useEffect, useState } from 'react';
import {
  AlertOctagon,
  CalendarClock,
  CheckCircle2,
  FileUp,
  GitBranch,
  History,
  Link as LinkIcon,
  Lock,
  Paperclip,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import type { ActionPoint, Meeting, User } from '../types';
import { ColorPill, EscalationBadge, LayerBadge, PriorityBadge, StatusBadge, UserAvatar } from './StatusBadges';

interface Props {
  actionId: string | null;
  currentUser: User;
  users: User[];
  meetings: Meeting[];
  onClose: () => void;
  onUpdated: () => void;
  onSelectAction: (id: string) => void;
}

export function ActionDetailModal({
  actionId,
  currentUser,
  users,
  meetings,
  onClose,
  onUpdated,
  onSelectAction,
}: Props) {
  const [action, setAction] = useState<ActionPoint | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Forms
  const [pct, setPct] = useState<number>(25);
  const [whatDone, setWhatDone] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [blockerNote, setBlockerNote] = useState('');

  const [showBlockerForm, setShowBlockerForm] = useState(false);
  const [blockerDetail, setBlockerDetail] = useState('');
  const [escalateMtgId, setEscalateMtgId] = useState('');

  const [showExtForm, setShowExtForm] = useState(false);
  const [extDate, setExtDate] = useState('');
  const [extReason, setExtReason] = useState('');

  const [showEvidenceForm, setShowEvidenceForm] = useState(false);
  const [evType, setEvType] = useState<'file' | 'link' | 'note'>('note');
  const [evTitle, setEvTitle] = useState('');
  const [evUrl, setEvUrl] = useState('');
  const [evNote, setEvNote] = useState('');
  const [evFile, setEvFile] = useState<File | null>(null);

  const [rejectComment, setRejectComment] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [showCancelForm, setShowCancelForm] = useState(false);

  const [showReassignReq, setShowReassignReq] = useState(false);
  const [reassignReason, setReassignReason] = useState('');
  const [reassignSuggestedOwner, setReassignSuggestedOwner] = useState('');

  const [showAdminReassign, setShowAdminReassign] = useState(false);
  const [newOwnerId, setNewOwnerId] = useState('');

  const [showSplitForm, setShowSplitForm] = useState(false);
  const [splitRows, setSplitRows] = useState([
    { description: '', owner_id: users[0]?.id || '', original_due_date: '' },
    { description: '', owner_id: users[1]?.id || users[0]?.id || '', original_due_date: '' },
  ]);

  async function load() {
    if (!actionId) return;
    setLoading(true);
    setError('');
    try {
      const res = await api.get<{ action: ActionPoint }>(`/api/actions/${actionId}`);
      setAction(res.action);
      setPct(res.action.percent_complete);
      setNewOwnerId(res.action.owner_id);
      setSplitRows([
        { description: '', owner_id: users[0]?.id || '', original_due_date: res.action.original_due_date },
        { description: '', owner_id: users[1]?.id || users[0]?.id || '', original_due_date: res.action.original_due_date },
      ]);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    setShowBlockerForm(false);
    setShowExtForm(false);
    setShowEvidenceForm(false);
    setShowCancelForm(false);
    setShowReassignReq(false);
    setShowAdminReassign(false);
    setShowSplitForm(false);
  }, [actionId, currentUser.id]);

  if (!actionId) return null;

  async function runAction(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await fn();
      await load();
      onUpdated();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const isOwner = action?.owner_id === currentUser.id;
  const isCoordinator =
    currentUser.org_role === 'Coordinator' ||
    currentUser.org_role === 'GM' ||
    action?.coordinator_id === currentUser.id;
  const isChairOrExec =
    action?.chair_id === currentUser.id || currentUser.org_role === 'Board' || currentUser.org_role === 'GM';
  const isContributor = !!action?.contributors.some((c) => c.id === currentUser.id);
  const scheduledMeetings = meetings.filter((m) => m.status === 'Scheduled');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* Top bar */}
        <div className="flex items-start justify-between border-b border-slate-200 bg-slate-900 px-6 py-4 text-white">
          <div className="min-w-0 pr-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-sky-500/20 px-2 py-0.5 font-mono text-xs font-bold text-sky-300">
                {action?.id || actionId}
              </span>
              {action && <LayerBadge layer={action.source_layer} />}
              {action && <PriorityBadge priority={action.priority} />}
              {action && <EscalationBadge level={action.escalation_level} />}
            </div>
            <h2 className="mt-2 text-lg font-bold leading-snug text-white">
              {loading ? 'Loading action point...' : action?.description}
            </h2>
            {action && (
              <p className="mt-1 text-xs text-slate-300">
                Source: <span className="font-medium text-white">{action.source_label}</span> ({action.source_date})
                {action.parent_action_id && (
                  <button
                    onClick={() => onSelectAction(action.parent_action_id!)}
                    className="ml-2 underline text-sky-300 hover:text-sky-200"
                  >
                    Parent: {action.parent_action_id}
                  </button>
                )}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        {action && (
          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            {error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-700">
                {error}
              </div>
            )}

            {/* Status & Dates strip */}
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Status &amp; Alert</div>
                <div className="mt-1.5 flex flex-col items-start gap-1.5">
                  <StatusBadge status={action.status} isOverdue={action.is_overdue} />
                  <ColorPill state={action.color_state} daysToDue={action.days_to_due} daysOverdue={action.days_overdue} />
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Single Action Owner</div>
                <div className="mt-1.5 flex items-center gap-2">
                  <UserAvatar user={action.owner} size="sm" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-900">{action.owner?.name}</div>
                    <div className="truncate text-xs text-slate-500">{action.owner?.title}</div>
                  </div>
                </div>
                {action.line_manager && (
                  <div className="mt-1 text-[11px] text-slate-500">Line Mgr: {action.line_manager.name}</div>
                )}
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Deadlines</div>
                <div className="mt-1.5 text-xs text-slate-700">
                  <div>
                    Original: <strong className="text-slate-900">{action.original_due_date}</strong>
                  </div>
                  {action.revised_due_date && (
                    <div className="mt-0.5 text-sky-700">
                      Revised: <strong>{action.revised_due_date}</strong>
                    </div>
                  )}
                  <div className="mt-1 text-[11px] text-slate-500">
                    Updates: every {action.required_update_days}d ({action.update_compliant ? 'Compliant' : 'Overdue'})
                  </div>
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Completion</div>
                <div className="mt-1.5">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                    <span>{action.percent_complete}%</span>
                    <span>{action.evidence.length} proof item(s)</span>
                  </div>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full rounded-full transition-all ${
                        action.status === 'Closed' ? 'bg-emerald-600' : 'bg-sky-600'
                      }`}
                      style={{ width: `${action.percent_complete}%` }}
                    />
                  </div>
                  {action.closed_by && (
                    <div className="mt-1 text-[11px] text-emerald-700">
                      Closed by {action.closed_by.name}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Blocker Banner */}
            {action.status === 'Blocked' && action.blocker_detail && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-bold uppercase text-amber-800">
                    <AlertOctagon className="h-4 w-4" /> Blocker Flagged — Needs Chair Resolution
                  </div>
                  <p className="mt-1 text-sm text-amber-950">{action.blocker_detail}</p>
                </div>
                {(isOwner || isChairOrExec || isCoordinator) && (
                  <button
                    disabled={busy}
                    onClick={() => runAction(() => api.post(`/api/actions/${action.id}/unblock`, { resolution_note: 'Blocker resolved' }))}
                    className="rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700"
                  >
                    Mark Blocker Resolved
                  </button>
                )}
              </div>
            )}

            {/* Reassignment Request Banner */}
            {action.reassignment_request && (
              <div className="rounded-xl border border-sky-200 bg-sky-50 p-3.5 text-sm text-sky-900">
                <div className="font-bold">Reassignment / Deadline Review Requested by Owner</div>
                <p className="mt-1 text-xs">{action.reassignment_request.reason}</p>
              </div>
            )}

            {/* Coordinator Verification Banner */}
            {action.status === 'Pending Verification' && (
              <div className="rounded-xl border-2 border-indigo-200 bg-indigo-50/70 p-4">
                <div className="flex items-center gap-2 text-sm font-bold text-indigo-950">
                  <ShieldCheck className="h-5 w-5 text-indigo-600" />
                  Awaiting Coordinator Verification ({action.verification_waiting_days} working day(s) waiting · SLA ≤ 3d)
                </div>
                <p className="mt-1 text-xs text-indigo-800">
                  <Lock className="mr-1 inline h-3.5 w-3.5" />
                  Owner's persistent notification stays open in Grey until verified as Closed.
                </p>
                {isCoordinator && !isOwner ? (
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <button
                      disabled={busy}
                      onClick={() => runAction(() => api.post(`/api/actions/${action.id}/verify`, { decision: 'Accept' }))}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                    >
                      <CheckCircle2 className="h-4 w-4" /> Verify Evidence &amp; Close (Clears Alert)
                    </button>
                    <input
                      value={rejectComment}
                      onChange={(e) => setRejectComment(e.target.value)}
                      placeholder="Rejection reason (required to return to In Progress)..."
                      className="flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs"
                    />
                    <button
                      disabled={busy || !rejectComment.trim()}
                      onClick={() =>
                        runAction(async () => {
                          await api.post(`/api/actions/${action.id}/verify`, { decision: 'Reject', comment: rejectComment });
                          setRejectComment('');
                        })
                      }
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      <XCircle className="h-4 w-4" /> Reject Evidence
                    </button>
                  </div>
                ) : (
                  <p className="mt-2 text-xs italic text-indigo-700">
                    Switch to the Action Point Coordinator role (Adhil Rahman) to verify and close this item.
                  </p>
                )}
              </div>
            )}

            {/* Pending Extension Requests (for Line Manager Approval) */}
            {action.extension_requests.filter((e) => e.status === 'Pending').map((ext) => {
              const canApprove =
                currentUser.id === ext.approver_id || currentUser.org_role === 'Board' || currentUser.org_role === 'GM';
              return (
                <div key={ext.id} className="rounded-xl border border-amber-300 bg-amber-50/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold uppercase text-amber-900">
                        Pending Deadline Extension Request → {ext.requested_due_date}
                      </div>
                      <p className="mt-1 text-sm text-amber-950">{ext.reason}</p>
                      <p className="mt-0.5 text-xs text-amber-800">
                        Approver (Line Manager): <strong>{ext.approver?.name}</strong> · Original due date ({action.original_due_date}) stays preserved.
                      </p>
                    </div>
                    {canApprove && (
                      <div className="flex gap-2">
                        <button
                          disabled={busy}
                          onClick={() =>
                            runAction(() => api.post(`/api/extensions/${ext.id}/decide`, { decision: 'Approved' }))
                          }
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          Approve Extension
                        </button>
                        <button
                          disabled={busy}
                          onClick={() =>
                            runAction(() => api.post(`/api/extensions/${ext.id}/decide`, { decision: 'Rejected' }))
                          }
                          className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Role Action Toolbar */}
            <div className="flex flex-wrap gap-2">
              {isOwner && action.status === 'Assigned' && (
                <>
                  <button
                    disabled={busy}
                    onClick={() => runAction(() => api.post(`/api/actions/${action.id}/accept`))}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                  >
                    <UserCheck className="h-4 w-4" /> Accept Action
                  </button>
                  <button
                    onClick={() => setShowReassignReq((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Request Reassignment / Date Change
                  </button>
                </>
              )}

              {isOwner && action.is_active && action.status !== 'Pending Verification' && (
                <>
                  <button
                    onClick={() => setShowEvidenceForm((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0E72ED] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#2681F2]"
                  >
                    <FileUp className="h-4 w-4" /> Upload Proof
                  </button>
                  <button
                    disabled={busy || action.evidence.length === 0}
                    onClick={() => runAction(() => api.post(`/api/actions/${action.id}/submit-closure`))}
                    title={action.evidence.length === 0 ? 'Attach completion proof first' : 'Submit 100% for Coordinator verification'}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0E72ED] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#2681F2] disabled:opacity-50"
                  >
                    <Send className="h-4 w-4" /> Submit for Closure (100%)
                  </button>
                  {action.status !== 'Blocked' && (
                    <button
                      onClick={() => setShowBlockerForm((v) => !v)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                    >
                      <AlertOctagon className="h-4 w-4" /> Flag Blocker
                    </button>
                  )}
                  <button
                    onClick={() => setShowExtForm((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <CalendarClock className="h-4 w-4" /> Request Extension
                  </button>
                </>
              )}

              {(isCoordinator || isChairOrExec) && action.is_active && (
                <>
                  <button
                    onClick={() => setShowAdminReassign((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Reassign Owner
                  </button>
                  <button
                    onClick={() => setShowSplitForm((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <GitBranch className="h-4 w-4" /> Split Sub-Actions
                  </button>
                </>
              )}

              {isChairOrExec && action.is_active && (
                <button
                  onClick={() => setShowCancelForm((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                >
                  Approve Cancellation
                </button>
              )}

              {(isCoordinator || isChairOrExec) && action.status === 'Closed' && (
                <button
                  disabled={busy}
                  onClick={() =>
                    runAction(() => api.post(`/api/actions/${action.id}/reopen`, { reason: 'Reopened for follow-up verification.' }))
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-amber-700"
                >
                  <RefreshCw className="h-4 w-4" /> Reopen Item (Re-creates Owner Alert)
                </button>
              )}

              <button
                disabled={busy}
                onClick={async () => {
                  if (!window.confirm(`Permanently delete task ${action.id}?`)) return;
                  setBusy(true);
                  try {
                    await api.delete(`/api/actions/${action.id}`);
                    onUpdated();
                    onClose();
                  } catch (e: any) {
                    setError(e.message);
                  } finally {
                    setBusy(false);
                  }
                }}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-[#ef4444] hover:bg-rose-100"
              >
                <Trash2 className="h-3.5 w-3.5" /> Delete Task
              </button>
            </div>

            {/* Inline expandable sub-forms */}
            {showReassignReq && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5">
                <div className="text-xs font-bold text-slate-800">Request Reassignment / Deadline Review</div>
                <select
                  value={reassignSuggestedOwner}
                  onChange={(e) => setReassignSuggestedOwner(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="">Optional: Suggest another owner...</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} — {u.title}
                    </option>
                  ))}
                </select>
                <textarea
                  value={reassignReason}
                  onChange={(e) => setReassignReason(e.target.value)}
                  placeholder="Why should this be reassigned or adjusted?"
                  className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs"
                  rows={2}
                />
                <button
                  disabled={busy || !reassignReason.trim()}
                  onClick={() =>
                    runAction(async () => {
                      await api.post(`/api/actions/${action.id}/request-reassignment`, {
                        suggested_owner_id: reassignSuggestedOwner || null,
                        reason: reassignReason,
                      });
                      setShowReassignReq(false);
                      setReassignReason('');
                    })
                  }
                  className="rounded-lg bg-[#0E72ED] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#2681F2]"
                >
                  Submit Request to Coordinator
                </button>
              </div>
            )}

            {showAdminReassign && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-wrap items-center gap-2">
                <select
                  value={newOwnerId}
                  onChange={(e) => setNewOwnerId(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.title})
                    </option>
                  ))}
                </select>
                <button
                  disabled={busy}
                  onClick={() =>
                    runAction(async () => {
                      await api.post(`/api/actions/${action.id}/reassign`, { new_owner_id: newOwnerId });
                      setShowAdminReassign(false);
                    })
                  }
                  className="rounded-lg bg-[#0E72ED] px-4 py-2 text-xs font-bold text-white hover:bg-[#2681F2]"
                >
                  Transfer Ownership &amp; Move Persistent Alert
                </button>
              </div>
            )}

            {showBlockerForm && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-2.5">
                <div className="text-xs font-bold text-amber-900">Flag Blocker &amp; Request Leadership Help</div>
                <textarea
                  value={blockerDetail}
                  onChange={(e) => setBlockerDetail(e.target.value)}
                  placeholder="Describe what is blocking progress and exactly what is needed..."
                  className="w-full rounded-lg border border-amber-300 bg-white p-2.5 text-xs"
                  rows={2}
                />
                <select
                  value={escalateMtgId}
                  onChange={(e) => setEscalateMtgId(e.target.value)}
                  className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="">Optional: Escalate onto an upcoming meeting agenda...</option>
                  {scheduledMeetings.map((m) => (
                    <option key={m.id} value={m.id}>
                      Layer {m.layer} · {m.title} ({m.scheduled_at.slice(0, 10)})
                    </option>
                  ))}
                </select>
                <button
                  disabled={busy || !blockerDetail.trim()}
                  onClick={() =>
                    runAction(async () => {
                      await api.post(`/api/actions/${action.id}/block`, {
                        blocker_detail: blockerDetail,
                        escalate_to_meeting_id: escalateMtgId || null,
                      });
                      setShowBlockerForm(false);
                      setBlockerDetail('');
                    })
                  }
                  className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-bold text-white hover:bg-amber-700"
                >
                  Set Status to Blocked
                </button>
              </div>
            )}

            {showExtForm && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5">
                <div className="text-xs font-bold text-slate-800">
                  Request Deadline Extension (Sent to Line Manager: {action.line_manager?.name || 'GM'})
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    type="date"
                    value={extDate}
                    onChange={(e) => setExtDate(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  />
                  <input
                    value={extReason}
                    onChange={(e) => setExtReason(e.target.value)}
                    placeholder="Reason for deadline extension..."
                    className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  />
                </div>
                <button
                  disabled={busy || !extDate || !extReason.trim()}
                  onClick={() =>
                    runAction(async () => {
                      await api.post(`/api/actions/${action.id}/extensions`, {
                        requested_due_date: extDate,
                        reason: extReason,
                      });
                      setShowExtForm(false);
                      setExtReason('');
                    })
                  }
                  className="rounded-lg bg-[#0E72ED] px-4 py-2 text-xs font-bold text-white hover:bg-[#2681F2]"
                >
                  Send to Line Manager for Approval
                </button>
              </div>
            )}

            {showEvidenceForm && (
              <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-sky-900">Attach Completion Evidence (File, Link, or Note)</span>
                  <div className="flex gap-1">
                    {(['file', 'link', 'note'] as const).map((t) => (
                      <button
                        key={t}
                        onClick={() => setEvType(t)}
                        className={`rounded-md px-2.5 py-1 text-xs font-semibold capitalize ${
                          evType === t ? 'bg-[#0E72ED] text-white' : 'bg-white text-slate-600 border border-slate-200'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  value={evTitle}
                  onChange={(e) => setEvTitle(e.target.value)}
                  placeholder="Proof title (e.g., Signed Budget PDF / Portal Link)..."
                  className="w-full rounded-lg border border-sky-200 bg-white px-3 py-2 text-xs"
                />
                {evType === 'file' && (
                  <input
                    type="file"
                    onChange={(e) => setEvFile(e.target.files?.[0] || null)}
                    className="w-full rounded-lg border border-sky-200 bg-white px-3 py-2 text-xs"
                  />
                )}
                {evType === 'link' && (
                  <input
                    value={evUrl}
                    onChange={(e) => setEvUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full rounded-lg border border-sky-200 bg-white px-3 py-2 text-xs"
                  />
                )}
                <textarea
                  value={evNote}
                  onChange={(e) => setEvNote(e.target.value)}
                  placeholder="Optional completion notes for Coordinator..."
                  className="w-full rounded-lg border border-sky-200 bg-white p-2.5 text-xs"
                  rows={2}
                />
                <button
                  disabled={busy || (!evTitle.trim() && !evFile)}
                  onClick={() =>
                    runAction(async () => {
                      if (evType === 'file' && evFile) {
                        const fd = new FormData();
                        fd.append('file', evFile);
                        fd.append('title', evTitle || evFile.name);
                        fd.append('note', evNote);
                        await api.post(`/api/actions/${action.id}/evidence`, fd);
                      } else {
                        await api.post(`/api/actions/${action.id}/evidence`, {
                          evidence_type: evType,
                          title: evTitle,
                          url_or_path: evUrl,
                          note: evNote,
                        });
                      }
                      setShowEvidenceForm(false);
                      setEvTitle('');
                      setEvUrl('');
                      setEvNote('');
                      setEvFile(null);
                    })
                  }
                  className="rounded-lg bg-[#0E72ED] px-4 py-2 text-xs font-bold text-white hover:bg-[#2681F2]"
                >
                  Save Completion Proof
                </button>
              </div>
            )}

            {showCancelForm && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 space-y-2">
                <div className="text-xs font-bold text-rose-900">Chair Cancellation Approval (Clears Owner Alert)</div>
                <input
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Mandatory recorded reason for cancelling this action..."
                  className="w-full rounded-lg border border-rose-300 bg-white px-3 py-2 text-xs"
                />
                <button
                  disabled={busy || !cancelReason.trim()}
                  onClick={() =>
                    runAction(async () => {
                      await api.post(`/api/actions/${action.id}/cancel`, { cancel_reason: cancelReason });
                      setShowCancelForm(false);
                      setCancelReason('');
                    })
                  }
                  className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white"
                >
                  Confirm Cancellation
                </button>
              </div>
            )}

            {showSplitForm && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5">
                <div className="text-xs font-bold text-slate-900">
                  Split Shared Work Into Single-Owner Sub-Actions
                </div>
                {splitRows.map((row, idx) => (
                  <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                    <input
                      value={row.description}
                      onChange={(e) => {
                        const copy = [...splitRows];
                        copy[idx].description = e.target.value;
                        setSplitRows(copy);
                      }}
                      placeholder={`Sub-action #${idx + 1} verifiable outcome...`}
                      className="sm:col-span-6 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <select
                      value={row.owner_id}
                      onChange={(e) => {
                        const copy = [...splitRows];
                        copy[idx].owner_id = e.target.value;
                        setSplitRows(copy);
                      }}
                      className="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                    >
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="date"
                      value={row.original_due_date}
                      onChange={(e) => {
                        const copy = [...splitRows];
                        copy[idx].original_due_date = e.target.value;
                        setSplitRows(copy);
                      }}
                      className="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                    />
                  </div>
                ))}
                <div className="flex gap-2">
                  <button
                    onClick={() =>
                      setSplitRows([...splitRows, { description: '', owner_id: users[0]?.id || '', original_due_date: action.original_due_date }])
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold"
                  >
                    + Add Row
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      runAction(async () => {
                        await api.post(`/api/actions/${action.id}/split`, {
                          sub_actions: splitRows.filter((r) => r.description.trim()),
                        });
                        setShowSplitForm(false);
                      })
                    }
                    className="rounded-lg bg-[#0E72ED] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#2681F2]"
                  >
                    Create Linked Sub-Actions
                  </button>
                </div>
              </div>
            )}

            {/* Sub-actions list */}
            {action.sub_actions.length > 0 && (
              <div className="rounded-xl border border-slate-200 p-4">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-600">
                  <GitBranch className="h-4 w-4 text-sky-600" /> Linked Sub-Actions ({action.sub_actions.length})
                </div>
                <div className="space-y-2">
                  {action.sub_actions.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => onSelectAction(s.id)}
                      className="flex w-full items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs hover:border-sky-300"
                    >
                      <div className="min-w-0 pr-2">
                        <span className="font-mono font-bold text-sky-700">{s.id}</span>
                        <span className="ml-2 font-medium text-slate-900">{s.description}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-slate-600">{s.owner?.name}</span>
                        <StatusBadge status={s.status} />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Two columns: Progress Log (Append-Only) + Completion Evidence */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
              {/* Left 3 cols: Append-only Progress Log */}
              <div className="lg:col-span-3 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                    <History className="h-4 w-4 text-sky-600" /> Append-Only Progress Log ({action.progress_logs.length})
                  </h3>
                  <span className="text-[11px] text-slate-500">Newest first · never overwritten</span>
                </div>

                {(isOwner || isContributor || isCoordinator) && action.is_active && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
                    {isOwner && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-slate-600 mr-1">% Complete:</span>
                        {[0, 25, 50, 75, 100].map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => setPct(v)}
                            className={`rounded-md px-2.5 py-1 text-xs font-bold ${
                              pct === v ? 'bg-[#0E72ED] text-white' : 'bg-white text-slate-700 border border-slate-200'
                            }`}
                          >
                            {v}%
                          </button>
                        ))}
                      </div>
                    )}
                    <input
                      value={whatDone}
                      onChange={(e) => setWhatDone(e.target.value)}
                      placeholder="What was done since last update?"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                    />
                    <input
                      value={nextStep}
                      onChange={(e) => setNextStep(e.target.value)}
                      placeholder="Concrete next step..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                    />
                    <input
                      value={blockerNote}
                      onChange={(e) => setBlockerNote(e.target.value)}
                      placeholder="Optional blocker note..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                    />
                    <button
                      disabled={busy || !whatDone.trim() || !nextStep.trim()}
                      onClick={() =>
                        runAction(async () => {
                          await api.post(`/api/actions/${action.id}/progress`, {
                            percent_complete: pct,
                            what_was_done: whatDone,
                            next_step: nextStep,
                            blocker_note: blockerNote,
                          });
                          setWhatDone('');
                          setNextStep('');
                          setBlockerNote('');
                        })
                      }
                      className="rounded-lg bg-[#0E72ED] px-4 py-2 text-xs font-bold text-white hover:bg-[#2681F2] disabled:opacity-50"
                    >
                      Append Progress Update
                    </button>
                  </div>
                )}

                <div className="space-y-2.5">
                  {action.progress_logs.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                      No progress updates recorded yet.
                    </p>
                  ) : (
                    action.progress_logs.map((log) => (
                      <div key={log.id} className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <UserAvatar user={log.author} size="xs" />
                            <span className="font-bold text-slate-900">{log.author?.name}</span>
                            <span className="rounded bg-sky-50 px-1.5 py-0.5 font-bold text-sky-700">
                              {log.percent_complete}%
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-400">
                            {new Date(log.created_at).toLocaleString()}
                          </span>
                        </div>
                        <p className="mt-2 text-slate-800">
                          <strong className="text-slate-600">Done:</strong> {log.what_was_done}
                        </p>
                        <p className="mt-1 text-slate-700">
                          <strong className="text-slate-600">Next:</strong> {log.next_step}
                        </p>
                        {log.blocker_note && (
                          <p className="mt-1.5 rounded bg-amber-50 px-2 py-1 text-amber-800">
                            <strong>Blocker:</strong> {log.blocker_note}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Right 2 cols: Completion Evidence */}
              <div className="lg:col-span-2 space-y-3">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                  <Paperclip className="h-4 w-4 text-emerald-600" /> Completion Evidence ({action.evidence.length})
                </h3>
                {action.evidence.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                    No completion proof uploaded yet. Proof is required before submitting for closure.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {action.evidence.map((ev) => (
                      <div key={ev.id} className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-slate-900">{ev.title}</span>
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600 border border-slate-200">
                              {ev.evidence_type}
                            </span>
                            <button
                              disabled={busy}
                              onClick={() => {
                                if (!window.confirm('Delete this completion proof item?')) return;
                                runAction(() => api.delete(`/api/actions/${action.id}/evidence/${ev.id}`));
                              }}
                              title="Delete evidence"
                              className="rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        {ev.url_or_path && (
                          <a
                            href={ev.url_or_path}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-1 inline-flex items-center gap-1 font-semibold text-sky-700 hover:underline break-all"
                          >
                            <LinkIcon className="h-3 w-3 shrink-0" /> Open Attachment / Link
                          </a>
                        )}
                        {ev.note && <p className="mt-1 text-slate-700">{ev.note}</p>}
                        <div className="mt-1.5 text-[10px] text-slate-500">
                          By {ev.uploaded_by?.name} · {new Date(ev.created_at).toLocaleDateString()}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {action.contributors.length > 0 && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Supporting Contributors (Informational Only)
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {action.contributors.map((c) => (
                        <span
                          key={c.id}
                          className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-700"
                        >
                          <UserAvatar user={c} size="xs" /> {c.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
