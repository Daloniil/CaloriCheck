import { useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  BarChart3,
  Check,
  Copy,
  Dumbbell,
  Edit3,
  Flame,
  Loader2,
  Lock,
  Menu,
  Mic,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
  Utensils,
  Volume2,
  X,
} from 'lucide-react';
import {
  useCoachStore,
  type CoachVoiceId,
} from '@/entities/coach/model/store';
import { useDiaryStore } from '@/entities/diary/model/store';
import { useSessionStore } from '@/entities/session/model/store';
import { getStoredToken } from '@/shared/api/client';
import { useVoiceCapture } from '@/features/voice-capture/model/useVoiceCapture';
import { Button } from '@/shared/ui/button';
import { Pagination } from '@/shared/ui/pagination';
import { ProCoachMicIcon } from '@/shared/ui/mic-icons';
import { VoiceNotePlayer } from './VoiceNotePlayer';

interface CoachChatModalProps {
  open: boolean;
  timezone: string;
  readOnly?: boolean;
  onOpenPaywall?: () => void;
  onClose: () => void;
}

const VOICE_STORAGE_KEY = 'caloricheck_coach_voice_v1';
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

const QUICK_SCENARIOS = [
  {
    icon: Utensils,
    title: 'Что съесть на ужин?',
    subtitle: 'Подбор по остатку КБЖУ',
    prompt: 'Что мне лучше съесть на ужин, чтобы вписаться в калории и добрать белок?',
  },
  {
    icon: BarChart3,
    title: 'Разбери мой день',
    subtitle: 'Баланс калорий и БЖУ',
    prompt: 'Разбери мой рацион за сегодня — всё ли в балансе и что можно улучшить?',
  },
  {
    icon: Dumbbell,
    title: 'Как добрать белок?',
    subtitle: 'Быстрые идеи перекусов',
    prompt: 'Сколько белка мне осталось добрать сегодня и какими простыми продуктами это лучше сделать?',
  },
  {
    icon: Flame,
    title: 'Обсудить цель',
    subtitle: 'Дефицит, вес и темп',
    prompt: 'Оцени мою текущую суточную норму калорий и подскажи, комфортный ли у меня дефицит.',
  },
];

function loadSavedVoice(): CoachVoiceId {
  try {
    const raw = localStorage.getItem(VOICE_STORAGE_KEY);
    if (raw === 'svetlana' || raw === 'dmitry') return raw;
  } catch {
    // ignore
  }
  return 'dmitry';
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function base64ToBlobUrl(b64: string, mime = 'audio/mpeg'): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

function renderFormattedText(content: string) {
  // Lightweight safe renderer for **bold** segments while preserving line breaks
  const parts = content.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function CoachChatModal({
  open,
  timezone,
  readOnly = false,
  onOpenPaywall,
  onClose,
}: CoachChatModalProps) {
  const {
    conversations,
    activeConversationId,
    messages,
    loadingMessages,
    isStreaming,
    streamingReply,
    statusLabel,
    error,
    fetchConversations,
    selectConversation,
    createConversation,
    renameConversation,
    deleteConversation,
    sendTextMessage,
    sendVoiceNote,
    sendVoiceLive,
    clearError,
  } = useCoachStore();

  const profile = useSessionStore((s) => s.profile);
  const dayData = useDiaryStore((s) => s.dayData);

  const {
    status: recStatus,
    audioLevel,
    elapsedSec,
    startRecording,
    cancelRecording,
    stopRecording,
  } = useVoiceCapture();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [recMode, setRecMode] = useState<'none' | 'voice_note' | 'voice_live'>('none');
  const [liveModalOpen, setLiveModalOpen] = useState(false);
  const [livePhase, setLivePhase] = useState<'idle' | 'listening' | 'thinking' | 'speaking'>('idle');
  const [liveUserCaption, setLiveUserCaption] = useState('');
  const [voice, setVoice] = useState<CoachVoiceId>(loadSavedVoice);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [chatsPage, setChatsPage] = useState(1);
  const CHATS_PAGE_SIZE = 12;
  const pagedConversations = conversations.slice(
    (chatsPage - 1) * CHATS_PAGE_SIZE,
    chatsPage * CHATS_PAGE_SIZE,
  );

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioQueueRef = useRef<string[]>([]);
  const isPlayingQueueRef = useRef(false);
  const recStartTimeRef = useRef<number>(0);

  const isRecording = recStatus === 'recording';

  // Sentence-level audio queue player with instant barge-in support
  const stopLiveAudio = () => {
    const el = audioElRef.current;
    if (el) {
      el.pause();
      el.currentTime = 0;
    }
    audioQueueRef.current.forEach((u) => URL.revokeObjectURL(u));
    audioQueueRef.current = [];
    isPlayingQueueRef.current = false;
    setSpeakingMsgId(null);
    setLivePhase((p) => (p === 'speaking' ? 'idle' : p));
  };

  const playNextInQueue = () => {
    if (audioQueueRef.current.length === 0) {
      isPlayingQueueRef.current = false;
      setLivePhase((p) => (p === 'speaking' ? 'idle' : p));
      return;
    }
    isPlayingQueueRef.current = true;
    setLivePhase('speaking');
    const nextUrl = audioQueueRef.current.shift()!;
    if (!audioElRef.current) {
      audioElRef.current = new Audio();
      audioElRef.current.setAttribute('playsinline', 'true');
    }
    const el = audioElRef.current;
    el.muted = false;
    el.src = nextUrl;
    el.onended = () => {
      URL.revokeObjectURL(nextUrl);
      playNextInQueue();
    };
    el.onerror = () => {
      URL.revokeObjectURL(nextUrl);
      playNextInQueue();
    };
    void el.play().catch(() => {
      URL.revokeObjectURL(nextUrl);
      isPlayingQueueRef.current = false;
      setLivePhase('idle');
    });
  };

  const enqueueLiveAudioChunk = (b64: string, mime: string) => {
    const url = base64ToBlobUrl(b64, mime);
    audioQueueRef.current.push(url);
    if (!isPlayingQueueRef.current) {
      playNextInQueue();
    }
  };

  const unlockAudioForIOS = () => {
    if (!audioElRef.current) {
      audioElRef.current = new Audio();
    }
    const el = audioElRef.current;
    el.setAttribute('playsinline', 'true');
    el.muted = true;
    el.src = SILENT_WAV_DATA_URI;
    void el.play().then(
      () => {
        el.pause();
        el.muted = false;
      },
      () => {
        el.muted = false;
      },
    );
  };

  // On-demand TTS playback for any text assistant message
  const handleSpeakMessage = async (msgId: string, text: string) => {
    if (speakingMsgId === msgId) {
      stopLiveAudio();
      return;
    }
    stopLiveAudio();
    unlockAudioForIOS();
    setSpeakingMsgId(msgId);
    try {
      const token = getStoredToken();
      const res = await fetch('/api/ai/tts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ text, voice }),
      });
      if (!res.ok) {
        setSpeakingMsgId(null);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (!audioElRef.current) {
        audioElRef.current = new Audio();
        audioElRef.current.setAttribute('playsinline', 'true');
      }
      const el = audioElRef.current;
      el.muted = false;
      el.src = url;
      el.onended = () => {
        URL.revokeObjectURL(url);
        setSpeakingMsgId(null);
      };
      el.onerror = () => {
        URL.revokeObjectURL(url);
        setSpeakingMsgId(null);
      };
      await el.play();
    } catch {
      setSpeakingMsgId(null);
    }
  };

  // Auto-grow textarea height smoothly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [textInput]);

  // Load conversations when opened
  useEffect(() => {
    if (!open) {
      stopLiveAudio();
      cancelRecording();
      setRecMode('none');
      setLiveModalOpen(false);
      setLivePhase('idle');
      setLiveUserCaption('');
      return;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    void (async () => {
      const list = await fetchConversations();
      const curId = useCoachStore.getState().activeConversationId;
      if (curId && list.some((c) => c.id === curId)) {
        await selectConversation(curId);
      } else if (list.length > 0) {
        await selectConversation(list[0].id);
      }
    })();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (liveModalOpen) {
          stopLiveAudio();
          cancelRecording();
          setLiveModalOpen(false);
          setRecMode('none');
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, streamingReply, statusLabel]);

  if (!open) return null;

  const activeConv = conversations.find((c) => c.id === activeConversationId);
  const eatenToday = Math.round(dayData?.summary.eaten_kcal ?? 0);
  const targetToday = Math.round(profile?.daily_target_kcal ?? profile?.tdee ?? 2000);
  const proteinToday = Math.round(dayData?.summary.protein_g ?? 0);

  const handleVoiceChange = (next: CoachVoiceId) => {
    setVoice(next);
    try {
      localStorage.setItem(VOICE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  const handleSendText = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (readOnly || !textInput.trim() || isStreaming) return;
    const msg = textInput;
    setTextInput('');
    await sendTextMessage(msg, timezone);
  };

  // Mode 2: Voice Note recording
  const handleStartVoiceNote = async () => {
    if (readOnly || isStreaming) return;
    clearError();
    stopLiveAudio();
    setRecMode('voice_note');
    recStartTimeRef.current = Date.now();
    const ok = await startRecording(false);
    if (!ok) setRecMode('none');
  };

  const handleSendVoiceNote = async () => {
    if (recMode !== 'voice_note') return;
    const durationMs = Date.now() - recStartTimeRef.current;
    setRecMode('none');
    const blob = await stopRecording();
    if (blob && blob.size > 0) {
      await sendVoiceNote(blob, durationMs, timezone);
    }
  };

  const handleCancelRecording = () => {
    cancelRecording();
    setRecMode('none');
    setLivePhase('idle');
  };

  // Mode 3: Live Voice Dialogue (with Barge-in & sentence-level streaming playback)
  const handleOpenLiveMode = async () => {
    if (readOnly) return;
    clearError();
    stopLiveAudio();
    setLiveUserCaption('');
    setLiveModalOpen(true);
    setRecMode('voice_live');
    setLivePhase('listening');
    await startRecording(false);
  };

  const handleLiveOrbTap = async () => {
    if (livePhase === 'thinking') return;
    // Barge-in: if Coach is speaking, immediately interrupt and start listening
    if (livePhase === 'speaking') {
      stopLiveAudio();
      setRecMode('voice_live');
      setLivePhase('listening');
      await startRecording(false);
      return;
    }
    if (isRecording && recMode === 'voice_live') {
      unlockAudioForIOS();
      setRecMode('none');
      setLivePhase('thinking');
      const blob = await stopRecording();
      if (!blob || blob.size === 0) {
        setLivePhase('idle');
        return;
      }
      try {
        await sendVoiceLive(blob, voice, timezone, {
          onTranscript: (t) => setLiveUserCaption(t),
          onAudioChunk: (b64, mime) => {
            enqueueLiveAudioChunk(b64, mime);
          },
        });
        if (!isPlayingQueueRef.current) {
          setLivePhase('idle');
        }
      } catch {
        setLivePhase('idle');
      }
    } else {
      stopLiveAudio();
      setRecMode('voice_live');
      setLivePhase('listening');
      await startRecording(false);
    }
  };

  const handleCopyMessage = (id: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedMsgId(id);
    window.setTimeout(() => setCopiedMsgId((cur) => (cur === id ? null : cur)), 1500);
  };

  const renderChatList = () => (
    <div className="flex h-full flex-col bg-card border-r border-border">
      <div className="h-14 px-3.5 flex items-center justify-between border-b border-border">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          История чатов
        </span>
        <div className="flex items-center gap-1">
          {!readOnly && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-8 px-2.5 text-xs"
              onClick={async () => {
                await createConversation();
                setSidebarOpen(false);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              Новый
            </Button>
          )}
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Закрыть список чатов"
            className="sm:hidden inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {conversations.length === 0 ? (
          <p className="px-3 py-8 text-center text-xs text-muted-foreground">
            Пока нет сохранённых чатов
          </p>
        ) : (
          <>
          {pagedConversations.map((c) => {
            const isActive = c.id === activeConversationId;
            const isRenaming = renamingId === c.id;
            return (
              <div
                key={c.id}
                className={`group rounded-lg border transition-colors ${
                  isActive
                    ? 'border-info/40 bg-info/10'
                    : 'border-transparent hover:bg-secondary/60'
                }`}
              >
                {isRenaming ? (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (renameDraft.trim()) {
                        await renameConversation(c.id, renameDraft.trim());
                      }
                      setRenamingId(null);
                    }}
                    className="flex items-center gap-1 p-1.5"
                  >
                    <input
                      autoFocus
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      className="h-7 flex-1 min-w-0 rounded border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus:border-info"
                    />
                    <button
                      type="submit"
                      aria-label="Сохранить название"
                      className="p-1 text-primary hover:bg-secondary rounded"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ) : (
                  <div className="flex items-center gap-1 px-2.5 py-2">
                    <button
                      type="button"
                      onClick={() => {
                        void selectConversation(c.id);
                        setSidebarOpen(false);
                      }}
                      className="flex-1 min-w-0 text-left"
                    >
                      <p className="text-xs font-medium text-foreground truncate">{c.title}</p>
                      {c.last_message && (
                        <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                          {c.last_message}
                        </p>
                      )}
                    </button>
                    {!readOnly && (
                      <div className="flex items-center gap-0.5 opacity-70 sm:opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                        <button
                          type="button"
                          aria-label="Переименовать чат"
                          onClick={() => {
                            setRenamingId(c.id);
                            setRenameDraft(c.title);
                          }}
                          className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-secondary"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label="Удалить чат"
                          onClick={() => void deleteConversation(c.id)}
                          className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-secondary"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <Pagination
            page={chatsPage}
            totalItems={conversations.length}
            pageSize={CHATS_PAGE_SIZE}
            onPageChange={setChatsPage}
            compact
          />
          </>
        )}
      </div>
    </div>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="AI-Коуч CaloriCheck"
      className="fixed inset-0 z-50 flex bg-background text-foreground pt-[env(safe-area-inset-top)]"
    >
      {/* Desktop Chat Sidebar */}
      <aside className="hidden sm:block w-64 shrink-0 h-full">{renderChatList()}</aside>

      {/* Mobile Chat Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 sm:hidden flex">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full">{renderChatList()}</aside>
        </div>
      )}

      {/* Main Chat Area */}
      <div className="flex-1 min-w-0 flex flex-col h-full">
        {/* Clean Minimal Header */}
        <header className="h-14 shrink-0 border-b border-border/80 bg-background/90 backdrop-blur-md px-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="История чатов"
              className="sm:hidden relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:text-foreground"
            >
              <Menu className="h-4 w-4" />
              {conversations.length > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-info px-1 text-[9px] font-bold text-slate-950">
                  {conversations.length}
                </span>
              )}
            </button>
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-info to-primary text-slate-950 shadow-[0_0_16px_rgba(56,189,248,0.22)]">
              <ProCoachMicIcon state={isStreaming ? 'thinking' : 'idle'} className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground truncate">
                {activeConv?.title || 'AI-Коуч'}
              </h2>
              <p className="text-[11px] text-muted-foreground truncate">
                {readOnly
                  ? 'История доступна только для чтения'
                  : statusLabel || 'Персональный нутрициолог'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {!readOnly && messages.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-9 w-9 rounded-full text-muted-foreground hover:text-foreground"
                aria-label="Начать новый чат"
                title="Новый чат"
                onClick={() => void createConversation()}
              >
                <Plus className="h-4.5 w-4.5" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 rounded-full text-muted-foreground hover:text-foreground"
              aria-label="Закрыть AI-Коуча"
              onClick={onClose}
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
        </header>

        {/* Messages Feed OR Smart Contextual Welcome Screen */}
        <div className="flex-1 overflow-y-auto px-4 py-4">
          {loadingMessages ? (
            <div className="space-y-3 max-w-xl mx-auto">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-14 rounded-2xl bg-secondary/60 animate-pulse" />
              ))}
            </div>
          ) : messages.length === 0 && !streamingReply ? (
            <div className="h-full flex flex-col items-center justify-center max-w-md mx-auto space-y-5 py-4">
              {/* Branded Coach Hero + Live Today Context Pill */}
              <div className="text-center space-y-2.5">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-info/20 via-sky-500/15 to-primary/20 border border-info/35 text-info shadow-[0_0_28px_rgba(56,189,248,0.18)]">
                  <ProCoachMicIcon state="idle" className="h-7 w-7" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-bold tracking-tight text-foreground">
                    {readOnly
                      ? 'История чатов пуста'
                      : profile?.name
                        ? `Привет, ${profile.name}!`
                        : 'Чем помочь по питанию?'}
                  </h3>
                  {!readOnly && (
                    <div className="inline-flex items-center gap-2 rounded-full border border-border/80 bg-card px-3 py-1 text-[11px] text-muted-foreground tabular-nums">
                      <span>
                        Сегодня:{' '}
                        <strong className="text-foreground font-semibold">{eatenToday}</strong> /{' '}
                        {targetToday} ккал
                      </span>
                      <span className="text-border">·</span>
                      <span>
                        Белок:{' '}
                        <strong className="text-info font-semibold">{proteinToday} г</strong>
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {!readOnly ? (
                <>
                  {/* 2x2 Quick Scenario Cards */}
                  <div className="grid grid-cols-2 gap-2 w-full">
                    {QUICK_SCENARIOS.map((sc) => {
                      const Icon = sc.icon;
                      return (
                        <button
                          key={sc.title}
                          type="button"
                          onClick={() => void sendTextMessage(sc.prompt, timezone)}
                          className="group rounded-xl border border-border/80 bg-card/85 p-3 text-left hover:border-info/45 hover:bg-card transition-all active:scale-[0.98]"
                        >
                          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-info/12 text-info mb-2 group-hover:bg-info/20 transition-colors">
                            <Icon className="h-3.5 w-3.5" />
                          </div>
                          <p className="text-xs font-semibold text-foreground leading-snug">
                            {sc.title}
                          </p>
                          <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                            {sc.subtitle}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {/* Prominent Live Voice Call CTA */}
                  <button
                    type="button"
                    onClick={() => void handleOpenLiveMode()}
                    className="w-full flex items-center justify-center gap-2.5 rounded-xl border border-info/40 bg-gradient-to-r from-info/15 via-sky-500/10 to-primary/15 px-4 py-3 text-xs font-semibold text-foreground hover:border-info transition-colors active:scale-[0.99]"
                  >
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-info to-primary text-slate-950">
                      <AudioLines className="h-3.5 w-3.5" />
                    </span>
                    Начать живой разговор голосом
                  </button>
                </>
              ) : (
                <p className="text-center text-xs text-muted-foreground max-w-xs leading-relaxed">
                  Продлите подписку Pro, чтобы снова общаться с AI-Коучем текстом и голосом.
                </p>
              )}
            </div>
          ) : (
            <div className="max-w-2xl mx-auto space-y-4">
              {messages.map((m) =>
                m.role === 'user' ? (
                  <div key={m.id} className="flex flex-col items-end">
                    <div className="max-w-[84%] rounded-2xl rounded-br-md bg-secondary/90 border border-border/80 px-3.5 py-2.5 text-xs sm:text-sm text-foreground leading-relaxed">
                      {m.input_mode === 'voice_note' && m.audio_url ? (
                        <VoiceNotePlayer audioUrl={m.audio_url} durationMs={m.duration_ms} />
                      ) : (
                        <p className="whitespace-pre-wrap">{m.content}</p>
                      )}
                    </div>
                    {m.input_mode === 'voice_live' && (
                      <span className="mt-1 px-1.5 text-[10px] text-muted-foreground">
                        Живой голос
                      </span>
                    )}
                  </div>
                ) : (
                  <div key={m.id} className="flex items-start gap-2.5">
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-info/25 to-primary/20 border border-info/35 text-info">
                      <Sparkles className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="rounded-2xl rounded-tl-md bg-card/80 border border-border/70 px-3.5 py-2.5 text-xs sm:text-sm text-foreground leading-relaxed">
                        <div className="whitespace-pre-wrap">{renderFormattedText(m.content)}</div>

                        {m.actions && m.actions.length > 0 && (
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            {m.actions.map((act, i) => (
                              <span
                                key={i}
                                className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary"
                              >
                                <Check className="h-3 w-3" />
                                {act}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Subtle message utilities: Copy + Listen */}
                      <div className="flex items-center gap-2 px-1">
                        <button
                          type="button"
                          onClick={() => handleCopyMessage(m.id, m.content)}
                          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                        >
                          {copiedMsgId === m.id ? (
                            <>
                              <Check className="h-3 w-3 text-primary" />
                              Скопировано
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              Копировать
                            </>
                          )}
                        </button>
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => void handleSpeakMessage(m.id, m.content)}
                            className={`inline-flex items-center gap-1 text-[11px] transition-colors ${
                              speakingMsgId === m.id
                                ? 'text-info font-medium'
                                : 'text-muted-foreground hover:text-info'
                            }`}
                          >
                            {speakingMsgId === m.id ? (
                              <>
                                <Square className="h-2.5 w-2.5 fill-current" />
                                Стоп
                              </>
                            ) : (
                              <>
                                <Volume2 className="h-3 w-3" />
                                Озвучить
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ),
              )}

              {/* Live Streaming Assistant Bubble */}
              {(streamingReply || statusLabel) && (
                <div className="flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-info/25 to-primary/20 border border-info/45 text-info">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  </div>
                  <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md bg-card/85 border border-info/35 px-3.5 py-2.5 text-xs sm:text-sm text-foreground leading-relaxed">
                    {streamingReply ? (
                      <div className="whitespace-pre-wrap">
                        {renderFormattedText(streamingReply)}
                        <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-info animate-pulse" />
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">{statusLabel}</span>
                    )}
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {error && (
          <div className="px-4 pb-2">
            <div
              role="alert"
              className="mx-auto max-w-2xl flex items-center justify-between gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <span>{error}</span>
              <button type="button" onClick={clearError} aria-label="Скрыть ошибку">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Ergonomic Bottom Composer OR Read-Only Renewal Bar */}
        <div className="shrink-0 border-t border-border/80 bg-card/95 backdrop-blur-md px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {readOnly ? (
            <div className="mx-auto max-w-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-xl border border-info/35 bg-background/80 p-3">
              <div className="flex items-start gap-2.5">
                <Lock className="h-4 w-4 text-info shrink-0 mt-0.5" />
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Подписка закончилась — история доступна для чтения. Продлите Pro, чтобы продолжить общение с Коучем.
                </p>
              </div>
              {onOpenPaywall && (
                <Button
                  type="button"
                  size="sm"
                  className="shrink-0 w-full sm:w-auto bg-info text-slate-950 font-semibold hover:bg-info/90"
                  onClick={onOpenPaywall}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Продлить Pro
                </Button>
              )}
            </div>
          ) : recMode === 'voice_note' && isRecording ? (
            <div className="mx-auto max-w-2xl flex items-center justify-between gap-3 rounded-2xl border border-info/45 bg-background px-3 py-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-9 w-9 rounded-full text-muted-foreground hover:text-destructive shrink-0"
                aria-label="Отменить голосовое"
                onClick={handleCancelRecording}
              >
                <X className="h-4 w-4" />
              </Button>
              <div className="flex items-center gap-2.5 flex-1 justify-center">
                <span className="h-2.5 w-2.5 rounded-full bg-destructive animate-pulse shrink-0" />
                <span className="font-mono text-xs font-semibold tabular-nums text-foreground">
                  {formatTimer(elapsedSec)}
                </span>
                <div className="flex items-center gap-1 h-5" aria-hidden="true">
                  {[0.5, 0.85, 1.1, 0.9, 0.6, 1.0, 0.7].map((w, idx) => (
                    <span
                      key={idx}
                      className="w-1 rounded-full bg-info transition-[height] duration-75"
                      style={{ height: `${Math.max(4, Math.min(20, 5 + audioLevel * 18 * w))}px` }}
                    />
                  ))}
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                className="h-9 rounded-full bg-info text-slate-950 font-semibold hover:bg-info/90 px-4 shrink-0"
                onClick={() => void handleSendVoiceNote()}
              >
                <Send className="h-3.5 w-3.5" />
                Отправить
              </Button>
            </div>
          ) : (
            <form
              onSubmit={handleSendText}
              className="mx-auto max-w-2xl flex items-end gap-2"
            >
              <button
                type="button"
                disabled={isStreaming}
                onClick={() => void handleStartVoiceNote()}
                aria-label="Отправить голосовое сообщение (ответ текстом)"
                title="Голосовое сообщение"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-background text-muted-foreground hover:border-info/50 hover:text-info disabled:opacity-50 transition-colors"
              >
                <Mic className="h-4 w-4" />
              </button>

              <div className="flex-1 min-w-0 rounded-2xl border border-border bg-background px-3.5 py-2 focus-within:border-info transition-colors">
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendText();
                    }
                  }}
                  disabled={isStreaming}
                  placeholder="Спроси Коуча о питании или целях…"
                  className="block w-full resize-none bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-60 leading-snug max-h-[120px]"
                />
              </div>

              {textInput.trim() ? (
                <button
                  type="submit"
                  disabled={isStreaming}
                  aria-label="Отправить сообщение"
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-info text-slate-950 hover:bg-info/90 disabled:opacity-50 transition-colors"
                >
                  <Send className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isStreaming}
                  onClick={() => void handleOpenLiveMode()}
                  aria-label="Живой голосовой диалог"
                  title="Живой голосовой диалог"
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-info to-primary text-slate-950 hover:opacity-95 disabled:opacity-50 transition-opacity shadow-[0_0_16px_rgba(56,189,248,0.28)]"
                >
                  <AudioLines className="h-4 w-4" />
                </button>
              )}
            </form>
          )}
        </div>
      </div>

      {/* Mode 3: Full-Screen Live Voice Dialogue Overlay (streaming TTS + subtitles + barge-in) */}
      {liveModalOpen && !readOnly && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Живой голосовой диалог с Коучем"
          className="fixed inset-0 z-[60] flex flex-col justify-between bg-background/96 backdrop-blur-2xl px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]"
        >
          <div className="mx-auto w-full max-w-md flex items-center justify-between">
            <div
              role="radiogroup"
              aria-label="Голос Коуча"
              className="inline-flex items-center rounded-full border border-border bg-card/90 p-0.5 text-[11px]"
            >
              {(
                [
                  { id: 'dmitry', label: 'Дмитрий' },
                  { id: 'svetlana', label: 'Светлана' },
                ] as const
              ).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="radio"
                  aria-checked={voice === v.id}
                  onClick={() => handleVoiceChange(v.id)}
                  className={`rounded-full px-3 py-1 font-medium transition-colors ${
                    voice === v.id
                      ? 'bg-info/20 text-info border border-info/35'
                      : 'text-muted-foreground hover:text-foreground border border-transparent'
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </div>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 rounded-full"
              aria-label="Вернуться в чат"
              onClick={() => {
                stopLiveAudio();
                cancelRecording();
                setRecMode('none');
                setLivePhase('idle');
                setLiveModalOpen(false);
              }}
            >
              <X className="h-5 w-5" />
            </Button>
          </div>

          <div className="flex flex-col items-center justify-center gap-6 my-auto">
            <button
              type="button"
              disabled={livePhase === 'thinking'}
              onClick={() => void handleLiveOrbTap()}
              aria-label={
                isRecording
                  ? 'Отправить фразу Коучу'
                  : livePhase === 'speaking'
                    ? 'Перебить Коуча и говорить'
                    : 'Нажать и говорить'
              }
              className="relative flex h-56 w-56 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait"
            >
              <div
                className={`absolute h-48 w-48 rounded-full blur-3xl transition-transform duration-150 ${
                  livePhase === 'thinking' || livePhase === 'speaking' ? 'animate-orb-breathe' : ''
                }`}
                style={{
                  transform: `scale(${
                    isRecording ? 1.15 + audioLevel * 0.4 : livePhase === 'speaking' ? 1.25 : 1.08
                  })`,
                  background:
                    'radial-gradient(circle at 40% 35%, rgba(56,189,248,0.45) 0%, rgba(34,229,139,0.28) 55%, transparent 80%)',
                }}
              />
              <div
                className="relative h-36 w-36 rounded-full flex items-center justify-center transition-transform duration-100"
                style={{
                  transform: `scale(${isRecording ? 1 + audioLevel * 0.22 : 1})`,
                  background:
                    'radial-gradient(circle at 30% 25%, #e0f2fe 0%, #38bdf8 32%, #0ea5e9 62%, #042f2e 100%)',
                  boxShadow: '0 0 42px rgba(56,189,248,0.4)',
                }}
              >
                <ProCoachMicIcon
                  state={
                    isRecording
                      ? 'listening'
                      : livePhase === 'thinking'
                        ? 'thinking'
                        : livePhase === 'speaking'
                          ? 'speaking'
                          : 'idle'
                  }
                  className="h-10 w-10 text-slate-950"
                />
              </div>
            </button>

            <div className="text-center space-y-2 max-w-sm px-2">
              <p className="text-sm font-semibold text-foreground tabular-nums">
                {isRecording
                  ? `Слушаю · ${formatTimer(elapsedSec)}`
                  : livePhase === 'thinking'
                    ? statusLabel || 'Коуч думает…'
                    : livePhase === 'speaking'
                      ? `Говорит ${voice === 'svetlana' ? 'Светлана' : 'Дмитрий'}`
                      : 'Нажми на орб, чтобы говорить'}
              </p>
              {liveUserCaption && !isRecording && (
                <p className="text-xs text-muted-foreground italic line-clamp-2">
                  «{liveUserCaption}»
                </p>
              )}
              {streamingReply && (
                <p className="text-xs text-foreground/90 line-clamp-4 leading-relaxed">
                  {streamingReply}
                </p>
              )}
              {livePhase === 'speaking' && (
                <p className="text-[11px] text-info/80">
                  Нажми на орб, чтобы перебить и ответить
                </p>
              )}
            </div>
          </div>

          <div className="mx-auto w-full max-w-xs flex items-center justify-center gap-3">
            {isRecording ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  className="h-14 w-14 rounded-full p-0"
                  aria-label="Отменить"
                  onClick={handleCancelRecording}
                >
                  <X className="h-5 w-5" />
                </Button>
                <Button
                  type="button"
                  size="lg"
                  className="h-14 flex-1 rounded-full bg-info text-slate-950 font-semibold hover:bg-info/90"
                  onClick={() => void handleLiveOrbTap()}
                >
                  <Check className="h-5 w-5" />
                  Отправить
                </Button>
              </>
            ) : livePhase === 'speaking' ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  className="h-14 w-14 rounded-full p-0"
                  aria-label="Остановить озвучку"
                  onClick={stopLiveAudio}
                >
                  <Square className="h-4 w-4 fill-current" />
                </Button>
                <Button
                  type="button"
                  size="lg"
                  className="h-14 flex-1 rounded-full bg-info text-slate-950 font-semibold hover:bg-info/90"
                  onClick={() => void handleLiveOrbTap()}
                >
                  <Mic className="h-5 w-5" />
                  Перебить и ответить
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="lg"
                disabled={livePhase === 'thinking'}
                className="h-14 flex-1 rounded-full bg-info text-slate-950 font-semibold hover:bg-info/90"
                onClick={() => void handleLiveOrbTap()}
              >
                <Mic className="h-5 w-5" />
                {livePhase === 'thinking' ? 'Коуч отвечает…' : 'Сказать'}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
