import { useEffect, useState } from 'react';
import { Building2, Check, Crown, Pencil, Plus, Save, Sliders, Trash2, UserPlus, X } from 'lucide-react';
import { api } from '../api';
import type { Department, OrgSettings, User } from '../types';
import { UserAvatar } from '../components/StatusBadges';

interface Props {
  currentUser: User;
  users: User[];
  departments: Department[];
  settings: OrgSettings;
  onUpdated: () => void;
}

export function OrgSettingsPage({ currentUser, users, departments, settings, onUpdated }: Props) {
  const isAdmin = currentUser.org_role === 'GM';
  const [workweek, setWorkweek] = useState<'SUN_THU' | 'MON_FRI'>(settings.workweek);
  const [holidaysRaw, setHolidaysRaw] = useState(settings.holidays.join(', '));
  const [googleClientId, setGoogleClientId] = useState(settings.google_client_id || '');
  const [googleDomain, setGoogleDomain] = useState(settings.google_allowed_domain || '');
  const [turnUrls, setTurnUrls] = useState(settings.turn_urls || '');
  const [turnUser, setTurnUser] = useState(settings.turn_username || '');
  const [turnCred, setTurnCred] = useState(settings.turn_credential || '');
  const [geminiKey, setGeminiKey] = useState(settings.gemini_api_key || '');
  const [waEnabled, setWaEnabled] = useState(Boolean(settings.whatsapp_enabled));
  const [waPhoneId, setWaPhoneId] = useState(settings.whatsapp_phone_number_id || '');
  const [waToken, setWaToken] = useState(settings.whatsapp_access_token || '');
  const [waCountryCode, setWaCountryCode] = useState(settings.whatsapp_default_country_code || '91');
  const [publicAppUrl, setPublicAppUrl] = useState(settings.public_app_url || '');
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
  const [uPhone, setUPhone] = useState('');

  // Inline Edit Member state
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editRole, setEditRole] = useState<'Board' | 'GM' | 'Coordinator' | 'HOD' | 'Member'>('Member');
  const [editDept, setEditDept] = useState('');
  const [editManager, setEditManager] = useState('');
  const [editPhone, setEditPhone] = useState('');

  useEffect(() => {
    if (!uDept && departments[0]?.id) {
      setUDept(departments[0].id);
    }
  }, [departments, uDept]);

  function startEditUser(u: User) {
    setEditingUserId(u.id);
    setEditName(u.name);
    setEditEmail(u.email);
    setEditTitle(u.title);
    setEditRole(u.org_role);
    setEditDept(u.department_id || '');
    setEditManager(u.manager_id || '');
    setEditPhone(u.phone || '');
    setErrMsg('');
  }

  async function handleSaveEditUser(userId: string) {
    if (!editName.trim() || !editEmail.trim()) return;
    setBusy(true);
    setErrMsg('');
    try {
      await api.patch(`/api/users/${userId}`, {
        name: editName,
        email: editEmail,
        title: editTitle || editRole,
        org_role: editRole,
        department_id: editDept || null,
        manager_id: editManager || null,
        phone: editPhone,
      });
      setEditingUserId(null);
      onUpdated();
    } catch (e: any) {
      setErrMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAssignHead(deptId: string, hodUserId: string) {
    setBusy(true);
    setErrMsg('');
    try {
      await api.patch(`/api/departments/${deptId}`, { hod_user_id: hodUserId || null });
      if (hodUserId) {
        await api.patch(`/api/users/${hodUserId}`, { org_role: 'HOD', department_id: deptId });
      }
      onUpdated();
    } catch (e: any) {
      setErrMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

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
        whatsapp_enabled: waEnabled,
        whatsapp_phone_number_id: waPhoneId,
        whatsapp_access_token: waToken,
        whatsapp_default_country_code: waCountryCode,
        public_app_url: publicAppUrl,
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
        phone: uPhone,
      });
      setUName('');
      setUEmail('');
      setUTitle('');
      setUPhone('');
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

      {!isAdmin && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-800">
          Read-only view: only the <strong>GM (Superadmin)</strong> can create or remove departments, assign/remove Heads &amp; Employees, or change workspace settings.
        </div>
      )}

      {/* Add Department + Add Member Forms */}
      {isAdmin && (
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
              <option value="GM">GM (Superadmin)</option>
              <option value="Coordinator">Coordinator / PMO</option>
              <option value="HOD">Department Head (HOD)</option>
              <option value="Member">Team Member</option>
            </select>
            <select
              value={uDept}
              onChange={(e) => {
                const nextDeptId = e.target.value;
                setUDept(nextDeptId);
                const selectedDept = departments.find((d) => d.id === nextDeptId);
                if (uRole === 'Member' && selectedDept?.hod_user_id) {
                  setUManager(selectedDept.hod_user_id);
                }
              }}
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
            <input
              value={uPhone}
              onChange={(e) => setUPhone(e.target.value)}
              placeholder="WhatsApp number (e.g., 9876543210)"
              className="col-span-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
            />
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
      )}

      {/* Departments & Members Directory */}
      <div className="rounded-[22px] border border-slate-100 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900">
            Departments &amp; Team ({departments.length} Departments · {users.length} Members)
          </h2>
          {isAdmin && (
            <span className="rounded-full bg-violet-50 px-3 py-1 text-[11px] font-bold text-violet-700">
              GM Superadmin Controls Enabled
            </span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {departments.map((d) => {
            const members = users.filter((u) => u.department_id === d.id);
            const head =
              (d.hod_user_id && users.find((u) => u.id === d.hod_user_id)) ||
              members.find((u) => u.org_role === 'HOD') ||
              null;
            const employees = members.filter((u) => u.id !== head?.id);

            const renderUserRow = (u: User, isHead: boolean) => {
              const mgr = users.find((m) => m.id === u.manager_id);
              if (editingUserId === u.id) {
                return (
                  <div key={u.id} className="rounded-xl border border-[#0E72ED]/30 bg-white p-2.5 shadow-xs space-y-2">
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        placeholder="Full name"
                        className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] focus:border-[#0E72ED] focus:outline-none"
                      />
                      <input
                        type="email"
                        value={editEmail}
                        onChange={(e) => setEditEmail(e.target.value)}
                        placeholder="Email"
                        className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] focus:border-[#0E72ED] focus:outline-none"
                      />
                      <input
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        placeholder="Title"
                        className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] focus:border-[#0E72ED] focus:outline-none"
                      />
                      <select
                        value={editRole}
                        onChange={(e) => setEditRole(e.target.value as any)}
                        className="rounded-lg border border-slate-200 px-2 py-1 text-[11px]"
                      >
                        <option value="Board">Board</option>
                        <option value="GM">GM (Superadmin)</option>
                        <option value="Coordinator">Coordinator</option>
                        <option value="HOD">Head (HOD)</option>
                        <option value="Member">Employee</option>
                      </select>
                      <select
                        value={editDept}
                        onChange={(e) => setEditDept(e.target.value)}
                        className="rounded-lg border border-slate-200 px-2 py-1 text-[11px]"
                      >
                        <option value="">No Department</option>
                        {departments.map((deptOpt) => (
                          <option key={deptOpt.id} value={deptOpt.id}>
                            {deptOpt.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={editManager}
                        onChange={(e) => setEditManager(e.target.value)}
                        className="rounded-lg border border-slate-200 px-2 py-1 text-[11px]"
                      >
                        <option value="">No Manager</option>
                        {users
                          .filter((m) => m.id !== u.id)
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              Mgr: {m.name}
                            </option>
                          ))}
                      </select>
                      <input
                        value={editPhone}
                        onChange={(e) => setEditPhone(e.target.value)}
                        placeholder="WhatsApp / phone (e.g., 9876543210)"
                        className="col-span-2 rounded-lg border border-slate-200 px-2 py-1 text-[11px] focus:border-[#0E72ED] focus:outline-none"
                      />
                    </div>
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingUserId(null)}
                        className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-600 hover:bg-slate-200"
                      >
                        <X className="h-3 w-3" /> Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy || !editName.trim() || !editEmail.trim()}
                        onClick={() => handleSaveEditUser(u.id)}
                        className="inline-flex items-center gap-1 rounded-full bg-[#0E72ED] px-2.5 py-1 text-[10px] font-bold text-white hover:bg-[#2681F2] disabled:opacity-50"
                      >
                        <Check className="h-3 w-3" /> Save
                      </button>
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={u.id}
                  className={`flex items-center gap-2.5 rounded-xl bg-white p-2.5 shadow-xs ${
                    isHead ? 'border border-amber-200/80' : ''
                  }`}
                >
                  <UserAvatar user={u} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-bold text-slate-900">{u.name}</div>
                    <div className="truncate text-[11px] text-slate-500">{u.title}</div>
                    <div className="truncate text-[10px] text-slate-400">{u.email}</div>
                    {u.phone && <div className="truncate text-[10px] text-emerald-600 font-semibold">WA: {u.phone}</div>}
                    {mgr && !isHead && <div className="text-[10px] text-slate-400">Manager: {mgr.name}</div>}
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      isHead ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-[#0E72ED]'
                    }`}
                  >
                    {isHead ? 'Head' : u.org_role}
                  </span>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => startEditUser(u)}
                      title="Edit member"
                      className="rounded p-1 text-slate-400 hover:bg-blue-50 hover:text-[#0E72ED]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {isAdmin && users.length > 1 && u.id !== currentUser.id && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm(`Remove ${u.name} (${u.org_role})? Any tasks or meeting records linked to them will be safely reassigned to you.`)) return;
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
            };

            return (
              <div key={d.id} className="rounded-2xl bg-[#f8f9fc] p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-slate-900">{d.name}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded-full bg-blue-50 px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#0E72ED]">
                      {d.code}
                    </span>
                    {isAdmin && (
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
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    <Crown className="h-3 w-3 text-amber-500" /> Department Head
                  </div>
                  {head ? (
                    renderUserRow(head, true)
                  ) : isAdmin ? (
                    <select
                      value=""
                      disabled={busy}
                      onChange={(e) => handleAssignHead(d.id, e.target.value)}
                      className="w-full rounded-xl border border-dashed border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-500 focus:border-[#0E72ED] focus:outline-none"
                    >
                      <option value="">Assign a Department Head…</option>
                      {members.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.title})
                        </option>
                      ))}
                      {users
                        .filter((u) => u.department_id !== d.id)
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} (Move to {d.code})
                          </option>
                        ))}
                    </select>
                  ) : (
                    <p className="text-xs text-slate-400">No head assigned yet.</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Employees ({employees.length})
                  </div>
                  {employees.length === 0 ? (
                    <p className="text-xs text-slate-400">No employees assigned yet.</p>
                  ) : (
                    <div className="space-y-2">{employees.map((u) => renderUserRow(u, false))}</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {isAdmin && users.some((u) => !u.department_id) && (
          <div className="mt-5 rounded-2xl border border-dashed border-slate-300 bg-[#f8f9fc] p-4 space-y-2.5">
            <div className="text-xs font-bold text-slate-700">
              Unassigned Team Members ({users.filter((u) => !u.department_id).length})
            </div>
            <p className="text-[11px] text-slate-400">
              Members whose department was removed. Use Edit to assign them to a department or Delete to remove them.
            </p>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              {users
                .filter((u) => !u.department_id)
                .map((u) => (
                  <div key={u.id} className="flex items-center gap-2.5 rounded-xl bg-white p-2.5 shadow-xs">
                    <UserAvatar user={u} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-bold text-slate-900">{u.name}</div>
                      <div className="truncate text-[10px] text-slate-400">{u.email}</div>
                    </div>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                      {u.org_role}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const firstDeptId = departments[0]?.id;
                        if (!firstDeptId) return;
                        await api.patch(`/api/users/${u.id}`, { department_id: firstDeptId });
                        onUpdated();
                      }}
                      title="Assign to first department"
                      className="rounded px-2 py-1 text-[10px] font-bold text-[#0E72ED] hover:bg-blue-50"
                    >
                      Assign
                    </button>
                    {u.id !== currentUser.id && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm(`Remove ${u.name}?`)) return;
                          await api.delete(`/api/users/${u.id}`);
                          onUpdated();
                        }}
                        title="Remove member"
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-[#ef4444]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>

      {/* Work Calendar & KPI Targets */}
      {isAdmin && (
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

        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-emerald-900">
                WhatsApp Meeting Join Notifications (Meta Cloud API — Optional)
              </div>
              <p className="text-[11px] text-emerald-700">
                Even without an API token, 1-click WhatsApp invite links work immediately when creating any meeting.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs font-bold text-emerald-900 cursor-pointer">
              <input
                type="checkbox"
                checked={waEnabled}
                onChange={(e) => setWaEnabled(e.target.checked)}
                className="h-4 w-4 accent-emerald-600"
              />
              Auto-Send Enabled
            </label>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="text-[11px] font-bold text-slate-600">Phone Number ID</label>
              <input
                value={waPhoneId}
                onChange={(e) => setWaPhoneId(e.target.value)}
                placeholder="e.g., 1042384928374"
                className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-slate-600">Meta Access Token</label>
              <input
                type="password"
                value={waToken}
                onChange={(e) => setWaToken(e.target.value)}
                placeholder="EAAG..."
                className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-slate-600">Default Country Code</label>
              <input
                value={waCountryCode}
                onChange={(e) => setWaCountryCode(e.target.value)}
                placeholder="91"
                className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-slate-600">Public App URL (for mobile links)</label>
              <input
                value={publicAppUrl}
                onChange={(e) => setPublicAppUrl(e.target.value)}
                placeholder="https://your-app.onrender.com"
                className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>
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
      )}
    </div>
  );
}
