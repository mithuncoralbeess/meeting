import { useState } from 'react';
import { Check, Copy, KeyRound, ShieldCheck, ShieldOff, X } from 'lucide-react';
import { api } from '../api';
import type { User } from '../types';

interface Props {
  currentUser: User;
  onClose: () => void;
  onUpdated: () => void;
}

export function SecurityModal({ currentUser, onClose, onUpdated }: Props) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [busy, setBusy] = useState(false);

  // 2FA state
  const [totpEnabled, setTotpEnabled] = useState(Boolean(currentUser.totp_enabled));
  const [setupData, setSetupData] = useState<{ secret: string; otpauthUri: string; backupCodes: string[] } | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [disableInput, setDisableInput] = useState('');
  const [tfaMsg, setTfaMsg] = useState('');
  const [tfaErr, setTfaErr] = useState('');
  const [copied, setCopied] = useState<string | null>(null);

  function copyText(text: string, label: string) {
    navigator.clipboard?.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(null), 1800);
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setPwErr('');
    setPwMsg('');
    try {
      await api.post('/api/auth/change-password', {
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setPwMsg('Password updated successfully!');
    } catch (err: any) {
      setPwErr(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleStart2fa() {
    setBusy(true);
    setTfaErr('');
    setTfaMsg('');
    try {
      const res = await api.post<{ secret: string; otpauthUri: string; backupCodes: string[] }>('/api/auth/2fa/setup');
      setSetupData(res);
    } catch (err: any) {
      setTfaErr(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleEnable2fa(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setTfaErr('');
    setTfaMsg('');
    try {
      await api.post('/api/auth/2fa/enable', { code: verifyCode });
      setTotpEnabled(true);
      setVerifyCode('');
      setTfaMsg('Two-factor authentication is now enabled! Save your recovery backup codes below.');
      onUpdated();
    } catch (err: any) {
      setTfaErr(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable2fa(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setTfaErr('');
    setTfaMsg('');
    try {
      const isSixDigits = /^\d{6}$/.test(disableInput.replace(/\s+/g, ''));
      await api.post('/api/auth/2fa/disable', isSixDigits ? { code: disableInput } : { password: disableInput });
      setTotpEnabled(false);
      setSetupData(null);
      setDisableInput('');
      setTfaMsg('Two-factor authentication has been turned off.');
      onUpdated();
    } catch (err: any) {
      setTfaErr(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-[26px] bg-white p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-extrabold text-slate-900">
              <ShieldCheck className="h-5 w-5 text-[#0E72ED]" /> Account Security &amp; 2FA
            </h2>
            <p className="text-xs text-slate-500">{currentUser.email}</p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Change Password */}
        <form onSubmit={handleChangePassword} className="rounded-2xl border border-slate-100 bg-[#f8f9fc] p-4 space-y-3">
          <h3 className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-700">
            <KeyRound className="h-3.5 w-3.5 text-[#0E72ED]" /> Change Password
          </h3>
          {pwErr && <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-600">{pwErr}</div>}
          {pwMsg && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">{pwMsg}</div>}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Current password"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
            />
            <input
              type="password"
              required
              minLength={6}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="New password (min 6 chars)"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={busy || newPassword.length < 6}
            className="btn-tactile rounded-full bg-[#0E72ED] px-4 py-2 text-xs font-bold text-white hover:bg-[#2681F2] disabled:opacity-50"
          >
            Update Password
          </button>
        </form>

        {/* Authenticator App 2FA (TOTP) */}
        <div className="rounded-2xl border border-slate-100 bg-[#f8f9fc] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-700">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> Two-Factor Authentication (TOTP)
            </h3>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                totpEnabled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
              }`}
            >
              {totpEnabled ? 'Enabled' : 'Off'}
            </span>
          </div>

          {tfaErr && <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-600">{tfaErr}</div>}
          {tfaMsg && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">{tfaMsg}</div>}

          {!totpEnabled && !setupData && (
            <div className="space-y-2.5">
              <p className="text-xs text-slate-500">
                Protect your account with Google Authenticator, Microsoft Authenticator, or Authy.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={handleStart2fa}
                className="btn-tactile rounded-full bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                Set Up Authenticator App
              </button>
            </div>
          )}

          {setupData && (
            <div className="space-y-3">
              <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
                <div className="text-[11px] font-bold text-slate-600">1. Add this key in your Authenticator app:</div>
                <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                  <code className="break-all font-mono text-xs font-bold text-slate-900">{setupData.secret}</code>
                  <button
                    type="button"
                    onClick={() => copyText(setupData.secret, 'secret')}
                    className="shrink-0 inline-flex items-center gap-1 text-[11px] font-bold text-[#0E72ED]"
                  >
                    {copied === 'secret' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied === 'secret' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <a
                  href={setupData.otpauthUri}
                  className="inline-block text-[11px] font-bold text-[#0E72ED] hover:underline"
                >
                  Open directly in Authenticator app →
                </a>
              </div>

              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-amber-900">One-Time Backup Recovery Codes</span>
                  <button
                    type="button"
                    onClick={() => copyText(setupData.backupCodes.join('\n'), 'backup')}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800"
                  >
                    {copied === 'backup' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copied === 'backup' ? 'Copied' : 'Copy All'}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] font-bold text-amber-950">
                  {setupData.backupCodes.map((c) => (
                    <span key={c} className="rounded bg-white/80 px-2 py-1 text-center">{c}</span>
                  ))}
                </div>
              </div>

              {!totpEnabled && (
                <form onSubmit={handleEnable2fa} className="flex items-center gap-2">
                  <input
                    required
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value)}
                    placeholder="Enter 6-digit code"
                    maxLength={6}
                    className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs tracking-widest focus:border-emerald-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={busy || verifyCode.trim().length < 6}
                    className="btn-tactile rounded-full bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Verify &amp; Enable
                  </button>
                </form>
              )}
            </div>
          )}

          {totpEnabled && (
            <form onSubmit={handleDisable2fa} className="flex items-center gap-2 pt-1">
              <input
                type="password"
                required
                value={disableInput}
                onChange={(e) => setDisableInput(e.target.value)}
                placeholder="Password or 6-digit code to disable"
                className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-rose-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy || !disableInput.trim()}
                className="btn-tactile inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-600 hover:bg-rose-100 disabled:opacity-50"
              >
                <ShieldOff className="h-3.5 w-3.5" /> Disable
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
