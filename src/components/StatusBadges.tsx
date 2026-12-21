import type { ActionStatus, ColorState, Priority, User } from '../types';

export function ColorDot({ state }: { state: ColorState }) {
  const map: Record<ColorState, string> = {
    Green: 'bg-emerald-500',
    Amber: 'bg-amber-400',
    Red: 'bg-[#ef4444]',
    Grey: 'bg-slate-400',
    Closed: 'bg-emerald-500',
    Cancelled: 'bg-slate-300',
  };
  return <span className={`inline-block h-2 w-2 rounded-full ${map[state]}`} title={state} />;
}

export function ColorPill({ state, daysToDue, daysOverdue }: { state: ColorState; daysToDue?: number; daysOverdue?: number }) {
  const styles: Record<ColorState, string> = {
    Green: 'bg-emerald-50 text-emerald-700',
    Amber: 'bg-amber-50 text-amber-700',
    Red: 'bg-rose-50 text-[#ef4444]',
    Grey: 'bg-slate-100 text-slate-600',
    Closed: 'bg-emerald-50 text-emerald-700',
    Cancelled: 'bg-slate-100 text-slate-500',
  };
  let label: string = state;
  if (state === 'Red' && daysOverdue) label = `${daysOverdue}d overdue`;
  else if (state === 'Green' && daysToDue !== undefined) label = `${daysToDue}d left`;
  else if (state === 'Amber' && daysToDue !== undefined) label = daysToDue >= 0 ? `${daysToDue}d left` : 'Blocked';
  else if (state === 'Grey') label = 'Awaiting check';

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold ${styles[state]}`}>
      <ColorDot state={state} />
      {label}
    </span>
  );
}

export function StatusBadge({ status, isOverdue }: { status: ActionStatus; isOverdue?: boolean }) {
  const styles: Record<ActionStatus, string> = {
    Assigned: 'bg-slate-100 text-slate-600',
    'In Progress': 'bg-blue-50 text-[#2563eb]',
    Blocked: 'bg-amber-50 text-amber-700',
    'Pending Verification': 'bg-indigo-50 text-indigo-600',
    Closed: 'bg-emerald-50 text-emerald-700',
    Cancelled: 'bg-slate-100 text-slate-400 line-through',
  };
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${styles[status]}`}>
        {status}
      </span>
      {isOverdue && (
        <span className="inline-flex items-center rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-[#ef4444]">
          Overdue
        </span>
      )}
    </span>
  );
}

export function PriorityBadge({ priority }: { priority: Priority }) {
  const styles: Record<Priority, string> = {
    High: 'bg-rose-50 text-[#ef4444]',
    Medium: 'bg-amber-50 text-amber-700',
    Low: 'bg-slate-100 text-slate-500',
  };
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${styles[priority]}`}>
      {priority}
    </span>
  );
}

export function LayerBadge({ layer }: { layer: number | null }) {
  if (!layer) {
    return (
      <span className="inline-flex items-center rounded-full bg-violet-50 px-2.5 py-0.5 text-[11px] font-semibold text-violet-700">
        Direct / Audit
      </span>
    );
  }
  const map: Record<number, { label: string; cls: string }> = {
    1: { label: 'L1 · Board', cls: 'bg-slate-100 text-slate-700' },
    2: { label: 'L2 · All-HODs', cls: 'bg-blue-50 text-[#2563eb]' },
    3: { label: 'L3 · HOD–GM', cls: 'bg-sky-50 text-sky-700' },
    4: { label: 'L4 · Team', cls: 'bg-teal-50 text-teal-700' },
  };
  const cfg = map[layer] || map[4];
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}

export function EscalationBadge({ level }: { level: number | null }) {
  if (level === null || level === undefined) return null;
  const labels: Record<number, { text: string; cls: string }> = {
    0: { text: 'L0 · Owner', cls: 'bg-amber-50 text-amber-700' },
    1: { text: 'L1 · Manager', cls: 'bg-orange-50 text-orange-700' },
    2: { text: 'L2 · Chair', cls: 'bg-rose-50 text-rose-600' },
    3: { text: 'L3 · Executive', cls: 'bg-[#ef4444] text-white' },
  };
  const cfg = labels[level] || labels[0];
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${cfg.cls}`}>
      {cfg.text}
    </span>
  );
}

export function UserAvatar({ user, size = 'sm' }: { user: User | null | undefined; size?: 'xs' | 'sm' | 'md' }) {
  const initials = (user?.name || '?')
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const sz = size === 'xs' ? 'h-6 w-6 text-[10px]' : size === 'md' ? 'h-9 w-9 text-xs' : 'h-8 w-8 text-[11px]';
  if (user?.avatar_url) {
    return (
      <img
        src={user.avatar_url}
        alt={user.name}
        referrerPolicy="no-referrer"
        className={`shrink-0 rounded-full object-cover shadow-xs ${sz}`}
        title={`${user.name} (${user.title})`}
      />
    );
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-bold text-white shadow-xs ${sz}`}
      style={{ backgroundColor: user?.avatar_color || '#475569' }}
      title={user ? `${user.name} (${user.title})` : ''}
    >
      {initials}
    </span>
  );
}
