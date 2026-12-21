import { AlertTriangle, BellRing, Clock, Lock, X } from 'lucide-react';
import type { ActionPoint } from '../types';
import { ColorPill, PriorityBadge, StatusBadge } from './StatusBadges';

interface Props {
  open: boolean;
  onClose: () => void;
  alerts: ActionPoint[];
  onSelectAction: (actionId: string) => void;
}

export function PersistentAlertDrawer({ open, onClose, alerts, onSelectAction }: Props) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/40 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div>
            <div className="flex items-center gap-2">
              <BellRing className="h-5 w-5 text-sky-400" />
              <h2 className="text-base font-bold">My Open Action Alerts ({alerts.length})</h2>
            </div>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-300">
              <Lock className="h-3.5 w-3.5 text-amber-400" />
              Persistent alerts cannot be dismissed—only verified closure clears them.
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Close drawer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {alerts.length === 0 ? (
            <div className="mt-12 rounded-xl border border-dashed border-emerald-200 bg-emerald-50/60 p-6 text-center">
              <p className="font-semibold text-emerald-800">All clear! Zero open action points.</p>
              <p className="mt-1 text-xs text-emerald-700">
                Any new action assigned to you will stay pinned here until verified as Closed.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {alerts.map((a) => {
                const borderColor =
                  a.color_state === 'Red'
                    ? 'border-l-rose-600 bg-rose-50/40'
                    : a.color_state === 'Amber'
                    ? 'border-l-amber-500 bg-amber-50/40'
                    : a.color_state === 'Grey'
                    ? 'border-l-slate-400 bg-slate-50'
                    : 'border-l-emerald-500 bg-white';

                return (
                  <button
                    key={a.id}
                    onClick={() => {
                      onSelectAction(a.id);
                      onClose();
                    }}
                    className={`w-full rounded-xl border border-slate-200 border-l-4 p-3.5 text-left shadow-xs transition hover:border-sky-400 hover:shadow-md ${borderColor}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-slate-700">{a.id}</span>
                      <ColorPill state={a.color_state} daysToDue={a.days_to_due} daysOverdue={a.days_overdue} />
                    </div>
                    <p className="mt-1.5 text-sm font-semibold text-slate-900 line-clamp-2">{a.description}</p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={a.status} isOverdue={a.is_overdue} />
                      <PriorityBadge priority={a.priority} />
                    </div>
                    <div className="mt-2.5 flex items-center justify-between text-xs text-slate-500">
                      <span className="flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" />
                        Due: <strong className="text-slate-700">{a.effective_due_date}</strong>
                      </span>
                      <span className="font-semibold text-slate-700">{a.percent_complete}% done</span>
                    </div>
                    {a.status === 'Assigned' && (
                      <div className="mt-2 flex items-center gap-1.5 rounded-md bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Action required: Accept within 2 working days ({a.unaccepted_working_days}d elapsed)
                      </div>
                    )}
                    {a.status === 'Pending Verification' && (
                      <div className="mt-2 rounded-md bg-slate-200/70 px-2 py-1 text-[11px] font-medium text-slate-700">
                        Awaiting Coordinator verification — alert remains open until Closed.
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
