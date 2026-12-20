import { CHAT_PAGE_SIZE, compareChats, type ChatCursor } from '../lib/chatPages';
import { correctDocument, correctionInput, correctionRequest, documentHistory, documentRole, isFactCheck, parseBatch, SECTION_PROMPT } from '../lib/fullCorrection';
import { EditorialMemory, useEditorialMemory } from './EditorialMemory';
import { estimateResearch, researchJournal, VERIFY_MEANING, type ResearchMode } from '../lib/research';
import { conversationTasks, referencedTasks, startsTask, taskHistory, taskTitle, type TaskChoice } from '../lib/taskContext';
import { taskReference } from '../lib/documentRequest';
import { checkFacts } from '../lib/factCheck';
import { splitCorrectedDraftSection } from '../lib/correctedDraft';
import { DEFAULT_CHAT_PROMPT, documentExcerpt, documentRanges, factCheckPrompt, followUpSources, forkChat, modelHistory, researchContext, sourceNotes } from '../lib/chatContext';
import { ChatDraftPanel, type DraftSuggestion } from './ChatDraftPanel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Languages,
  Loader2,
  Mic,
  MicOff,
  PanelLeft,
  PanelLeftClose,
  Paperclip,
  Pencil,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  clearChatSessions,
  deleteChatSession,
  executeWebSearch,
  planChatSearch,
  fetchChatSessions,
  saveChatSession,
  streamChatRequest,
} from '../lib/apiClient';
import { useUiLang } from '../lib/i18n';
import { getProviderDefinition } from '../lib/providers';
import { getSearchProviderDefinition, searchWithProviders, selectedSearchProviders } from '../lib/searchProviders';
import { ChatMarkdown } from './ChatMarkdown';
import type {
  ChatAttachment,
  ChatMessage,
  ChatReplyVersion,
  ChatSearchSource,
  ChatSession,
  OpenRouterStatus,
  WritingPreferences,
} from '../types';

interface ChatWorkspaceProps {
  account: string;
  status: OpenRouterStatus;
  preferences: WritingPreferences;
  draftText: string;
  onChangeDraft: (text: string) => void;
  onOpenSettings: (tab?: 'llm' | 'search') => void;
  onSendToEditor: (text: string) => void;
  onOpenEditor: () => void;
  onSendToTranslate: (text: string) => void;
}

const ACCEPTED_FILE_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.json',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.py',
  '.html',
  '.css',
  '.yaml',
  '.yml',
  '.log',
  '.sql',
  '.xml',
]);

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return (w.SpeechRecognition || w.webkitSpeechRecognition || null) as SpeechRecognitionCtor | null;
}

function getEffectiveAssistantState(msg: ChatMessage): {
  draftOffset?: number;
  content: string;
  reasoning?: string;
  model?: string;
  sources?: ChatSearchSource[];
  interrupted?: boolean;
  versionIndex: number;
  versionCount: number;
} {
  if (msg.versions && msg.versions.length > 0) {
    const idx = Math.min(msg.versions.length - 1, Math.max(0, msg.activeVersionIndex ?? msg.versions.length - 1));
    const v = msg.versions[idx];
    return {
      content: v.content,
      reasoning: v.reasoning,
      model: v.model ?? msg.model,
      sources: v.sources,
      draftOffset: v.draftOffset,
      interrupted: v.interrupted,
      versionIndex: idx,
      versionCount: msg.versions.length,
    };
  }
  return {
    content: msg.content,
    reasoning: msg.reasoning,
    model: msg.model,
    sources: msg.sources,
    draftOffset: msg.draftOffset,
    interrupted: msg.interrupted,
    versionIndex: 0,
    versionCount: 1,
  };
}

function createEmptySession(title = 'Neuer Chat'): ChatSession {
  const now = new Date().toISOString();
  return {
    id: `chat_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    title,
    systemPrompt: '',
    temperature: 0.6,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

export function ChatWorkspace({
  account,
  status,
  preferences,
  draftText,
  onChangeDraft,
  onOpenSettings,
  onSendToEditor,
  onOpenEditor,
  onSendToTranslate,
}: ChatWorkspaceProps) {
  const { uiLang } = useUiLang();
  const isEn = uiLang === 'en';
  const memory = useEditorialMemory(account);
  const [researchMode, setResearchMode] = useState<ResearchMode>('quick');
  const [reuse, setReuse] = useState(true);
  const [draftTarget, setDraftTarget] = useState<'editor' | 'chat' | null>(null);
  const providerDef = getProviderDefinition(status.provider);
  const searchProviders = selectedSearchProviders(status.search, preferences.settings?.additionalSearchProviders);
  const searchReady = searchProviders.length > 0;
  const searchNames = searchProviders.map((id) => getSearchProviderDefinition(id).shortName).join(' + ');
  const searchBadge = searchProviders.length > 1
    ? `${searchProviders.length} ${isEn ? 'providers' : 'Anbieter'}`
    : searchNames;

  const [sessions, renderSessions] = useState<ChatSession[]>([]);
  const sessionList = useRef<ChatSession[]>([]);
  const persisted = useRef(new Map<string, { local: ChatSession; version: string }>());
  const channel = useRef<BroadcastChannel | null>(null);
  const disposed = useRef(false);

  function rememberLoaded(rows: ChatSession[]) {
    for (const row of rows) {
      if (!sessionList.current.some(s => s.id === row.id)) {
        persisted.current.set(row.id, { local: row, version: row.updatedAt });
      }
    }
  }
  const unsentChats = useRef(new Set<string>());
  const startedComposing = useRef(false);
  const setSessions = useCallback((update: ChatSession[] | ((list: ChatSession[]) => ChatSession[])) => {
    sessionList.current = typeof update === 'function' ? update(sessionList.current) : update;
    renderSessions(sessionList.current);
  }, []);
  const [correctionProgress, setCorrectionProgress] = useState('');
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [draftSession, setDraftSession] = useState<ChatSession>(() =>
    createEmptySession(isEn ? 'New Chat' : 'Neuer Chat')
  );

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [olderCursor, setOlderCursor] = useState<ChatCursor | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const historyRevision = useRef(0);
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClearChats, setConfirmClearChats] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  const [draftOpen, setDraftOpen] = useState(false);
  const [selection, setSelection] = useState({ start: 0, end: 0, text: '' });
  const [suggestion, setSuggestion] = useState<DraftSuggestion | null>(null);
  const [editSelection, setEditSelection] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [applyPreferences, setApplyPreferences] = useState(true);
  const [webSearchEnabled, setWebSearchEnabled] = useState(searchReady);
  const [searchingWeb, setSearchingWeb] = useState(false);
  const prevSearchConfiguredRef = useRef(searchReady);

  useEffect(() => {
    const isNowConfigured = searchReady;
    if (isNowConfigured && !prevSearchConfiguredRef.current) {
      setWebSearchEnabled(true);
    } else if (!isNowConfigured && prevSearchConfiguredRef.current) {
      setWebSearchEnabled(false);
    }
    prevSearchConfiguredRef.current = isNowConfigured;
  }, [searchReady]);

  type Composer = { task?: TaskChoice | `resume:${string}`; text: string; files: ChatAttachment[]; reading: number };
  const [composers, setComposers] = useState<Record<string, Composer>>({});
  const [dragOver, setDragOver] = useState(false);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingSessionId, setStreamingSessionId] = useState<string | null>(null);
  const [retryNotice, setRetryNotice] = useState<{ attempt: number; waitSeconds: number } | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingMessageText, setEditingMessageText] = useState('');

  const [expandedReasoning, setExpandedReasoning] = useState<Record<string, boolean>>({});
  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [isDictating, setIsDictating] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const autoFollowRef = useRef<boolean>(true);
  const programmaticScrollRef = useRef<boolean>(false);
  const lastScrollTopRef = useRef<number>(0);

  const speechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);

  const activeSession = useMemo(() => {
    return sessions.find((s) => s.id === activeSessionId) ?? draftSession;
  }, [sessions, activeSessionId, draftSession]);

  const key = activeSession.id;
  const { groups: tasks, active: currentTask } = useMemo(() => conversationTasks(activeSession.messages), [activeSession.messages]);
  const titles = useMemo(() => new Map([...tasks].map(([id, messages], i) =>
    [id, (i + 1) + ' · ' + taskTitle(messages)])), [tasks]);
  const documentState = useMemo(() => documentHistory(currentTask), [currentTask]);
  const empty: Composer = { text: '', files: [], reading: 0 };
  const { task = 'auto', text: inputText, files: pendingAttachments, reading } = composers[key] ?? empty;
  // Each callback closes over its originating session, even during asynchronous reads.
  function changeComposer(update: (value: Composer) => Composer, requireExisting = false) {
    startedComposing.current = true;
    setComposers(all => {
      if (requireExisting && !all[key]) return all;
      return { ...all, [key]: update(all[key] ?? empty) };
    });
  }
  function setInputText(value: string | ((text: string) => string)) {
    changeComposer(c => ({ ...c, text: typeof value === 'string' ? value : value(c.text) }));
  }
  function clearComposer(id: string) {
    setComposers(all => {
      const next = { ...all };
      delete next[id];
      return next;
    });
  }
  function keepUnsentChat() {
    if (activeSessionId || (!inputText && !pendingAttachments.length && !reading)) return;
    const title = (isEn ? 'Draft · ' : 'Entwurf · ') + (inputText.trim() || pendingAttachments[0]?.name || draftSession.title).slice(0, 48);
    unsentChats.current.add(key);
    setSessions(list => [{ ...draftSession, title }, ...list.filter(s => s.id !== key)]);
    setDraftSession(createEmptySession(isEn ? 'New Chat' : 'Neuer Chat'));
  }
  function stopDictation() {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    rec?.stop();
    setIsDictating(false);
  }

  useEffect(() => {
    stopDictation();
    setDraftOpen(false);
    setDraftTarget(null);
    setEditSelection(false);
    setSelection({ start: 0, end: 0, text: '' });
  }, [activeSession.id]);

  const systemPresets = useMemo(
    () => [
      {
        id: 'default',
        label: isEn ? 'Conversation' : 'Gespräch',
        prompt: '',
      },
      {
        id: 'factcheck',
        label: isEn ? 'Fact-check draft' : 'Fakten prüfen',
        prompt: factCheckPrompt(isEn),
      },
      {
        id: 'editor',
        label: isEn ? 'Editorial & Style Coach' : 'Stil- & Lektorats-Coach',
        prompt: isEn
          ? 'You are a meticulous senior editor. Critique clarity, rhythm, structure, and word choice precisely, offering concrete before/after rewrites.'
          : 'Du bist ein präziser Cheflektor. Analysiere Klarheit, Rhythmus, Struktur und Wortwahl konstruktiv und liefere konkrete Vorher/Nachher-Verbesserungen.',
      },
      {
        id: 'research',
        label: isEn ? 'Fact-Checked Analyst' : 'Fakten-Analyst',
        prompt: isEn
          ? 'Verify claims rigorously, distinguish established facts from uncertainty, cite provided search sources inline as [1], [2], and structure findings cleanly.'
          : 'Prüfe Aussagen kritisch, trenne belegte Fakten von offenen Punkten, zitiere Webquellen als [1], [2] und strukturiere Ergebnisse klar.',
      },
      {
        id: 'code',
        label: isEn ? 'TypeScript & Systems Engineer' : 'TypeScript- & System-Architekt',
        prompt: isEn
          ? 'Act as a principal software engineer. Spot edge cases, security boundaries, and performance bottlenecks concisely with clean, typed code blocks.'
          : 'Handle als Senior Software Engineer. Erkenne Edge-Cases, Sicherheitslücken und Performance-Engpässe präzise mit sauberen, typisierten Code-Beispielen.',
      },
    ],
    [isEn]
  );

  // Load saved chats on mount
  useEffect(() => {
    let active = true;
    fetchChatSessions()
      .then((loaded) => {
        if (!active) return;
        setOlderCursor(loaded.length === CHAT_PAGE_SIZE ? loaded.at(-1)! : null);
        rememberLoaded(loaded);
        const hadSessions = sessionList.current.length > 0;
        setSessions(list => [...list, ...loaded.filter(row => !list.some(s => s.id === row.id))].sort(compareChats));
        if (!hadSessions && !startedComposing.current && loaded.length > 0) {
          setActiveSessionId(loaded[0].id);
        }
      })
      .catch(error => { if (active) setChatError(String(error)); })
      .finally(() => {
        if (active) setSessionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Stop speech synthesis & streaming on unmount
  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      abortRef.current?.abort();
      recognitionRef.current?.stop();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, Math.max(44, el.scrollHeight))}px`;
  }, [inputText]);

  const updateScrollToBottomVisibility = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) {
      setShowScrollToBottom(false);
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollToBottom(distanceFromBottom > 180);

    if (!programmaticScrollRef.current) {
      if (distanceFromBottom <= 24) {
        autoFollowRef.current = true;
      } else if (el.scrollTop < lastScrollTopRef.current - 2 || el.scrollTop > lastScrollTopRef.current + 2) {
        autoFollowRef.current = false;
      }
    }
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  const scrollToBottom = useCallback(() => {
    autoFollowRef.current = true;
    const el = scrollContainerRef.current;
    if (el) {
      programmaticScrollRef.current = true;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      lastScrollTopRef.current = el.scrollTop;
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
    setShowScrollToBottom(false);
  }, []);

  const lastActiveMessage = activeSession.messages[activeSession.messages.length - 1];
  const lastActiveAssistantEff =
    lastActiveMessage?.role === 'assistant' ? getEffectiveAssistantState(lastActiveMessage) : null;
  const isLastReasoningExpanded = Boolean(lastActiveMessage && expandedReasoning[lastActiveMessage.id]);

  useEffect(() => {
    const raf = requestAnimationFrame(updateScrollToBottomVisibility);
    return () => cancelAnimationFrame(raf);
  }, [activeSession.id, activeSession.messages.length, isStreaming, updateScrollToBottomVisibility]);

  useEffect(() => {
    if (!isStreaming || !autoFollowRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      programmaticScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      setShowScrollToBottom(false);
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [
    isStreaming,
    lastActiveAssistantEff?.content,
    isLastReasoningExpanded ? lastActiveAssistantEff?.reasoning : '',
    isLastReasoningExpanded,
  ]);

  const pendingWrite = useRef(Promise.resolve());
  const writeSession = useCallback((session: ChatSession) => {
    pendingWrite.current = pendingWrite.current.then(async () => {
      if (disposed.current) return;
      const expected = persisted.current.get(session.id)?.version;
      const updatedAt = expected && Date.parse(session.updatedAt) <= Date.parse(expected)
        ? new Date(Date.parse(expected) + 1).toISOString() : session.updatedAt;
      const saved = await saveChatSession({ ...session, updatedAt }, account, expected);
      const last = session.messages.at(-1);
      const pending = last?.role === 'assistant' && !last.content && !last.interrupted;
      if (saved) {
        persisted.current.set(session.id, { local: session, version: updatedAt });
        if (!pending && sessionList.current.includes(session)) channel.current?.postMessage(session.id);
        return;
      }

      // Streaming checkpoints and placeholders are followed by a final snapshot.
      // Fork only that snapshot so the in-flight response keeps its original target.
      if (disposed.current || pending || !sessionList.current.includes(session)) return;
      const branch = forkChat(session, isEn);
      if (!await saveChatSession(branch, account)) throw new Error('Conflict saving branch');
      persisted.current.set(branch.id, { local: branch, version: branch.updatedAt });
      if (sessionList.current.includes(session)) {
        setSessions(list => [branch, ...list.filter(row => row.id !== session.id)]);
        setActiveSessionId(id => id === session.id ? branch.id : id);
        setChatError(isEn ? 'Concurrent edit. Your version was saved as a branch. Reload to see both.'
          : 'Parallel bearbeitet. Deine Fassung wurde als Zweig gesichert. Nach dem Neuladen siehst du beide.');
      }
    }).catch(() => {
      setChatError(isEn ? 'This conversation could not be saved.' : 'Dieses Gespräch konnte nicht gespeichert werden.');
    });
    return pendingWrite.current;
  }, [account, isEn, setSessions]);

  // Broadcast only the id. Read through the authenticated storage adapter, and
  // never replace local edits or a streaming response with a remote snapshot.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bus = new BroadcastChannel('uxz-chats-' + account);
    channel.current = bus;
    bus.onmessage = async ({ data: id }) => {
      const known = persisted.current.get(id);
      if (!known || !sessionList.current.includes(known.local)) return;
      const page = await fetchChatSessions().catch(() => []);
      const latest = page.find(row => row.id === id);
      if (channel.current !== bus || !latest || !sessionList.current.includes(known.local)
        || Date.parse(latest.updatedAt) <= Date.parse(known.version)) return;
      persisted.current.set(id, { local: latest, version: latest.updatedAt });
      setSessions(list => list.map(row => row.id === id ? latest : row).sort(compareChats));
    };
    return () => { channel.current = null; bus.close(); };
  }, [account, setSessions]);

  const persistSessionState = useCallback((nextSession: ChatSession) => {
    setSessions((prev) => {
      const others = prev.filter((s) => s.id !== nextSession.id);
      return [nextSession, ...others].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    });
    setActiveSessionId(nextSession.id);
    if (unsentChats.current.has(nextSession.id) && !nextSession.messages.length) return Promise.resolve();
    unsentChats.current.delete(nextSession.id);
    return writeSession(nextSession);
  }, [writeSession]);

  function updateSessionMetadata(patch: Partial<Pick<ChatSession, 'title' | 'systemPrompt' | 'temperature'>>) {
    const updated: ChatSession = {
      ...activeSession,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    if (sessions.some((s) => s.id === updated.id)) {
      void persistSessionState(updated);
    } else {
      setDraftSession(updated);
    }
  }

  function saveDocumentEntry(role: 'saved' | 'decision', content: string) {
    if (isStreaming || !content.trim()) return;
    const now = new Date().toISOString();
    const entry: ChatMessage = {
      id: 'msg_' + crypto.randomUUID().slice(0, 12), role: 'user', documentRole: role, createdAt: now,
      content: role === 'saved' ? (isEn ? 'Draft saved' : 'Arbeitsfassung gespeichert') : content.trim(),
      correctionDraft: role === 'saved' ? content : undefined,
    };
    void persistSessionState({
      ...activeSession, updatedAt: now, messages: [...activeSession.messages, entry],
      title: activeSession.messages.length ? activeSession.title : content.trim().slice(0, 56),
    });
  }

  function handleNewChat() {
    startedComposing.current = true;
    if (isStreaming) {
      abortRef.current?.abort();
    }
    keepUnsentChat();
    const fresh = createEmptySession(isEn ? 'New Chat' : 'Neuer Chat');
    fresh.systemPrompt = activeSession.systemPrompt;
    fresh.temperature = activeSession.temperature;
    setDraftSession(fresh);
    setActiveSessionId('');
    setChatError(null);
    setEditingMessageId(null);
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setSidebarOpen(false);
    }
    textareaRef.current?.focus();
  }

  async function loadOlder() {
    if (!olderCursor || loadingOlder) return;
    const revision = historyRevision.current;
    setLoadingOlder(true);
    try {
      const page = await fetchChatSessions(olderCursor);
      if (revision !== historyRevision.current) return;
      rememberLoaded(page);
      setSessions(list => [...list, ...page.filter(row => !list.some(s => s.id === row.id))].sort(compareChats));
      setOlderCursor(page.length === CHAT_PAGE_SIZE ? page.at(-1)! : null);
    } catch (error) { setChatError(String(error)); }
    finally { setLoadingOlder(false); }
  }

  async function handleDeleteSession(id: string) {
    if (streamingSessionId === id) {
      abortRef.current?.abort();
    }
    setConfirmDeleteId((curr) => (curr === id ? null : curr));
    await pendingWrite.current;
    if (!unsentChats.current.delete(id)) {
      try { await deleteChatSession(id); } catch (error) { setChatError(String(error)); return; }
    }
    persisted.current.delete(id);
    clearComposer(id);
    historyRevision.current++;
    const updated = sessionList.current.filter(s => s.id !== id);
    setSessions(updated);
    setActiveSessionId(current => current === id ? updated[0]?.id ?? '' : current);
    setDraftSession(current => current.id === id ? createEmptySession(isEn ? 'New Chat' : 'Neuer Chat') : current);
  }

  async function handleClearAllChats() {
    if (isStreaming) abortRef.current?.abort();
    await pendingWrite.current;
    try { await clearChatSessions(); } catch (error) { setChatError(String(error)); return; }
    historyRevision.current++;
    setOlderCursor(null);
    setSessions([]);
    setComposers({});
    unsentChats.current.clear();
    persisted.current.clear();
    setActiveSessionId('');
    setDraftSession(createEmptySession(isEn ? 'New Chat' : 'Neuer Chat'));
    setConfirmDeleteId(null);
    setConfirmClearChats(false);
  }

  async function handleFilesAdded(files: FileList | File[]) {
    changeComposer(c => ({ ...c, reading: c.reading + 1 }));
    const nextList: ChatAttachment[] = [];
    for (const file of Array.from(files).slice(0, 5 - pendingAttachments.length)) {
      const ext = file.name.includes('.') ? '.' + file.name.split('.').pop()!.toLowerCase() : '';
      if (!ACCEPTED_FILE_EXTENSIONS.has(ext) && !file.type.startsWith('text/')) {
        setChatError(
          isEn
            ? `Unsupported file format (${file.name}). Please attach text, markdown, code, JSON, or CSV files.`
            : `Nicht unterstütztes Dateiformat (${file.name}). Bitte Text-, Markdown-, Code-, JSON- oder CSV-Dateien anhängen.`
        );
        continue;
      }
      if (file.size > 250_000) {
        setChatError(
          isEn
            ? `${file.name} is too large (max. 250 KB for prompt context).`
            : `${file.name} ist zu groß (max. 250 KB für den Chat-Kontext).`
        );
        continue;
      }
      try {
        const text = await file.text();
        nextList.push({
          id: `att_${crypto.randomUUID().slice(0, 10)}`,
          name: file.name.slice(0, 120),
          size: file.size,
          content: text,
        });
      } catch {
        // ignore unreadable file
      }
    }
    changeComposer(c => ({ ...c, reading: c.reading - 1, files: [...c.files, ...nextList].slice(0, 5) }), true);
  }

  async function runAssistantTurn(baseSession: ChatSession, targetAssistantMsgId: string, editTarget?: Omit<DraftSuggestion, 'replacement'>, resume = false) {
    if (!status.configured) {
      setChatError(
        isEn
          ? 'Please configure an AI provider & API key first.'
          : 'Bitte hinterlege zuerst einen KI-Anbieter & API-Schlüssel.'
      );
      onOpenSettings('llm');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    autoFollowRef.current = true;
    setIsStreaming(true);
    setStreamingSessionId(baseSession.id);
    setChatError(null);
    setRetryNotice(null);

    const lastUserIdx = [...baseSession.messages].reverse().findIndex((m) => m.role === 'user');
    const actualUserIdx = lastUserIdx >= 0 ? baseSession.messages.length - 1 - lastUserIdx : -1;
    const latestUserMsg = actualUserIdx >= 0 ? baseSession.messages[actualUserIdx] : null;

    let liveSources: ChatSearchSource[] | undefined;
    let searchQueryUsed: string | undefined;
    let searchFailed = false;
    let searchProviderLabel = searchNames;
    const webSearchActive = webSearchEnabled && searchReady;

    if (!latestUserMsg) {
      setIsStreaming(false);
      setStreamingSessionId(null);
      return;
    }
    const previousTurns = taskHistory(baseSession.messages.slice(0, actualUserIdx), latestUserMsg);
    const reference = taskReference(latestUserMsg.content);
    const instruction = reference?.instruction || latestUserMsg.content;
    const previousResearch = [...previousTurns].reverse().find(m => m.researchCache);
    const priorDocument = documentHistory(previousTurns);
    const presetCheck = baseSession.systemPrompt === factCheckPrompt(isEn)
      && !correctionRequest(latestUserMsg.content)
      && (latestUserMsg.attachments?.length || latestUserMsg.content.length > 300 && latestUserMsg.content.includes('\n'));
    const full = !editTarget && !latestUserMsg.draftContext?.includes('Return just the replacement text for the selected passage.')
      ? correctionInput(presetCheck ? { ...latestUserMsg, content: 'Fact-check this draft:\n' + latestUserMsg.content } : latestUserMsg, previousTurns)
      : null;

    let journal: ReturnType<typeof researchJournal> | undefined;
    function updateReply(patch: Partial<ChatReplyVersion>, persist = false, checkpoint = false) {
      const current = sessionList.current.find(s => s.id === baseSession.id);
      if (!current) return;
      const snapshot = {
        ...current,
        updatedAt: new Date().toISOString(),
        messages: current.messages.map(m => {
          if (m.id !== targetAssistantMsgId) {
            if (persist && journal && m.id === previousResearch?.id) return { ...m, researchCache: undefined };
            return m;
          }
          const changes = { ...patch, ...(checkpoint ? { interrupted: true } : {}), sources: liveSources, searchQuery: searchQueryUsed };
          const versions = m.versions?.map((v, index, list) => index === list.length - 1 ? { ...v, ...changes } : v);
          return { ...m, ...changes, versions, researchCache: persist && journal ? journal.snapshot() : m.researchCache };
        }),
      };
      if (!checkpoint) setSessions(list => list.map(s => s.id === snapshot.id ? snapshot : s));
      if (persist) return writeSession(snapshot);
    }
    const saveInterrupted = () => { if (!disposed.current) void updateReply({ interrupted: true }, true); };
    controller.signal.addEventListener('abort', saveInterrupted, { once: true });
    try {
      if (reference && !reference.instruction && latestUserMsg.resumeTaskId && !latestUserMsg.attachments?.length) {
        await updateReply({ content: (isEn ? 'Back to “' : 'Zurück bei „') + taskTitle(previousTurns) + (isEn ? '”.' : '“.') }, true);
        return;
      }
      if (!full && !editTarget && !latestUserMsg.attachments?.length && !latestUserMsg.draftContext
        && correctionRequest(latestUserMsg.content)
        && /\b(?:artikel|text|beitrag|entwurf|article|draft)\s+(?:über|zu[mr]?|about|on)\s+/i.test(latestUserMsg.content)) {
        await updateReply({ content: isEn
          ? 'Please paste the article or attach the draft you want me to check.'
          : 'Bitte füge den gemeinten Artikel hier ein oder hänge ihn als Datei an. Dann prüfe ich genau diese Fassung.' }, true);
        return;
      }
      const factCheck = full && isFactCheck(full.instruction);
      const needsResearch = !full || (!factCheck && /(?:recherch|beleg|verifi|research|sources)/i.test(full.instruction));
      if (webSearchActive && needsResearch && !editTarget && latestUserMsg.content.trim()) {
        setSearchingWeb(true);
        const queries = await planChatSearch({
          text: instruction,
          context: researchContext(previousTurns, latestUserMsg),
          model: status.model,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        if (queries === null) {
          searchFailed = true;
          setChatError(isEn ? 'Search planning failed. Using the conversation so far.' : 'Die Suchplanung ist fehlgeschlagen. Die Antwort nutzt den bisherigen Verlauf.');
        } else if (queries.length > 0) {
          searchQueryUsed = queries.join(' · ');
          const results = await searchWithProviders(queries, searchProviders, controller.signal, executeWebSearch);
          setSearchingWeb(false);
          if (controller.signal.aborted) return;

          liveSources = results.sources;
          searchFailed = results.successes.length === 0;
          searchProviderLabel = results.successes.map((id) => getSearchProviderDefinition(id).name).join(' + ');
          if (results.failures.size) {
            setChatError([...results.failures].map(([id, error]) =>
              `${getSearchProviderDefinition(id).name} · ${error}`
            ).join(' | '));
          }
        }
        setSearchingWeb(false);
      }

      if (!searchQueryUsed) liveSources = followUpSources(previousTurns, latestUserMsg);
      const evidence = liveSources?.length
        ? (searchQueryUsed ? 'New search results:' : 'Earlier evidence for this task. No fresh search. Check applicability to the latest revision:') + '\n' + documentExcerpt(sourceNotes(liveSources), instruction, 9000)
        : searchFailed ? 'The search failed. Explain which claims remain unresolved using the evidence already in the conversation.'
        : searchQueryUsed ? 'This search returned no sources.' : '';

      if (full) {
        const request = async (systemPrompt: string, data: object) => {
          const result = await streamChatRequest({
            sectionBatch: true,
            messages: [{ role: 'user', content: JSON.stringify(data) }],
            systemPrompt,
            applyPreferences: systemPrompt === SECTION_PROMPT && applyPreferences, preferences, model: status.model, temperature: 0,
            signal: controller.signal, onDelta: () => {}, onRetryNotice: setRetryNotice,
          });
          if (!result.ok) throw new Error(result.error);
          return result.text;
        };
        const notes: string[] = [];
        let text = full.text;
        let protectedTerms: string[] | undefined;
        if (factCheck) {
          const mode = latestUserMsg.researchMode ?? researchMode;
          const previous = baseSession.messages.find(m => m.id === targetAssistantMsgId && m.researchCache) ?? previousResearch;
          const scope = JSON.stringify([status.provider, status.model, mode, isEn, searchProviders, webSearchActive, memory.revision]);
          journal = researchJournal(scope, resume || reuse ? previous?.researchCache : undefined);
          let lastCheckpoint = 0;
          const checked = await checkFacts(text, {
            mode, journal, sourcePreferences: memory.sourcePreferences,
            english: isEn, signal: controller.signal, request,
            search: webSearchActive ? async query => {
              const results = await searchWithProviders([query], searchProviders, controller.signal,
                (q, count, signal, provider) => executeWebSearch(q, mode === 'deep' ? 8 : count, signal, provider, mode === 'deep'));
              if (!results.successes.length) throw new Error('Search failed');
              return results.sources;
            } : undefined,
            update: state => {
              setCorrectionProgress(state.progress);
              liveSources = state.sources;
              updateReply({ content: state.notes });
              if (journal?.records.size && (Date.now() - lastCheckpoint > 15000 || state.done)) {
                lastCheckpoint = Date.now();
                void updateReply({ content: state.notes }, true, true);
              }
            },
          });
          notes.push(checked.notes);
          text = checked.text;
          protectedTerms = checked.protectedTerms;
        }
        const previousFindings = !factCheck && previousTurns.length && !latestUserMsg.attachments?.length && !correctionRequest(latestUserMsg.content)?.pasted
          ? researchContext(previousTurns, { ...latestUserMsg, draftContext: undefined }) : '';
        const skipped: string[] = [];
        const issues: Record<string, string> = isEn
          ? { structure: 'structure', name: 'name', numbers: 'figures', quotation: 'quotation', length: 'shortened', fact: 'fact', meaning: 'meaning' }
          : { structure: 'Struktur', name: 'Name', numbers: 'Zahlen', quotation: 'Zitat', length: 'Kürzung', fact: 'Fakt', meaning: 'Bedeutung' };
        const correctedText = await correctDocument(text, controller.signal, sections => request(SECTION_PROMPT, {
          instruction: factCheck ? 'Factual edits are complete. Only fix grammar, spelling and punctuation. Preserve every fact.' : full.instruction,
          previousFindings, evidence, sections, editorialPreferences: memory.prompt || undefined,
          decisions: latestUserMsg.documentRole === 'source' ? [] : priorDocument.decisions.slice(-12),
        }), (done, total) => setCorrectionProgress(isEn ? 'Proofreading · ' + done + '/' + total : 'Vollkorrektur · ' + done + '/' + total),
        isEn ? 'Incomplete correction.' : 'Unvollständige Korrektur.',
        (id, issue) => skipped.push('#' + id + ' (' + issues[issue] + ')'), protectedTerms, async pairs => {
          const approved = parseBatch(await request(VERIFY_MEANING, { pairs }))?.approved;
          return Array.isArray(approved) ? approved.filter(Number.isInteger) : [];
        });
        if (skipped.length) notes.push((isEn ? '**Review manually** · Proofreading skipped for ' : '**Bitte prüfen** · Sprachkorrektur übersprungen für ') + skipped.join(', '));
        controller.signal.throwIfAborted();
        controller.signal.removeEventListener('abort', saveInterrupted);
        const heading = isEn ? '## Corrected Draft' : '## Korrigierte Fassung';
        const intro = [...notes, heading].join('\n\n') + '\n';
        await updateReply({ content: intro + correctedText, draftOffset: intro.length }, true);
        return;
      }
      if (liveSources) updateReply({});

      const result = await streamChatRequest({
        messages: modelHistory(previousTurns, latestUserMsg, evidence),
        systemPrompt: memory.prompt
          ? [baseSession.systemPrompt || DEFAULT_CHAT_PROMPT, 'Editorial preferences. Follow the current request first.', memory.prompt].join('\n')
          : baseSession.systemPrompt,
        applyPreferences,
        temperature: baseSession.temperature ?? 0.6,
        model: status.model,
        preferences,
        webSearch: searchQueryUsed && liveSources?.length ? { active: true, provider: searchProviderLabel } : undefined,
        signal: controller.signal,
        onDelta: (accText) => {
          updateReply({ content: accText });
        },
        onReasoningDelta: (accReasoning) => {
          updateReply({ reasoning: accReasoning });
        },
        onRetryNotice: setRetryNotice,
      });

      if (controller.signal.aborted) return;
      if (!result.ok) {
        saveInterrupted();
        setChatError(result.error);
        return;
      }

      if (editTarget && result.text.trim()) {
        const replacement = splitCorrectedDraftSection(result.text)?.correctedBody ?? result.text.trim();
        if (replacement) setSuggestion({ ...editTarget, replacement });
      }
      controller.signal.removeEventListener('abort', saveInterrupted);
      await updateReply({ content: result.text, reasoning: result.reasoning || undefined, model: status.model }, true);
    } catch (err) {
      if (!controller.signal.aborted) {
        saveInterrupted();
        setChatError(err instanceof Error ? err.message : (isEn ? 'Streaming failed.' : 'Streaming fehlgeschlagen.'));
      }
    } finally {
      controller.signal.removeEventListener('abort', saveInterrupted);
      if (abortRef.current === controller) {
        abortRef.current = null;
        setCorrectionProgress('');
        setIsStreaming(false);
        setStreamingSessionId(null);
        setSearchingWeb(false);
        setRetryNotice(null);
      }
    }
  }

  async function handleSendMessage() {
    const rawText = inputText.trim();
    if ((!rawText && pendingAttachments.length === 0) || isStreaming || reading || needsTaskChoice) return;

    const now = new Date().toISOString();
    const hasSelection = selection.text === draftText && selection.end > selection.start;
    const edit = includeEditor && editSelection && hasSelection;
    const passage = hasSelection ? draftText.slice(selection.start, selection.end) : '';
    if (edit && passage.length > 16000) {
      setChatError(isEn ? 'Select at most 16,000 characters for a revision.' : 'Bitte für eine Überarbeitung höchstens 16.000 Zeichen markieren.');
      return;
    }
    const draftContext = includeEditor && draftText && !(chooseTarget && target === 'chat') ? [
      'Current editor draft (reference):', documentExcerpt(draftText, rawText, 10000),
      ...(passage ? ['Selected passage:', edit ? passage : documentExcerpt(passage, rawText, 5000)] : []),
      ...(edit ? ['Return just the replacement text for the selected passage. Keep the surrounding text unchanged.'] : []),
    ].join('\n') : undefined;
    const userMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 12)}`,
      role: 'user',
      content: rawText,
      draftContext,
      taskStart: newTask,
      resumeTaskId,
      correctionDraft: includeEditor && !edit && correctionRequest(rawText) && (!chooseTarget || target === 'editor') ? draftText : undefined,
      attachments: pendingAttachments.length > 0 ? [...pendingAttachments] : undefined,
      createdAt: now,
    };
    userMsg.documentRole = edit ? 'passage' : documentRole(userMsg);
    if (userMsg.documentRole === 'discussion' && (!documentState.current || newTask) && !correctionRequest(rawText) && rawText.length > 300 && rawText.includes('\n')) userMsg.documentRole = 'source';
    if (userMsg.documentRole !== 'discussion' || !correctionInput(userMsg, activeSession.messages)) userMsg.correctionDraft = undefined;
    if (chooseTarget && target === 'editor' && userMsg.correctionDraft) userMsg.documentRole = 'editor';
    if ((newTask || switchingTask) && !includeEditor) {
      // Preserve the editor text but detach it from this and subsequent turns.
      setDraftOpen(false);
      setEditSelection(false);
      setSelection({ start: 0, end: 0, text: '' });
      setSuggestion(null);
    }
    setDraftTarget(null);
    if (checkingFacts) userMsg.researchMode = researchMode;
    const assistantMsgId = `msg_${crypto.randomUUID().slice(0, 12)}`;
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      model: status.model,
      createdAt: now,
    };

    const isFirstTurn = activeSession.messages.length === 0;
    const derivedTitle = isFirstTurn
      ? (rawText || pendingAttachments[0]?.name || (isEn ? 'New Chat' : 'Neuer Chat'))
          .replace(/\s+/g, ' ')
          .slice(0, 56)
      : activeSession.title;

    const nextSession: ChatSession = {
      ...activeSession,
      title: derivedTitle,
      updatedAt: now,
      messages: [...activeSession.messages, userMsg, assistantMsg],
    };

    stopDictation();
    clearComposer(key);
    void persistSessionState(nextSession);
    setTimeout(scrollToBottom, 40);
    await runAssistantTurn(nextSession, assistantMsgId, edit ? { original: draftText, start: selection.start, end: selection.end, sessionId: nextSession.id } : undefined);
  }

  async function handleRegenerate(assistantMsgIndex: number, resume = false) {
    if (isStreaming) return;
    const targetMsg = activeSession.messages[assistantMsgIndex];
    if (!targetMsg || targetMsg.role !== 'assistant') return;

    const prevEff = getEffectiveAssistantState(targetMsg);
    const existingVersions: ChatReplyVersion[] =
      targetMsg.versions && targetMsg.versions.length > 0
        ? [...targetMsg.versions]
        : prevEff.content || prevEff.reasoning
          ? [
              {
                content: prevEff.content,
                reasoning: prevEff.reasoning,
                model: prevEff.model,
                sources: prevEff.sources,
                draftOffset: prevEff.draftOffset,
                interrupted: prevEff.interrupted,
                searchQuery: targetMsg.searchQuery,
                createdAt: targetMsg.createdAt,
              },
            ]
          : [];

    const newVersion: ChatReplyVersion = {
      content: '',
      model: status.model,
      createdAt: new Date().toISOString(),
    };
    const nextVersions = [...existingVersions, newVersion];

    const truncatedMessages = activeSession.messages.slice(0, assistantMsgIndex + 1).map((m, i) =>
      i === assistantMsgIndex
        ? {
            ...m,
            content: '',
            reasoning: undefined,
            sources: undefined,
            searchQuery: undefined,
            draftOffset: undefined,
            interrupted: undefined,
            model: status.model,
            versions: nextVersions,
            activeVersionIndex: nextVersions.length - 1,
          }
        : m
    );

    const nextSession: ChatSession = {
      ...(assistantMsgIndex < activeSession.messages.length - 1 ? forkChat(activeSession, isEn) : activeSession),
      updatedAt: new Date().toISOString(),
      messages: truncatedMessages,
    };
    void persistSessionState(nextSession);
    await runAssistantTurn(nextSession, targetMsg.id, undefined, resume);
  }

  async function handleSaveEditedUserMessage(userMsgIndex: number) {
    const trimmed = editingMessageText.trim();
    if (!trimmed || isStreaming) return;
    const now = new Date().toISOString();
    const target = activeSession.messages[userMsgIndex];
    if (!target || target.role !== 'user') return;

    const assistantMsgId = `msg_${crypto.randomUUID().slice(0, 12)}`;
    const edited = { content: trimmed, attachments: target.attachments };
    const earlier = conversationTasks(activeSession.messages.slice(0, userMsgIndex));
    const matches = referencedTasks(earlier.groups, trimmed);
    if (matches && matches.length !== 1) {
      setChatError(isEn ? 'Specify the earlier topic more precisely.' : 'Bitte benenne das frühere Thema genauer.');
      return;
    }
    const resumeTaskId = matches?.[0] ?? (target.resumeTaskId && !taskReference(target.content) ? target.resumeTaskId : undefined);
    const taskStart = !resumeTaskId && (target.taskStart || startsTask(earlier.active, edited));
    const updatedUserMsg: ChatMessage = {
      ...target,
      taskStart,
      resumeTaskId,
      ...(taskStart || resumeTaskId ? { draftContext: undefined, correctionDraft: undefined } : {}),
      documentRole: documentRole(edited),
      content: trimmed,
      createdAt: now,
    };
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      model: status.model,
      createdAt: now,
    };

    const nextSession: ChatSession = {
      ...forkChat(activeSession, isEn),
      updatedAt: now,
      messages: [...activeSession.messages.slice(0, userMsgIndex), updatedUserMsg, assistantMsg],
    };

    setEditingMessageId(null);
    setEditingMessageText('');
    void persistSessionState(nextSession);
    await runAssistantTurn(nextSession, assistantMsgId);
  }

  function handleSwitchVersion(msgId: string, nextIndex: number) {
    if (isStreaming) return;
    const index = activeSession.messages.findIndex(m => m.id === msgId);
    if (index < 0) return;
    const nextSession: ChatSession = {
      ...(index < activeSession.messages.length - 1 ? forkChat(activeSession, isEn) : activeSession),
      updatedAt: new Date().toISOString(),
      messages: activeSession.messages.slice(0, index + 1).map((m) => {
        if (m.id !== msgId || !m.versions || m.versions.length === 0) return m;
        const clamped = Math.min(m.versions.length - 1, Math.max(0, nextIndex));
        const ver = m.versions[clamped];
        return {
          ...m,
          content: ver.content,
          reasoning: ver.reasoning,
          model: ver.model ?? m.model,
          sources: ver.sources,
          draftOffset: ver.draftOffset,
          interrupted: ver.interrupted,
          searchQuery: ver.searchQuery,
          activeVersionIndex: clamped,
        };
      }),
    };
    void persistSessionState(nextSession);
  }

  async function handleCopy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
    } catch {
      // ignore
    }
  }

  function handleSpeak(id: string, text: string) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (speakingId === id) {
      window.speechSynthesis.cancel();
      setSpeakingId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const plain = text
      .replace(/```[\s\S]*?```/g, '')
      .replace(/[#>*_`~]/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .trim();
    if (!plain) return;
    const utterance = new SpeechSynthesisUtterance(plain);
    utterance.lang = isEn ? 'en-US' : 'de-DE';
    utterance.onend = () => setSpeakingId((curr) => (curr === id ? null : curr));
    utterance.onerror = () => setSpeakingId((curr) => (curr === id ? null : curr));
    setSpeakingId(id);
    window.speechSynthesis.speak(utterance);
  }

  function handleToggleDictation() {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    if (isDictating) {
      stopDictation();
      return;
    }
    const rec = new Ctor();
    rec.lang = isEn ? 'en-US' : 'de-DE';
    rec.interimResults = false;
    rec.continuous = true;
    rec.onresult = (e) => {
      if (recognitionRef.current !== rec) return;
      let appended = '';
      for (let i = e.resultIndex ?? 0; i < e.results.length; i++) {
        if (e.results[i].isFinal) {
          appended += e.results[i][0].transcript + ' ';
        }
      }
      if (appended.trim()) {
        setInputText((prev) => (prev ? `${prev.trimEnd()} ${appended.trim()}` : appended.trim()));
      }
    };
    rec.onerror = rec.onend = () => {
      if (recognitionRef.current !== rec) return;
      recognitionRef.current = null;
      setIsDictating(false);
    };
    recognitionRef.current = rec;
    setIsDictating(true);
    rec.start();
  }

  function handleExportSession(sess: ChatSession, format: 'md' | 'json') {
    const safeTitle = (sess.title || 'chat').replace(/[^a-zA-Z0-9äöüÄÖÜß_-]+/g, '-').slice(0, 48);
    let content: string;
    let mime: string;
    if (format === 'json') {
      content = JSON.stringify(sess, null, 2);
      mime = 'application/json;charset=utf-8';
    } else {
      const blocks = sess.messages.map((m) => {
        if (m.role === 'user') return '## User\n\n' + m.content + (m.documentRole === 'saved' ? '\n\n' + m.correctionDraft : '');
        const eff = getEffectiveAssistantState(m);
        const parts = [`## Assistant (${eff.model || status.model})`];
        if (eff.reasoning) {
          parts.push(`<details>\n<summary>Denkprozess</summary>\n\n${eff.reasoning}\n\n</details>`);
        }
        if (eff.interrupted) parts.push(isEn ? 'Interrupted' : 'Unterbrochen');
        parts.push(eff.content);
        if (eff.sources && eff.sources.length > 0) {
          parts.push(
            `### Quellen\n` + eff.sources.map((s, idx) => `${idx + 1}. [${s.title}](${s.url})`).join('\n')
          );
        }
        return parts.join('\n\n');
      });
      content = `# ${sess.title}\n\n` + blocks.join('\n\n---\n\n');
      mime = 'text/markdown;charset=utf-8';
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeTitle || 'uxz-chat'}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleToggleWebSearch() {
    if (!searchReady) {
      onOpenSettings('search');
      return;
    }
    setWebSearchEnabled((v) => !v);
  }

  const filteredSessions = useMemo(() => {
    const q = sidebarSearch.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  }, [sessions, sidebarSearch]);

  const starterPrompts = useMemo(
    () => [
      {
        title: isEn ? 'Editorial Critique' : 'Text-Lektorat',
        subtitle: isEn ? 'Analyze tone, structure & clarity' : 'Ton, Struktur & Klarheit prüfen',
        prompt: isEn
          ? 'Review my upcoming paragraph for clarity, pacing, and unnecessary filler words—and suggest two sharper alternatives:'
          : 'Prüfe bitte folgenden Absatz auf Klarheit, Rhythmus und Füllwörter und schlage zwei präzisere Varianten vor:\n\n„Unser neues System bietet grundsätzlich eine Vielzahl an flexiblen Möglichkeiten, die im Alltag durchaus hilfreich sein können.“',
        useSearch: false,
      },
      {
        title: isEn ? 'Deep Thinking Puzzle' : 'Deep Thinking Logik',
        subtitle: isEn ? 'Step-by-step reasoning & edge cases' : 'Schritt-für-Schritt-Denkprozess',
        prompt: isEn
          ? 'Reason step by step: You have 3 API workers with rate limits of 20 req/min, 30 req/min, and 10 req/min. How should you schedule 120 tasks to finish in the shortest wall-clock time without triggering HTTP 429?'
          : 'Denke Schritt für Schritt: Drei API-Worker dürfen 20, 30 bzw. 10 Requests/Minute senden. Wie verteilst du 120 gleich große Text-Chunks optimal für minimale Gesamtzeit ohne HTTP 429?',
        useSearch: false,
      },
      {
        title: isEn ? 'Code Architecture Check' : 'Code-Review',
        subtitle: isEn ? 'Spot subtle bugs & race conditions' : 'Race-Conditions & Edge-Cases finden',
        prompt: isEn
          ? 'Explain three common race conditions in browser SSE streaming with React hooks and show a minimal AbortController pattern to prevent stale chunk overwrites.'
          : 'Erkläre drei typische Race-Conditions beim SSE-Streaming in React-Hooks und zeige ein sauberes AbortController-Muster gegen veraltete Chunks.',
        useSearch: false,
      },
      {
        title: isEn ? 'Live Web Research' : 'Live-Webrecherche',
        subtitle: searchReady
          ? `${searchNames} · ${isEn ? 'ready' : 'bereit'}`
          : isEn
            ? 'Live answers with citations'
            : 'Aktuelle Fakten mit Quellen',
        prompt: isEn
          ? 'Search for the latest open-weight reasoning models released in 2025/2026 and summarize their key benchmark strengths with citations.'
          : 'Recherchiere aktuelle Open-Weight-Reasoning-Modelle (2025/2026) und fasse ihre Stärken knapp mit Quellen zusammen.',
        useSearch: true,
      },
    ],
    [isEn, searchReady, searchNames]
  );

  const shortModelName = status.model.split('/').pop() || status.model;
  const automaticStart = useMemo(() => startsTask(currentTask, {
    content: inputText, attachments: pendingAttachments,
    documentRole: editSelection && selection.text === draftText && selection.end > selection.start ? 'passage' : undefined,
  }), [currentTask, inputText, pendingAttachments, editSelection, selection, draftText]);
  const matches = useMemo(() => task === 'auto' && tasks.size ? referencedTasks(tasks, inputText) : null,
    [task, tasks, inputText]);
  const resumeTaskId = task.startsWith('resume:') ? task.slice(7) : matches?.length === 1 ? matches[0] : undefined;
  const needsTaskChoice = Boolean(matches && matches.length !== 1 || resumeTaskId && !tasks.has(resumeTaskId));
  const switchingTask = Boolean(resumeTaskId && tasks.get(resumeTaskId) !== currentTask);
  const newTask = currentTask.length > 0 && (task === 'new' || task === 'auto' && !matches && automaticStart);
  const includeEditor = draftOpen && !switchingTask && (!newTask || /\b(?:editor|editorentwurf|editorfenster)\b/i.test(inputText.split(/[:\n]/, 1)[0]));
  const draftRequest = !(includeEditor && editSelection) && correctionRequest(inputText);
  const chooseTarget = Boolean(!newTask && includeEditor && draftText && documentState.current && documentState.current !== draftText
    && draftRequest && !draftRequest.pasted && !pendingAttachments.length
    && !/(?:original|editor|vorherige|vorletzte|previous|(?:fassung|version|revision)\s*\d)/i.test(draftRequest.instruction));
  const target = draftTarget ?? (documentState.editor && documentState.editor !== draftText ? 'editor' : 'chat');
  const factPreset = activeSession.systemPrompt === factCheckPrompt(isEn);
  const checkingFacts = draftRequest ? isFactCheck(draftRequest.instruction)
    : factPreset && !editSelection && (pendingAttachments.length > 0 || inputText.length > 300 && inputText.includes('\n'));
  const estimate = useMemo(() => {
    if (!checkingFacts) return null;
    const request: ChatMessage = { role: 'user', content: inputText, id: '', createdAt: '', attachments: pendingAttachments,
      taskStart: newTask, resumeTaskId,
      correctionDraft: includeEditor && (!chooseTarget || target === 'editor') ? draftText : undefined,
      documentRole: chooseTarget && target === 'editor' ? 'editor' : undefined };
    const text = correctionInput(request, activeSession.messages)?.text ??
      (factPreset ? pendingAttachments.map(f => f.content).join('\n') || inputText : '');
    return text ? estimateResearch(text, researchMode, webSearchEnabled ? searchProviders.length : 0) : null;
  }, [checkingFacts, chooseTarget, target, factPreset, inputText, pendingAttachments, draftText, includeEditor, newTask, resumeTaskId, activeSession.messages, researchMode, webSearchEnabled, searchProviders.length]);

  return (
    <div
      className="relative flex-1 min-h-0 w-full flex bg-white dark:bg-[#0B0F17] overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) {
          void handleFilesAdded(e.dataTransfer.files);
        }
      }}
    >
      {dragOver && (
        <div className="absolute inset-0 z-30 bg-white/85 dark:bg-[#0B0F17]/85 backdrop-blur-xs flex items-center justify-center border-2 border-dashed border-neutral-900 dark:border-white pointer-events-none">
          <div className="text-center space-y-1">
            <Paperclip className="w-6 h-6 mx-auto text-neutral-900 dark:text-white" />
            <p className="text-sm font-medium text-neutral-900 dark:text-white">
              {isEn ? 'Drop text or code files to attach' : 'Text- oder Code-Dateien hier ablegen'}
            </p>
          </div>
        </div>
      )}

      {sidebarOpen && (
        <div
          className="md:hidden absolute inset-0 z-10 bg-black/30"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Collapsible Conversations Sidebar */}
      {sidebarOpen && (
        <aside className="w-64 lg:w-72 shrink-0 border-r border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#080B10] flex flex-col max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-20 max-md:shadow-xl">
          <div className="p-3 border-b border-neutral-200 dark:border-neutral-800 space-y-2.5">
            <button
              type="button"
              onClick={handleNewChat}
              className="w-full h-9 px-3 rounded-md bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 text-xs font-semibold flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
            >
                <Plus className="w-3.5 h-3.5" />
                <span>{isEn ? 'New Chat' : 'Neuer Chat'}</span>
              </button>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={sidebarSearch}
                  onChange={(e) => setSidebarSearch(e.target.value)}
                  placeholder={isEn ? 'Search chats…' : 'Chats durchsuchen…'}
                  className="w-full h-8 pl-8 pr-2.5 text-xs rounded-md border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0B0F17] text-neutral-900 dark:text-neutral-100 focus:outline-none focus:border-neutral-900 dark:focus:border-neutral-200"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {sessionsLoading ? (
                <div className="py-8 text-center text-xs text-neutral-400">
                  <Loader2 className="w-4 h-4 animate-spin mx-auto mb-1.5" />
                  {isEn ? 'Loading…' : 'Lädt…'}
                </div>
              ) : filteredSessions.length === 0 ? (
                <div className="py-8 px-3 text-center text-xs text-neutral-400 dark:text-neutral-500">
                  {sessions.length === 0
                    ? isEn
                      ? 'No saved conversations yet.'
                      : 'Noch keine Chats gespeichert.'
                    : isEn
                      ? 'No matching chats.'
                      : 'Keine passenden Chats.'}
                </div>
              ) : (
                filteredSessions.map((sess) => {
                  const isActive = sess.id === activeSession.id;
                  const isEditingThis = renamingId === sess.id;
                  const isConfirmingDelete = confirmDeleteId === sess.id;
                  return (
                    <div
                      key={sess.id}
                      className={`group flex items-center gap-1.5 px-2.5 py-2 rounded-md text-xs transition-colors ${
                        isActive
                          ? 'bg-neutral-200/80 dark:bg-neutral-800 text-neutral-950 dark:text-white font-medium'
                          : 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900/70'
                      }`}
                    >
                      {isEditingThis ? (
                        <input
                          type="text"
                          autoFocus
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onBlur={() => {
                            const trimmed = renameValue.trim();
                            if (trimmed) {
                              void persistSessionState({
                                ...sess,
                                title: trimmed.slice(0, 100),
                                updatedAt: new Date().toISOString(),
                              });
                            }
                            setRenamingId(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                            if (e.key === 'Escape') setRenamingId(null);
                          }}
                          className="flex-1 min-w-0 px-1.5 py-0.5 text-xs rounded border border-neutral-400 dark:border-neutral-600 bg-white dark:bg-[#0B0F17] focus:outline-none"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            keepUnsentChat();
                            setActiveSessionId(sess.id);
                            setConfirmDeleteId(null);
                            setChatError(null);
                            setEditingMessageId(null);
                            if (typeof window !== 'undefined' && window.innerWidth < 768) {
                              setSidebarOpen(false);
                            }
                          }}
                          className="flex-1 min-w-0 text-left truncate cursor-pointer"
                        >
                          {sess.title}
                        </button>
                      )}

                      {isConfirmingDelete ? (
                        <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                          <button
                            type="button"
                            onClick={() => void handleDeleteSession(sess.id)}
                            className="px-1.5 py-0.5 rounded bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer"
                          >
                            {isEn ? 'Delete' : 'Löschen'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-1 py-0.5 text-neutral-500 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                          >
                            {isEn ? 'Cancel' : 'Nein'}
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              setRenamingId(sess.id);
                              setRenameValue(sess.title);
                            }}
                            aria-label={isEn ? 'Rename' : 'Umbenennen'}
                            className="p-1 text-neutral-400 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportSession(sess, 'md')}
                            aria-label={isEn ? 'Export Markdown' : 'Als Markdown exportieren'}
                            className="p-1 text-neutral-400 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmClearChats(false);
                              setConfirmDeleteId(sess.id);
                            }}
                            aria-label={isEn ? 'Delete chat' : 'Chat löschen'}
                            className="p-1 text-neutral-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              {olderCursor && <button type="button" disabled={loadingOlder} onClick={() => void loadOlder()} className="w-full rounded-md border p-2 text-xs">
                {isEn ? 'Load older chats' : 'Ältere Chats laden'}
              </button>}
            </div>

            {sessions.length > 0 && (
              <div className="p-2.5 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400">
                <span className="font-mono tabular-nums">
                  {sessions.length} {sessions.length === 1 ? 'Chat' : 'Chats'}
                </span>
                {confirmClearChats ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleClearAllChats()}
                      className="text-rose-600 dark:text-rose-400 font-semibold hover:underline cursor-pointer"
                    >
                      {isEn ? 'Delete all' : 'Alle löschen'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearChats(false)}
                      className="text-neutral-500 hover:underline cursor-pointer"
                    >
                      {isEn ? 'Cancel' : 'Nein'}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearChats(true)}
                    className="hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                  >
                    {isEn ? 'Clear all' : 'Leeren'}
                  </button>
                )}
              </div>
            )}
          </aside>
        )}

        <div className="flex flex-1 min-h-0 min-w-0 flex-col md:flex-row">
        {/* Main Chat Area */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* Header Strip */}
          <div className="px-4 sm:px-6 py-2.5 border-b border-neutral-200/70 dark:border-neutral-800/70 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                aria-label={sidebarOpen ? (isEn ? 'Hide sidebar' : 'Seitenleiste ausblenden') : (isEn ? 'Show sidebar' : 'Seitenleiste einblenden')}
                className="p-1.5 rounded-md border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
              >
                {sidebarOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeft className="w-4 h-4" />}
              </button>
              <span className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 truncate">
                {activeSession.title}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <EditorialMemory english={isEn} state={memory} />
              <button type="button" aria-expanded={draftOpen} onClick={() => {
                setDraftOpen(!draftOpen);
                if (!draftOpen) setSidebarOpen(false);
              }} className="inline-flex items-center gap-1 h-8 px-2 rounded-md border text-xs">
                <PenLine className="w-3.5 h-3.5" />{isEn ? 'Draft' : 'Entwurf'}
              </button>
              <button
                type="button"
                onClick={() => setOptionsOpen((v) => !v)}
                aria-expanded={optionsOpen}
                className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-md border text-xs font-medium cursor-pointer ${
                  optionsOpen
                    ? 'border-neutral-950 dark:border-white bg-neutral-950 dark:bg-white text-white dark:text-neutral-950'
                    : 'border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-neutral-200'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{isEn ? 'Prompt' : 'System'}</span>
              </button>

              {activeSession.messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleExportSession(activeSession, 'md')}
                  title={isEn ? 'Export Markdown' : 'Als Markdown exportieren'}
                  className="p-1.5 h-8 w-8 inline-flex items-center justify-center rounded-md border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-neutral-200 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Expandable System Prompt & Chat Options Bar */}
          {optionsOpen && (
            <div className="px-4 py-3.5 border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/80 dark:bg-[#080B10] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {systemPresets.map((preset) => {
                    const active = (activeSession.systemPrompt || '') === preset.prompt;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => updateSessionMetadata({ systemPrompt: preset.prompt })}
                        className={`px-2.5 py-1 text-xs rounded-md border transition-colors cursor-pointer ${
                          active
                            ? 'border-neutral-950 dark:border-white bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 font-semibold'
                            : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0B0F17] text-neutral-700 dark:text-neutral-300 hover:border-neutral-500'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-4 text-xs">
                  <label className="inline-flex items-center gap-1.5 text-neutral-700 dark:text-neutral-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={applyPreferences}
                      onChange={(e) => setApplyPreferences(e.target.checked)}
                      className="rounded border-neutral-300 dark:border-neutral-700"
                    />
                    <span>{isEn ? 'Apply Glossary & Rules' : 'Wörterbuch & Regeln anwenden'}</span>
                  </label>

                  <label className="inline-flex items-center gap-2 text-neutral-700 dark:text-neutral-300 tabular-nums">
                    <span>Temp</span>
                    <input
                      type="range"
                      min={0}
                      max={1.2}
                      step={0.1}
                      value={activeSession.temperature ?? 0.6}
                      onChange={(e) => updateSessionMetadata({ temperature: Number(e.target.value) })}
                      className="w-20 accent-neutral-950 dark:accent-white cursor-pointer"
                    />
                    <span className="font-mono w-6 text-right">
                      {(activeSession.temperature ?? 0.6).toFixed(1)}
                    </span>
                  </label>
                </div>
              </div>

              <textarea
                rows={2}
                value={activeSession.systemPrompt || ''}
                onChange={(e) => updateSessionMetadata({ systemPrompt: e.target.value })}
                placeholder={
                  isEn
                    ? 'Optional system instructions for this conversation…'
                    : 'Optionale System-Instruktionen für diese Unterhaltung…'
                }
                className="w-full px-3 py-2 text-xs rounded-md border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0B0F17] text-neutral-900 dark:text-neutral-100 focus:outline-none focus:border-neutral-900 dark:focus:border-white resize-y"
              />
            </div>
          )}

          {/* Conversation Scroll Container */}
          <div className="relative flex-1 min-h-0 flex flex-col">
            <div
              ref={scrollContainerRef}
              onWheel={(e) => {
                if (e.deltaY < 0) {
                  autoFollowRef.current = false;
                } else if (e.deltaY > 0) {
                  const el = scrollContainerRef.current;
                  if (el && el.scrollHeight - el.scrollTop - el.clientHeight > 32) {
                    autoFollowRef.current = false;
                  }
                }
              }}
              onScroll={updateScrollToBottomVisibility}
              className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-6"
            >
              <div className="max-w-3xl mx-auto space-y-6">
              {activeSession.messages.length === 0 ? (
                <div className="pt-6 sm:pt-12 space-y-8">
                  <div className="space-y-2">
                    <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-950 dark:text-white">
                      {isEn ? 'üxz Chat & Web Research' : 'üxz Chat & Webrecherche'}
                    </h1>
                    <p className="text-sm text-neutral-600 dark:text-neutral-400">
                      {isEn
                        ? `Connected via ${providerDef.name} (${shortModelName}). Supports Deep Thinking, file context, live web citations, and instant handover to the Editor.`
                        : `Verbunden über ${providerDef.name} (${shortModelName}). Mit Deep Thinking, Datei-Kontext, Live-Websuche und direkter Übergabe an Editor & Übersetzer.`}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {starterPrompts.map((item) => (
                      <button
                        key={item.title}
                        type="button"
                        onClick={() => {
                          if (item.useSearch) {
                            if (!searchReady) {
                              onOpenSettings('search');
                              return;
                            }
                            setWebSearchEnabled(true);
                          }
                          setInputText(item.prompt);
                          textareaRef.current?.focus();
                        }}
                        className="p-3.5 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50/50 dark:bg-[#080B10] hover:border-neutral-900 dark:hover:border-neutral-200 text-left transition-colors space-y-1 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-neutral-950 dark:text-white">
                            {item.title}
                          </span>
                          {item.useSearch && <Globe className="w-3.5 h-3.5 text-neutral-400" />}
                        </div>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">{item.subtitle}</p>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                activeSession.messages.map((msg, idx) => {
                  const isUser = msg.role === 'user';
                  if (msg.documentRole === 'saved' || msg.documentRole === 'decision') {
                    return <div key={msg.id} className="text-center text-xs text-neutral-500">
                      {msg.documentRole === 'saved' ? <details>
                        <summary className="cursor-pointer">{msg.content} · {msg.correctionDraft?.length} {isEn ? 'characters' : 'Zeichen'}</summary>
                        <p className="whitespace-pre-wrap max-h-52 overflow-auto text-left p-2">{msg.correctionDraft}</p>
                      </details> : <p>{isEn ? 'Decision' : 'Entscheidung'} · {msg.content}</p>}
                    </div>;
                  }
                  if (isUser) {
                    const isEditing = editingMessageId === msg.id;
                    return (
                      <div key={msg.id} className="group flex flex-col items-end gap-1.5">
                        {(msg.taskStart || msg.resumeTaskId) && <div role="separator" className="flex items-center gap-3 w-full py-2 text-xs text-neutral-500">
                          <span className="flex-1 border-t border-neutral-300 dark:border-neutral-700" />
                          <span className="max-w-[80%] truncate">{msg.resumeTaskId
                            ? (isEn ? 'Resumed · ' : 'Fortgesetzt · ') + (titles.get(msg.resumeTaskId) ?? '…')
                            : (isEn ? 'New task' : 'Neue Aufgabe')}</span>
                          <span className="flex-1 border-t border-neutral-300 dark:border-neutral-700" />
                        </div>}
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="flex flex-wrap justify-end gap-1.5 max-w-[85%]">
                            {msg.attachments.map((att, i) => (
                              <span
                                key={`${att.name}-${i}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono rounded-md border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300"
                              >
                                <FileText className="w-3 h-3" />
                                <span>{att.name} · {att.content.length.toLocaleString(uiLang)} {isEn ? 'characters stored' : 'Zeichen gespeichert'}</span>
                              </span>
                            ))}
                          </div>
                        )}

                        {isEditing ? (
                          <div className="w-full max-w-[85%] rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] p-3 space-y-2">
                            <textarea
                              rows={3}
                              value={editingMessageText}
                              onChange={(e) => setEditingMessageText(e.target.value)}
                              className="w-full text-sm bg-transparent text-neutral-950 dark:text-white focus:outline-none resize-y"
                            />
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingMessageId(null)}
                                className="px-2.5 py-1 text-xs rounded border border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 cursor-pointer"
                              >
                                {isEn ? 'Cancel' : 'Abbrechen'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveEditedUserMessage(idx)}
                                className="px-3 py-1 text-xs font-semibold rounded bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 cursor-pointer"
                              >
                                {isEn ? 'Save & Resend' : 'Speichern & neu senden'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="max-w-[85%] rounded-xl px-4 py-2.5 bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-sm text-neutral-900 dark:text-neutral-100 whitespace-pre-wrap leading-relaxed">
                            {msg.content}
                          </div>
                        )}

                        {!isEditing && !isStreaming && (
                          <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity text-neutral-400">
                            <button
                              type="button"
                              onClick={() => void handleCopy(msg.id, msg.content)}
                              aria-label={isEn ? 'Copy' : 'Kopieren'}
                              className="p-1 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                            >
                              {copiedId === msg.id ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMessageId(msg.id);
                                setEditingMessageText(msg.content);
                              }}
                              aria-label={isEn ? 'Edit in a new branch' : 'In neuem Zweig bearbeiten'}
                              className="p-1 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  }

                  // Assistant turn
                  const eff = getEffectiveAssistantState(msg);
                  const corrected = eff.interrupted ? null : splitCorrectedDraftSection(eff.content, eff.draftOffset);
                  const isCurrentlyStreamingMsg =
                    isStreaming && streamingSessionId === activeSession.id && idx === activeSession.messages.length - 1;
                  const reasoningExpanded = Boolean(expandedReasoning[msg.id]);
                  const sourcesOpen = expandedSources[msg.id] ?? (eff.sources?.length ?? 0) <= 3;

                  return (
                    <div key={msg.id} className="space-y-2.5">
                      <div className="flex items-center gap-2 text-[11px] font-mono text-neutral-400 dark:text-neutral-500">
                        <span className="font-semibold text-neutral-700 dark:text-neutral-300">üxz</span>
                        {eff.interrupted && <span>{isEn ? 'Interrupted' : 'Unterbrochen'}</span>}
                        {isCurrentlyStreamingMsg && correctionProgress && <span role="status">{correctionProgress}</span>}
                        {eff.model && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-[260px]">{eff.model}</span>
                          </>
                        )}
                      </div>

                      {/* Search Sources Panel */}
                      {eff.sources && eff.sources.length > 0 && (
                        <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#080B10] overflow-hidden">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedSources((prev) => ({ ...prev, [msg.id]: !sourcesOpen }))
                            }
                            className="w-full px-3 py-2 flex items-center justify-between gap-2 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100/80 dark:hover:bg-neutral-900/60 cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              <span>
                                {eff.sources.every(source => source.reused)
                                  ? (isEn ? 'Earlier sources · No new search' : 'Frühere Quellen · Keine neue Suche')
                                  : (isEn ? 'Web Sources' : 'Web-Quellen')} ({eff.sources.length})
                              </span>
                            </span>
                            {sourcesOpen ? (
                              <ChevronDown className="w-3.5 h-3.5 text-neutral-400" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-neutral-400" />
                            )}
                          </button>

                          {sourcesOpen && (
                            <div className="px-3 pb-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {eff.sources.map((src, sIdx) => {
                                let host = src.url;
                                try {
                                  host = new URL(src.url).hostname.replace(/^www\./, '');
                                } catch {
                                  // keep url
                                }
                                return (
                                  <a
                                    key={`${src.url}-${sIdx}`}
                                    href={src.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="p-2 rounded-md border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0B0F17] hover:border-neutral-900 dark:hover:border-neutral-300 transition-colors block space-y-0.5"
                                  >
                                    <div className="flex items-center justify-between gap-1 text-[11px] font-mono text-neutral-400">
                                      <span className="truncate">
                                        [{sIdx + 1}] {host}
                                      </span>
                                      {src.reused && <span className="shrink-0">{isEn ? 'Reused' : 'Wiederverwendet'}</span>}
                                      <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                                    </div>
                                    <div className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                                      {src.title}
                                    </div>
                                    {src.snippet && <div className="text-xs text-neutral-600 dark:text-neutral-400 break-words">{src.snippet}</div>}
                                  </a>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Deep Thinking Accordion (collapsed by default) */}
                      {eff.reasoning && eff.reasoning.trim().length > 0 && (
                        <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#080B10] overflow-hidden">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedReasoning((prev) => ({ ...prev, [msg.id]: !reasoningExpanded }))
                            }
                            className="w-full px-3 py-2 flex items-center justify-between gap-2 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100/70 dark:hover:bg-neutral-900/50 cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              {isCurrentlyStreamingMsg && !eff.content ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-neutral-500 shrink-0" />
                              ) : (
                                <Brain className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                              )}
                              <span className="shrink-0 font-medium">
                                {isCurrentlyStreamingMsg && !eff.content
                                  ? isEn
                                    ? 'Thinking…'
                                    : 'Denkt nach…'
                                  : isEn
                                    ? 'Thinking Process'
                                    : 'Denkprozess'}
                              </span>
                              {!reasoningExpanded && eff.reasoning && (
                                <span className="min-w-0 truncate text-[11px] font-mono text-neutral-400 dark:text-neutral-500 animate-pulse ml-1.5">
                                  {eff.reasoning.trim().split('\n').pop() || eff.reasoning.slice(-70)}
                                </span>
                              )}
                            </span>
                            {reasoningExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                            )}
                          </button>

                          {reasoningExpanded && (
                            <div className="px-3.5 py-2.5 border-t border-neutral-200/80 dark:border-neutral-800/80 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400 whitespace-pre-wrap font-mono">
                              {eff.reasoning}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Answer Content */}
                      {isCurrentlyStreamingMsg && !eff.content && !eff.reasoning ? (
                        <div className="flex items-center gap-2 py-2 text-xs text-neutral-500 dark:text-neutral-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>
                            {searchingWeb
                              ? isEn
                                ? `Searching ${searchNames}…`
                                : `Durchsuche ${searchNames}…`
                              : isEn
                                ? 'Generating response…'
                                : 'Antwort wird generiert…'}
                          </span>
                        </div>
                      ) : (
                        <ChatMarkdown
                          content={eff.content}
                          split={corrected}
                          sources={eff.sources}
                          isStreaming={isCurrentlyStreamingMsg}
                          onSendToEditor={onSendToEditor}
                          onSendToTranslate={onSendToTranslate}
                        />
                      )}

                      {/* Assistant Action & Branching Bar */}
                      {!isCurrentlyStreamingMsg && (eff.content.length > 0 || eff.interrupted) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-neutral-500 dark:text-neutral-400">
                          <div className="flex flex-wrap items-center gap-1">
                            {eff.versionCount > 1 && (
                              <div className="inline-flex items-center gap-1 mr-1.5 px-1.5 py-0.5 rounded border border-neutral-200 dark:border-neutral-800 text-[11px] font-mono tabular-nums">
                                <button
                                  type="button"
                                  disabled={eff.versionIndex === 0}
                                  onClick={() => handleSwitchVersion(msg.id, eff.versionIndex - 1)}
                                  className="disabled:opacity-30 cursor-pointer"
                                  aria-label={isEn ? 'Previous version' : 'Vorherige Variante'}
                                >
                                  <ChevronLeft className="w-3 h-3" />
                                </button>
                                <span>
                                  {eff.versionIndex + 1}/{eff.versionCount}
                                </span>
                                <button
                                  type="button"
                                  disabled={eff.versionIndex >= eff.versionCount - 1}
                                  onClick={() => handleSwitchVersion(msg.id, eff.versionIndex + 1)}
                                  className="disabled:opacity-30 cursor-pointer"
                                  aria-label={isEn ? 'Next version' : 'Nächste Variante'}
                                >
                                  <ChevronRight className="w-3 h-3" />
                                </button>
                              </div>
                            )}

                            {eff.interrupted && msg.researchCache && !isStreaming && (
                              <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => void handleRegenerate(idx, true)}>
                                {isEn ? 'Resume research' : 'Recherche fortsetzen'}
                              </button>
                            )}
                            {!corrected && <button
                              type="button"
                              onClick={() => void handleCopy(msg.id, eff.content)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded hover:bg-neutral-100 dark:hover:bg-neutral-900 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
                            >
                              {copiedId === msg.id ? (
                                <Check className="w-3.5 h-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              <span>{isEn ? 'Copy' : 'Kopieren'}</span>
                            </button>}

                            <button
                              type="button"
                              disabled={isStreaming}
                              onClick={() => void handleRegenerate(idx)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded hover:bg-neutral-100 dark:hover:bg-neutral-900 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>{isEn ? 'Regenerate' : 'Neu generieren'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleSpeak(msg.id, eff.content)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded hover:bg-neutral-100 dark:hover:bg-neutral-900 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
                            >
                              {speakingId === msg.id ? (
                                <VolumeX className="w-3.5 h-3.5 text-neutral-900 dark:text-white" />
                              ) : (
                                <Volume2 className="w-3.5 h-3.5" />
                              )}
                              <span className="hidden sm:inline">
                                {speakingId === msg.id ? (isEn ? 'Stop' : 'Stopp') : isEn ? 'Read' : 'Vorlesen'}
                              </span>
                            </button>
                          </div>

                          <div className="flex items-center gap-2">
                            {eff.content.trim().length > 0 && (
                              <span className="text-[11px] font-mono text-neutral-400 dark:text-neutral-500 tabular-nums">
                                {eff.content.trim().split(/\s+/).length} {isEn ? 'words' : 'Wörter'} · {eff.content.length} {isEn ? 'chars' : 'Zeichen'}
                              </span>
                            )}

                            {!eff.interrupted && !corrected && <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onSendToEditor(eff.content)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border border-neutral-200 dark:border-neutral-800 hover:border-neutral-900 dark:hover:border-neutral-200 text-neutral-700 dark:text-neutral-300 cursor-pointer"
                              >
                                <PenLine className="w-3 h-3" />
                                <span>{isEn ? 'Send reply to editor' : 'Antwort in Editor'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => onSendToTranslate(eff.content)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border border-neutral-200 dark:border-neutral-800 hover:border-neutral-900 dark:hover:border-neutral-200 text-neutral-700 dark:text-neutral-300 cursor-pointer"
                              >
                                <Languages className="w-3 h-3" />
                                <span>{isEn ? 'Translate' : 'Übersetzen'}</span>
                              </button>
                            </div>}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>
          </div>

            {showScrollToBottom && activeSession.messages.length > 0 && (
              <div className="pointer-events-none absolute bottom-3 inset-x-0 flex justify-center z-20 px-4">
                <button
                  type="button"
                  onClick={scrollToBottom}
                  className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-neutral-300 dark:border-neutral-700 bg-white/95 dark:bg-[#0D131E]/95 backdrop-blur-xs shadow-md text-xs font-medium text-neutral-800 dark:text-neutral-100 hover:border-neutral-950 dark:hover:border-white hover:bg-neutral-50 dark:hover:bg-neutral-900 transition-all cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                  <span>{isEn ? 'Jump to latest' : 'Ganz nach unten'}</span>
                </button>
              </div>
            )}
          </div>

          {/* Bottom Composer */}
          <div className="px-4 sm:px-6 pb-5 pt-2 bg-white dark:bg-[#0B0F17]">
            <div className="max-w-3xl mx-auto space-y-2">
              {retryNotice && (
                <div className="px-3 py-1.5 rounded-md border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
                  {isEn
                    ? `Rate limit reached — retrying (${retryNotice.attempt}) in ${retryNotice.waitSeconds}s…`
                    : `Anfrage-Limit erreicht — neuer Versuch (${retryNotice.attempt}) in ${retryNotice.waitSeconds}s…`}
                </div>
              )}

              {chatError && (
                <div className="px-3 py-2 rounded-md border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200 flex items-center justify-between gap-2">
                  <span>{chatError}</span>
                  <button
                    type="button"
                    onClick={() => setChatError(null)}
                    aria-label={isEn ? 'Dismiss error' : 'Fehler schließen'}
                    className="p-0.5 text-rose-600 dark:text-rose-300 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {reading > 0 && <span role="status">{isEn ? 'Reading attachments…' : 'Anhänge werden gelesen…'}</span>}
              {pendingAttachments.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {pendingAttachments.map((att, idx) => (
                    <span
                      key={`${att.name}-${idx}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-neutral-700 dark:text-neutral-300"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>{att.name} · {att.content.length.toLocaleString(uiLang)} {isEn ? 'characters' : 'Zeichen'}</span>
                      <span>{draftRequest || checkingFacts ? (isEn ? 'Full text' : 'Volltext') :
                        (isEn ? 'Context: ' : 'Im Kontext: ') + documentRanges(att.content, inputText, Math.floor(12000 / pendingAttachments.length)).map(([a,b]) => (a + 1) + '–' + b).join(', ')}</span>
                      <button
                        type="button"
                        onClick={() =>
                          changeComposer(c => ({ ...c, files: c.files.filter(file => file.id !== att.id) }))
                        }
                        aria-label={isEn ? 'Remove attachment' : 'Anhang entfernen'}
                        className="text-neutral-400 hover:text-rose-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button type="button" className="px-2 py-0.5 rounded-md border" onClick={() => {
                  setInputText(text => (isEn ? 'Proofread the entire text:' : 'Korrigiere den ganzen Text:') + '\n\n' + text);
                  textareaRef.current?.focus();
                }}>{isEn ? 'Proofread full text' : 'Vollkorrektur'}</button>
                <button
                  type="button"
                  onClick={() => {
                    setInputText(prev => (isEn ? 'Fact-check this draft:' : 'Prüfe diesen Beitrag auf Fakten:') + '\n\n' + prev);
                    textareaRef.current?.focus();
                  }}
                  className="px-2 py-0.5 rounded-md border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-white transition-colors cursor-pointer"
                >
                  {isEn ? 'Fact-Check Draft' : 'Entwurf prüfen'}
                </button>
                <button
                  type="button"
                  onClick={() => setInputText((prev) => (prev ? `Kürze und straffe diesen Text ohne Informationsverlust:\n\n${prev}` : 'Kürze und straffe folgenden Text prägnant:\n\n'))}
                  className="px-2 py-0.5 rounded-md border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-white transition-colors cursor-pointer"
                >
                  {isEn ? 'Tighten & Shorten' : 'Straffen & Kürzen'}
                </button>
                <button
                  type="button"
                  onClick={() => setInputText((prev) => (prev ? `Formuliere den Text im selben Stil und Ton um:\n\n${prev}` : 'Formuliere folgenden Text im gleichen Stil um:\n\n'))}
                  className="px-2 py-0.5 rounded-md border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-white transition-colors cursor-pointer"
                >
                  {isEn ? 'Polish Style' : 'Stil feilen'}
                </button>
              </div>

              {currentTask.length > 0 && (
                <label className="flex flex-wrap items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300">
                  {isEn ? 'Context' : 'Kontext'}
                  <select value={task} aria-label={isEn ? 'Context' : 'Kontext'} onChange={event => {
                    const value = event.target.value as Composer['task'];
                    setDraftTarget(null);
                    changeComposer(c => ({ ...c, task: value }));
                  }} className="max-w-[min(100%,22rem)] truncate rounded-md border bg-white dark:bg-neutral-950 py-1 px-2">
                    <option value="auto">{isEn ? 'Automatic' : 'Automatisch'}{matches
                      ? (needsTaskChoice ? (isEn ? ' · Select topic' : ' · Thema wählen') : (isEn ? ' · Resume' : ' · Zurück zum Thema'))
                      : inputText.trim() || pendingAttachments.length
                        ? ' · ' + (automaticStart ? (isEn ? 'New task' : 'Neue Aufgabe') : (isEn ? 'Continue' : 'Fortsetzen')) : ''}</option>
                    <option value="new">{isEn ? 'New task' : 'Neue Aufgabe'}</option>
                    <option value="continue">{isEn ? 'Continue current task' : 'Bisherige Aufgabe fortsetzen'}</option>
                    {tasks.size > 1 && <optgroup label={isEn ? 'Resume earlier topic' : 'Früheres Thema fortsetzen'}>
                      {[...titles].reverse().map(([id, title]) => tasks.get(id) !== currentTask &&
                        <option key={id} value={'resume:' + id}>{title}</option>)}
                    </optgroup>}
                  </select>
                  {needsTaskChoice ? <span role="status" className="text-amber-700 dark:text-amber-300">
                    {matches?.length ? (isEn ? 'Several topics match. Choose one.' : 'Mehrere Themen passen. Bitte eines auswählen.')
                      : (isEn ? 'No matching topic. Select the context.' : 'Kein eindeutiger Treffer. Bitte Kontext wählen.')}
                  </span> : newTask ? <span>{isEn ? 'Without earlier messages' : 'Ohne frühere Nachrichten'}</span>
                    : <span className="min-w-0 flex-1 truncate" title={titles.get(resumeTaskId ?? currentTask[0].id)}>
                      {titles.get(resumeTaskId ?? currentTask[0].id)}
                    </span>}
                </label>
              )}
              {chooseTarget && <label className="flex items-center gap-2 text-xs">
                {isEn ? 'Use text from' : 'Textquelle'}
                <select className="rounded border bg-white dark:bg-neutral-950 p-1" value={target}
                  onChange={event => setDraftTarget(event.target.value as 'editor' | 'chat')}>
                  <option value="chat">{isEn ? 'Latest chat draft' : 'Aktuelle Chatfassung'} · {documentState.current.length} {isEn ? 'characters' : 'Zeichen'}</option>
                  <option value="editor">{isEn ? 'Editor draft' : 'Editorentwurf'} · {draftText.length} {isEn ? 'characters' : 'Zeichen'}</option>
                </select>
              </label>}
              {checkingFacts && (
                <div className="flex flex-wrap gap-2 items-center text-xs text-neutral-600 dark:text-neutral-400">
                  <select className="border rounded-md p-1 bg-white dark:bg-neutral-950" aria-label={isEn ? 'Research mode' : 'Recherchetiefe'}
                    value={researchMode} onChange={event => setResearchMode(event.target.value as ResearchMode)}>
                    <option value="quick">{isEn ? 'Quick check' : 'Schnellprüfung'}</option>
                    <option value="deep">{isEn ? 'Deep research' : 'Tiefenrecherche'}</option>
                  </select>
                  <label className="inline-flex items-center gap-1">
                    <input type="checkbox" checked={reuse} onChange={event => setReuse(event.target.checked)} />
                    {isEn ? 'Reuse checks up to 24 h old' : 'Befunde bis 24 Std. wiederverwenden'}
                  </label>
                  {estimate && <span>{isEn ? 'Estimate' : 'Schätzung'} · {estimate.searches} {isEn ? 'searches' : 'Suchen'} · {estimate.modelCalls} {isEn ? 'model requests' : 'Modellanfragen'}</span>}
                  {webSearchEnabled && searchReady
                    ? (isEn ? 'Individual checks can use multiple paid searches and model requests.' : 'Die Einzelprüfung kann mehrere kostenpflichtige Such- und Modellanfragen auslösen.')
                    : (isEn ? 'Web search is off. Claims will remain open.' : 'Die Websuche ist aus. Aussagen bleiben offen.')}
                </div>
              )}
              <div className="rounded-xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#080B10] focus-within:border-neutral-950 dark:focus-within:border-neutral-200 transition-colors p-2.5 space-y-2">
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendMessage();
                    }
                  }}
                  placeholder={
                    isEn
                      ? 'Message üxz Chat… (Enter to send, Shift+Enter for newline)'
                      : 'Nachricht an üxz Chat… (Enter zum Senden, Shift+Enter für Umbruch)'
                  }
                  className="w-full px-1.5 py-1 text-sm bg-transparent text-neutral-950 dark:text-white placeholder:text-neutral-400 focus:outline-none resize-none max-h-[200px]"
                />

                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept=".txt,.md,.csv,.json,.ts,.tsx,.js,.jsx,.py,.html,.css,.yaml,.yml,.log,.sql,.xml"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void handleFilesAdded(e.target.files);
                          e.target.value = '';
                        }
                      }}
                      className="hidden"
                    />

                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      title={isEn ? 'Attach text/code files' : 'Text-/Code-Dateien anhängen'}
                      className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-neutral-200 dark:border-neutral-800 text-xs text-neutral-700 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-neutral-200 cursor-pointer"
                    >
                      <Paperclip className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">{isEn ? 'Attach' : 'Datei'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleToggleWebSearch}
                      title={searchNames}
                      aria-pressed={webSearchEnabled && searchReady}
                      className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border text-xs font-medium transition-colors cursor-pointer ${
                        webSearchEnabled && searchReady
                          ? 'border-neutral-950 dark:border-white bg-neutral-950 dark:bg-white text-white dark:text-neutral-950'
                          : 'border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-neutral-200'
                      }`}
                    >
                      <Globe className="w-3.5 h-3.5" />
                      <span>
                        {isEn ? 'Web Search' : 'Websuche'}
                        {searchReady ? ` · ${searchBadge}` : ''}
                      </span>
                    </button>

                    {speechSupported && (
                      <button
                        type="button"
                        onClick={handleToggleDictation}
                        title={isEn ? 'Voice dictation' : 'Spracheingabe'}
                        className={`inline-flex items-center justify-center h-8 w-8 rounded-md border transition-colors cursor-pointer ${
                          isDictating
                            ? 'border-rose-600 bg-rose-600 text-white'
                            : 'border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-300 hover:border-neutral-900 dark:hover:border-neutral-200'
                        }`}
                      >
                        {isDictating ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {inputText.length > 0 && (
                      <span className="text-[11px] font-mono text-neutral-400 tabular-nums hidden sm:inline">
                        {inputText.length.toLocaleString(isEn ? 'en-US' : 'de-DE')}
                      </span>
                    )}

                    {isStreaming ? (
                      <button
                        type="button"
                        onClick={() => abortRef.current?.abort()}
                        title={isEn ? 'Working… Click to stop' : 'Arbeitet… Klicken zum Stoppen'}
                        aria-label={isEn ? 'Stop generating' : 'Stoppen'}
                        className="relative h-8 w-8 rounded-full bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 inline-flex items-center justify-center hover:opacity-90 transition-opacity cursor-pointer"
                      >
                        <span
                          className="absolute inset-[2px] rounded-full border-2 border-white/25 dark:border-neutral-950/25 border-t-white dark:border-t-neutral-950 animate-spin pointer-events-none"
                          aria-hidden="true"
                        />
                        <Square className="w-2.5 h-2.5 fill-current relative z-10" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={needsTaskChoice || reading > 0 || (!inputText.trim() && pendingAttachments.length === 0)}
                        onClick={() => void handleSendMessage()}
                        aria-label={isEn ? 'Send message' : 'Senden'}
                        className="h-8 w-8 rounded-full bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 inline-flex items-center justify-center disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-opacity"
                      >
                        <ArrowUp className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        {draftOpen && <ChatDraftPanel key={key} document={documentState} busy={isStreaming} save={saveDocumentEntry}
          comment={() => { setEditSelection(false); setInputText(isEn ? 'Comment on the selection. ' : 'Kommentiere die Markierung. '); textareaRef.current?.focus(); }}
          english={isEn} text={draftText} onOpenEditor={onOpenEditor} onChange={onChangeDraft} onSelect={setSelection}
          hasSelection={selection.text === draftText && selection.end > selection.start} edit={editSelection} onEdit={setEditSelection}
          suggestion={suggestion?.sessionId === activeSession.id ? suggestion : null} dismiss={() => setSuggestion(null)} />}
        </div>
    </div>
  );
}
