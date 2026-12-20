import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Search,
  Server,
  ShieldCheck,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  clearAllLocalData,
  removeOpenRouterKey,
  removeSearchKey,
  saveOpenRouterConfig,
  saveSearchConfig,
} from '../lib/apiClient';
import { useUiLang } from '../lib/i18n';
import { API_PROVIDERS, getProviderDefinition, resolveProviderBaseUrl } from '../lib/providers';
import { getSearchProviderDefinition, SEARCH_PROVIDERS } from '../lib/searchProviders';
import { isFreeOpenRouterModel } from '../types';
import type { ApiProviderId, OpenRouterModel, OpenRouterStatus, SearchProviderId } from '../types';

type DrawerPriceFilter = 'all' | 'free' | 'paid';
export type DrawerTab = 'llm' | 'search';

interface OpenRouterDrawerProps {
  open: boolean;
  initialTab?: DrawerTab;
  additionalSearchProviders: SearchProviderId[];
  onChangeAdditionalSearchProviders: (providers: SearchProviderId[]) => Promise<void>;
  onClose: () => void;
  status: OpenRouterStatus;
  models: OpenRouterModel[];
  modelsLoading: boolean;
  onStatusUpdated: (next: OpenRouterStatus) => void;
  onRefreshModels?: (providerId?: ApiProviderId, customBaseUrl?: string) => Promise<void>;
  onRequestUnlock: (model?: OpenRouterModel, slot?: 'primary' | 'secondary') => void;
  onLockPaid: () => Promise<void>;
  onClearAllData?: () => Promise<void>;
  onResetPersonalAccount: () => Promise<string[]>;
}

export function OpenRouterDrawer({
  open,
  initialTab = 'llm',
  additionalSearchProviders,
  onChangeAdditionalSearchProviders,
  onClose,
  status,
  models,
  modelsLoading,
  onStatusUpdated,
  onRefreshModels,
  onRequestUnlock,
  onLockPaid,
  onClearAllData,
  onResetPersonalAccount,
}: OpenRouterDrawerProps) {
  const { uiLang } = useUiLang();
  const isEn = uiLang === 'en';

  const isSupabaseMode = Boolean(status.supabaseMode);
  const isTeamMemberOnly = isSupabaseMode && status.teamRole !== 'admin';

  const providerDef = getProviderDefinition(status.provider);
  const routerProviders = useMemo(() => API_PROVIDERS.filter((p) => p.category === 'router'), []);
  const directProviders = useMemo(() => API_PROVIDERS.filter((p) => p.category === 'direct'), []);
  const customProviders = useMemo(() => API_PROVIDERS.filter((p) => p.category === 'custom'), []);

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState(
    status.customBaseUrl || providerDef.defaultBaseUrl
  );
  const [showKey, setShowKey] = useState(false);
  const [selectedModel, setSelectedModel] = useState(status.model);
  const [customModelInput, setCustomModelInput] = useState('');
  const [modelSearch, setModelSearch] = useState('');
  const [priceFilter, setPriceFilter] = useState<DrawerPriceFilter>('all');
  const [showAllModels, setShowAllModels] = useState(false);
  const [switchingProvider, setSwitchingProvider] = useState(false);

  const [dualInfoOpen, setDualInfoOpen] = useState(false);
  const [dualPopoverPos, setDualPopoverPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  }>({ top: 120, left: 12, width: 320 });
  const dualInfoRef = useRef<HTMLDivElement | null>(null);
  const dualInfoBtnRef = useRef<HTMLButtonElement | null>(null);
  const [secondarySearch, setSecondarySearch] = useState('');
  const [savingDual, setSavingDual] = useState(false);
  const [savingZdr, setSavingZdr] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [resetError, setResetError] = useState('');
  useEffect(() => {
    setConfirmClearAll(false);
    setResetError('');
  }, [open, isSupabaseMode]);
  const [clearingAll, setClearingAll] = useState(false);

  const [activeDrawerTab, setActiveDrawerTab] = useState<DrawerTab>(initialTab);
  const [searchProviderInput, setSearchProviderInput] = useState<SearchProviderId>(
    status.search?.provider || 'tavily'
  );
  const [searchKeyInput, setSearchKeyInput] = useState('');
  const [showSearchKey, setShowSearchKey] = useState(false);
  const [searxngUrlInput, setSearxngUrlInput] = useState(
    status.search?.searxngUrl || 'http://localhost:8080'
  );
  const [savingSearch, setSavingSearch] = useState(false);
  const [removingSearch, setRemovingSearch] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [lockingPaid, setLockingPaid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setActiveDrawerTab(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (status.search?.provider) {
      setSearchProviderInput(status.search.provider);
    }
    if (status.search?.searxngUrl) {
      setSearxngUrlInput(status.search.searxngUrl);
    }
  }, [status.search?.provider, status.search?.searxngUrl]);

  useEffect(() => {
    setSelectedModel(status.model);
  }, [status.model]);

  useEffect(() => {
    setBaseUrlInput(status.customBaseUrl || providerDef.defaultBaseUrl);
  }, [status.provider, status.customBaseUrl, providerDef.defaultBaseUrl]);

  const needsPaidPasswordForModel = useCallback(
    (m: OpenRouterModel) => {
      if (isFreeOpenRouterModel(m, status.provider)) return false;
      if (status.paidModelsUnlocked) return false;
      return (
        status.provider === 'openrouter' ||
        status.source === 'env' ||
        status.paidModelsPasswordConfigured
      );
    },
    [status.provider, status.paidModelsUnlocked, status.source, status.paidModelsPasswordConfigured]
  );

  const updateDualPopoverPos = useCallback(() => {
    const btn = dualInfoBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const margin = 12;
    const width = Math.min(320, Math.max(220, viewportW - margin * 2));
    const preferredLeft = rect.right - width;
    const left = Math.max(margin, Math.min(preferredLeft, viewportW - width - margin));
    const estimatedHeight = 190;
    const fitsBelow = rect.bottom + 8 + estimatedHeight <= viewportH - margin;
    const fitsAbove = rect.top - 8 - estimatedHeight >= margin;

    if (!fitsBelow && fitsAbove) {
      setDualPopoverPos({
        bottom: viewportH - rect.top + 8,
        left,
        width,
      });
    } else {
      setDualPopoverPos({
        top: Math.min(rect.bottom + 8, Math.max(margin, viewportH - estimatedHeight - margin)),
        left,
        width,
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!dualInfoOpen) return;
    updateDualPopoverPos();
  }, [dualInfoOpen, updateDualPopoverPos]);

  useEffect(() => {
    if (!dualInfoOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (dualInfoRef.current && !dualInfoRef.current.contains(e.target as Node)) {
        setDualInfoOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setDualInfoOpen(false);
      }
    };
    window.addEventListener('resize', updateDualPopoverPos);
    window.addEventListener('scroll', updateDualPopoverPos, true);
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updateDualPopoverPos);
      window.removeEventListener('scroll', updateDualPopoverPos, true);
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [dualInfoOpen, updateDualPopoverPos]);

  useEffect(() => {
    if (!open) {
      setDualInfoOpen(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dualInfoOpen) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, dualInfoOpen, onClose]);

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return models.filter((m) => {
      if (priceFilter === 'free' && !isFreeOpenRouterModel(m, status.provider)) return false;
      if (priceFilter === 'paid' && isFreeOpenRouterModel(m, status.provider)) return false;
      if (!q) return true;
      return m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q);
    });
  }, [models, modelSearch, priceFilter, status.provider]);

  const filteredSecondaryModels = useMemo(() => {
    const q = secondarySearch.trim().toLowerCase();
    return models
      .filter((m) => {
        if (!q) return true;
        return m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q);
      })
      .slice(0, 60);
  }, [models, secondarySearch]);

  const visibleModels = showAllModels ? filteredModels : filteredModels.slice(0, 80);

  if (!open) return null;

  async function handleSelectProvider(nextProvider: ApiProviderId) {
    if (nextProvider === status.provider) return;
    setSwitchingProvider(true);
    setError(null);
    setSavedNotice(null);
    setApiKeyInput('');
    setPriceFilter('all');
    setModelSearch('');
    setShowAllModels(false);

    try {
      const result = await saveOpenRouterConfig({ provider: nextProvider });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onStatusUpdated(result.status);
      await onRefreshModels?.(nextProvider, result.status.customBaseUrl);
    } finally {
      setSwitchingProvider(false);
    }
  }

  async function handleSave(nextModel?: string, customUrlOverride?: string) {
    setSaving(true);
    setError(null);
    setSavedNotice(null);

    try {
      const effectiveBaseUrl =
        status.provider === 'custom' || status.provider === 'requesty'
          ? resolveProviderBaseUrl(status.provider, customUrlOverride ?? baseUrlInput)
          : undefined;
      const result = await saveOpenRouterConfig({
        provider: status.provider,
        customBaseUrl: effectiveBaseUrl,
        apiKey: apiKeyInput.trim() || undefined,
        model: nextModel ?? selectedModel,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onStatusUpdated(result.status);
      if (apiKeyInput.trim() || customUrlOverride || effectiveBaseUrl !== status.customBaseUrl) {
        await onRefreshModels?.(result.status.provider, result.status.customBaseUrl);
      }
      setApiKeyInput('');
      setCustomModelInput('');
      setSavedNotice(isEn ? 'Saved' : 'Gespeichert');
      setTimeout(() => setSavedNotice(null), 2500);
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateDualReview(next: { dualReviewEnabled?: boolean; secondaryModel?: string }) {
    setSavingDual(true);
    setError(null);
    try {
      const result = await saveOpenRouterConfig({ provider: status.provider, ...next });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onStatusUpdated(result.status);
    } finally {
      setSavingDual(false);
    }
  }

  async function handleRemoveKey() {
    setRemoving(true);
    setError(null);
    setSavedNotice(null);
    try {
      const result = await removeOpenRouterKey(status.provider);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onStatusUpdated(result.status);
      await onRefreshModels?.(result.status.provider, result.status.customBaseUrl);
      setSavedNotice(isEn ? 'Key removed' : 'Schlüssel entfernt');
      setTimeout(() => setSavedNotice(null), 2500);
    } finally {
      setRemoving(false);
    }
  }

  async function handleToggleZdr() {
    setSavingZdr(true);
    setError(null);
    try {
      const result = await saveOpenRouterConfig({
        provider: status.provider,
        enforceZdr: !status.enforceZdr,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onStatusUpdated(result.status);
    } finally {
      setSavingZdr(false);
    }
  }

  async function handleClearEverything() {
    setClearingAll(true);
    setResetError('');
    setSavedNotice(null);
    try {
      if (isSupabaseMode) {
        const failed = await onResetPersonalAccount();
        if (failed.length) {
          setResetError((isEn ? 'Reset not confirmed for ' : 'Zurücksetzen nicht bestätigt für ') + failed.join(', '));
          return;
        }
      } else if (onClearAllData) {
        await onClearAllData();
      } else {
        const reset = await clearAllLocalData();
        onStatusUpdated(reset.status);
      }
      setApiKeyInput('');
      setConfirmClearAll(false);
      setSavedNotice(isSupabaseMode
        ? (isEn ? 'Personal account data reset' : 'Persönliche Kontodaten zurückgesetzt')
        : (isEn ? 'Local data deleted' : 'Lokale Daten gelöscht'));
      setTimeout(() => setSavedNotice(null), 2500);
    } catch {
      setResetError(isEn ? 'Reset incomplete. Please retry.' : 'Zurücksetzen unvollständig. Bitte erneut versuchen.');
    } finally {
      setClearingAll(false);
    }
  }

  const formatPriceCell = (m: OpenRouterModel) => {
    const isFree = isFreeOpenRouterModel(m, status.provider);
    if (isFree) return isEn ? 'Free' : 'Kostenlos';
    if (m.promptPricePer1M < 0) return isEn ? 'Per plan' : 'Tarif';
    return `$${m.promptPricePer1M.toFixed(2)} / $${m.completionPricePer1M.toFixed(2)}`;
  };

  const searchDef = getSearchProviderDefinition(searchProviderInput);

  async function toggleAdditionalProvider(id: SearchProviderId, checked: boolean) {
    setSavingSearch(true);
    setSearchError(null);
    try {
      await onChangeAdditionalSearchProviders(checked
        ? [...additionalSearchProviders, id]
        : additionalSearchProviders.filter((item) => item !== id));
    } catch {
      setSearchError(isEn ? 'Could not save search providers.' : 'Suchanbieter konnten nicht gespeichert werden.');
    } finally {
      setSavingSearch(false);
    }
  }

  async function handleSelectSearchProvider(nextSearchProvider: SearchProviderId) {
    setSearchProviderInput(nextSearchProvider);
    setSearchError(null);
    setSearchNotice(null);
    setSearchKeyInput('');
    setSavingSearch(true);
    try {
      const result = await saveSearchConfig({ searchProvider: nextSearchProvider });
      if (!result.ok) {
        setSearchError(result.error);
        return;
      }
      onStatusUpdated(result.status);
    } finally {
      setSavingSearch(false);
    }
  }

  async function handleSaveSearch() {
    setSavingSearch(true);
    setSearchError(null);
    setSearchNotice(null);
    try {
      const result = await saveSearchConfig({
        searchProvider: searchProviderInput,
        searchApiKey: searchKeyInput.trim() || undefined,
        searxngUrl: searchProviderInput === 'searxng' ? searxngUrlInput.trim() : undefined,
      });
      if (!result.ok) {
        setSearchError(result.error);
        return;
      }
      onStatusUpdated(result.status);
      setSearchKeyInput('');
      setSearchNotice(isEn ? 'Search API verified & saved' : 'Such-API geprüft & gespeichert');
      setTimeout(() => setSearchNotice(null), 2600);
    } finally {
      setSavingSearch(false);
    }
  }

  async function handleRemoveSearchKey() {
    setRemovingSearch(true);
    setSearchError(null);
    setSearchNotice(null);
    try {
      const result = await removeSearchKey(searchProviderInput);
      if (!result.ok) {
        setSearchError(result.error);
        return;
      }
      onStatusUpdated(result.status);
      if (searchProviderInput === 'searxng') {
        setSearxngUrlInput('http://localhost:8080');
      }
      setSearchNotice(isEn ? 'Search key removed' : 'Such-Schlüssel entfernt');
      setTimeout(() => setSearchNotice(null), 2600);
    } finally {
      setRemovingSearch(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'API & Model Configuration' : 'API & Modell-Konfiguration'}
    >
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.16 }}
        className="fixed inset-0 bg-neutral-950/45 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <motion.aside
        initial={{ x: 32, opacity: 0.8 }}
        animate={{ x: 0, opacity: 1 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg h-full bg-white dark:bg-[#0B0F17] border-l border-neutral-300 dark:border-neutral-800 flex flex-col shadow-2xl"
      >
        <div className="px-6 py-4 border-b border-neutral-200 dark:border-neutral-800 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <KeyRound className="w-4 h-4 text-neutral-900 dark:text-neutral-100" />
              <h2 className="font-display text-base font-semibold tracking-tight text-neutral-950 dark:text-white">
                {isEn ? 'API & Model Configuration' : 'API & Modell-Konfiguration'}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={isEn ? 'Close' : 'Schließen'}
              className="p-2 rounded-md text-neutral-500 hover:text-neutral-950 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:text-white dark:hover:bg-neutral-900 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div
            className="grid grid-cols-2 p-1 rounded-md bg-neutral-100 dark:bg-[#080B10] border border-neutral-200 dark:border-neutral-800"
            role="tablist"
            aria-label={isEn ? 'API configuration sections' : 'API-Bereiche'}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeDrawerTab === 'llm'}
              onClick={() => setActiveDrawerTab('llm')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-sm transition-colors cursor-pointer ${
                activeDrawerTab === 'llm'
                  ? 'bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-semibold shadow-2xs'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-neutral-100'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{isEn ? 'AI Models' : 'KI-Modelle'}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeDrawerTab === 'search'}
              onClick={() => setActiveDrawerTab('search')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-sm transition-colors cursor-pointer ${
                activeDrawerTab === 'search'
                  ? 'bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-semibold shadow-2xs'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-neutral-100'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{isEn ? 'Web Search APIs' : 'Websuche-APIs'}</span>
              {status.search?.configured && (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
          {activeDrawerTab === 'search' ? (
            <section className="space-y-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="search-provider-select"
                    className="text-sm font-medium text-slate-800 dark:text-slate-200"
                  >
                    {isEn ? 'Default search provider' : 'Standardanbieter für die Websuche'}
                  </label>
                  <a
                    href={searchDef.docsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white underline underline-offset-4"
                  >
                    <span>{searchDef.id === 'searxng' ? (isEn ? 'Docs' : 'Doku') : (isEn ? 'Get API key' : 'Key erstellen')}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                <select
                  id="search-provider-select"
                  value={searchProviderInput}
                  disabled={savingSearch || isTeamMemberOnly}
                  onChange={(e) => handleSelectSearchProvider(e.target.value as SearchProviderId)}
                  className="w-full h-10 px-3 text-sm font-medium rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed"
                >
                  {SEARCH_PROVIDERS.map((sp) => (
                    <option key={sp.id} value={sp.id}>
                      {sp.name}
                      {status.search?.configuredProviders?.includes(sp.id) ? ' ✓' : ''}
                    </option>
                  ))}
                </select>

                <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                  {isEn ? searchDef.descriptionEn : searchDef.descriptionDe}
                </p>

                {!isTeamMemberOnly && status.search?.configuredProviders && status.search.configuredProviders.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-neutral-400 dark:text-neutral-500 mr-1">
                      {isEn ? 'Ready:' : 'Bereit:'}
                    </span>
                    {status.search.configuredProviders.map((spid) => {
                      const sp = getSearchProviderDefinition(spid);
                      const active = spid === searchProviderInput;
                      return (
                        <button
                          key={spid}
                          type="button"
                          disabled={savingSearch}
                          onClick={() => handleSelectSearchProvider(spid)}
                          className={`px-2 py-0.5 text-[11px] font-mono rounded-sm border transition-colors cursor-pointer ${
                            active
                              ? 'border-neutral-950 dark:border-white bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-semibold'
                              : 'border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-neutral-200'
                          }`}
                        >
                          {sp.shortName}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {status.search && status.search.configuredProviders.some((id) => id !== status.search?.provider) && (
                <fieldset className="space-y-2" disabled={savingSearch}>
                  <legend className="text-sm font-medium">{isEn ? 'Also search in parallel' : 'Zusätzlich parallel durchsuchen'}</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {status.search.configuredProviders.filter((id) => id !== status.search?.provider).map((id) => (
                      <label key={id} className="inline-flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={additionalSearchProviders.includes(id)}
                          onChange={(e) => void toggleAdditionalProvider(id, e.target.checked)} />
                        {getSearchProviderDefinition(id).name}
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {isEn ? 'Each selected provider receives the query and uses its own quota.' : 'Jeder ausgewählte Anbieter erhält die Suchanfrage und nutzt sein eigenes Kontingent.'}
                  </p>
                </fieldset>
              )}

              {!isSupabaseMode && status.backendAvailable === false && !searchDef.corsFriendlyStatic && (
                <div className="p-3 rounded-md border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                  {isEn
                    ? `For ${searchDef.name}, use the Node server or Supabase proxy if your browser blocks the direct request.`
                    : `Falls dein Browser die direkte Anfrage an ${searchDef.name} blockiert, nutze den Node-Server oder den Supabase-Proxy.`}
                </div>
              )}

              <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                <span className="flex items-center gap-1.5 font-medium text-neutral-700 dark:text-neutral-300">
                  <ShieldCheck
                    className={`w-4 h-4 ${
                      status.search?.configured && status.search.provider === searchProviderInput
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-neutral-400 dark:text-neutral-500'
                    }`}
                  />
                  {status.search?.provider === searchProviderInput && status.search?.configured
                    ? status.search.source === 'vault'
                      ? isEn
                        ? 'Team Server Vault (AES-256)'
                        : 'Team Server-Vault (AES-256)'
                      : status.search.source === 'session'
                        ? isEn
                          ? 'Encrypted session'
                          : 'Verschlüsselte Sitzung'
                        : status.search.source === 'env'
                          ? isEn
                            ? 'Server environment active'
                            : 'Server-Umgebung aktiv'
                          : isEn
                            ? 'Stored in browser'
                            : 'Im Browser gespeichert'
                    : isEn
                      ? 'Not configured'
                      : 'Nicht eingerichtet'}
                </span>
                {status.search?.provider === searchProviderInput && status.search?.keyPreview && (
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {status.search.keyPreview}
                  </span>
                )}
              </div>

              {isTeamMemberOnly ? (
                <div className="p-3.5 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#080B10] text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  {isEn
                    ? 'Search API keys are managed centrally by your workspace administrator inside the encrypted server vault and never exposed to browsers.'
                    : 'Such-API-Schlüssel werden zentral vom Team-Admin verschlüsselt im Server-Vault hinterlegt und niemals an den Browser übertragen.'}
                </div>
              ) : (
                <>

              {searchProviderInput === 'searxng' && (
                <div className="space-y-2">
                  <label
                    htmlFor="searxng-base-url"
                    className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    <Server className="w-3.5 h-3.5" />
                    <span>{isEn ? 'SearXNG Instance Base URL' : 'SearXNG Basis-URL'}</span>
                  </label>
                  <input
                    id="searxng-base-url"
                    type="url"
                    value={searxngUrlInput}
                    onChange={(e) => setSearxngUrlInput(e.target.value)}
                    placeholder="https://searx.example.org"
                    className="w-full h-10 px-3 text-sm font-mono rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                  />
                </div>
              )}

              <div className="space-y-2">
                <label
                  htmlFor="search-api-key"
                  className="block text-sm font-medium text-slate-800 dark:text-slate-200"
                >
                  {searchDef.name}{' '}
                  {searchDef.optionalKey
                    ? isEn
                      ? 'Bearer Token (optional)'
                      : 'Bearer-Token (optional)'
                    : isEn
                      ? 'API Key'
                      : 'API-Schlüssel'}
                </label>

                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      id="search-api-key"
                      type={showSearchKey ? 'text' : 'password'}
                      value={searchKeyInput}
                      onChange={(e) => setSearchKeyInput(e.target.value)}
                      placeholder={
                        status.search?.provider === searchProviderInput && status.search?.keyPreview
                          ? isEn
                            ? 'Enter a new key to replace'
                            : 'Neuen Schlüssel zum Überschreiben eingeben'
                          : searchDef.keyPlaceholder
                      }
                      autoComplete="off"
                      className="w-full h-10 pl-3 pr-10 text-sm font-mono rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSearchKey((v) => !v)}
                      aria-label={
                        showSearchKey
                          ? isEn
                            ? 'Hide key'
                            : 'Schlüssel verbergen'
                          : isEn
                            ? 'Show key'
                            : 'Schlüssel anzeigen'
                      }
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer"
                    >
                      {showSearchKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={
                      savingSearch ||
                      (searchProviderInput === 'searxng'
                        ? !searxngUrlInput.trim()
                        : !searchKeyInput.trim())
                    }
                    onClick={handleSaveSearch}
                    className="h-10 px-4 text-xs font-semibold rounded-md bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 hover:bg-neutral-800 dark:hover:bg-neutral-100 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {savingSearch ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : isEn ? (
                      'Verify & save'
                    ) : (
                      'Prüfen & speichern'
                    )}
                  </button>
                </div>

                {status.search?.configuredProviders?.includes(searchProviderInput) && (
                  <div className="pt-1">
                    <button
                      type="button"
                      disabled={removingSearch}
                      onClick={handleRemoveSearchKey}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {isEn
                        ? `Remove stored ${searchDef.shortName} config`
                        : `Hinterlegte ${searchDef.shortName}-Konfiguration entfernen`}
                    </button>
                  </div>
                )}
              </div>
                </>
              )}

              {searchError && (
                <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200">
                  {searchError}
                </div>
              )}

              {searchNotice && (
                <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                  <Check className="w-3.5 h-3.5" />
                  <span>{searchNotice}</span>
                </div>
              )}

              <div className="pt-4 border-t border-neutral-200 dark:border-neutral-800 text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed space-y-1.5">
                <p className="font-medium text-neutral-800 dark:text-neutral-200">
                  {isEn ? 'How Web Search works in Chat' : 'So funktioniert die Websuche im Chat'}
                </p>
                <p>
                  {isEn
                    ? 'When Web Search is enabled in the chat composer, üxz fetches live results via your chosen search provider first, injects verified excerpts with numbered source references [1], [2]… into the model context, and displays clickable sources above the answer.'
                    : 'Ist die Websuche im Chat-Eingabefeld aktiviert, ruft üxz zuerst aktuelle Treffer über deinen Such-Anbieter ab, übergibt die Textauszüge mit nummerierten Quellen [1], [2]… an das Sprachmodell und zeigt klickbare Quellen oberhalb der Antwort an.'}
                </p>
              </div>
            </section>
          ) : (
            <>
          {/* Provider selection & credentials */}
          <section className="pb-6 border-b border-neutral-200 dark:border-neutral-800 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="provider-select"
                  className="text-sm font-medium text-slate-800 dark:text-slate-200"
                >
                  {isEn ? 'AI Provider / API Gateway' : 'KI-Anbieter / API-Gateway'}
                </label>
                <a
                  href={providerDef.docsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white underline underline-offset-4"
                >
                  <span>{isEn ? 'Get API key' : 'Key erstellen'}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              <div className="relative">
                <select
                  id="provider-select"
                  value={status.provider}
                  disabled={switchingProvider || isTeamMemberOnly}
                  onChange={(e) => handleSelectProvider(e.target.value as ApiProviderId)}
                  className="w-full h-10 px-3 text-sm font-medium rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed"
                >
                  <optgroup
                    label={
                      isEn
                        ? 'Multi-Model Routers & Inference Clouds'
                        : 'Multi-Model-Router & Cloud-Alternativen'
                    }
                  >
                    {routerProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {status.configuredProviders?.includes(p.id) ? ' ✓' : ''}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={isEn ? 'Direct First-Party APIs' : 'Direkte Hersteller-APIs'}>
                    {directProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {status.configuredProviders?.includes(p.id) ? ' ✓' : ''}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={isEn ? 'Local & Custom Endpoints' : 'Lokal & Eigene Endpunkte'}>
                    {customProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {status.configuredProviders?.includes(p.id) ? ' ✓' : ''}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>

              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                {isEn ? providerDef.descriptionEn : providerDef.descriptionDe}
              </p>

              {status.configuredProviders && status.configuredProviders.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-neutral-400 dark:text-neutral-500 mr-1">
                    {isEn ? 'Saved:' : 'Bereit:'}
                  </span>
                  {status.configuredProviders.map((pid) => {
                    const p = getProviderDefinition(pid);
                    const active = pid === status.provider;
                    return (
                      <button
                        key={pid}
                        type="button"
                        disabled={switchingProvider}
                        onClick={() => handleSelectProvider(pid)}
                        className={`px-2 py-0.5 text-[11px] font-mono rounded-sm border transition-colors cursor-pointer ${
                          active
                            ? 'border-neutral-950 dark:border-white bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-semibold'
                            : 'border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-neutral-200'
                        }`}
                      >
                        {p.shortName}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Base URL input & presets for Requesty (US/EU) and Custom/Local */}
            {!isTeamMemberOnly && (status.provider === 'custom' || status.provider === 'requesty') && (
              <div className="space-y-2 pt-1">
                <label
                  htmlFor="provider-base-url"
                  className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  <Server className="w-3.5 h-3.5" />
                  <span>{isEn ? 'Endpoint Base URL' : 'Endpunkt Basis-URL'}</span>
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="provider-base-url"
                    type="url"
                    value={baseUrlInput}
                    onChange={(e) => setBaseUrlInput(e.target.value)}
                    placeholder={providerDef.defaultBaseUrl}
                    className="flex-1 h-9 px-3 text-xs font-mono rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                  />
                  <button
                    type="button"
                    disabled={saving || !baseUrlInput.trim()}
                    onClick={() => handleSave(selectedModel, baseUrlInput)}
                    className="h-9 px-3 text-xs font-medium rounded-md border border-neutral-300 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 hover:border-neutral-950 dark:hover:border-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {isEn ? 'Apply URL' : 'URL setzen'}
                  </button>
                </div>
                {providerDef.baseUrlPresets && (
                  <div className="flex flex-wrap gap-1.5">
                    {providerDef.baseUrlPresets.map((preset) => {
                      const isCurrent =
                        baseUrlInput.trim().replace(/\/+$/, '') === preset.url;
                      return (
                        <button
                          key={preset.url}
                          type="button"
                          onClick={() => {
                            setBaseUrlInput(preset.url);
                            handleSave(selectedModel, preset.url);
                          }}
                          className={`px-2 py-1 text-[11px] rounded-sm border transition-colors cursor-pointer ${
                            isCurrent
                              ? 'border-neutral-950 dark:border-white bg-neutral-100 dark:bg-neutral-800 font-semibold text-neutral-950 dark:text-white'
                              : 'border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400 hover:border-neutral-500'
                          }`}
                        >
                          {isEn ? preset.labelEn : preset.labelDe}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400 pt-1">
              <span className="flex items-center gap-1.5 font-medium text-neutral-700 dark:text-neutral-300">
                <ShieldCheck
                  className={`w-4 h-4 ${
                    status.configured
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-neutral-400 dark:text-neutral-500'
                  }`}
                />
                {status.source === 'vault'
                  ? isEn
                    ? 'Team Server Vault (AES-256)'
                    : 'Team Server-Vault (AES-256)'
                  : status.source === 'session'
                    ? isEn
                      ? 'Encrypted session'
                      : 'Verschlüsselte Sitzung'
                    : status.source === 'env'
                      ? isEn
                        ? 'Server environment active'
                        : 'Server-Umgebung aktiv'
                      : status.configured && status.provider === 'custom'
                        ? isEn
                          ? 'Local / custom endpoint active'
                          : 'Lokaler / Custom-Endpunkt aktiv'
                        : status.source === 'memory'
                          ? isEn
                            ? 'Direct mode (stored in browser)'
                            : 'Direktmodus (im Browser gespeichert)'
                          : isEn
                            ? 'Not connected'
                            : 'Nicht verbunden'}
              </span>
              {status.keyPreview && (
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {status.keyPreview}
                </span>
              )}
            </div>

            {status.keyInfo && status.provider === 'openrouter' && (
              <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {status.keyInfo.label && <span>{status.keyInfo.label}</span>}
                {typeof status.keyInfo.usage === 'number' && (
                  <>
                    {status.keyInfo.label && <span aria-hidden="true">·</span>}
                    <span>
                      {isEn ? 'Usage' : 'Verbrauch'}: ${status.keyInfo.usage.toFixed(4)}
                    </span>
                  </>
                )}
                {typeof status.keyInfo.limit === 'number' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Limit: ${status.keyInfo.limit.toFixed(2)}</span>
                  </>
                )}
              </div>
            )}

            {isTeamMemberOnly ? (
              <div className="p-3.5 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#080B10] text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
                {isEn
                  ? 'API keys are provided centrally by your team admin inside the encrypted Server Vault. You can still select an available language model below for your session.'
                  : 'API-Schlüssel werden zentral vom Team-Admin verschlüsselt im Server-Vault hinterlegt. Du kannst unten für deine Sitzung ein Modell auswählen.'}
              </div>
            ) : (
            <div className="space-y-2">
              <label
                htmlFor="provider-api-key"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                {providerDef.name}{' '}
                {providerDef.optionalKey
                  ? isEn
                    ? 'API Key (optional)'
                    : 'API-Schlüssel (optional)'
                  : isEn
                    ? 'API Key'
                    : 'API-Schlüssel'}
              </label>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <input
                    id="provider-api-key"
                    type={showKey ? 'text' : 'password'}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={
                      status.keyPreview
                        ? isEn
                          ? 'Enter a new key to replace'
                          : 'Neuen Schlüssel zum Überschreiben eingeben'
                        : providerDef.keyPlaceholder
                    }
                    autoComplete="off"
                    className="w-full h-10 pl-3 pr-10 text-sm font-mono rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={
                      showKey
                        ? isEn
                          ? 'Hide key'
                          : 'Schlüssel verbergen'
                        : isEn
                          ? 'Show key'
                          : 'Schlüssel anzeigen'
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer"
                  >
                    {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={saving || (!apiKeyInput.trim() && !providerDef.optionalKey)}
                  onClick={() => handleSave()}
                  className="h-10 px-4 text-xs font-semibold rounded-md bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 hover:bg-neutral-800 dark:hover:bg-neutral-100 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {saving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : isEn ? (
                    'Verify & save'
                  ) : (
                    'Prüfen & speichern'
                  )}
                </button>
              </div>

              {(status.source === 'session' || status.source === 'memory' || status.source === 'vault') && status.keyPreview && (
                <div className="pt-1">
                  <button
                    type="button"
                    disabled={removing}
                    onClick={handleRemoveKey}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400 hover:underline cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {isEn
                      ? `Remove stored ${providerDef.shortName} key`
                      : `Hinterlegten ${providerDef.shortName}-Schlüssel entfernen`}
                  </button>
                </div>
              )}
            </div>
            )}

            {error && (
              <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200">
                {error}
              </div>
            )}

            {savedNotice && (
              <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <Check className="w-3.5 h-3.5" />
                <span>{savedNotice}</span>
              </div>
            )}
          </section>

          {/* Active Model section */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-medium text-slate-800 dark:text-slate-200">
                {isEn ? 'Active language model' : 'Aktives Sprachmodell'}
              </h3>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate max-w-[240px]">
                {selectedModel}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex items-center p-0.5 rounded-md bg-neutral-100 dark:bg-[#080B10] border border-neutral-200 dark:border-neutral-800"
                role="group"
                aria-label={isEn ? 'Model filter' : 'Modellfilter'}
              >
                {(
                  [
                    { id: 'all', label: isEn ? 'All' : 'Alle' },
                    { id: 'free', label: isEn ? 'Free' : 'Kostenlos' },
                    { id: 'paid', label: isEn ? 'Paid' : 'Kostenpflichtig' },
                  ] as const
                ).map((item) => {
                  const active = priceFilter === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setPriceFilter(item.id);
                        setShowAllModels(false);
                      }}
                      className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-semibold shadow-2xs'
                          : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-neutral-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {(status.provider === 'openrouter' ||
                status.source === 'env' ||
                status.paidModelsPasswordConfigured) &&
                (status.paidModelsUnlocked ? (
                  <button
                    type="button"
                    disabled={lockingPaid}
                    onClick={async () => {
                      setLockingPaid(true);
                      try {
                        await onLockPaid();
                      } finally {
                        setLockingPaid(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {lockingPaid ? <Loader2 className="w-3 h-3 animate-spin" /> : <Unlock className="w-3 h-3" />}
                    {isEn ? 'Lock' : 'Sperren'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onRequestUnlock()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Lock className="w-3 h-3 text-neutral-400" />
                    {isEn ? 'Unlock' : 'Entsperren'}
                  </button>
                ))}
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={modelSearch}
                onChange={(e) => {
                  setModelSearch(e.target.value);
                  setShowAllModels(false);
                }}
                placeholder={
                  isEn
                    ? `Search ${providerDef.name} models…`
                    : `${providerDef.name}-Modelle durchsuchen…`
                }
                className="w-full h-10 pl-9 pr-3 text-sm rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
              />
            </div>

            <div className="border border-neutral-200 dark:border-neutral-800 rounded-lg divide-y divide-neutral-200 dark:divide-neutral-800 max-h-[300px] overflow-y-auto">
              {modelsLoading && models.length === 0 ? (
                <div className="p-6 text-center text-sm text-neutral-500 dark:text-neutral-400 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isEn ? 'Loading models…' : 'Modelle werden geladen…'}</span>
                </div>
              ) : visibleModels.length === 0 ? (
                <div className="p-6 text-center text-sm text-neutral-500 dark:text-neutral-400">
                  {isEn ? 'No matching models found.' : 'Keine passenden Modelle gefunden.'}
                </div>
              ) : (
                <>
                  {visibleModels.map((m) => {
                    const isActive = selectedModel === m.id;
                    const needsPassword = needsPaidPasswordForModel(m);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          if (needsPassword) {
                            onRequestUnlock(m);
                            return;
                          }
                          setSelectedModel(m.id);
                          handleSave(m.id);
                        }}
                        className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-neutral-100 dark:bg-neutral-800/80'
                            : 'hover:bg-neutral-50 dark:hover:bg-neutral-900/60'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {needsPassword && (
                              <Lock className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                            )}
                            <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                              {m.name}
                            </span>
                          </div>
                          <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                            {m.id}
                          </div>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="text-xs text-slate-600 dark:text-slate-300">
                            {formatPriceCell(m)}
                          </div>
                          <div className="text-[11px] text-slate-400 dark:text-slate-500">
                            {m.contextLength
                              ? `${Math.round(m.contextLength / 1000)}k ${isEn ? 'context' : 'Kontext'}`
                              : ''}
                          </div>
                        </div>
                      </button>
                    );
                  })}

                  {!showAllModels && filteredModels.length > 80 && (
                    <div className="p-2.5 text-center">
                      <button
                        type="button"
                        onClick={() => setShowAllModels(true)}
                        className="text-xs font-medium text-neutral-900 dark:text-neutral-100 hover:underline cursor-pointer tabular-nums"
                      >
                        {isEn
                          ? `Show all ${filteredModels.length} models`
                          : `Alle ${filteredModels.length} Modelle anzeigen`}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Direct custom model ID entry for Ollama tags or unreleased snapshots */}
            <div className="flex items-center gap-2 pt-1">
              <input
                type="text"
                value={customModelInput}
                onChange={(e) => setCustomModelInput(e.target.value)}
                placeholder={
                  isEn
                    ? `Custom model ID (e.g. ${providerDef.defaultModel})`
                    : `Eigene Modell-ID (z. B. ${providerDef.defaultModel})`
                }
                className="flex-1 h-9 px-3 text-xs font-mono rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
              />
              <button
                type="button"
                disabled={saving || !customModelInput.trim()}
                onClick={() => {
                  const trimmed = customModelInput.trim();
                  setSelectedModel(trimmed);
                  handleSave(trimmed);
                }}
                className="h-9 px-3 text-xs font-medium rounded-md border border-neutral-300 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 hover:border-neutral-950 dark:hover:border-white disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isEn ? 'Use ID' : 'ID nutzen'}
              </button>
            </div>
          </section>

          {/* Zero Data Retention (OpenRouter) or Direct Connection note */}
          {status.provider === 'openrouter' ? (
            <section className="pt-6 border-t border-neutral-200 dark:border-neutral-800 space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <h3 className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                    {isEn ? 'Enforce Zero Data Retention (ZDR)' : 'Zero Data Retention (ZDR) erzwingen'}
                  </h3>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                    {isEn ? (
                      <>
                        Routes OpenRouter requests only to providers without prompt logging or training (
                        <span className="font-mono">zdr: true</span>, <span className="font-mono">data_collection: deny</span>).
                      </>
                    ) : (
                      <>
                        Routet Anfragen über OpenRouter nur an Provider ohne Prompt-Speicherung und Training (
                        <span className="font-mono">zdr: true</span>, <span className="font-mono">data_collection: deny</span>).
                      </>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={savingZdr}
                  aria-pressed={Boolean(status.enforceZdr)}
                  onClick={handleToggleZdr}
                  className={`px-3 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    status.enforceZdr
                      ? 'border-neutral-950 dark:border-white bg-neutral-950 dark:bg-white text-white dark:text-neutral-950'
                      : 'border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  }`}
                >
                  {status.enforceZdr ? (isEn ? 'On' : 'Aktiv') : isEn ? 'Off' : 'Aus'}
                </button>
              </div>
              {status.enforceZdr && (status.model === 'openrouter/free' || status.model.endsWith(':free')) && (
                <div className="p-2.5 rounded-md border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 text-[11.5px] text-amber-900 dark:text-amber-200 leading-relaxed">
                  {isEn ? (
                    <>
                      Note: Many free <span className="font-mono">:free</span> models do not support ZDR. If no matching endpoints are found, pick a paid ZDR-compatible model or disable ZDR.
                    </>
                  ) : (
                    <>
                      Hinweis: Viele kostenlose <span className="font-mono">:free</span>-Modelle unterstützen kein ZDR. Falls keine passenden Endpoints gefunden werden, wähle ein bezahltes ZDR-fähiges Modell oder schalte ZDR aus.
                    </>
                  )}
                </div>
              )}
            </section>
          ) : (
            <section className="pt-6 border-t border-neutral-200 dark:border-neutral-800 space-y-1">
              <h3 className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                {isEn ? 'Direct Provider Connection' : 'Direkte Anbieter-Verbindung'}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                {isEn
                  ? `Requests are sent directly to ${providerDef.name} (${status.customBaseUrl || providerDef.defaultBaseUrl}) without routing through OpenRouter.`
                  : `Anfragen gehen direkt an ${providerDef.name} (${status.customBaseUrl || providerDef.defaultBaseUrl}) ohne Umweg über OpenRouter.`}
              </p>
            </section>
          )}

          {/* Two-Person Review */}
          <section className="pt-6 border-t border-neutral-200 dark:border-neutral-800 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div ref={dualInfoRef} className="inline-flex items-center gap-1.5">
                <h3 className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                  {isEn ? 'Two-Person Review' : 'Zwei-Augen-Prinzip'}
                </h3>
                <button
                  ref={dualInfoBtnRef}
                  type="button"
                  onClick={() => {
                    if (!dualInfoOpen) {
                      updateDualPopoverPos();
                    }
                    setDualInfoOpen((v) => !v);
                  }}
                  aria-expanded={dualInfoOpen}
                  aria-label={isEn ? 'Info about Two-Person Review' : 'Info zum Zwei-Augen-Prinzip'}
                  className={`p-1 rounded-md border transition-colors cursor-pointer ${
                    dualInfoOpen
                      ? 'border-neutral-950 dark:border-white bg-neutral-950 dark:bg-white text-white dark:text-neutral-950'
                      : 'border-neutral-300 dark:border-neutral-700 text-neutral-500 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
                  }`}
                >
                  <AlertCircle className="w-3.5 h-3.5" />
                </button>

                <AnimatePresence>
                  {dualInfoOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 6, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 4, scale: 0.98 }}
                      transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
                      role="dialog"
                      aria-label={isEn ? 'Two-Person Review explanation' : 'Erklärung zum Zwei-Augen-Prinzip'}
                      style={{
                        top: dualPopoverPos.top,
                        bottom: dualPopoverPos.bottom,
                        left: dualPopoverPos.left,
                        width: dualPopoverPos.width,
                      }}
                      className="fixed z-60 max-w-[calc(100vw-24px)] p-4 rounded-lg border border-neutral-300 dark:border-neutral-800 bg-white dark:bg-[#0B0F17] shadow-xl space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-neutral-950 dark:text-white">
                          {isEn ? 'Two-Person Review' : 'Zwei-Augen-Prinzip'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setDualInfoOpen(false)}
                          aria-label={isEn ? 'Close info' : 'Info schließen'}
                          className="p-0.5 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="space-y-2 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                        <div>
                          <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                            {isEn ? 'On:' : 'An:'}
                          </span>{' '}
                          {isEn
                            ? 'After the initial pass by the primary model, a second review model independently checks the draft against the original text for overlooked mistakes.'
                            : 'Nach dem Erstlauf durch das Hauptmodell prüft ein zweites Prüfmodell den Entwurf unabhängig anhand des Originals auf übersehene Fehler.'}
                        </div>
                        <div className="pt-2 border-t border-neutral-200/80 dark:border-neutral-800">
                          <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                            {isEn ? 'Off:' : 'Aus:'}
                          </span>{' '}
                          {isEn ? (
                            <>
                              Single pass by the primary model. You can still trigger a manual check anytime via{' '}
                              <span className="font-medium text-neutral-800 dark:text-neutral-200">Verify</span>.
                            </>
                          ) : (
                            <>
                              Nur ein Durchgang durch das Hauptmodell. Bei Bedarf jederzeit manuell über{' '}
                              <span className="font-medium text-neutral-800 dark:text-neutral-200">Nachprüfen</span> auslösbar.
                            </>
                          )}
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              <button
                type="button"
                disabled={savingDual}
                aria-pressed={status.dualReviewEnabled}
                onClick={() => handleUpdateDualReview({ dualReviewEnabled: !status.dualReviewEnabled })}
                className={`px-3 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  status.dualReviewEnabled
                    ? 'border-neutral-950 dark:border-white bg-neutral-950 dark:bg-white text-white dark:text-neutral-950'
                    : 'border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                {status.dualReviewEnabled ? (isEn ? 'On' : 'Aktiv') : isEn ? 'Off' : 'Aus'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 text-xs text-neutral-500 dark:text-neutral-400">
              <span>{isEn ? 'Review model' : 'Prüfmodell'}</span>
              <span className="font-mono truncate max-w-[240px] text-neutral-700 dark:text-neutral-300">
                {status.secondaryModel}
              </span>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={secondarySearch}
                onChange={(e) => setSecondarySearch(e.target.value)}
                placeholder={isEn ? 'Search review model…' : 'Prüfmodell suchen…'}
                className="w-full h-9 pl-8 pr-3 text-xs rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] text-neutral-950 dark:text-white focus:outline-none focus:border-neutral-950 dark:focus:border-white"
              />
            </div>

            <div className="border border-neutral-200 dark:border-neutral-800 rounded-lg divide-y divide-neutral-200 dark:divide-neutral-800 max-h-[210px] overflow-y-auto">
              {filteredSecondaryModels.map((m) => {
                const isActive = status.secondaryModel === m.id;
                const needsPassword = needsPaidPasswordForModel(m);
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={savingDual}
                    onClick={() => {
                      if (needsPassword) {
                        onRequestUnlock(m, 'secondary');
                        return;
                      }
                      handleUpdateDualReview({ secondaryModel: m.id });
                    }}
                    className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-neutral-100 dark:bg-neutral-800/80'
                        : 'hover:bg-neutral-50 dark:hover:bg-neutral-900/60'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {needsPassword && (
                          <Lock className="w-3 h-3 text-neutral-400 dark:text-neutral-500 shrink-0" />
                        )}
                        <span className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                          {m.name}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-neutral-500 dark:text-neutral-400 truncate">
                        {m.id}
                      </div>
                    </div>
                    <div className="shrink-0 text-right tabular-nums text-[11px] text-neutral-500 dark:text-neutral-400">
                      {formatPriceCell(m)}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Reset workspace data */}
          <section className="pt-6 border-t border-neutral-200 dark:border-neutral-800 space-y-2.5">
            <div className="space-y-0.5">
              <h3 className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                {isSupabaseMode
                  ? isEn
                    ? 'Reset personal account data'
                    : 'Persönliche Konto-Daten zurücksetzen'
                  : isEn
                    ? 'Reset local storage'
                    : 'Lokalen Speicher zurücksetzen'}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                {isSupabaseMode
                  ? isEn
                    ? 'Resets your personal glossary, rules and preferences and deletes saved history and chats from Supabase. Shared team keys stay untouched.'
                    : 'Setzt dein persönliches Wörterbuch, deine Regeln und Einstellungen zurück und löscht Verlauf und Chats aus Supabase. Gemeinsame API-Schlüssel bleiben erhalten.'
                  : isEn
                    ? 'Clears local üxz settings, keys, drafts and history in this browser. Server data and cookies remain intact.'
                    : 'Entfernt lokal gespeicherte üxz-Einstellungen, Schlüssel, Entwürfe und Verläufe in diesem Browser. Serverdaten und Cookies bleiben erhalten.'}
              </p>
            </div>
            {resetError && <p role="alert" className="text-sm text-rose-600">{resetError}</p>}
            {confirmClearAll ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={handleClearEverything}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {clearingAll
                    ? isEn
                      ? 'Deleting…'
                      : 'Löscht…'
                    : isSupabaseMode
                      ? (isEn ? 'Confirm personal account reset' : 'Persönlichen Kontoreset bestätigen')
                      : (isEn ? 'Confirm local deletion' : 'Lokales Löschen bestätigen')}
                </button>
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={() => setConfirmClearAll(false)}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  {isEn ? 'Cancel' : 'Abbrechen'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-rose-300 dark:border-rose-900/70 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {isSupabaseMode
                  ? (isEn ? 'Reset personal account data' : 'Persönliche Kontodaten zurücksetzen')
                  : (isEn ? 'Delete local data' : 'Lokale Daten löschen')}
              </button>
            )}
          </section>
            </>
          )}
        </div>
      </motion.aside>
    </div>
  );
}
