import { useEffect, useState } from 'react';
import { AlertOctagon, CalendarClock, CheckCircle2, Flame, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import type { ActionPoint, ExtensionRequest, User } from '../types';
import { EscalationBadge, PriorityBadge, StatusBadge, UserAvatar } from '../components/StatusBadges';

interface ApprovalsData {
  verifications: ActionPoint[];
  extensions: ExtensionRequest[];
  reassignments: ActionPoint[];
  blockedItems: ActionPoint[];
  escalatedL2L3: ActionPoint[];
}

interface Props {
  currentUser: User;
  refreshKey: number;
  onChanged: () => void;
  onSelectAction: (id: string) => void;
}

export function ApprovalsPage({ currentUser, refreshKey, onChanged, onSelectAction }: Props) {
  const [data, setData] = useState<ApprovalsData | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function load() {
    const res = await api.get<ApprovalsData>('/api/approvals');
    setData(res);
  }

  useEffect(() => {
    load();
  }, [refreshKey, currentUser.id]);

  async function decideExtension(extId: string, decision: 'Approved' | 'Rejected') {
    setBusyId(extId);
    setError('');
    try {
      await api.post(`/api/extensions/${extId}/decide`, { decision });
      await load();
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyId(null);
    }
  }

  async function quickVerify(actionId: string) {
    setBusyId(actionId);
    setError('');
    try {
      await api.post(`/api/actions/${actionId}/verify`, { decision: 'Accept' });
      await load();
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyId(null);
    }
  }

  if (!data) return <div className="p-8 text-sm text-slate-500">Loading governance queues...</div>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Approvals, Verification &amp; Escalations</h1>
        <p className="text-sm text-slate-500">
          Central action center for Coordinator verifications, Line Manager extensions, Chair blockers, and Level 2–3 escalations.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
          {error}
        </div>
      )}

      {/* 1. Coordinator Verification Queue */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <ShieldCheck className="h-5 w-5 text-indigo-600" />
            Completion Evidence Awaiting Verification ({data.verifications.length})
          </h2>
          <span className="text-xs font-semibold text-slate-500">Coordinator Only · SLA ≤ 3 working days</span>
        </div>

        <div className="mt-3 space-y-3">
          {data.verifications.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 py-5 text-center text-xs text-slate-500">
              No completion submissions waiting for verification.
            </p>
          ) : (
            data.verifications.map((a) => (
              <div
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => onSelectAction(a.id)}
                      className="font-mono text-xs font-bold text-indigo-700 hover:underline"
                    >
                      {a.id}
                    </button>
                    <PriorityBadge priority={a.priority} />
                    <span className="text-xs text-slate-500">
                      {a.evidence.length} proof item(s) · waiting {a.verification_waiting_days} work day(s)
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{a.description}</p>
                  <div className="mt-1 flex items-center gap-2 text-xs text-slate-600">
                    <UserAvatar user={a.owner} size="xs" /> Submitted by <strong>{a.owner?.name}</strong>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => onSelectAction(a.id)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Inspect Proof
                  </button>
                  {(currentUser.org_role === 'Coordinator' || currentUser.org_role === 'GM') && a.owner_id !== currentUser.id && (
                    <button
                      disabled={busyId === a.id}
                      onClick={() => quickVerify(a.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                    >
                      <CheckCircle2 className="h-4 w-4" /> Verify &amp; Close
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 2. Line Manager Extension Requests */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <CalendarClock className="h-5 w-5 text-amber-600" />
            Deadline Extension Requests ({data.extensions.length})
          </h2>
          <span className="text-xs font-semibold text-slate-500">Line Manager Approval · Preserves Original Due Date</span>
        </div>

        <div className="mt-3 space-y-3">
          {data.extensions.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 py-5 text-center text-xs text-slate-500">
              No pending deadline extension requests.
            </p>
          ) : (
            data.extensions.map((ext) => {
              const canApprove =
                currentUser.id === ext.approver_id || currentUser.org_role === 'Board' || currentUser.org_role === 'GM';
              return (
                <div
                  key={ext.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/40 p-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        onClick={() => onSelectAction(ext.action_id)}
                        className="font-mono font-bold text-sky-700 hover:underline"
                      >
                        {ext.action_id}
                      </button>
                      <span className="text-slate-600">
                        Original: <strong>{ext.action?.original_due_date}</strong> → Requested:{' '}
                        <strong className="text-amber-800">{ext.requested_due_date}</strong>
                      </span>
                    </div>
                    <p className="mt-1 text-sm font-semibold text-slate-900">{ext.action?.description}</p>
                    <p className="mt-1 text-xs text-slate-700">Reason: {ext.reason}</p>
                    <p className="mt-1 text-[11px] text-slate-500">
                      Requested by <strong>{ext.requested_by?.name}</strong> · Line Manager:{' '}
                      <strong>{ext.approver?.name}</strong>
                    </p>
                  </div>

                  {canApprove ? (
                    <div className="flex gap-2">
                      <button
                        disabled={busyId === ext.id}
                        onClick={() => decideExtension(ext.id, 'Approved')}
                        className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                      >
                        Approve Extension
                      </button>
                      <button
                        disabled={busyId === ext.id}
                        onClick={() => decideExtension(ext.id, 'Rejected')}
                        className="rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-700"
                      >
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span className="rounded-lg bg-white px-3 py-1.5 text-xs font-medium text-slate-500 border border-slate-200">
                      Switch to {ext.approver?.name} or GM to decide
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 3. Chair / Executive Escalations & Blockers */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <AlertOctagon className="h-5 w-5 text-amber-600" /> Blocked Items ({data.blockedItems.length})
          </h2>
          <div className="mt-3 space-y-2.5">
            {data.blockedItems.length === 0 ? (
              <p className="text-xs text-slate-500">No blocked items right now.</p>
            ) : (
              data.blockedItems.map((a) => (
                <button
                  key={a.id}
                  onClick={() => onSelectAction(a.id)}
                  className="w-full rounded-xl border border-amber-200 bg-amber-50/40 p-3.5 text-left text-xs hover:border-amber-400"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold text-amber-900">{a.id}</span>
                    <StatusBadge status={a.status} isOverdue={a.is_overdue} />
                  </div>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{a.description}</p>
                  {a.blocker_detail && <p className="mt-1 text-amber-900">Needs: {a.blocker_detail}</p>}
                </button>
              ))
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <Flame className="h-5 w-5 text-rose-600" /> Level 2 &amp; Level 3 Overdue Escalations ({data.escalatedL2L3.length})
          </h2>
          <div className="mt-3 space-y-2.5">
            {data.escalatedL2L3.length === 0 ? (
              <p className="text-xs text-slate-500">No items at Level 2 or Level 3 escalation.</p>
            ) : (
              data.escalatedL2L3.map((a) => (
                <button
                  key={a.id}
                  onClick={() => onSelectAction(a.id)}
                  className="w-full rounded-xl border border-rose-200 bg-rose-50/40 p-3.5 text-left text-xs hover:border-rose-400"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold text-rose-700">{a.id}</span>
                    <EscalationBadge level={a.escalation_level} />
                  </div>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{a.description}</p>
                  <p className="mt-1 text-slate-600">
                    Owner: <strong>{a.owner?.name}</strong> · <strong>{a.days_overdue} days overdue</strong>
                  </p>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
