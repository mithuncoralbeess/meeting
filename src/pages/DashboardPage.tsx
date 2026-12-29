import { useEffect, useState } from 'react';
import { ChevronRight, Download, Search } from 'lucide-react';
import { api } from '../api';
import type { ActionPoint, Department, KPIBundle, User } from '../types';
import { ColorPill, UserAvatar } from '../components/StatusBadges';

interface TrendMonth {
  month: string;
  label: string;
  shortLabel: string;
  quarter: string;
  created: number;
  closed: number;
  due_total: number;
  closed_on_time: number;
  on_time_rate: number | null;
  open_count: number;
  overdue_count: number;
  overdue_rate: number;
  avg_verification_days: number;
}

interface TrendsResponse {
  months: TrendMonth[];
  byDepartment: {
    department: string;
    total: number;
    open: number;
    overdue: number;
    closed: number;
    on_time_rate: number;
  }[];
  targets: {
    on_time_closure: number;
    overdue_rate: number;
  };
}

interface DashboardResponse {
  kpis: KPIBundle;
  views: {
    openByOwner: {
      owner: User;
      items: ActionPoint[];
      counts: { Green: number; Amber: number; Red: number; Grey: number };
    }[];
    overdueRanked: ActionPoint[];
    pendingAcceptance: ActionPoint[];
    pendingVerification: ActionPoint[];
    dueNext14Days: ActionPoint[];
    closedArchive: ActionPoint[];
  };
}

interface Props {
  departments: Department[];
  refreshKey: number;
  onSelectAction: (id: string) => void;
}

type SimpleTab = 'active' | 'rescue' | 'waiting' | 'wins';

function shortDate(iso: string) {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function getLevelInfo(xp: number) {
  const level = Math.floor(xp / 250) + 1;
  const titles = ['Starter', 'Achiever', 'Sprinter', 'Captain', 'Champion', 'Legend'];
  const title = titles[Math.min(level - 1, titles.length - 1)];
  const progress = Math.round(((xp % 250) / 250) * 100);
  return { level, title, progress };
}

export function DashboardPage({ departments, refreshKey, onSelectAction }: Props) {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [trends, setTrends] = useState<TrendsResponse | null>(null);
  const [allActions, setAllActions] = useState<ActionPoint[]>([]);
  const [layer, setLayer] = useState('all');
  const [deptId, setDeptId] = useState('all');
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<SimpleTab>('active');

  useEffect(() => {
    const params = new URLSearchParams();
    if (layer !== 'all') params.set('layer', layer);
    if (deptId !== 'all') params.set('department_id', deptId);
    if (search.trim()) params.set('search', search.trim());
    Promise.all([
      api.get<DashboardResponse>(`/api/dashboard?${params.toString()}`),
      api.get<{ actions: ActionPoint[] }>('/api/actions'),
      api.get<TrendsResponse>('/api/analytics/trends'),
    ])
      .then(([d, a, t]) => {
        setData(d);
        setAllActions(a.actions);
        setTrends(t);
      })
      .catch(console.error);
  }, [layer, deptId, search, refreshKey]);

  if (!data) {
    return <div className="p-10 text-center text-sm font-medium text-slate-400">Loading your scoreboard...</div>;
  }

  const { kpis, views } = data;

  // Build real live Team Leaderboard from actual actions!
  const scoreMap = new Map<string, { user: User; xp: number; closed: number; open: number; overdue: number }>();
  for (const a of allActions) {
    if (!a.owner) continue;
    const entry = scoreMap.get(a.owner.id) || { user: a.owner, xp: 60, closed: 0, open: 0, overdue: 0 };
    if (a.status === 'Closed') {
      entry.closed += 1;
      const onTime = a.closed_at && a.closed_at.slice(0, 10) <= a.original_due_date;
      entry.xp += onTime ? 150 : 100;
    } else if (a.is_active) {
      entry.open += 1;
      entry.xp += Math.round(a.percent_complete * 0.4) + a.progress_logs.length * 15;
      if (a.is_overdue) entry.overdue += 1;
    }
    scoreMap.set(a.owner.id, entry);
  }
  const leaderboard = [...scoreMap.values()]
    .sort((a, b) => b.xp - a.xp || b.closed - a.closed)
    .slice(0, 4);

  const totalTeamXp = leaderboard.reduce((s, r) => s + r.xp, 0);
  const teamLevel = getLevelInfo(totalTeamXp);

  const activeQuests = views.openByOwner.flatMap((g) => g.items);
  const rescueQuests = [...views.overdueRanked, ...activeQuests.filter((a) => a.status === 'Blocked' && !a.is_overdue)];
  const waitingQuests = [...views.pendingVerification, ...views.pendingAcceptance];
  const winQuests = views.closedArchive;

  const displayedList =
    tab === 'active'
      ? activeQuests
      : tab === 'rescue'
      ? rescueQuests
      : tab === 'waiting'
      ? waitingQuests
      : winQuests;

  return (
    <div className="space-y-6">
      {/* HERO GAMIFIED MISSION BANNER */}
      <div className="relative overflow-hidden rounded-[26px] bg-gradient-to-r from-[#0E72ED] via-[#2681F2] to-[#0B5CFF] p-6 text-white shadow-[0_12px_32px_rgba(14,114,237,0.24)]">
        <div className="pointer-events-none absolute -right-12 -top-12 h-48 w-48 rounded-full bg-white/10 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-16 left-1/3 h-40 w-40 rounded-full bg-amber-300/20 blur-2xl" />

        <div className="relative z-10 flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-xs font-bold backdrop-blur-xs">
              Team Level {teamLevel.level} · {teamLevel.title}
            </div>
            <h1 className="mt-2.5 text-2xl md:text-3xl font-extrabold tracking-tight">
              Team Mission Scoreboard
            </h1>
            <p className="mt-1 text-sm text-blue-100">
              Complete tasks on time to earn XP, keep your update streak alive, and unlock verified wins.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <a
              href="/api/export/actions.csv"
              download
              className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-xs font-bold text-[#0E72ED] shadow-sm hover:bg-blue-50"
            >
              <Download className="h-3.5 w-3.5" /> Export Tasks (CSV)
            </a>
            <a
              href="/api/export/kpis.csv"
              download
              className="btn-tactile inline-flex items-center gap-1.5 rounded-full border border-white/30 bg-white/15 px-4 py-2 text-xs font-bold text-white hover:bg-white/25"
            >
              <Download className="h-3.5 w-3.5" /> Export Board KPIs (CSV)
            </a>
          </div>
        </div>
      </div>

      {/* QUARTERLY KPI TREND CHARTS (FOR BOARD REVIEWS) */}
      {trends && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Smooth Area + Line On-Time Closure vs Overdue Rate Chart */}
          <div className="lg:col-span-2 rounded-[24px] border border-slate-200/70 bg-white p-6 shadow-[0_4px_24px_rgba(15,23,42,0.04)] flex flex-col justify-between gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-extrabold tracking-tight text-slate-900">
                  Quarterly KPI Trend
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Month-over-month On-Time Closure vs. Overdue Rate
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200/70 px-3 py-1 text-emerald-700">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  On-Time % · Goal ≥ {trends.targets.on_time_closure}%
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 border border-rose-200/70 px-3 py-1 text-rose-600">
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                  Overdue % · Goal &lt; {trends.targets.overdue_rate}%
                </span>
              </div>
            </div>

            <QuarterlyTrendSvg months={trends.months} targets={trends.targets} />

            {trends.months.length > 0 && (() => {
              const latest = trends.months[trends.months.length - 1];
              return (
                <div className="grid grid-cols-2 gap-2.5 border-t border-slate-100 pt-3.5 sm:grid-cols-4">
                  <div className="rounded-xl bg-slate-50 px-3 py-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Latest Month</div>
                    <div className="mt-0.5 text-sm font-extrabold text-slate-900">{latest.label}</div>
                  </div>
                  <div className="rounded-xl bg-emerald-50/70 px-3 py-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700/80">On-Time</div>
                    <div className="mt-0.5 text-sm font-extrabold text-emerald-700">
                      {latest.on_time_rate !== null ? `${latest.on_time_rate}%` : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl bg-rose-50/70 px-3 py-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-rose-600/80">Overdue</div>
                    <div className="mt-0.5 text-sm font-extrabold text-rose-600">{latest.overdue_rate}%</div>
                  </div>
                  <div className="rounded-xl bg-blue-50/70 px-3 py-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#0E72ED]/80">Activity</div>
                    <div className="mt-0.5 text-sm font-extrabold text-[#0E72ED]">
                      {latest.created} new · {latest.closed} done
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Monthly Throughput & Department Breakdown */}
          <div className="rounded-[24px] border border-slate-200/70 bg-white p-6 shadow-[0_4px_24px_rgba(15,23,42,0.04)] flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-[15px] font-extrabold tracking-tight text-slate-900">Monthly Volume</h2>
                  <p className="mt-0.5 text-xs text-slate-400">Tasks created vs. verified closed</p>
                </div>
                <div className="flex items-center gap-2 text-[10px] font-bold text-slate-500">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-[#0E72ED]" /> Created
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" /> Closed
                  </span>
                </div>
              </div>

              {(() => {
                const maxVal = Math.max(1, ...trends.months.map((x) => Math.max(x.created, x.closed)));
                return (
                  <div className="relative mt-5">
                    {/* Subtle horizontal gridlines */}
                    <div className="pointer-events-none absolute inset-x-0 top-5 bottom-6 flex flex-col justify-between">
                      <div className="border-t border-dashed border-slate-100" />
                      <div className="border-t border-dashed border-slate-100" />
                      <div className="border-t border-slate-200/80" />
                    </div>
                    <div className="relative z-10 grid grid-cols-6 gap-2 items-end h-36 pt-5">
                      {trends.months.map((m) => {
                        const cPct = m.created > 0 ? Math.max(12, Math.round((m.created / maxVal) * 100)) : 0;
                        const dPct = m.closed > 0 ? Math.max(12, Math.round((m.closed / maxVal) * 100)) : 0;
                        return (
                          <div
                            key={m.month}
                            className="group flex flex-col items-center gap-1.5 h-full justify-end"
                            title={`${m.label} — Created: ${m.created}, Closed: ${m.closed}`}
                          >
                            <div className="flex items-end justify-center gap-1 w-full h-24">
                              <div className="flex flex-col items-center justify-end h-full w-3">
                                {m.created > 0 && (
                                  <span className="mb-1 text-[9.5px] font-extrabold text-[#0E72ED]">
                                    {m.created}
                                  </span>
                                )}
                                <div
                                  className={`w-full rounded-t-md transition-all duration-300 ${
                                    m.created > 0
                                      ? 'bg-gradient-to-t from-[#0E72ED] to-[#4fa0ff] shadow-xs group-hover:brightness-110'
                                      : 'h-[3px] rounded-full bg-slate-200'
                                  }`}
                                  style={m.created > 0 ? { height: `${cPct}%` } : undefined}
                                />
                              </div>
                              <div className="flex flex-col items-center justify-end h-full w-3">
                                {m.closed > 0 && (
                                  <span className="mb-1 text-[9.5px] font-extrabold text-emerald-600">
                                    {m.closed}
                                  </span>
                                )}
                                <div
                                  className={`w-full rounded-t-md transition-all duration-300 ${
                                    m.closed > 0
                                      ? 'bg-gradient-to-t from-emerald-600 to-emerald-400 shadow-xs group-hover:brightness-110'
                                      : 'h-[3px] rounded-full bg-slate-200'
                                  }`}
                                  style={m.closed > 0 ? { height: `${dPct}%` } : undefined}
                                />
                              </div>
                            </div>
                            <span className="text-[10.5px] font-bold text-slate-400 group-hover:text-slate-700 transition">
                              {m.shortLabel}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </div>

            {trends.byDepartment.length > 0 && (
              <div className="border-t border-slate-100 pt-3.5">
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    By Department
                  </span>
                  <span className="text-[10px] font-semibold text-slate-400">On-Time %</span>
                </div>
                <div className="space-y-2.5">
                  {trends.byDepartment.slice(0, 4).map((d) => (
                    <div key={d.department} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-bold text-slate-800">{d.department}</span>
                        <div className="flex items-center gap-1.5 shrink-0 text-[10.5px] font-bold">
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">
                            {d.open} open
                          </span>
                          {d.overdue > 0 && (
                            <span className="rounded-full bg-rose-50 px-2 py-0.5 text-rose-600">
                              {d.overdue} late
                            </span>
                          )}
                          <span
                            className={`rounded-full px-2 py-0.5 ${
                              d.on_time_rate >= trends.targets.on_time_closure
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-amber-50 text-amber-700'
                            }`}
                          >
                            {d.on_time_rate}%
                          </span>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            d.on_time_rate >= trends.targets.on_time_closure
                              ? 'bg-emerald-500'
                              : d.overdue > 0
                              ? 'bg-rose-500'
                              : 'bg-[#0E72ED]'
                          }`}
                          style={{ width: `${Math.max(d.on_time_rate > 0 ? 6 : 0, Math.min(100, d.on_time_rate))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4 SIMPLE CLEAN HEALTH TILES */}
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <div className="card-playful rounded-[22px] border border-emerald-100 bg-emerald-50/60 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-emerald-800">On-Time Wins</span>
            <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
              Goal ≥ {kpis.on_time_closure_rate.target}%
            </span>
          </div>
          <div className="mt-3 text-3xl font-extrabold text-slate-900">{kpis.on_time_closure_rate.value}%</div>
          <div className="mt-1 text-xs text-slate-500">Closed by original due date</div>
        </div>

        <div className="card-playful rounded-[22px] border border-blue-100 bg-blue-50/60 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#0E72ED]">Proof Check Speed</span>
            <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#0E72ED]">
              Goal ≤ {kpis.verification_turnaround.target}d
            </span>
          </div>
          <div className="mt-3 text-3xl font-extrabold text-slate-900">{kpis.verification_turnaround.value}d</div>
          <div className="mt-1 text-xs text-slate-500">Avg verification turnaround</div>
        </div>

        <div className="card-playful rounded-[22px] border border-amber-100 bg-amber-50/60 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-amber-800">Coming Up Soon</span>
            <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-amber-700">
              Next 14 days
            </span>
          </div>
          <div className="mt-3 text-3xl font-extrabold text-slate-900">{kpis.counts.due_next_14d}</div>
          <div className="mt-1 text-xs text-slate-500">Active upcoming deadlines</div>
        </div>

        <div className="card-playful rounded-[22px] border border-rose-100 bg-rose-50/60 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-rose-800">Needs Rescue</span>
            <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#ef4444]">
              {kpis.overdue_rate.value}% rate
            </span>
          </div>
          <div className="mt-3 text-3xl font-extrabold text-slate-900">{kpis.counts.overdue}</div>
          <div className="mt-1 text-xs text-slate-500">Currently overdue items</div>
        </div>
      </div>

      {/* TOP PERFORMERS LEADERBOARD */}
      {leaderboard.length > 0 && (
        <div className="rounded-[24px] bg-[#f8f9fc] p-4">
          <div className="mb-3 flex items-center justify-between px-1">
            <h2 className="text-sm font-extrabold text-slate-900">Top Performers Leaderboard</h2>
            <span className="text-[11px] font-medium text-slate-400">+150 XP on-time · +100 XP verified win</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {leaderboard.map((row, idx) => {
              const lvl = getLevelInfo(row.xp);
              return (
                <div
                  key={row.user.id}
                  className="card-playful flex items-center gap-3 rounded-[18px] bg-white p-3.5 shadow-[0_2px_10px_rgba(15,23,42,0.04)]"
                >
                  <div className="relative">
                    <UserAvatar user={row.user} size="md" />
                    <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-[#0E72ED] text-[10px] font-extrabold text-white ring-2 ring-white">
                      #{idx + 1}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-bold text-slate-900">{row.user.name}</div>
                    <div className="text-[11px] text-slate-400">
                      Lv.{lvl.level} {lvl.title} · {row.closed} wins
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-[#0E72ED]"
                        style={{ width: `${Math.max(15, lvl.progress)}%` }}
                      />
                    </div>
                  </div>
                  <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-extrabold text-amber-700">
                    {row.xp} XP
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SIMPLE QUEST BOARD */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Clean Pill Tabs */}
          <div className="inline-flex flex-wrap gap-1.5 rounded-2xl bg-[#f3f5fa] p-1.5">
            {([
              { id: 'active', label: 'Active Quests', count: activeQuests.length },
              { id: 'rescue', label: 'Needs Rescue', count: rescueQuests.length },
              { id: 'waiting', label: 'Waiting Check', count: waitingQuests.length },
              { id: 'wins', label: 'Completed Wins', count: winQuests.length },
            ] as const).map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`btn-tactile inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition ${
                  tab === t.id
                    ? 'bg-[#0E72ED] text-white shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {t.label}
                <span
                  className={`rounded-full px-2 py-0.2 text-[10px] font-extrabold ${
                    tab === t.id ? 'bg-white/20 text-white' : 'bg-slate-200/70 text-slate-600'
                  }`}
                >
                  {t.count}
                </span>
              </button>
            ))}
          </div>

          {/* Simple Search + Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search quests..."
                className="w-44 rounded-full bg-[#f3f5fa] py-2 pl-8 pr-3 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>
            <select
              value={layer}
              onChange={(e) => setLayer(e.target.value)}
              className="rounded-full bg-[#f3f5fa] px-3.5 py-2 text-xs font-semibold text-slate-600"
            >
              <option value="all">All Levels</option>
              <option value="1">Level 1 · Board</option>
              <option value="2">Level 2 · HODs</option>
              <option value="3">Level 3 · 1-on-1</option>
              <option value="4">Level 4 · Team</option>
            </select>
            <select
              value={deptId}
              onChange={(e) => setDeptId(e.target.value)}
              className="rounded-full bg-[#f3f5fa] px-3.5 py-2 text-xs font-semibold text-slate-600"
            >
              <option value="all">All Teams</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Clean Tactile Quest Cards */}
        {displayedList.length === 0 ? (
          <div className="rounded-[22px] bg-[#f8f9fc] py-12 text-center">
            <p className="text-sm font-bold text-slate-800">All clear in this view</p>
            <p className="mt-1 text-xs text-slate-400">Everything here is up to date.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {displayedList.map((a) => {
              const accentBorder =
                a.color_state === 'Red'
                  ? 'border-l-[#ef4444]'
                  : a.color_state === 'Amber'
                  ? 'border-l-amber-400'
                  : a.color_state === 'Grey'
                  ? 'border-l-indigo-400'
                  : 'border-l-emerald-500';
              const xpReward = a.priority === 'High' ? 150 : a.priority === 'Medium' ? 100 : 75;

              return (
                <button
                  key={a.id}
                  onClick={() => onSelectAction(a.id)}
                  className={`card-playful group flex flex-col justify-between rounded-[20px] border border-slate-100 border-l-4 ${accentBorder} bg-white p-4 text-left shadow-[0_2px_12px_rgba(15,23,42,0.04)]`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-400">
                        <span className="font-mono font-bold text-[#2563eb]">{a.id}</span>
                        <span>·</span>
                        <span>{a.source_layer ? `Level ${a.source_layer}` : a.source_type}</span>
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-extrabold text-amber-700">
                          +{xpReward} XP
                        </span>
                      </div>
                      <ColorPill state={a.color_state} daysToDue={a.days_to_due} daysOverdue={a.days_overdue} />
                    </div>

                    <p className="mt-2 text-sm font-bold text-slate-900 group-hover:text-[#2563eb] transition line-clamp-2">
                      {a.description}
                    </p>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-3 pt-3 border-t border-slate-50">
                    <div className="flex items-center gap-2">
                      <UserAvatar user={a.owner} size="xs" />
                      <span className="text-xs font-semibold text-slate-700">{a.owner?.name}</span>
                      <span className="text-[11px] text-slate-400">· Due {shortDate(a.effective_due_date)}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-1.5 w-20">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full ${
                              a.status === 'Closed' ? 'bg-emerald-500' : 'bg-[#2563eb]'
                            }`}
                            style={{ width: `${a.percent_complete}%` }}
                          />
                        </div>
                        <span className="text-[11px] font-bold text-slate-600">{a.percent_complete}%</span>
                      </div>
                      <ChevronRight className="h-4 w-4 text-slate-300 group-hover:text-[#2563eb]" />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function QuarterlyTrendSvg({
  months,
  targets,
}: {
  months: TrendMonth[];
  targets: { on_time_closure: number; overdue_rate: number };
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 760;
  const H = 228;
  const padL = 42;
  const padR = 54;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xAt = (idx: number) =>
    months.length <= 1 ? padL + plotW / 2 : padL + (idx / (months.length - 1)) * plotW;
  const yAt = (pct: number) => padT + plotH - (Math.min(100, Math.max(0, pct)) / 100) * plotH;

  // Gentle monotone cubic path helper so curves stay crisp and never overshoot 0–100%
  const smoothPath = (pts: { x: number; y: number }[]) => {
    if (pts.length === 0) return '';
    if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cx = (p0.x + p1.x) / 2;
      d += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
    }
    return d;
  };

  const areaPath = (pts: { x: number; y: number }[]) => {
    if (pts.length < 2) return '';
    const baselineY = yAt(0);
    return `${smoothPath(pts)} L ${pts[pts.length - 1].x} ${baselineY} L ${pts[0].x} ${baselineY} Z`;
  };

  const onTimePts = months
    .map((m, i) => (m.on_time_rate !== null ? { x: xAt(i), y: yAt(m.on_time_rate), val: m.on_time_rate, label: m.label, idx: i } : null))
    .filter(Boolean) as { x: number; y: number; val: number; label: string; idx: number }[];

  const overduePts = months.map((m, i) => ({
    x: xAt(i),
    y: yAt(m.overdue_rate),
    val: m.overdue_rate,
    label: m.label,
    idx: i,
  }));

  const hovered = hoverIdx !== null ? months[hoverIdx] : null;
  const hoverX = hoverIdx !== null ? xAt(hoverIdx) : 0;
  const tooltipOnLeft = hoverIdx !== null && hoverIdx >= months.length - 2;

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto block select-none"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="ovAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ef4444" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#ef4444" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id="otAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#10b981" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#10b981" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Gridlines & Y-axis labels */}
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={v}>
            <line
              x1={padL}
              y1={yAt(v)}
              x2={W - padR}
              y2={yAt(v)}
              stroke={v === 0 ? '#e2e8f0' : '#f1f5f9'}
              strokeWidth={v === 0 ? 1.25 : 1}
            />
            <text x={padL - 10} y={yAt(v) + 4} textAnchor="end" fontSize="10.5" fontWeight="600" fill="#94a3b8">
              {v}%
            </text>
          </g>
        ))}

        {/* Goal reference lines with inline right-side labels */}
        <line
          x1={padL}
          y1={yAt(targets.on_time_closure)}
          x2={W - padR}
          y2={yAt(targets.on_time_closure)}
          stroke="#10b981"
          strokeWidth="1.2"
          strokeDasharray="5 5"
          opacity="0.5"
        />
        <text x={W - padR + 6} y={yAt(targets.on_time_closure) + 3.5} fontSize="9.5" fontWeight="700" fill="#059669">
          ≥{targets.on_time_closure}%
        </text>

        <line
          x1={padL}
          y1={yAt(targets.overdue_rate)}
          x2={W - padR}
          y2={yAt(targets.overdue_rate)}
          stroke="#ef4444"
          strokeWidth="1.2"
          strokeDasharray="5 5"
          opacity="0.5"
        />
        <text x={W - padR + 6} y={yAt(targets.overdue_rate) + 3.5} fontSize="9.5" fontWeight="700" fill="#e11d48">
          &lt;{targets.overdue_rate}%
        </text>

        {/* Soft gradient area fills */}
        {overduePts.length > 1 && <path d={areaPath(overduePts)} fill="url(#ovAreaGrad)" />}
        {onTimePts.length > 1 && <path d={areaPath(onTimePts)} fill="url(#otAreaGrad)" />}

        {/* Hover crosshair */}
        {hoverIdx !== null && (
          <line
            x1={hoverX}
            y1={padT}
            x2={hoverX}
            y2={yAt(0)}
            stroke="#cbd5e1"
            strokeWidth="1.25"
            strokeDasharray="4 4"
          />
        )}

        {/* Overdue smooth curve */}
        {overduePts.length > 1 && (
          <path
            d={smoothPath(overduePts)}
            fill="none"
            stroke="#f43f5e"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {overduePts.map((p) => {
          const active = hoverIdx === p.idx;
          return (
            <circle
              key={`ov-${p.idx}`}
              cx={p.x}
              cy={p.y}
              r={active ? 6.5 : 4.2}
              fill={active ? '#e11d48' : '#f43f5e'}
              stroke="#ffffff"
              strokeWidth="2.2"
              className="transition-all duration-150"
            />
          );
        })}

        {/* On-time smooth curve */}
        {onTimePts.length > 1 && (
          <path
            d={smoothPath(onTimePts)}
            fill="none"
            stroke="#10b981"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {onTimePts.map((p) => {
          const active = hoverIdx === p.idx;
          return (
            <g key={`ot-${p.idx}`}>
              <circle
                cx={p.x}
                cy={p.y}
                r={active ? 6.5 : 4.5}
                fill={active ? '#059669' : '#10b981'}
                stroke="#ffffff"
                strokeWidth="2.2"
                className="transition-all duration-150"
              />
              {p.idx === months.length - 1 && (
                <text x={p.x} y={Math.max(padT + 10, p.y - 11)} textAnchor="middle" fontSize="10" fontWeight="800" fill="#059669">
                  {p.val}%
                </text>
              )}
            </g>
          );
        })}

        {/* X-axis Month Labels */}
        {months.map((m, i) => (
          <text
            key={m.month}
            x={xAt(i)}
            y={H - 8}
            textAnchor="middle"
            fontSize="11"
            fontWeight={hoverIdx === i ? '800' : '600'}
            fill={hoverIdx === i ? '#0f172a' : '#64748b'}
          >
            {m.label}
          </text>
        ))}

        {/* Invisible wide hover columns for effortless tooltip */}
        {months.map((m, i) => {
          const colW = months.length > 1 ? plotW / (months.length - 1) : plotW;
          return (
            <rect
              key={`hit-${m.month}`}
              x={xAt(i) - colW / 2}
              y={padT}
              width={colW}
              height={plotH + 22}
              fill="transparent"
              className="cursor-crosshair"
              onMouseEnter={() => setHoverIdx(i)}
            />
          );
        })}
      </svg>

      {/* Crisp floating tooltip */}
      {hovered && hoverIdx !== null && (
        <div
          className="pointer-events-none absolute top-2 z-20 w-44 rounded-xl border border-slate-200/80 bg-white/95 p-3 shadow-[0_10px_28px_rgba(15,23,42,0.12)] backdrop-blur-xs text-[11px]"
          style={{
            left: tooltipOnLeft
              ? `calc(${(hoverX / W) * 100}% - 186px)`
              : `calc(${(hoverX / W) * 100}% + 12px)`,
          }}
        >
          <div className="mb-1.5 font-extrabold text-slate-900">{hovered.label}</div>
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-slate-500">
                <span className="h-2 w-2 rounded-full bg-emerald-500" /> On-Time
              </span>
              <span className="font-extrabold text-emerald-700">
                {hovered.on_time_rate !== null ? `${hovered.on_time_rate}%` : '—'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-slate-500">
                <span className="h-2 w-2 rounded-full bg-rose-500" /> Overdue
              </span>
              <span className="font-extrabold text-rose-600">{hovered.overdue_rate}%</span>
            </div>
            <div className="flex items-center justify-between border-t border-slate-100 pt-1 text-[10.5px]">
              <span className="text-slate-400">Created / Closed</span>
              <span className="font-bold text-slate-700">
                {hovered.created} / {hovered.closed}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
