import { useCallback, useEffect, useState } from 'react';
import {
  BellRing,
  Building2,
  CheckSquare,
  Home,
  LogOut,
  Mail,
  ShieldCheck,
  Users,
  Video,
} from 'lucide-react';
import { api } from './api';
import type { BootstrapData, Meeting } from './types';
import { usePageSeo } from './hooks/usePageSeo';
import { UserAvatar } from './components/StatusBadges';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { PersistentAlertDrawer } from './components/PersistentAlertDrawer';
import { ActionDetailModal } from './components/ActionDetailModal';
import { SecurityModal } from './components/SecurityModal';
import { DashboardPage } from './pages/DashboardPage';
import { MeetingsPage } from './pages/MeetingsPage';
import { ActionsPage } from './pages/ActionsPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { AutomationPage } from './pages/AutomationPage';
import { OrgSettingsPage } from './pages/OrgSettingsPage';

type NavTab = 'dashboard' | 'meetings' | 'actions' | 'approvals' | 'automation' | 'settings';

const PAGE_SEO: Record<NavTab, { title: string; description: string }> = {
  dashboard: {
    title: 'Team Scoreboard & KPIs | MeetGov',
    description:
      'Live governance KPIs, team XP leaderboard, on-time closure rate, overdue rescues, and action accountability across all 4 meeting layers.',
  },
  meetings: {
    title: '4-Layer Video Meetings & Recaps | MeetGov',
    description:
      'Host Zoom-style video calls across Board, All-HODs, 1-on-1, and Team meetings with manual call recording, live notes, and tasks saved under each meeting.',
  },
  actions: {
    title: 'Action Points & Quests Registry | MeetGov',
    description:
      'Track single-owner action points from meetings, audits, committees, and directives with immutable progress logs and proof-gated closure.',
  },
  approvals: {
    title: 'Approvals, Verification & Escalations | MeetGov',
    description:
      'Coordinator completion verification queue, Line Manager deadline extension approvals, blocked item resolutions, and Level 2–3 escalations.',
  },
  automation: {
    title: 'Automated Reminders & Sunday Digest | MeetGov',
    description:
      'Daily 07:00 SLA checks, Level 0–3 overdue escalation ladder, assignment emails, and automated Sunday governance summary digests.',
  },
  settings: {
    title: 'Organization Hierarchy & Work Calendar | MeetGov',
    description:
      'Manage 4-layer departments, reporting managers, organization workweek, public holidays, and quarterly governance KPI targets.',
  },
};

export default function App() {
  const [boot, setBoot] = useState<BootstrapData | null>(null);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [nav, setNav] = useState<NavTab>(() => {
    const view = new URLSearchParams(window.location.search).get('view') as NavTab | null;
    return view && view in PAGE_SEO ? view : 'meetings';
  });
  const [initialMeetingId] = useState<string | null>(() => {
    const p = new URLSearchParams(window.location.search);
    return p.get('meeting');
  });

  usePageSeo(PAGE_SEO[nav]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  const [selectedActionId, setSelectedActionId] = useState<string | null>(null);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);
  const [loadError, setLoadError] = useState('');

  // First-time workspace setup state (zero dummy data)
  const [setupOrg, setSetupOrg] = useState('');
  const [setupDept, setSetupDept] = useState('Management');
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupTitle, setSetupTitle] = useState('Meeting Coordinator');
  const [setupRole, setSetupRole] = useState<'Board' | 'GM' | 'Coordinator' | 'HOD' | 'Member'>('GM');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupWorkweek, setSetupWorkweek] = useState<'SUN_THU' | 'MON_FRI'>('SUN_THU');
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupErr, setSetupErr] = useState('');

  // Standard email/password Sign In, Sign Up, Forgot/Reset Password & 2FA state
  const [authMode, setAuthMode] = useState<'login' | 'signup' | 'forgot' | 'reset' | '2fa'>(() =>
    new URLSearchParams(window.location.search).get('reset_token') ? 'reset' : 'login'
  );
  const [resetToken] = useState(() => new URLSearchParams(window.location.search).get('reset_token') || '');
  const [tfaChallenge, setTfaChallenge] = useState('');
  const [tfaCode, setTfaCode] = useState('');
  const [loginInfo, setLoginInfo] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [signupName, setSignupName] = useState('');
  const [signupTitle, setSignupTitle] = useState('');
  const [signupPhone, setSignupPhone] = useState('');
  const [signupDeptId, setSignupDeptId] = useState('');
  const [publicDepts, setPublicDepts] = useState<{ id: string; name: string }[]>([]);
  const [loginErr, setLoginErr] = useState(() => {
    const err = new URLSearchParams(window.location.search).get('sso_error');
    if (err) {
      const url = new URL(window.location.href);
      url.searchParams.delete('sso_error');
      window.history.replaceState({}, '', url.pathname + url.search);
    }
    return err || '';
  });
  const [loginBusy, setLoginBusy] = useState(false);

  useEffect(() => {
    if (boot?.needsAuth && authMode === 'signup' && publicDepts.length === 0) {
      api
        .get<{ departments?: { id: string; name: string }[] }>('/api/auth/config')
        .then((res) => {
          const list = res.departments || [];
          setPublicDepts(list);
          if (!signupDeptId && list[0]?.id) setSignupDeptId(list[0].id);
        })
        .catch(() => {});
    }
  }, [boot?.needsAuth, authMode, publicDepts.length, signupDeptId]);

  const refreshAll = useCallback(async () => {
    try {
      const b = await api.get<BootstrapData>('/api/bootstrap');
      setBoot(b);
      if (!b.needsSetup && !b.needsAuth) {
        const m = await api.get<{ meetings: Meeting[] }>('/api/meetings');
        setMeetings(m.meetings);
      } else {
        setMeetings([]);
      }
      setLoadError('');
    } catch (e: any) {
      setLoadError(e.message || 'Could not reach backend API');
    }
  }, []);

  useEffect(() => {
    refreshAll();
  }, [refreshAll, refreshKey]);

  function bump() {
    setRefreshKey((k) => k + 1);
  }

  async function handleRoleSwitch(userId: string) {
    try {
      await api.post('/api/auth/switch', { user_id: userId });
      setRoleMenuOpen(false);
      bump();
    } catch (e: any) {
      window.alert(e.message);
    }
  }

  async function handleSignOut() {
    await api.post('/api/auth/logout').catch(() => {});
    setRoleMenuOpen(false);
    setSelectedActionId(null);
    setDrawerOpen(false);
    bump();
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f3f5fa] p-6">
        <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-md text-center space-y-3">
          <h1 className="text-lg font-bold text-rose-600">Unable to connect to MeetGov API</h1>
          <p className="text-xs text-slate-600">{loadError}</p>
          <button
            onClick={bump}
            className="rounded-full bg-[#0E72ED] px-5 py-2 text-xs font-bold text-white hover:bg-[#2681F2]"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (!boot) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f3f5fa] text-sm font-medium text-slate-500">
        Loading MeetGov...
      </div>
    );
  }

  // First-Run Clean Workspace Setup (Zero Dummy Data)
  if (boot.needsSetup) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f6fc] p-6">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setSetupBusy(true);
            setSetupErr('');
            try {
              await api.post('/api/setup', {
                org_name: setupOrg,
                department_name: setupDept,
                name: setupName,
                email: setupEmail,
                title: setupTitle,
                org_role: setupRole,
                password: setupPassword,
                workweek: setupWorkweek,
              });
              bump();
            } catch (err: any) {
              setSetupErr(err.message);
            } finally {
              setSetupBusy(false);
            }
          }}
          className="w-full max-w-xl rounded-[28px] bg-white p-8 shadow-[0_12px_40px_rgba(15,23,42,0.06)] space-y-5"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0E72ED] text-white">
              <Users className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold text-slate-900">Set Up Your Workspace</h1>
              <p className="text-xs text-slate-500">
                Start fresh with your real organization and account—zero dummy data.
              </p>
            </div>
          </div>

          {setupErr && (
            <div className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-[#ef4444]">
              {setupErr}
            </div>
          )}

          {/* Option 1: Instant Google Sign-In */}
          <div className="space-y-3">
            <GoogleSignInButton
              googleClientId={boot.googleClientId || ''}
              orgNameHint={setupOrg}
              onSuccess={() => bump()}
              onError={(msg) => setSetupErr(msg)}
              onClientIdSaved={bump}
            />
            <div className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <span className="h-px flex-1 bg-slate-200" />
              or set up with email
              <span className="h-px flex-1 bg-slate-200" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="text-xs font-bold text-slate-700">Organization Name</label>
              <input
                required
                value={setupOrg}
                onChange={(e) => setSetupOrg(e.target.value)}
                placeholder="e.g., CoralBees"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700">First Department</label>
              <input
                required
                value={setupDept}
                onChange={(e) => setSetupDept(e.target.value)}
                placeholder="e.g., Management"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="text-xs font-bold text-slate-700">Your Full Name</label>
              <input
                required
                value={setupName}
                onChange={(e) => setSetupName(e.target.value)}
                placeholder="Your name"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700">Email Address</label>
              <input
                type="email"
                required
                value={setupEmail}
                onChange={(e) => setSetupEmail(e.target.value)}
                placeholder="you@company.com"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="text-xs font-bold text-slate-700">Role</label>
              <select
                value={setupRole}
                onChange={(e) => setSetupRole(e.target.value as any)}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-xs"
              >
                <option value="Coordinator">Coordinator / Admin</option>
                <option value="GM">General Manager</option>
                <option value="Board">Board / Executive</option>
                <option value="HOD">Department Head</option>
                <option value="Member">Team Member</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700">Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={setupPassword}
                onChange={(e) => setSetupPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700">Workweek</label>
              <select
                value={setupWorkweek}
                onChange={(e) => setSetupWorkweek(e.target.value as any)}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-xs"
              >
                <option value="SUN_THU">Sun – Thu</option>
                <option value="MON_FRI">Mon – Fri</option>
              </select>
            </div>
          </div>

          <div>
            <label className="text-xs font-bold text-slate-700">Job Title</label>
            <input
              value={setupTitle}
              onChange={(e) => setSetupTitle(e.target.value)}
              placeholder="e.g., General Manager / PMO Coordinator"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={setupBusy}
            className="btn-tactile w-full rounded-full bg-[#0E72ED] py-3 text-sm font-bold text-white shadow-md hover:bg-[#2681F2] disabled:opacity-50"
          >
            {setupBusy ? 'Creating Workspace...' : 'Create Workspace & Start'}
          </button>
        </form>
      </div>
    );
  }

  // Sign-In / Sign-Up / Reset / 2FA Screen
  if (boot.needsAuth) {
    const isSignup = authMode === 'signup';
    const isForgot = authMode === 'forgot';
    const isReset = authMode === 'reset';
    const is2fa = authMode === '2fa';
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f6fc] p-6">
        <div className="w-full max-w-md rounded-[28px] bg-white p-8 shadow-[0_12px_40px_rgba(15,23,42,0.06)] space-y-5">
          <div className="text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0E72ED] text-white">
              <Users className="h-6 w-6" />
            </div>
            <h1 className="mt-3 text-xl font-extrabold text-slate-900">
              {is2fa
                ? 'Two-Factor Verification'
                : isReset
                ? 'Set a New Password'
                : isForgot
                ? 'Reset your password'
                : isSignup
                ? `Create your ${boot.settings?.org_name || 'MeetGov'} account`
                : `Sign in to ${boot.settings?.org_name || 'MeetGov'}`}
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              {is2fa
                ? 'Enter the 6-digit code from your Authenticator app or a backup code.'
                : isReset
                ? 'Choose a strong password (at least 6 characters).'
                : isForgot
                ? 'Enter your account email to receive a password reset link.'
                : isSignup
                ? 'Join your department workspace to attend meetings and track tasks.'
                : 'Continue with Google or sign in with your work email and password.'}
            </p>
          </div>

          {loginErr && (
            <div className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-[#ef4444]">
              {loginErr}
            </div>
          )}
          {loginInfo && (
            <div className="rounded-xl bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-700 break-all">
              {loginInfo}
            </div>
          )}

          {authMode === 'login' && (
            <div className="space-y-2.5">
              <GoogleSignInButton
                googleClientId={boot.googleClientId || ''}
                onSuccess={() => bump()}
                onError={(msg) => setLoginErr(msg)}
                onClientIdSaved={bump}
              />

              {boot.sso?.microsoft_enabled && (
                <a
                  href="/api/auth/sso/microsoft/start"
                  className="btn-tactile flex w-full items-center justify-center gap-3 rounded-full border border-slate-200 bg-white px-5 py-2.5 text-xs font-bold text-slate-700 shadow-xs hover:bg-slate-50"
                >
                  <svg className="h-4 w-4" viewBox="0 0 21 21" aria-hidden="true">
                    <rect x="1" y="1" width="9" height="9" fill="#f25022" />
                    <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
                    <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
                    <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
                  </svg>
                  Continue with Microsoft 365
                </a>
              )}

              {boot.sso?.oidc_enabled && (
                <a
                  href="/api/auth/sso/oidc/start"
                  className="btn-tactile flex w-full items-center justify-center gap-2.5 rounded-full border border-slate-200 bg-slate-900 px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-slate-800"
                >
                  <ShieldCheck className="h-4 w-4" />
                  Continue with {boot.sso.oidc_label || 'Company SSO'}
                </a>
              )}

              <div className="flex items-center gap-3 pt-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <span className="h-px flex-1 bg-slate-200" />
                or sign in with email
                <span className="h-px flex-1 bg-slate-200" />
              </div>
            </div>
          )}

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setLoginBusy(true);
              setLoginErr('');
              setLoginInfo('');
              try {
                if (is2fa) {
                  await api.post('/api/auth/2fa/verify', { challengeToken: tfaChallenge, code: tfaCode });
                  setTfaCode('');
                  setTfaChallenge('');
                  setAuthMode('login');
                  bump();
                } else if (isReset) {
                  const res = await api.post<{ message: string }>('/api/auth/reset-password', {
                    token: resetToken,
                    new_password: loginPassword,
                  });
                  setLoginPassword('');
                  setLoginInfo(res.message);
                  window.history.replaceState({}, '', '/');
                  setAuthMode('login');
                } else if (isForgot) {
                  const res = await api.post<{ message: string; dev_reset_url?: string }>('/api/auth/forgot-password', {
                    email: loginEmail,
                  });
                  setLoginInfo(res.dev_reset_url ? `${res.message} Dev link: ${res.dev_reset_url}` : res.message);
                } else if (isSignup) {
                  await api.post('/api/auth/signup', {
                    name: signupName,
                    email: loginEmail,
                    password: loginPassword,
                    title: signupTitle,
                    phone: signupPhone,
                    department_id: signupDeptId,
                  });
                  setSignupName('');
                  setSignupTitle('');
                  setSignupPhone('');
                  setLoginPassword('');
                  bump();
                } else {
                  const res = await api.post<{ requires2FA?: boolean; challengeToken?: string }>('/api/auth/login', {
                    email: loginEmail,
                    password: loginPassword,
                  });
                  setLoginPassword('');
                  if (res?.requires2FA && res.challengeToken) {
                    setTfaChallenge(res.challengeToken);
                    setAuthMode('2fa');
                  } else {
                    bump();
                  }
                }
              } catch (err: any) {
                setLoginErr(err.message);
              } finally {
                setLoginBusy(false);
              }
            }}
            className="space-y-3.5"
          >
            {is2fa && (
              <div>
                <label className="text-xs font-bold text-slate-700">Authenticator or Backup Code</label>
                <input
                  required
                  value={tfaCode}
                  onChange={(e) => setTfaCode(e.target.value)}
                  placeholder="123456 or ABCD-1234"
                  autoFocus
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-center font-mono text-sm tracking-widest focus:border-[#0E72ED] focus:outline-none"
                />
              </div>
            )}
            {isSignup && (
              <div>
                <label className="text-xs font-bold text-slate-700">Full Name</label>
                <input
                  required
                  value={signupName}
                  onChange={(e) => setSignupName(e.target.value)}
                  placeholder="Your full name"
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
                />
              </div>
            )}
            {!is2fa && !isReset && (
              <div>
                <label className="text-xs font-bold text-slate-700">Email Address</label>
                <input
                  type="email"
                  required
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
                />
              </div>
            )}
            {!is2fa && !isForgot && (
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-700">
                    {isReset ? 'New Password' : 'Password'}
                  </label>
                  {authMode === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode('forgot');
                        setLoginErr('');
                        setLoginInfo('');
                      }}
                      className="text-[11px] font-bold text-[#0E72ED] hover:underline"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  required={isSignup || isReset}
                  minLength={isSignup || isReset ? 6 : undefined}
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder={isSignup || isReset ? 'At least 6 characters' : 'Enter your password'}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
                />
              </div>
            )}
            {isSignup && (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-bold text-slate-700">Department</label>
                    <select
                      value={signupDeptId}
                      onChange={(e) => setSignupDeptId(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
                    >
                      <option value="">Select department…</option>
                      {publicDepts.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-700">Job Title (Optional)</label>
                    <input
                      value={signupTitle}
                      onChange={(e) => setSignupTitle(e.target.value)}
                      placeholder="e.g., Executive"
                      className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-700">WhatsApp Number (Optional)</label>
                  <input
                    value={signupPhone}
                    onChange={(e) => setSignupPhone(e.target.value)}
                    placeholder="e.g., 9876543210"
                    className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs focus:border-[#0E72ED] focus:outline-none"
                  />
                </div>
              </>
            )}
            <button
              type="submit"
              disabled={loginBusy}
              className="btn-tactile w-full rounded-full bg-[#0E72ED] py-3 text-sm font-bold text-white shadow-md hover:bg-[#2681F2] disabled:opacity-50"
            >
              {loginBusy
                ? 'Please wait...'
                : is2fa
                ? 'Verify & Sign In'
                : isReset
                ? 'Save New Password'
                : isForgot
                ? 'Send Reset Link'
                : isSignup
                ? 'Create Account'
                : 'Sign In'}
            </button>
          </form>

          <div className="border-t border-slate-100 pt-4 text-center text-xs text-slate-500">
            {authMode !== 'login' ? (
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setLoginErr('');
                  setLoginInfo('');
                }}
                className="font-bold text-[#0E72ED] hover:underline"
              >
                ← Back to Sign in
              </button>
            ) : (
              <>
                Don&apos;t have an account?{' '}
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('signup');
                    setLoginErr('');
                    setLoginInfo('');
                  }}
                  className="font-bold text-[#0E72ED] hover:underline"
                >
                  Sign up
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  const { currentUser, users, departments, settings, kpis, myPersistentAlerts, pendingApprovalsCount } = boot;
  const redAlerts = myPersistentAlerts.filter((a) => a.color_state === 'Red').length;
  const amberAlerts = myPersistentAlerts.filter((a) => a.color_state === 'Amber').length;
  const greyAlerts = myPersistentAlerts.filter((a) => a.color_state === 'Grey').length;
  const liveCallsCount = meetings.filter((m) => m.status === 'In Progress').length;

  const navItems: { id: NavTab; label: string; icon: any; dot?: boolean; count?: number }[] = [
    { id: 'dashboard', label: 'KPI Dashboard', icon: Home },
    { id: 'meetings', label: 'Video Meetings', icon: Video, dot: liveCallsCount > 0 },
    { id: 'actions', label: 'Action Points', icon: CheckSquare, count: kpis.counts.open },
    { id: 'approvals', label: 'Approvals & Escalations', icon: ShieldCheck, dot: pendingApprovalsCount > 0 },
    { id: 'automation', label: 'Automation & Emails', icon: Mail },
    { id: 'settings', label: 'Org & Settings', icon: Building2 },
  ];

  return (
    <div className="flex min-h-screen gap-4 bg-[#f3f5fa] p-3.5 text-slate-900">
      {/* Slim Floating White Left Icon Rail (Reference Style) */}
      <aside className="sticky top-3.5 flex h-[calc(100vh-28px)] w-[74px] shrink-0 flex-col items-center justify-between rounded-[24px] bg-white py-5 shadow-[0_4px_24px_rgba(15,23,42,0.04)]">
        {/* Brand Icon */}
        <button
          onClick={() => setNav('meetings')}
          title={`MeetGov · ${settings.org_name}`}
          className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-50 text-[#2563eb] transition hover:bg-blue-100"
        >
          <Users className="h-6 w-6 stroke-[2.3]" />
        </button>

        {/* Centered Nav Icons */}
        <nav className="flex w-full flex-col items-center gap-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = nav === item.id;
            return (
              <div key={item.id} className="relative flex w-full items-center justify-center">
                <button
                  onClick={() => setNav(item.id)}
                  title={item.label}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  className={`relative flex h-11 w-11 items-center justify-center rounded-2xl transition ${
                    active
                      ? 'bg-blue-50 text-[#2563eb]'
                      : 'text-slate-400 hover:bg-slate-50 hover:text-slate-600'
                  }`}
                >
                  <Icon className="h-[22px] w-[22px]" />
                  {item.dot && (
                    <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-[#ef4444] ring-2 ring-white" />
                  )}
                </button>
                {active && (
                  <span className="absolute right-0 h-7 w-[3px] rounded-l-full bg-[#2563eb]" />
                )}
              </div>
            );
          })}
        </nav>

        {/* Bottom Circular User Avatar + Role Switcher Popover */}
        <div className="relative">
          <button
            onClick={() => setRoleMenuOpen((v) => !v)}
            title={`${currentUser.name} (${currentUser.title}) — Click to switch role`}
            className="rounded-full ring-2 ring-blue-100 transition hover:ring-[#2563eb]"
          >
            <UserAvatar user={currentUser} size="md" />
          </button>

          {roleMenuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setRoleMenuOpen(false)} />
              <div className="absolute bottom-0 left-16 z-50 w-72 rounded-2xl border border-slate-100 bg-white p-3.5 shadow-2xl">
                <div className="mb-2 border-b border-slate-100 pb-2.5">
                  <div className="text-xs font-bold text-slate-900">{currentUser.name}</div>
                  <div className="text-[11px] text-[#2563eb] font-medium">{currentUser.title}</div>
                  {currentUser.department_name && (
                    <div className="text-[10px] text-slate-400">{currentUser.department_name}</div>
                  )}
                </div>
                {['Board', 'GM', 'Coordinator'].includes(currentUser.org_role) && (
                  <>
                    <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Switch Active User / Role
                    </div>
                    <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
                      {users.map((u) => (
                        <button
                          key={u.id}
                          onClick={() => handleRoleSwitch(u.id)}
                          className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition ${
                            u.id === currentUser.id
                              ? 'bg-blue-50 text-[#2563eb] font-bold'
                              : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <UserAvatar user={u} size="xs" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate">{u.name}</div>
                            <div className="truncate text-[10px] text-slate-400">{u.title}</div>
                          </div>
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[9px] font-bold text-slate-600">
                            {u.org_role}
                          </span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <div className="mt-2.5 space-y-1.5 border-t border-slate-100 pt-2">
                  <button
                    onClick={() => {
                      setRoleMenuOpen(false);
                      setSecurityOpen(true);
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-50 py-2 text-xs font-bold text-[#0E72ED] hover:bg-blue-100"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" /> Security &amp; 2FA
                  </button>
                  {installPrompt && (
                    <button
                      onClick={async () => {
                        setRoleMenuOpen(false);
                        installPrompt.prompt();
                        await installPrompt.userChoice.catch(() => {});
                        setInstallPrompt(null);
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-50 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
                    >
                      Install MeetGov App
                    </button>
                  )}
                  <button
                    onClick={handleSignOut}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-rose-50 py-2 text-xs font-bold text-[#ef4444] hover:bg-rose-100"
                  >
                    <LogOut className="h-3.5 w-3.5" /> Sign Out
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </aside>

      {/* Main Floating Content Area */}
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {/* Clean Gamified Top Header (Sidebar Unchanged!) */}
        <header className="sticky top-3.5 z-30 flex flex-wrap items-center justify-between gap-3 rounded-[22px] bg-white/95 px-6 py-3 shadow-[0_4px_20px_rgba(15,23,42,0.03)] backdrop-blur-sm">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-sm font-extrabold tracking-tight text-slate-900">{settings.org_name}</span>
            <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-extrabold text-amber-700">
              {kpis.counts.closed * 120 + kpis.counts.open * 30} Team XP
            </span>
            <span className="hidden sm:inline-flex rounded-full bg-blue-50 px-3 py-1 text-xs font-bold text-[#0E72ED]">
              {kpis.update_compliance.value}% Streak
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setRoleMenuOpen((v) => !v)}
              className="btn-tactile hidden md:inline-flex items-center gap-2 rounded-full bg-[#f3f5fa] px-3.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-blue-50"
            >
              <UserAvatar user={currentUser} size="xs" />
              <span>{currentUser.name}</span>
              <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-extrabold text-[#2563eb]">
                {currentUser.org_role}
              </span>
            </button>

            <button
              onClick={() => setDrawerOpen(true)}
              className={`btn-tactile inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-extrabold shadow-sm transition ${
                redAlerts > 0
                  ? 'bg-[#ef4444] text-white hover:bg-rose-600'
                  : myPersistentAlerts.length > 0
                  ? 'bg-[#0E72ED] text-white hover:bg-[#2681F2]'
                  : 'bg-emerald-500 text-white hover:bg-emerald-600'
              }`}
            >
              <BellRing className={`h-4 w-4 ${redAlerts > 0 ? 'animate-bounce' : ''}`} />
              <span>My Quests ({myPersistentAlerts.length})</span>
              {redAlerts > 0 && (
                <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px]">{redAlerts} urgent</span>
              )}
              {amberAlerts > 0 && redAlerts === 0 && (
                <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px]">{amberAlerts} soon</span>
              )}
              {greyAlerts > 0 && redAlerts === 0 && amberAlerts === 0 && (
                <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px]">{greyAlerts} check</span>
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 w-full rounded-[24px] bg-white p-6 shadow-[0_4px_24px_rgba(15,23,42,0.04)]">
          {nav === 'dashboard' && (
            <DashboardPage
              departments={departments}
              refreshKey={refreshKey}
              onSelectAction={(id) => setSelectedActionId(id)}
            />
          )}
          {nav === 'meetings' && (
            <MeetingsPage
              currentUser={currentUser}
              users={users}
              departments={departments}
              refreshKey={refreshKey}
              initialMeetingId={initialMeetingId}
              onChanged={bump}
              onSelectAction={(id) => setSelectedActionId(id)}
            />
          )}
          {nav === 'actions' && (
            <ActionsPage
              users={users}
              meetings={meetings}
              refreshKey={refreshKey}
              onChanged={bump}
              onSelectAction={(id) => setSelectedActionId(id)}
            />
          )}
          {nav === 'approvals' && (
            <ApprovalsPage
              currentUser={currentUser}
              refreshKey={refreshKey}
              onChanged={bump}
              onSelectAction={(id) => setSelectedActionId(id)}
            />
          )}
          {nav === 'automation' && (
            <AutomationPage
              refreshKey={refreshKey}
              onSelectAction={(id) => setSelectedActionId(id)}
            />
          )}
          {nav === 'settings' && (
            <OrgSettingsPage
              currentUser={currentUser}
              users={users}
              departments={departments}
              settings={settings}
              onUpdated={bump}
            />
          )}
        </main>
      </div>

      <PersistentAlertDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        alerts={myPersistentAlerts}
        onSelectAction={(id) => setSelectedActionId(id)}
      />

      <ActionDetailModal
        actionId={selectedActionId}
        currentUser={currentUser}
        users={users}
        meetings={meetings}
        onClose={() => setSelectedActionId(null)}
        onUpdated={bump}
        onSelectAction={(id) => setSelectedActionId(id)}
      />

      {securityOpen && (
        <SecurityModal
          currentUser={currentUser}
          onClose={() => setSecurityOpen(false)}
          onUpdated={bump}
        />
      )}
    </div>
  );
}
