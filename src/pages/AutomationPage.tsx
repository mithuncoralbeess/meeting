import { useEffect, useState } from 'react';
import { Bell, Mail, Play, Send } from 'lucide-react';
import { api } from '../api';
import type { NotificationEvent } from '../types';
import { EscalationBadge } from '../components/StatusBadges';

interface Props {
  refreshKey: number;
  onSelectAction: (id: string) => void;
}

export function AutomationPage({ refreshKey, onSelectAction }: Props) {
  const [events, setEvents] = useState<NotificationEvent[]>([]);
  const [banner, setBanner] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    const res = await api.get<{ events: NotificationEvent[] }>('/api/notifications');
    setEvents(res.events);
  }

  useEffect(() => {
    load();
  }, [refreshKey]);

  async function triggerDaily() {
    setBusy(true);
    try {
      const res = await api.post<{ notifications_created: number }>('/api/automation/run-daily-sweep');
      setBanner(`Daily 07:00 SLA & Escalation sweep completed — ${res.notifications_created} new notification(s) dispatched (deduplicated).`);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function triggerDigest() {
    setBusy(true);
    try {
      await api.post('/api/automation/weekly-digest');
      setBanner('Sunday Weekly Governance Summary Digest generated and logged to all Owners, Managers, and Chairs.');
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Automation, Emails &amp; Escalation Engine</h1>
          <p className="text-sm text-slate-500">
            Automated daily 07:00 SLA checks, Level 0–3 overdue escalations, assignment emails, and Sunday weekly digests.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            disabled={busy}
            onClick={triggerDaily}
            className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-[#0E72ED] px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-[#2681F2] disabled:opacity-50"
          >
            <Play className="h-4 w-4 text-white" /> Run Daily 07:00 Check Now
          </button>
          <button
            disabled={busy}
            onClick={triggerDigest}
            className="btn-tactile inline-flex items-center gap-1.5 rounded-full border border-[#0E72ED]/30 bg-blue-50 px-5 py-2.5 text-xs font-bold text-[#0E72ED] hover:bg-blue-100 disabled:opacity-50"
          >
            <Send className="h-4 w-4" /> Generate Sunday Digest
          </button>
        </div>
      </div>

      {banner && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
          {banner}
        </div>
      )}

      {/* Escalation Rules Legend */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 text-xs">
          <div className="font-bold text-amber-900">Level 0 · Due Date Passed</div>
          <p className="mt-1 text-amber-800">Alerts Owner + Coordinator. Owner updates status &amp; recovery date in 2 working days.</p>
        </div>
        <div className="rounded-xl border border-orange-200 bg-orange-50/60 p-3.5 text-xs">
          <div className="font-bold text-orange-900">Level 1 · 7 Days Overdue</div>
          <p className="mt-1 text-orange-800">Escalates to Direct Line Manager to agree recovery plan or approve extension.</p>
        </div>
        <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3.5 text-xs">
          <div className="font-bold text-rose-900">Level 2 · 14 Days Overdue</div>
          <p className="mt-1 text-rose-800">Escalates to Chair / Sponsor and auto-adds item onto next meeting agenda.</p>
        </div>
        <div className="rounded-xl border border-rose-300 bg-rose-100/70 p-3.5 text-xs">
          <div className="font-bold text-rose-950">Level 3 · 30d (or High 14d)</div>
          <p className="mt-1 text-rose-900">Escalates to Executive Management to reassign, re-scope, or formally cancel.</p>
        </div>
      </div>

      {/* Dispatched Events List */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Mail className="h-4 w-4 text-sky-600" /> Dispatched Emails &amp; Escalation Log ({events.length})
          </h2>
          <span className="text-xs text-slate-500">Live SOP email previews &amp; audit trail</span>
        </div>

        <div className="divide-y divide-slate-100">
          {events.map((ev) => (
            <div key={ev.id} className="p-4 hover:bg-slate-50/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                    <Bell className="h-3 w-3 text-sky-400" /> {ev.event_type}
                  </span>
                  <EscalationBadge level={ev.escalation_level} />
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                    {ev.channel}
                  </span>
                  {ev.action_id && (
                    <button
                      onClick={() => onSelectAction(ev.action_id!)}
                      className="font-mono text-xs font-bold text-sky-700 hover:underline"
                    >
                      {ev.action_id}
                    </button>
                  )}
                </div>
                <span className="text-[11px] text-slate-400">{new Date(ev.created_at).toLocaleString()}</span>
              </div>
              <div className="mt-1.5 text-sm font-bold text-slate-900">{ev.subject}</div>
              <p className="mt-1 whitespace-pre-line text-xs text-slate-700 leading-relaxed">{ev.body}</p>
              <div className="mt-2 text-[11px] text-slate-500">
                To: <span className="font-mono text-slate-700">{ev.recipients.join(', ')}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
