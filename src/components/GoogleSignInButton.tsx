import { useEffect, useRef, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { api } from '../api';
import type { User } from '../types';

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (resp: { credential?: string }) => void;
          }) => void;
          renderButton: (
            el: HTMLElement,
            options: {
              theme?: 'outline' | 'filled_blue' | 'filled_black';
              size?: 'large' | 'medium' | 'small';
              shape?: 'rectangular' | 'pill' | 'circle' | 'square';
              text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
              width?: number;
            }
          ) => void;
        };
      };
    };
  }
}

interface Props {
  googleClientId: string;
  orgNameHint?: string;
  onSuccess: (user: User) => void;
  onError: (msg: string) => void;
  onClientIdSaved: () => void;
}

export function GoogleSignInButton({
  googleClientId,
  orgNameHint,
  onSuccess,
  onError,
  onClientIdSaved,
}: Props) {
  const btnRef = useRef<HTMLDivElement | null>(null);
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [clientIdInput, setClientIdInput] = useState(googleClientId || '');
  const [domainInput, setDomainInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [copiedOrigin, setCopiedOrigin] = useState(false);

  useEffect(() => {
    setClientIdInput(googleClientId || '');
  }, [googleClientId]);

  useEffect(() => {
    if (!googleClientId || !btnRef.current) return;

    const initGoogle = () => {
      if (!window.google?.accounts?.id || !btnRef.current) return;
      btnRef.current.innerHTML = '';
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async (resp) => {
          if (!resp.credential) {
            onError('Google sign-in did not return a valid token.');
            return;
          }
          try {
            const res = await api.post<{ user: User }>('/api/auth/google', {
              credential: resp.credential,
              org_name: orgNameHint,
            });
            onSuccess(res.user);
          } catch (err: any) {
            onError(err.message || 'Google sign-in failed.');
          }
        },
      });
      window.google.accounts.id.renderButton(btnRef.current, {
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text: 'continue_with',
        width: 360,
      });
    };

    if (window.google?.accounts?.id) {
      initGoogle();
      return;
    }

    const existingScript = document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
    if (existingScript) {
      existingScript.addEventListener('load', initGoogle);
      return () => existingScript.removeEventListener('load', initGoogle);
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = initGoogle;
    script.onerror = () => onError('Could not load Google Sign-In script. Check internet access.');
    document.head.appendChild(script);
  }, [googleClientId, orgNameHint, onSuccess, onError]);

  async function saveGoogleClientId(e: React.FormEvent) {
    e.preventDefault();
    if (!clientIdInput.trim()) return;
    setSaving(true);
    try {
      await api.post('/api/auth/google-config', {
        google_client_id: clientIdInput.trim(),
        google_allowed_domain: domainInput.trim(),
      });
      setShowConfigModal(false);
      onClientIdSaved();
    } catch (err: any) {
      onError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="w-full">
      {googleClientId ? (
        <div className="flex flex-col items-center gap-1.5">
          <div ref={btnRef} className="flex justify-center" />
          <button
            type="button"
            onClick={() => setShowConfigModal(true)}
            className="text-[11px] font-medium text-slate-400 hover:text-[#0E72ED]"
          >
            Update Google Client ID
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setShowConfigModal(true)}
          className="btn-tactile flex w-full items-center justify-center gap-3 rounded-full border border-slate-200 bg-white px-5 py-2.5 text-xs font-bold text-slate-700 shadow-xs hover:bg-slate-50"
        >
          {/* Official 4-color Google G mark */}
          <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="#4285F4"
              d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.24 0 5.95-1.08 7.94-2.91l-3.88-3c-1.08.72-2.45 1.16-4.06 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.09A12 12 0 0 0 12 24z"
            />
            <path
              fill="#FBBC05"
              d="M5.28 14.29A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.29V6.62H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l3.99-3.09z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.99 3.09c.95-2.85 3.6-4.96 6.72-4.96z"
            />
          </svg>
          Continue with Google
        </button>
      )}

      {showConfigModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs">
          <form
            onSubmit={saveGoogleClientId}
            className="w-full max-w-md rounded-[24px] bg-white p-6 text-left shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">Connect Google Sign-In</h3>
              <button
                type="button"
                onClick={() => setShowConfigModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs leading-relaxed text-slate-500">
              Paste your <strong>Google OAuth 2.0 Web Client ID</strong> from Google Cloud Console (APIs &amp; Services → Credentials). Add this origin under <em>Authorized JavaScript origins</em>:
            </p>

            <div className="flex items-center justify-between rounded-xl bg-[#f3f5fa] px-3 py-2 text-xs">
              <code className="font-mono font-semibold text-slate-700">{window.location.origin}</code>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(window.location.origin);
                  setCopiedOrigin(true);
                  setTimeout(() => setCopiedOrigin(false), 1800);
                }}
                className="inline-flex items-center gap-1 font-bold text-[#0E72ED]"
              >
                {copiedOrigin ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedOrigin ? 'Copied' : 'Copy'}
              </button>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700">Google OAuth Client ID</label>
              <input
                required
                value={clientIdInput}
                onChange={(e) => setClientIdInput(e.target.value)}
                placeholder="1234567890-xxxxx.apps.googleusercontent.com"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono focus:border-[#0E72ED] focus:outline-none"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700">Restrict to Company Domain (Optional)</label>
              <input
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                placeholder="e.g., coralbees.com (leave blank to allow any Google account)"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-[#0E72ED] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowConfigModal(false)}
                className="rounded-full border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || !clientIdInput.trim()}
                className="rounded-full bg-[#0E72ED] px-5 py-2 text-xs font-bold text-white hover:bg-[#2681F2] disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Enable Google Sign-In'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
