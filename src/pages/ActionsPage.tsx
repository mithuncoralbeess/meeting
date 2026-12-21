import { useEffect, useState } from 'react';
import { Plus, Search, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { ActionPoint, Meeting, User } from '../types';
import { ColorPill, EscalationBadge, LayerBadge, PriorityBadge, StatusBadge, UserAvatar } from '../components/StatusBadges';

interface Props {
  users: User[];
  meetings: Meeting[];
  refreshKey: number;
  onChanged: () => void;
  onSelectAction: (id: string) => void;
}

export function ActionsPage({ users, meetings, refreshKey, onChanged, onSelectAction }: Props) {
  const [actions, setActions] = useState<ActionPoint[]>([]);
  const [status, setStatus] = useState('all');
  const [priority, setPriority] = useState('all');
  const [ownerId, setOwnerId] = useState('all');
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  // Create form
  const [sourceType, setSourceType] = useState<'Meeting' | 'Committee' | 'Audit' | 'Review' | 'Directive'>('Directive');
  const [meetingId, setMeetingId] = useState('');
  const [sourceLayer, setSourceLayer] = useState('1');
  const [sourceLabel, setSourceLabel] = useState('');
  const [description, setDescription] = useState('');
  const [newOwner, setNewOwner] = useState(users[0]?.id || '');
  const [newPriority, setNewPriority] = useState<'High' | 'Medium' | 'Low'>('Medium');
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 10);
    return d.toISOString().slice(0, 10);
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams();
    if (status !== 'all') params.set('status', status);
    if (priority !== 'all') params.set('priority', priority);
    if (ownerId !== 'all') params.set('owner_id', ownerId);
    if (search.trim()) params.set('search', search.trim());
    api.get<{ actions: ActionPoint[] }>(`/api/actions?${params.toString()}`).then((r) => setActions(r.actions));
  }, [status, priority, ownerId, search, refreshKey]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!description.trim() || !newOwner || !dueDate) return;
    setBusy(true);
    try {
      const selectedMtg = meetings.find((m) => m.id === meetingId);
      await api.post('/api/actions', {
        source_type: sourceType,
        meeting_id: sourceType === 'Meeting' ? meetingId || null : null,
        source_layer: selectedMtg ? selectedMtg.layer : sourceLayer ? Number(sourceLayer) : null,
        source_label: selectedMtg
          ? `Layer ${selectedMtg.layer} · ${selectedMtg.title}`
          : sourceLabel.trim() || `${sourceType} Action`,
        description,
        owner_id: newOwner,
        priority: newPriority,
        original_due_date: dueDate,
      });
      setShowCreate(false);
      setDescription('');
      setSourceLabel('');
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">All Quests &amp; Tasks</h1>
          <p className="text-sm text-slate-400">
            Every agreed task has 1 owner, 1 deadline, and earns XP once proof is verified.
          </p>
        </div>
        <button
          onClick={() => setShowCreate(true)}
          className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-[#0E72ED] px-5 py-2.5 text-xs font-extrabold text-white shadow-[0_6px_18px_rgba(14,114,237,0.28)] hover:bg-[#2681F2]"
        >
          <Plus className="h-4 w-4" /> New Task
        </button>
      </div>

      {/* Simple Pill Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-52">
          <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tasks, IDs, or owners..."
            className="w-full rounded-full bg-[#f3f5fa] py-2 pl-9 pr-4 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100"
          />
        </div>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-full bg-[#f3f5fa] px-4 py-2 text-xs font-semibold text-slate-600"
        >
          <option value="all">All Statuses</option>
          <option value="open">Active Only</option>
          <option value="overdue">Overdue Only</option>
          <option value="Assigned">Assigned</option>
          <option value="In Progress">In Progress</option>
          <option value="Blocked">Blocked</option>
          <option value="Pending Verification">Awaiting Proof Check</option>
          <option value="Closed">Completed Wins</option>
          <option value="Cancelled">Cancelled</option>
        </select>
        <select
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
          className="rounded-full bg-[#f3f5fa] px-4 py-2 text-xs font-semibold text-slate-600"
        >
          <option value="all">Any Priority</option>
          <option value="High">High (+150 XP)</option>
          <option value="Medium">Medium (+100 XP)</option>
          <option value="Low">Low (+75 XP)</option>
        </select>
        <select
          value={ownerId}
          onChange={(e) => setOwnerId(e.target.value)}
          className="rounded-full bg-[#f3f5fa] px-4 py-2 text-xs font-semibold text-slate-600"
        >
          <option value="all">All Owners</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      </div>

      {/* Gamified Card Grid (Replaces Dense Spreadsheet Table) */}
      {actions.length === 0 ? (
        <div className="rounded-[22px] bg-[#f8f9fc] py-14 text-center">
          <p className="text-sm font-bold text-slate-800">No tasks yet</p>
          <p className="mt-1 text-xs text-slate-400">
            Create your first task using <strong>New Task</strong> above or assign one live during a video meeting.
          </p>
        </div>
      ) : (
      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
        {actions.map((a) => {
          const accent =
            a.color_state === 'Red'
              ? 'border-l-[#ef4444]'
              : a.color_state === 'Amber'
              ? 'border-l-amber-400'
              : a.color_state === 'Grey'
              ? 'border-l-indigo-400'
              : 'border-l-emerald-500';
          const xp = a.priority === 'High' ? 150 : a.priority === 'Medium' ? 100 : 75;
          return (
            <div
              key={a.id}
              onClick={() => onSelectAction(a.id)}
              role="button"
              className={`card-playful flex flex-col justify-between rounded-[22px] border border-slate-100 border-l-4 ${accent} bg-white p-4 shadow-[0_2px_12px_rgba(15,23,42,0.04)]`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-[#2563eb]">{a.id}</span>
                    <LayerBadge layer={a.source_layer} />
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-extrabold text-amber-700">
                      +{xp} XP
                    </span>
                    <EscalationBadge level={a.escalation_level} />
                  </div>
                  <div className="flex items-center gap-1">
                    <ColorPill state={a.color_state} daysToDue={a.days_to_due} daysOverdue={a.days_overdue} />
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!window.confirm(`Delete task ${a.id}?`)) return;
                        await api.delete(`/api/actions/${a.id}`);
                        onChanged();
                      }}
                      title="Delete task"
                      className="rounded-full p-1.5 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="mt-2 text-sm font-bold text-slate-900">{a.description}</p>
                <p className="mt-1 text-xs text-slate-400">{a.source_label}</p>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-50 pt-3">
                <div className="flex items-center gap-2">
                  <UserAvatar user={a.owner} size="xs" />
                  <span className="text-xs font-semibold text-slate-700">{a.owner?.name}</span>
                  <span className="text-xs text-slate-400">· Due {a.effective_due_date}</span>
                </div>
                <div className="flex items-center gap-2.5">
                  <div className="flex items-center gap-1.5 w-20">
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full rounded-full ${a.status === 'Closed' ? 'bg-emerald-500' : 'bg-[#2563eb]'}`}
                        style={{ width: `${a.percent_complete}%` }}
                      />
                    </div>
                    <span className="text-[11px] font-bold text-slate-600">{a.percent_complete}%</span>
                  </div>
                  <StatusBadge status={a.status} isOverdue={a.is_overdue} />
                </div>
              </div>
            </div>
          );
        })}
      </div>
      )}

      {/* Create Action Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form onSubmit={handleCreate} className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Create New Action Point</h2>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-slate-700">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-700">Source Type</label>
                <select
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value as any)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="Meeting">Meeting</option>
                  <option value="Directive">Management Directive</option>
                  <option value="Audit">Audit Finding</option>
                  <option value="Committee">Committee</option>
                  <option value="Review">Performance Review</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700">Governance Layer</label>
                <select
                  value={sourceLayer}
                  onChange={(e) => setSourceLayer(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="1">Layer 1 · Management/Board</option>
                  <option value="2">Layer 2 · All-HODs &amp; GM</option>
                  <option value="3">Layer 3 · HOD &amp; GM 1-on-1</option>
                  <option value="4">Layer 4 · Intra-Dept Team</option>
                  <option value="">Non-Layer / Standalone</option>
                </select>
              </div>
            </div>

            {sourceType === 'Meeting' ? (
              <div>
                <label className="text-xs font-bold text-slate-700">Link to Meeting</label>
                <select
                  value={meetingId}
                  onChange={(e) => setMeetingId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="">Select a meeting...</option>
                  {meetings.map((m) => (
                    <option key={m.id} value={m.id}>
                      L{m.layer} · {m.title} ({m.scheduled_at.slice(0, 10)})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="text-xs font-bold text-slate-700">Source Label</label>
                <input
                  value={sourceLabel}
                  onChange={(e) => setSourceLabel(e.target.value)}
                  placeholder="e.g., Q4 Internal Financial Audit"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            )}

            <div>
              <label className="text-xs font-bold text-slate-700">Verifiable Deliverable Description</label>
              <textarea
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                placeholder="State clearly what must be completed so the Coordinator can verify it..."
                className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-xs"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-700">Single Action Owner</label>
                <select
                  value={newOwner}
                  onChange={(e) => setNewOwner(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700">Priority</label>
                <select
                  value={newPriority}
                  onChange={(e) => setNewPriority(e.target.value as any)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                >
                  <option value="High">High</option>
                  <option value="Medium">Medium</option>
                  <option value="Low">Low</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700">Due Date</label>
                <input
                  type="date"
                  required
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-full bg-[#0E72ED] px-5 py-2 text-xs font-bold text-white hover:bg-[#2681F2]"
              >
                Assign &amp; Trigger Persistent Alert
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
