import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import logoDark from '../assets/logo-dark.png';
import logoLight from '../assets/logo-light.png';
import { useUiLang } from '../lib/i18n';
import { fetchAllowSelfSignup, getSupabaseClient } from '../lib/supabaseClient';
import type { TeamProfile } from '../types';

type AuthMode = 'signin' | 'signup' | 'magic' | 'reset';

interface AuthScreenProps {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  signedInEmail?: string | null;
  profile: TeamProfile | null;
  onRefreshProfile: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function AuthScreen({
  darkMode,
  onToggleDarkMode,
  signedInEmail,
  profile,
  onRefreshProfile,
  onSignOut,
}: AuthScreenProps) {
  const { uiLang, setUiLang } = useUiLang();
  const isEn = uiLang === 'en';

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [allowSelfSignup, setAllowSelfSignup] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    void fetchAllowSelfSignup().then((allowed) => setAllowSelfSignup(allowed));
  }, []);

  const isPendingApproval = Boolean(signedInEmail && (!profile || !profile.approved));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const sb = getSupabaseClient();
    if (!sb) return;

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError(isEn ? 'Please enter a valid email address.' : 'Bitte gib eine gültige E-Mail-Adresse ein.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      const redirectTo = typeof window !== 'undefined' ? window.location.origin : undefined;

      if (mode === 'signin') {
        const { error: err } = await sb.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });
        if (err) {
          setError(err.message);
          return;
        }
        await onRefreshProfile();
        return;
      }

      if (mode === 'signup') {
        if (password.length < 8) {
          setError(
            isEn
              ? 'Password must be at least 8 characters long.'
              : 'Das Passwort muss mindestens 8 Zeichen lang sein.'
          );
          return;
        }
        const { data, error: err } = await sb.auth.signUp({
          email: trimmedEmail,
          password,
          options: {
            emailRedirectTo: redirectTo,
            data: displayName.trim() ? { display_name: displayName.trim() } : undefined,
          },
        });
        if (err) {
          setError(err.message);
          return;
        }
        if (data.session) {
          await onRefreshProfile();
        } else {
          setNotice(
            isEn
              ? 'Account created. Please check your inbox to confirm your email address.'
              : 'Konto erstellt. Bitte bestätige zuerst deine E-Mail-Adresse über den zugesandten Link.'
          );
        }
        return;
      }

      if (mode === 'magic') {
        const { error: err } = await sb.auth.signInWithOtp({
          email: trimmedEmail,
          options: { emailRedirectTo: redirectTo },
        });
        if (err) {
          setError(err.message);
          return;
        }
        setNotice(
          isEn
            ? 'Login link sent! Open the link in your inbox on this device.'
            : 'Anmelde-Link gesendet! Öffne den Link in deinem Postfach.'
        );
        return;
      }

      if (mode === 'reset') {
        const { error: err } = await sb.auth.resetPasswordForEmail(trimmedEmail, { redirectTo });
        if (err) {
          setError(err.message);
          return;
        }
        setNotice(
          isEn
            ? 'Password reset email sent.'
            : 'E-Mail zum Zurücksetzen des Passworts gesendet.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F9FA] dark:bg-[#090C12] bg-grid-pattern text-neutral-900 dark:text-neutral-100">
      <header className="h-14 px-4 sm:px-6 flex items-center justify-between border-b border-neutral-200 dark:border-neutral-800 bg-white/85 dark:bg-[#0A0D14]/85 backdrop-blur-md">
        <div className="flex items-center gap-2.5 font-display font-semibold text-[16px] sm:text-[18px] tracking-tight text-neutral-950 dark:text-white">
          <img
            src={darkMode ? logoDark : logoLight}
            alt="Üxz Logo"
            className="h-6 w-auto object-contain [image-rendering:pixelated]"
          />
          <span className="text-neutral-300 dark:text-neutral-700 font-light" aria-hidden="true">
            |
          </span>
          <span>Write &amp; Translate</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setUiLang(isEn ? 'de' : 'en')}
            className="px-2.5 py-1.5 text-xs font-mono font-medium rounded-md border border-neutral-300 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-white transition-colors cursor-pointer"
          >
            {isEn ? 'DE' : 'EN'}
          </button>
          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label={darkMode ? 'Light theme' : 'Dark theme'}
            className="p-2 rounded-md border border-neutral-300 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-white transition-colors cursor-pointer"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        {isPendingApproval ? (
          <div className="w-full max-w-md rounded-xl border border-neutral-300 dark:border-neutral-800 bg-white dark:bg-[#0C1019] p-6 sm:p-7 shadow-sm space-y-5">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/70 text-amber-700 dark:text-amber-300">
                <Clock className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-base font-semibold text-neutral-950 dark:text-white">
                  {isEn ? 'Waiting for Admin Approval' : 'Wartet auf Freigabe'}
                </h1>
                <p className="text-xs font-mono text-neutral-500 dark:text-neutral-400 truncate max-w-[280px]">
                  {signedInEmail}
                </p>
              </div>
            </div>

            <p className="text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
              {isEn
                ? 'Your account is signed in, but this private instance requires approval by an administrator before workspaces and shared API keys can be accessed.'
                : 'Dein Konto ist angemeldet. Auf dieser privaten Instanz muss ein Administrator deinen Zugang erst freischalten, bevor Editor, Chat und Team-APIs genutzt werden können.'}
            </p>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={refreshing}
                onClick={async () => {
                  setRefreshing(true);
                  try {
                    await onRefreshProfile();
                  } finally {
                    setRefreshing(false);
                  }
                }}
                className="flex-1 inline-flex items-center justify-center gap-2 h-10 px-4 text-xs font-semibold rounded-md bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {refreshing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                <span>{isEn ? 'Check status' : 'Status prüfen'}</span>
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex items-center justify-center gap-1.5 h-10 px-4 text-xs font-medium rounded-md border border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{isEn ? 'Sign out' : 'Abmelden'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="w-full max-w-md rounded-xl border border-neutral-300 dark:border-neutral-800 bg-white dark:bg-[#0C1019] p-6 sm:p-7 shadow-sm space-y-5">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{isEn ? 'Private Workspace' : 'Privater Zugang'}</span>
              </div>
              <h1 className="text-lg font-semibold tracking-tight text-neutral-950 dark:text-white">
                {mode === 'signin'
                  ? isEn
                    ? 'Sign in to üxz'
                    : 'Bei üxz anmelden'
                  : mode === 'signup'
                    ? isEn
                      ? 'Create account'
                      : 'Konto erstellen'
                    : mode === 'magic'
                      ? isEn
                        ? 'Email Login Link'
                        : 'Per E-Mail-Link anmelden'
                      : isEn
                        ? 'Reset Password'
                        : 'Passwort zurücksetzen'}
              </h1>
            </div>

            <div className="grid grid-cols-3 p-1 rounded-md bg-neutral-100 dark:bg-[#080B10] border border-neutral-200 dark:border-neutral-800 text-xs">
              <button
                type="button"
                onClick={() => {
                  setMode('signin');
                  setError(null);
                  setNotice(null);
                }}
                className={`py-1.5 rounded-sm font-medium transition-colors cursor-pointer ${
                  mode === 'signin'
                    ? 'bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-semibold'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
                }`}
              >
                {isEn ? 'Sign in' : 'Anmelden'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('magic');
                  setError(null);
                  setNotice(null);
                }}
                className={`py-1.5 rounded-sm font-medium transition-colors cursor-pointer ${
                  mode === 'magic'
                    ? 'bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-semibold'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
                }`}
              >
                {isEn ? 'Magic Link' : 'E-Mail-Link'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  setError(null);
                  setNotice(null);
                }}
                className={`py-1.5 rounded-sm font-medium transition-colors cursor-pointer ${
                  mode === 'signup'
                    ? 'bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-semibold'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
                }`}
              >
                {isEn ? 'Register' : 'Registrieren'}
              </button>
            </div>

            {mode === 'signup' && allowSelfSignup === false && (
              <div className="p-3 rounded-md border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#080B10] text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                {isEn
                  ? 'New registrations require approval from the workspace admin (the very first registered user becomes admin automatically).'
                  : 'Neue Registrierungen müssen vom Admin freigegeben werden (der allererste Nutzer wird automatisch Admin).'}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'signup' && (
                <div className="space-y-1.5">
                  <label htmlFor="auth-name" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    {isEn ? 'Name (optional)' : 'Name (optional)'}
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={isEn ? 'Alex' : 'Max'}
                    className="w-full h-10 px-3 text-sm rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="auth-email" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300">
                  {isEn ? 'Email address' : 'E-Mail-Adresse'}
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="auth-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full h-10 pl-9 pr-3 text-sm rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                  />
                </div>
              </div>

              {(mode === 'signin' || mode === 'signup') && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="auth-pw" className="block text-xs font-medium text-neutral-700 dark:text-neutral-300">
                      {isEn ? 'Password' : 'Passwort'}
                    </label>
                    {mode === 'signin' && (
                      <button
                        type="button"
                        onClick={() => {
                          setMode('reset');
                          setError(null);
                          setNotice(null);
                        }}
                        className="text-[11px] text-neutral-500 hover:text-neutral-900 dark:hover:text-white underline underline-offset-4 cursor-pointer"
                      >
                        {isEn ? 'Forgot password?' : 'Vergessen?'}
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-pw"
                      type="password"
                      required
                      autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full h-10 pl-9 pr-3 text-sm rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                    />
                  </div>
                </div>
              )}

              {error && (
                <div className="p-3 rounded-md border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200">
                  {error}
                </div>
              )}

              {notice && (
                <div className="flex items-start gap-2 p-3 rounded-md border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-200">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{notice}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 inline-flex items-center justify-center gap-2 text-xs font-semibold rounded-md bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                <span>
                  {mode === 'signin'
                    ? isEn
                      ? 'Sign in'
                      : 'Anmelden'
                    : mode === 'signup'
                      ? isEn
                        ? 'Create account'
                        : 'Konto anlegen'
                      : mode === 'magic'
                        ? isEn
                          ? 'Send login link'
                          : 'Anmelde-Link senden'
                        : isEn
                          ? 'Send reset link'
                          : 'Reset-Link senden'}
                </span>
              </button>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
