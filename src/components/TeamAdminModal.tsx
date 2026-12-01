import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  KeyRound,
  Loader2,
  MailPlus,
  Shield,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useUiLang } from '../lib/i18n';
import { getProviderDefinition, isValidProviderId } from '../lib/providers';
import { getSearchProviderDefinition, isValidSearchProviderId } from '../lib/searchProviders';
import {
  deleteAdminTeamSecret,
  fetchAdminTeamState,
  inviteTeamMember,
  updateAdminTeamMember,
  updateAdminTeamSettings,
} from '../lib/supabaseClient';
import type { AdminSecretSummary, TeamProfile, TeamRole, TeamSettings } from '../types';

interface TeamAdminModalProps {
  open: boolean;
  currentUserId: string;
  onClose: () => void;
  onVaultChanged: () => Promise<void>;
  onOpenApiDrawer: () => void;
}

export function TeamAdminModal({
  open,
  currentUserId,
  onClose,
  onVaultChanged,
  onOpenApiDrawer,
}: TeamAdminModalProps) {
  const { uiLang } = useUiLang();
  const isEn = uiLang === 'en';

  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<TeamProfile[]>([]);
  const [secrets, setSecrets] = useState<AdminSecretSummary[]>([]);
  const [settings, setSettings] = useState<TeamSettings | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchAdminTeamState();
    if (!res.ok) {
      setError(res.error);
      setLoading(false);
      return;
    }
    setMembers(res.data.members);
    setSecrets(res.data.secrets);
    setSettings(res.data.settings);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadState();
  }, [open, loadState]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    const email = inviteEmail.trim().toLowerCase();
    if (!email || !email.includes('@')) return;
    setInviting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await inviteTeamMember(email);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setInviteEmail('');
      setNotice(
        isEn ? `Invitation email sent to ${email}.` : `Einladung an ${email} wurde versendet.`
      );
      await loadState();
    } finally {
      setInviting(false);
    }
  }

  async function handleToggleApproved(m: TeamProfile) {
    setBusyId(m.id);
    setError(null);
    try {
      const res = await updateAdminTeamMember({ memberId: m.id, approved: !m.approved });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      await loadState();
    } finally {
      setBusyId(null);
    }
  }

  async function handleRoleChange(m: TeamProfile, role: TeamRole) {
    if (m.role === role) return;
    setBusyId(m.id);
    setError(null);
    try {
      const res = await updateAdminTeamMember({ memberId: m.id, role });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      await loadState();
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleSelfSignup() {
    if (!settings) return;
    setBusyId('self_signup');
    setError(null);
    try {
      const res = await updateAdminTeamSettings({ allowSelfSignup: !settings.allowSelfSignup });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      await loadState();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteSecret(secretId: string) {
    setBusyId(secretId);
    setError(null);
    try {
      const res = await deleteAdminTeamSecret(secretId);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      await loadState();
      await onVaultChanged();
    } finally {
      setBusyId(null);
    }
  }

  function formatSecretLabel(s: AdminSecretSummary): string {
    if (s.kind === 'llm' && isValidProviderId(s.provider)) {
      return `LLM · ${getProviderDefinition(s.provider).name}`;
    }
    if (s.kind === 'search' && isValidSearchProviderId(s.provider)) {
      return `${isEn ? 'Search' : 'Suche'} · ${getSearchProviderDefinition(s.provider).name}`;
    }
    return `${s.kind} · ${s.provider}`;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Team & Server Vault Administration' : 'Team- & Vault-Verwaltung'}
    >
      <div
        className="fixed inset-0 bg-neutral-950/50 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <motion.div
        initial={{ opacity: 0, scale: 0.98, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl border border-neutral-300 dark:border-neutral-800 bg-white dark:bg-[#0B0F17] shadow-2xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Users className="w-4 h-4 text-neutral-900 dark:text-neutral-100" />
            <h2 className="font-display text-base font-semibold text-neutral-950 dark:text-white">
              {isEn ? 'Team & Server API Vault' : 'Team- & API-Vault-Verwaltung'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? 'Close' : 'Schließen'}
            className="p-1.5 rounded-md text-neutral-500 hover:text-neutral-950 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:text-white dark:hover:bg-neutral-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {error && (
            <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200">
              {error}
            </div>
          )}

          {notice && (
            <div className="flex items-center gap-2 p-3 rounded-lg border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-200">
              <Check className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-neutral-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{isEn ? 'Loading team state…' : 'Lade Team-Daten…'}</span>
            </div>
          ) : (
            <>
              {/* Invite & Signup Policy */}
              <section className="space-y-3">
                <h3 className="text-xs font-mono uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                  {isEn ? 'Invite Members & Access' : 'Mitglieder einladen & Zugang'}
                </h3>

                <form onSubmit={handleInvite} className="flex items-center gap-2">
                  <input
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder={isEn ? 'friend@example.com' : 'freundin@beispiel.de'}
                    className="flex-1 h-10 px-3 text-sm rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                  />
                  <button
                    type="submit"
                    disabled={inviting || !inviteEmail.trim()}
                    className="inline-flex items-center gap-1.5 h-10 px-4 text-xs font-semibold rounded-md bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 hover:opacity-90 disabled:opacity-45 whitespace-nowrap cursor-pointer"
                  >
                    {inviting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <MailPlus className="w-3.5 h-3.5" />}
                    <span>{isEn ? 'Send invite' : 'Einladen'}</span>
                  </button>
                </form>

                {settings && (
                  <div className="flex items-center justify-between gap-3 p-3 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#080B10]">
                    <div className="space-y-0.5">
                      <div className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                        {isEn ? 'Show self-signup approval notice' : 'Selbstregistrierung (mit Freigabe)'}
                      </div>
                      <p className="text-[11.5px] text-neutral-500 dark:text-neutral-400">
                        {isEn
                          ? 'Invited users are approved automatically. Self-registered users always stay locked until you approve them below.'
                          : 'Eingeladene Nutzer sind sofort freigeschaltet. Selbst registrierte Konten bleiben gesperrt, bis du sie unten freigibst.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === 'self_signup'}
                      onClick={handleToggleSelfSignup}
                      className={`px-3 py-1 text-xs font-semibold rounded-md border whitespace-nowrap shrink-0 cursor-pointer ${
                        settings.allowSelfSignup
                          ? 'border-neutral-950 dark:border-white bg-neutral-950 dark:bg-white text-white dark:text-neutral-950'
                          : 'border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300'
                      }`}
                    >
                      {settings.allowSelfSignup ? (isEn ? 'Open' : 'Offen') : isEn ? 'Invite-only' : 'Nur Einladung'}
                    </button>
                  </div>
                )}
              </section>

              {/* Members Table */}
              <section className="space-y-2.5 pt-4 border-t border-neutral-200 dark:border-neutral-800">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-mono uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                    {isEn ? `Members (${members.length})` : `Mitglieder (${members.length})`}
                  </h3>
                </div>

                <div className="border border-neutral-200 dark:border-neutral-800 rounded-lg divide-y divide-neutral-200 dark:divide-neutral-800">
                  {members.map((m) => {
                    const isSelf = m.id === currentUserId;
                    const busy = busyId === m.id;
                    return (
                      <div
                        key={m.id}
                        className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#0B0F17]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-neutral-950 dark:text-white truncate">
                              {m.displayName || m.email}
                            </span>
                            {m.role === 'admin' && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono uppercase rounded-sm bg-neutral-900 dark:bg-white text-white dark:text-neutral-950">
                                <Shield className="w-2.5 h-2.5" />
                                Admin
                              </span>
                            )}
                            {isSelf && (
                              <span className="text-[11px] text-neutral-400 font-mono">
                                ({isEn ? 'you' : 'du'})
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-mono text-neutral-500 dark:text-neutral-400 truncate">
                            {m.email}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busy || isSelf}
                            onClick={() => handleRoleChange(m, m.role === 'admin' ? 'member' : 'admin')}
                            className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                          >
                            {m.role === 'admin'
                              ? isEn
                                ? 'Set Member'
                                : 'Als Mitglied'
                              : isEn
                                ? 'Make Admin'
                                : 'Zum Admin'}
                          </button>

                          <button
                            type="button"
                            disabled={busy || isSelf}
                            onClick={() => handleToggleApproved(m)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md border disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                              m.approved
                                ? 'border-emerald-300 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                                : 'border-amber-300 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {m.approved ? (
                              <>
                                <UserCheck className="w-3 h-3" />
                                <span>{isEn ? 'Approved' : 'Freigegeben'}</span>
                              </>
                            ) : (
                              <>
                                <UserX className="w-3 h-3" />
                                <span>{isEn ? 'Approve' : 'Freigeben'}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Server Vault Secrets */}
              <section className="space-y-3 pt-4 border-t border-neutral-200 dark:border-neutral-800">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <h3 className="text-xs font-mono uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                      {isEn ? `Server-Encrypted API Keys (${secrets.length})` : `Verschlüsselte Server-API-Keys (${secrets.length})`}
                    </h3>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenApiDrawer();
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-neutral-300 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 hover:border-neutral-950 dark:hover:border-white cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>{isEn ? 'Add / Edit Keys' : 'Keys verwalten'}</span>
                  </button>
                </div>

                {secrets.length === 0 ? (
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {isEn
                      ? 'No keys saved inside the Vault yet. Open API Configuration to add LLM or Web Search keys.'
                      : 'Noch keine Schlüssel im Server-Vault gespeichert. Öffne die API-Konfiguration, um KI- oder Such-Keys hinzuzufügen.'}
                  </p>
                ) : (
                  <div className="border border-neutral-200 dark:border-neutral-800 rounded-lg divide-y divide-neutral-200 dark:divide-neutral-800">
                    {secrets.map((s) => (
                      <div
                        key={s.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white dark:bg-[#0B0F17]"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                            {formatSecretLabel(s)}
                          </div>
                          <div className="text-[11px] font-mono text-neutral-500 dark:text-neutral-400 truncate">
                            {s.keyPreview || s.customBaseUrl || '—'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyId === s.id}
                          onClick={() => handleDeleteSecret(s.id)}
                          aria-label={isEn ? 'Delete key' : 'Schlüssel löschen'}
                          className="p-1.5 rounded-md text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-45 cursor-pointer"
                        >
                          {busyId === s.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </motion.div>
    </div>
  );
}
