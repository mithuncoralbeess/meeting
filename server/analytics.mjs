import { workingDaysBetween } from './workflow.mjs';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function monthKey(dateObj) {
  return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`;
}

function quarterLabel(dateObj) {
  const q = Math.floor(dateObj.getMonth() / 3) + 1;
  return `Q${q} ${dateObj.getFullYear()}`;
}

export function computeQuarterlyTrends(actions, settings, monthsBack = 6) {
  const now = new Date();
  const buckets = [];

  for (let i = monthsBack - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = monthKey(d);
    const monthEnd = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    const monthEndIso = `${monthEnd.getFullYear()}-${String(monthEnd.getMonth() + 1).padStart(2, '0')}-${String(monthEnd.getDate()).padStart(2, '0')}`;

    const createdInMonth = actions.filter((a) => (a.created_at || '').slice(0, 7) === key);
    const closedInMonth = actions.filter((a) => a.status === 'Closed' && (a.closed_at || '').slice(0, 7) === key);

    // Items due in this month (or closed in this month) excluding Cancelled
    const dueInMonth = actions.filter(
      (a) =>
        a.status !== 'Cancelled' &&
        ((a.original_due_date || '').slice(0, 7) === key ||
          (a.status === 'Closed' && (a.closed_at || '').slice(0, 7) === key))
    );
    const closedOnOriginalTime = dueInMonth.filter(
      (a) => a.status === 'Closed' && a.closed_at && a.closed_at.slice(0, 10) <= a.original_due_date
    );
    const onTimeRate = dueInMonth.length
      ? Math.round((closedOnOriginalTime.length / dueInMonth.length) * 1000) / 10
      : null;

    // Active / overdue snapshot as of month-end (or today for current month)
    const refDate = i === 0 ? new Date().toISOString().slice(0, 10) : monthEndIso;
    const openAtRef = actions.filter(
      (a) =>
        (a.created_at || '').slice(0, 10) <= refDate &&
        a.status !== 'Cancelled' &&
        (!a.closed_at || a.closed_at.slice(0, 10) > refDate)
    );
    const overdueAtRef = openAtRef.filter((a) => {
      const eff = a.revised_due_date || a.original_due_date;
      return eff && eff < refDate;
    });
    const overdueRate = openAtRef.length
      ? Math.round((overdueAtRef.length / openAtRef.length) * 1000) / 10
      : 0;

    const verifyDays = closedInMonth
      .filter((a) => a.pending_verification_at && a.closed_at)
      .map((a) => workingDaysBetween(a.pending_verification_at, a.closed_at, settings));
    const avgVerify = verifyDays.length
      ? Math.round((verifyDays.reduce((s, v) => s + v, 0) / verifyDays.length) * 10) / 10
      : 0;

    buckets.push({
      month: key,
      label: `${MONTH_NAMES[d.getMonth()]} ${String(d.getFullYear()).slice(-2)}`,
      shortLabel: MONTH_NAMES[d.getMonth()],
      quarter: quarterLabel(d),
      created: createdInMonth.length,
      closed: closedInMonth.length,
      due_total: dueInMonth.length,
      closed_on_time: closedOnOriginalTime.length,
      on_time_rate: onTimeRate,
      open_count: openAtRef.length,
      overdue_count: overdueAtRef.length,
      overdue_rate: overdueRate,
      avg_verification_days: avgVerify,
    });
  }

  // Department breakdown for Board reviews
  const deptMap = new Map();
  for (const a of actions) {
    const deptName = a.owner?.department_name || 'Unassigned';
    if (!deptMap.has(deptName)) {
      deptMap.set(deptName, { department: deptName, total: 0, open: 0, overdue: 0, closed: 0, closedOnTime: 0 });
    }
    const row = deptMap.get(deptName);
    row.total += 1;
    if (a.is_active) row.open += 1;
    if (a.is_overdue) row.overdue += 1;
    if (a.status === 'Closed') {
      row.closed += 1;
      if (a.closed_at && a.closed_at.slice(0, 10) <= a.original_due_date) row.closedOnTime += 1;
    }
  }
  const byDepartment = [...deptMap.values()].map((r) => ({
    ...r,
    on_time_rate: r.closed ? Math.round((r.closedOnTime / r.closed) * 100) : 0,
  }));

  return {
    months: buckets,
    byDepartment,
    targets: {
      on_time_closure: settings.kpi_on_time_target,
      overdue_rate: settings.kpi_overdue_target,
    },
  };
}

function csvCell(val) {
  const str = String(val ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function buildActionsCsv(actions) {
  const headers = [
    'Action ID',
    'Source Layer',
    'Source Type',
    'Source',
    'Deliverable Description',
    'Action Owner',
    'Department',
    'Priority',
    'Assigned Date',
    'Original Due Date',
    'Revised Due Date',
    'Status',
    '% Complete',
    'Days Overdue',
    'Escalation Level',
    'Closed By',
    'Closed Date',
  ];
  const rows = actions.map((a) => [
    a.id,
    a.source_layer ? `Layer ${a.source_layer}` : 'Standalone',
    a.source_type,
    a.source_label,
    a.description,
    a.owner?.name || '',
    a.owner?.department_name || '',
    a.priority,
    (a.assigned_at || '').slice(0, 10),
    a.original_due_date,
    a.revised_due_date || '',
    a.status,
    a.percent_complete,
    a.days_overdue,
    a.escalation_level !== null && a.escalation_level !== undefined ? `Level ${a.escalation_level}` : '',
    a.closed_by?.name || '',
    (a.closed_at || '').slice(0, 10),
  ]);
  const lines = [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))];
  return `\uFEFF${lines.join('\r\n')}`;
}

export function buildKpisCsv(trends, kpis) {
  const headers = [
    'Month',
    'Quarter',
    'Tasks Created',
    'Tasks Closed',
    'Due in Period',
    'Closed On Original Time',
    'On-Time Closure Rate (%)',
    'Open Snapshot',
    'Overdue Snapshot',
    'Overdue Rate (%)',
    'Avg Verification Turnaround (Work Days)',
  ];
  const rows = trends.months.map((m) => [
    m.month,
    m.quarter,
    m.created,
    m.closed,
    m.due_total,
    m.closed_on_time,
    m.on_time_rate ?? '',
    m.open_count,
    m.overdue_count,
    m.overdue_rate,
    m.avg_verification_days,
  ]);
  const summaryRow = [
    'CURRENT TOTALS',
    'LIVE',
    kpis.counts.total,
    kpis.counts.closed,
    kpis.on_time_closure_rate.denominator,
    kpis.on_time_closure_rate.numerator,
    kpis.on_time_closure_rate.value,
    kpis.counts.open,
    kpis.counts.overdue,
    kpis.overdue_rate.value,
    kpis.verification_turnaround.value,
  ];
  const lines = [
    headers.map(csvCell).join(','),
    ...rows.map((r) => r.map(csvCell).join(',')),
    summaryRow.map(csvCell).join(','),
  ];
  return `\uFEFF${lines.join('\r\n')}`;
}
