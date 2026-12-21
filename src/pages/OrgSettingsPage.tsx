import { useState } from 'react';
import { Building2, Plus, Save, Sliders, Trash2, UserPlus } from 'lucide-react';
import { api } from '../api';
import type { Department, OrgSettings, User } from '../types';
import { UserAvatar } from '../components/StatusBadges';

interface Props {
  users: User[];
  departments: Department[];
  settings: OrgSettings;
  onUpdated: () => void;
}

export function OrgSettingsPage({ users, departments, settings, onUpdated }: Props) {
  const [workweek, setWorkweek] = useState<'SUN_THU' | 'MON_FRI'>(settings.workweek);
  const [holidaysRaw, setHolidaysRaw] = useState(settings.holidays.join(', '));
  const [googleClientId, setGoogleClientId] = useState(settings.google_client_id || '');
  const [googleDomain, setGoogleDomain] = useState(settings.google_allowed_domain || '');
  const [turnUrls, setTurnUrls] = useState(settings.turn_urls || '');
  const [turnUser, setTurnUser] = useState(settings.turn_username || '');
  const [turnCred, setTurnCred] = useState(settings.turn_credential || '');
  const [geminiKey, setGeminiKey] = useState(settings.gemini_api_key || '');
  const [onTime, setOnTime] = useState(settings.kpi_on_time_target);
  const [overdue, setOverdue] = useState(settings.kpi_overdue_target);
  const [avgDays, setAvgDays] = useState(settings.kpi_avg_days_overdue_target);
  const [updateComp, setUpdateComp] = useState(settings.kpi_update_compliance_target);
  const [verifyDays, setVerifyDays] = useState(settings.kpi_verification_days_target);
  const [savedMsg, setSavedMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [busy, setBusy] = useState(false);

  // Add Department form
  const [deptName, setDeptName] = useState('');
  const [deptCode, setDeptCode] = useState('');

  // Add Team Member form
  const [uName, setUName] = useState('');
  const [uEmail, setUEmail] = useState('');
  const [uTitle, setUTitle] = useState('');
  const [uRole, setURole] = useState<'Board' | 'GM' | 'Coordinator' | 'HOD' | 'Member'>('Member');
  const [uDept, setUDept] = useState(departments[0]?.id || '');
  const [uManager, setUManager] = useState(users[0]?.id || '');

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setSavedMsg('');
    setErrMsg('');
    try {
      const holidays = holidaysRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await api.patch('/api/settings', {
        workweek,
        holidays,
        google_client_id: googleClientId,
        google_allowed_domain: googleDomain,
        turn_urls: turnUrls,
        turn_username: turnUser,
        turn_credential: turnCred,
        gemini_api_key: geminiKey,
        kpi_on_time_target: onTime,
        kpi_overdue_target: overdue,
        kpi_avg_days_overdue_target: avgDays,
        kpi_update_compliance_target: updateComp,
        kpi_verification_days_target: verifyDays,
      });
      setSavedMsg('Organization workweek, holidays, and KPI targets saved.');
      onUpdated();
    } catch (e: any) {
      setErrMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddDept(e: React.FormEvent) {
    e.preventDefault();
    if (!deptName.trim()) return;
    setBusy(true);
    setErrMsg('');
    try {
      await api.post('/api/departments', { name: deptName, code: deptCode });
      setDeptName('');
      setDeptCode('');
      onUpdated();
    } catch (e: any) {
      setErrMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddUser(e: React.FormEvent) {
    e.preventDefault();
    if (!uName.trim() || !uEmail.trim()) return;
    setBusy(true);
    setErrMsg('');
    try {
      await api.post('/api/users', {
        name: uName,
        email: uEmail,
        title: uTitle || uRole,
        org_role: uRole,
        department_id: uDept || null,
        manager_id: uManager || null,
      });
      setUName('');
      setUEmail('');
      setUTitle('');
      onUpdated();
    } catch (e: any) {
      setErrMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Organization &amp; Settings</h1>
        <p className="text-sm text-slate-400">
          Add your real departments and team members, configure your workweek, and adjust KPI targets.
        </p>
      </div>

      {errMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-[#ef4444]">
          {errMsg}
        </div>
      )}

      {/* Add Department + Add Member Forms */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <form onSubmit={handleAddDept} className="rounded-[22px] border border-slate-100 bg-[#f8f9fc] p-5 space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Building2 className="h-4 w-4 text-[#0E72ED]" /> Add Department
          </h2>
          <div className="grid grid-cols-3 gap-2.5">
            <input
              required
              value={deptName}
              onChange={(e) => setDeptName(e.target.value)}
              placeholder="Department name (e.g., Sales)"
              className="col-span-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
            />
            <input
              value={deptCode}
              onChange={(e) => setDeptCode(e.target.value)}
              placeholder="Code (SALES)"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs uppercase focus:border-[#0E72ED] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !deptName.trim()}
            className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-[#0E72ED] px-4 py-2 text-xs font-bold text-white hover:bg-[#2681F2] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Add Department
          </button>
        </form>

        <form onSubmit={handleAddUser} className="rounded-[22px] border border-slate-100 bg-[#f8f9fc] p-5 space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <UserPlus className="h-4 w-4 text-[#0E72ED]" /> Add Team Member
          </h2>
          <div className="grid grid-cols-2 gap-2.5">
            <input
              required
              value={uName}
              onChange={(e) => setUName(e.target.value)}
              placeholder="Full name"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
            />
            <input
              type="email"
              required
              value={uEmail}
              onChange={(e) => setUEmail(e.target.value)}
              placeholder="Email address"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
            />
            <input
              value={uTitle}
              onChange={(e) => setUTitle(e.target.value)}
              placeholder="Job title"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
            />
            <select
              value={uRole}
              onChange={(e) => setURole(e.target.value as any)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
            >
              <option value="Board">Board / Executive</option>
              <option value="GM">General Manager</option>
              <option value="Coordinator">Coordinator / PMO</option>
              <option value="HOD">Department Head (HOD)</option>
              <option value="Member">Team Member</option>
            </select>
            <select
              value={uDept}
              onChange={(e) => setUDept(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
            >
              <option value="">No Department</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <select
              value={uManager}
              onChange={(e) => setUManager(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
            >
              <option value="">No Line Manager</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  Mgr: {u.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={busy || !uName.trim() || !uEmail.trim()}
            className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-[#0E72ED] px-4 py-2 text-xs font-bold text-white hover:bg-[#2681F2] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Add Member
          </button>
        </form>
      </div>

      {/* Departments & Members Directory */}
      <div className="rounded-[22px] border border-slate-100 bg-white p-5 shadow-xs">
        <h2 className="text-base font-bold text-slate-900">
          Departments &amp; Team ({users.length} Members)
        </h2>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {departments.map((d) => {
            const members = users.filter((u) => u.department_id === d.id);
            return (
              <div key={d.id} className="rounded-2xl bg-[#f8f9fc] p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-slate-900">{d.name}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded-full bg-blue-50 px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#0E72ED]">
                      {d.code}
                    </span>
                    <button
                      onClick={async () => {
                        if (!window.confirm(`Delete department "${d.name}"?`)) return;
                        await api.delete(`/api/departments/${d.id}`);
                        onUpdated();
                      }}
                      title="Delete department"
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="mt-3 space-y-2">
                  {members.length === 0 ? (
                    <p className="text-xs text-slate-400">No members in this department yet.</p>
                  ) : (
                    members.map((u) => {
                      const mgr = users.find((m) => m.id === u.manager_id);
                      return (
                        <div key={u.id} className="flex items-center gap-2.5 rounded-xl bg-white p-2.5 shadow-xs">
                          <UserAvatar user={u} size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-bold text-slate-900">{u.name}</div>
                            <div className="truncate text-[11px] text-slate-500">{u.title}</div>
                            {mgr && <div className="text-[10px] text-slate-400">Manager: {mgr.name}</div>}
                          </div>
                          <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-[#0E72ED]">
                            {u.org_role}
                          </span>
                          {users.length > 1 && (
                            <button
                              onClick={async () => {
                                if (!window.confirm(`Remove ${u.name}?`)) return;
                                try {
                                  await api.delete(`/api/users/${u.id}`);
                                  onUpdated();
                                } catch (e: any) {
                                  setErrMsg(e.message);
                                }
                              }}
                              title="Remove member"
                              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Work Calendar & KPI Targets */}
      <form onSubmit={handleSave} className="rounded-[22px] border border-slate-100 bg-white p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <Sliders className="h-4 w-4 text-[#0E72ED]" /> Work Calendar &amp; KPI Targets
          </h2>
          <button
            type="submit"
            disabled={busy}
            className="btn-tactile inline-flex items-center gap-1.5 rounded-full bg-[#0E72ED] px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#2681F2]"
          >
            <Save className="h-4 w-4" /> Save Settings
          </button>
        </div>

        {savedMsg && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800">
            {savedMsg}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="text-xs font-bold text-slate-700">Organization Workweek</label>
            <select
              value={workweek}
              onChange={(e) => setWorkweek(e.target.value as any)}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
            >
              <option value="SUN_THU">Sunday – Thursday</option>
              <option value="MON_FRI">Monday – Friday</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-bold text-slate-700">Public Holidays (YYYY-MM-DD, comma separated)</label>
            <input
              value={holidaysRaw}
              onChange={(e) => setHolidaysRaw(e.target.value)}
              placeholder="e.g., 2026-12-25, 2027-01-01"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="text-xs font-bold text-slate-700">Google OAuth Client ID (for Login with Google)</label>
            <input
              value={googleClientId}
              onChange={(e) => setGoogleClientId(e.target.value)}
              placeholder="1234567890-xxxxx.apps.googleusercontent.com"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono focus:border-[#0E72ED] focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              Add <code>{window.location.origin}</code> as an Authorized JavaScript Origin in Google Cloud Console.
            </p>
          </div>
          <div>
            <label className="text-xs font-bold text-slate-700">Allowed Google Workspace Domain (Optional)</label>
            <input
              value={googleDomain}
              onChange={(e) => setGoogleDomain(e.target.value)}
              placeholder="e.g., coralbees.com (blank = any Google account)"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
            />
          </div>
        </div>

        <div className="rounded-2xl bg-[#f8f9fc] p-4 space-y-3">
          <div className="text-xs font-bold text-slate-800">
            Firewall-Proof Video Calls — WebRTC TURN Server (Optional)
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="text-[11px] font-bold text-slate-600">TURN URLs (comma separated)</label>
              <input
                value={turnUrls}
                onChange={(e) => setTurnUrls(e.target.value)}
                placeholder="turn:turn.yourdomain.com:3478"
                className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono focus:border-[#0E72ED] focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-slate-600">TURN Username</label>
              <input
                value={turnUser}
                onChange={(e) => setTurnUser(e.target.value)}
                placeholder="turn-user"
                className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-slate-600">TURN Credential / Password</label>
              <input
                type="password"
                value={turnCred}
                onChange={(e) => setTurnCred(e.target.value)}
                placeholder="••••••••"
                className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="rounded-2xl bg-[#f8f9fc] p-4 space-y-2">
          <div className="text-xs font-bold text-slate-800">
            AI Recording Summary — Gemini API Key (Optional)
          </div>
          <input
            type="password"
            value={geminiKey}
            onChange={(e) => setGeminiKey(e.target.value)}
            placeholder="AIza... (optional — built-in Smart Analyzer works automatically without a key)"
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono focus:border-[#0E72ED] focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div>
            <label className="text-[11px] font-bold text-slate-600">On-Time Closure (≥ %)</label>
            <input
              type="number"
              value={onTime}
              onChange={(e) => setOnTime(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold"
            />
          </div>
          <div>
            <label className="text-[11px] font-bold text-slate-600">Overdue Rate (&lt; %)</label>
            <input
              type="number"
              value={overdue}
              onChange={(e) => setOverdue(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold"
            />
          </div>
          <div>
            <label className="text-[11px] font-bold text-slate-600">Avg Days Overdue (&lt; d)</label>
            <input
              type="number"
              value={avgDays}
              onChange={(e) => setAvgDays(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold"
            />
          </div>
          <div>
            <label className="text-[11px] font-bold text-slate-600">Update Compliance (≥ %)</label>
            <input
              type="number"
              value={updateComp}
              onChange={(e) => setUpdateComp(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold"
            />
          </div>
          <div>
            <label className="text-[11px] font-bold text-slate-600">Verify Turnaround (≤ d)</label>
            <input
              type="number"
              value={verifyDays}
              onChange={(e) => setVerifyDays(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold"
            />
          </div>
        </div>
      </form>
    </div>
  );
}
