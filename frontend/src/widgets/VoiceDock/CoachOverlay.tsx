import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Lock,
  Mic,
  RotateCcw,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { useVoiceCapture } from '@/features/voice-capture/model/useVoiceCapture';
import { apiRequest } from '@/shared/api/client';
import { useDiaryStore } from '@/entities/diary/model/store';
import { useSessionStore } from '@/entities/session/model/store';
import { Button } from '@/shared/ui/button';
import { ProCoachMicIcon } from '@/shared/ui/mic-icons';

export type CoachVoiceId = 'dmitry' | 'svetlana';

interface CoachMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  actions?: string[];
  audioBase64?: string | null;
}

interface CoachVoiceResponse {
  transcript: string;
  reply: string;
  voice: CoachVoiceId;
  audio_base64?: string | null;
  audio_mime?: string;
  actions?: string[];
  mutated_dates?: string[];
  profile_updated?: boolean;
}

interface CoachOverlayProps {
  open: boolean;
  timezone: string;
  readOnly?: boolean;
  onOpenPaywall?: () => void;
  onClose: () => void;
}

const VOICE_STORAGE_KEY = 'caloricheck_coach_voice_v1';
const MESSAGES_STORAGE_KEY = 'caloricheck_coach_messages_v1';

export function hasSavedCoachHistory(): boolean {
  try {
    const raw = localStorage.getItem(MESSAGES_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
}

function loadSavedMessages(): CoachMessage[] {
  try {
    const raw = localStorage.getItem(MESSAGES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-40) : [];
  } catch {
    return [];
  }
}

function saveMessages(list: CoachMessage[]): void {
  try {
    // Strip large base64 audio payloads from localStorage so we stay well within quota
    const compact = list.slice(-40).map(({ audioBase64: _drop, ...rest }) => rest);
    localStorage.setItem(MESSAGES_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota errors
  }
}

// Tiny 44-byte silent WAV to unlock iOS Safari audio playback inside user gesture
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function loadSavedVoice(): CoachVoiceId {
  try {
    const raw = localStorage.getItem(VOICE_STORAGE_KEY);
    if (raw === 'svetlana' || raw === 'dmitry') return raw;
  } catch {
    // Ignore storage errors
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

export function CoachOverlay({
  open,
  timezone,
  readOnly = false,
  onOpenPaywall,
  onClose,
}: CoachOverlayProps) {
  const {
    status: recStatus,
    error: recError,
    audioLevel,
    elapsedSec,
    setError: setRecError,
    startRecording,
    cancelRecording,
    stopRecording,
  } = useVoiceCapture();

  const [voice, setVoice] = useState<CoachVoiceId>(loadSavedVoice);
  const [phase, setPhase] = useState<'idle' | 'thinking' | 'speaking'>('idle');
  const [messages, setMessages] = useState<CoachMessage[]>(loadSavedMessages);
  const [error, setError] = useState<string | null>(null);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const lastAudioB64Ref = useRef<string | null>(null);

  const isRecording = recStatus === 'recording';
  const voiceLabel = voice === 'svetlana' ? 'Светлана' : 'Дмитрий';

  const stopAudio = () => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setPhase((prev) => (prev === 'speaking' ? 'idle' : prev));
  };

  const unlockAudioForIOS = () => {
    if (!audioRef.current) {
      audioRef.current = new Audio();
    }
    const audio = audioRef.current;
    audio.setAttribute('playsinline', 'true');
    audio.muted = true;
    audio.src = SILENT_WAV_DATA_URI;
    void audio.play().then(
      () => {
        audio.pause();
        audio.muted = false;
      },
      () => {
        audio.muted = false;
      },
    );
  };

  const playBase64Audio = (b64: string, mime = 'audio/mpeg') => {
    stopAudio();
    lastAudioB64Ref.current = b64;
    if (!audioRef.current) {
      audioRef.current = new Audio();
    }
    const audio = audioRef.current;
    audio.setAttribute('playsinline', 'true');
    audio.muted = false;

    const url = base64ToBlobUrl(b64, mime);
    audioUrlRef.current = url;
    audio.src = url;
    audio.onended = () => {
      setPhase('idle');
    };
    audio.onerror = () => {
      setPhase('idle');
    };

    setAutoplayBlocked(false);
    setPhase('speaking');
    void audio.play().catch(() => {
      setPhase('idle');
      setAutoplayBlocked(true);
    });
  };

  // Auto-start listening when opened
  useEffect(() => {
    if (!open) {
      stopAudio();
      cancelRecording();
      setPhase('idle');
      setError(null);
      setRecError(null);
      return;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!readOnly) {
      void startRecording(true);
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, readOnly]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, phase]);

  useEffect(() => {
    return () => {
      stopAudio();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleVoiceChange = (next: CoachVoiceId) => {
    setVoice(next);
    try {
      localStorage.setItem(VOICE_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };

  const handleClose = () => {
    stopAudio();
    cancelRecording();
    setPhase('idle');
    onClose();
  };

  const handleClearChat = () => {
    if (readOnly) return;
    stopAudio();
    setMessages([]);
    saveMessages([]);
    setError(null);
    setAutoplayBlocked(false);
    lastAudioB64Ref.current = null;
  };

  const handleStartListening = async () => {
    stopAudio();
    setError(null);
    setRecError(null);
    setAutoplayBlocked(false);
    await startRecording(false);
  };

  const handleSendVoice = async () => {
    if (!isRecording || phase === 'thinking') return;
    unlockAudioForIOS();
    setError(null);
    setPhase('thinking');

    const blob = await stopRecording();
    if (!blob || blob.size === 0) {
      setPhase('idle');
      return;
    }

    try {
      const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
      const form = new FormData();
      form.append('audio', blob, `coach.${ext}`);
      form.append('timezone', timezone);
      form.append('voice', voice);
      form.append(
        'history',
        JSON.stringify(
          messages.slice(-10).map((m) => ({ role: m.role, content: m.content })),
        ),
      );

      const res = await apiRequest<CoachVoiceResponse>('/api/ai/coach/voice', {
        method: 'POST',
        body: form,
      });

      const nextMsgs: CoachMessage[] = [];
      if (res.transcript) {
        nextMsgs.push({
          id: `u-${Date.now()}`,
          role: 'user',
          content: res.transcript,
        });
      }
      nextMsgs.push({
        id: `a-${Date.now() + 1}`,
        role: 'assistant',
        content: res.reply,
        actions: res.actions,
        audioBase64: res.audio_base64 ?? null,
      });
      setMessages((prev) => {
        const updated = [...prev, ...nextMsgs];
        saveMessages(updated);
        return updated;
      });

      // Sync diary & profile immediately if the coach logged food/workouts or updated goals
      if (res.mutated_dates && res.mutated_dates.length > 0) {
        const diary = useDiaryStore.getState();
        void Promise.all(res.mutated_dates.map((d) => diary.fetchDay(d, { force: true })));
      }
      if (res.profile_updated) {
        void useSessionStore.getState().refreshProfile();
      }

      if (res.audio_base64) {
        playBase64Audio(res.audio_base64, res.audio_mime || 'audio/mpeg');
      } else {
        setPhase('idle');
      }
    } catch (err) {
      setPhase('idle');
      setError(err instanceof Error ? err.message : 'Не удалось связаться с консультантом');
    }
  };

  if (!open) return null;

  const orbScale = isRecording ? 1 + audioLevel * 0.22 : phase === 'speaking' ? 1.06 : 1;
  const haloScale = isRecording ? 1.18 + audioLevel * 0.42 : phase === 'speaking' ? 1.28 : 1.12;
  const activeError = error || recError;

  const statusText = isRecording
    ? `Слушаю · ${formatTimer(elapsedSec)}`
    : phase === 'thinking'
      ? 'Думаю…'
      : phase === 'speaking'
        ? `Говорит ${voiceLabel}`
        : 'Голосовой консультант';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Голосовой консультант по питанию"
      className="fixed inset-0 z-50 flex flex-col justify-between bg-background/95 backdrop-blur-2xl px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] animate-overlay-enter"
    >
      {/* Top Bar: Voice Switcher + Clear + Close */}
      <div className="mx-auto w-full max-w-md flex items-center justify-between gap-2">
        <div
          role="radiogroup"
          aria-label="Выбор голоса консультанта"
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

        <div className="flex items-center gap-1.5">
          {messages.length > 0 && !readOnly && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 rounded-full text-muted-foreground hover:text-foreground"
              aria-label="Новый диалог"
              onClick={handleClearChat}
            >
              <RotateCcw className="h-4 w-4" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-9 w-9 rounded-full text-muted-foreground hover:text-foreground"
            aria-label="Закрыть консультанта"
            onClick={handleClose}
          >
            <X className="h-5 w-5" />
          </Button>
        </div>
      </div>

      {/* Center: Living Coach Orb + Status (hidden in readOnly when history exists to give more reading space) */}
      {!readOnly && (
      <div className="flex flex-col items-center justify-center gap-4 my-auto py-3">
        <button
          type="button"
          disabled={phase === 'thinking'}
          onClick={() => {
            if (isRecording) {
              void handleSendVoice();
            } else {
              void handleStartListening();
            }
          }}
          aria-label={
            isRecording
              ? 'Отправить вопрос консультанту'
              : phase === 'speaking'
                ? 'Прервать и говорить'
                : 'Нажать и говорить с консультантом'
          }
          className="relative flex h-52 w-52 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait"
        >
          {/* Ambient Cyan-Emerald Aurora Halo */}
          <div
            className={`absolute h-48 w-48 rounded-full blur-3xl transition-transform duration-200 ease-out ${
              phase === 'thinking' || phase === 'speaking' ? 'animate-orb-breathe' : ''
            }`}
            style={{
              transform: `scale(${haloScale})`,
              background:
                'radial-gradient(circle at 40% 35%, rgba(56,189,248,0.42) 0%, rgba(34,229,139,0.28) 52%, transparent 78%)',
            }}
          />

          {/* Ripples while listening or speaking */}
          {(isRecording || phase === 'speaking') && (
            <>
              <div
                className="absolute h-36 w-36 rounded-full border border-info/40 animate-orb-ripple"
                style={{ opacity: isRecording ? 0.25 + audioLevel * 0.6 : 0.45 }}
              />
              <div
                className="absolute h-36 w-36 rounded-full border border-primary/35 animate-orb-ripple-delayed"
                style={{ opacity: isRecording ? 0.2 + audioLevel * 0.5 : 0.35 }}
              />
            </>
          )}

          {/* Core Fluid Orb */}
          <div
            className="relative h-32 w-32 transition-transform duration-150 ease-out flex items-center justify-center"
            style={{ transform: `scale(${orbScale})` }}
          >
            <div
              className={`absolute inset-0 overflow-hidden animate-orb-morph ${
                phase === 'thinking' ? 'animate-orb-spin' : ''
              }`}
              style={{
                background:
                  'radial-gradient(circle at 30% 25%, #e0f2fe 0%, #38bdf8 30%, #0ea5e9 58%, #042f2e 100%)',
                boxShadow: `0 0 ${36 + audioLevel * 48}px rgba(56, 189, 248, ${0.36 + audioLevel * 0.35}), 0 0 26px rgba(34, 229, 139, 0.24), inset 0 2px 20px rgba(255,255,255,0.45)`,
              }}
            >
              <div
                className="absolute -inset-6 animate-orb-aurora opacity-80 blur-md"
                style={{
                  background:
                    'conic-gradient(from 0deg, rgba(186,230,253,0.7), rgba(34,229,139,0.5), rgba(14,165,233,0.2), rgba(56,189,248,0.65), rgba(186,230,253,0.7))',
                }}
              />
              <div className="absolute top-2.5 left-4 h-10 w-14 rounded-full bg-white/30 blur-md rotate-[-20deg]" />
            </div>

            {isRecording ? (
              <div className="relative z-10 flex items-center gap-1.5 h-10" aria-hidden="true">
                {[0.55, 0.9, 1.15, 0.85, 0.5].map((weight, idx) => {
                  const barH = Math.max(8, Math.min(34, 10 + audioLevel * 30 * weight));
                  return (
                    <span
                      key={idx}
                      className="w-1.5 rounded-full bg-slate-950/75 transition-[height] duration-75 ease-out"
                      style={{ height: `${barH}px` }}
                    />
                  );
                })}
              </div>
            ) : phase === 'speaking' ? (
              <ProCoachMicIcon state="speaking" className="relative z-10 h-9 w-9 text-slate-950" />
            ) : phase === 'thinking' ? (
              <ProCoachMicIcon state="thinking" className="relative z-10 h-9 w-9 text-slate-950" />
            ) : (
              <ProCoachMicIcon state="idle" className="relative z-10 h-9 w-9 text-slate-950" />
            )}
          </div>
        </button>

        <div className="text-center space-y-1 max-w-xs">
          <p className="text-sm font-semibold tracking-tight text-foreground tabular-nums">
            {statusText}
          </p>
          {messages.length === 0 && !activeError && (
            <p className="text-xs text-muted-foreground leading-relaxed">
              Спроси про свой рацион, что лучше съесть на ужин, попроси записать еду или скорректировать цель
            </p>
          )}
          {activeError && (
            <p role="alert" className="text-xs text-destructive pt-1">
              {activeError}
            </p>
          )}
          {autoplayBlocked && lastAudioB64Ref.current && (
            <button
              type="button"
              onClick={() => {
                if (lastAudioB64Ref.current) {
                  playBase64Audio(lastAudioB64Ref.current);
                }
              }}
              className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-info/40 bg-info/15 px-3 py-1 text-xs font-medium text-info"
            >
              <Volume2 className="h-3.5 w-3.5" />
              Озвучить ответ
            </button>
          )}
        </div>
      </div>
      )}

      {/* Scrollable Conversation Feed */}
      {messages.length > 0 ? (
        <div
          className={`mx-auto w-full max-w-md overflow-y-auto no-scrollbar space-y-2.5 px-1 ${
            readOnly ? 'flex-1 my-4' : 'max-h-[28vh] mb-4'
          }`}
        >
          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[88%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-secondary text-foreground border border-border/80'
                    : 'bg-card/95 text-foreground border border-info/30'
                }`}
              >
                <p>{m.content}</p>
                {m.actions && m.actions.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {m.actions.map((act, i) => (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary"
                      >
                        <Check className="h-2.5 w-2.5" />
                        {act}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {m.role === 'assistant' && m.audioBase64 && (
                <button
                  type="button"
                  onClick={() => playBase64Audio(m.audioBase64!)}
                  className="mt-1 inline-flex items-center gap-1 px-1.5 text-[10px] text-muted-foreground hover:text-info transition-colors"
                >
                  <Volume2 className="h-3 w-3" />
                  Повторить
                </button>
              )}
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>
      ) : readOnly ? (
        <div className="mx-auto my-auto max-w-xs text-center space-y-2">
          <Lock className="mx-auto h-7 w-7 text-muted-foreground" />
          <p className="text-sm font-semibold text-foreground">История чатов пуста</p>
          <p className="text-xs text-muted-foreground">
            Активируйте Pro, чтобы общаться с AI-Коучем голосом.
          </p>
        </div>
      ) : null}

      {/* Bottom Controls */}
      {readOnly ? (
        <div className="mx-auto w-full max-w-md rounded-xl border border-info/35 bg-card/95 p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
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
              className="shrink-0 w-full sm:w-auto bg-info text-slate-950 hover:bg-info/90"
              onClick={onOpenPaywall}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Продлить Pro
            </Button>
          )}
        </div>
      ) : (
      <div className="mx-auto w-full max-w-xs flex items-center justify-center gap-3">
        {isRecording ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              className="h-14 w-14 rounded-full p-0"
              aria-label="Отменить фразу"
              onClick={() => cancelRecording()}
            >
              <X className="h-5 w-5" />
            </Button>
            <Button
              type="button"
              size="lg"
              className="h-14 flex-1 rounded-full text-sm font-semibold bg-info text-slate-950 hover:bg-info/90"
              onClick={() => void handleSendVoice()}
            >
              <Check className="h-5 w-5" />
              Отправить
            </Button>
          </>
        ) : phase === 'speaking' ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              className="h-14 w-14 rounded-full p-0"
              aria-label="Остановить речь"
              onClick={stopAudio}
            >
              <Square className="h-4 w-4 fill-current" />
            </Button>
            <Button
              type="button"
              size="lg"
              className="h-14 flex-1 rounded-full text-sm font-semibold bg-info text-slate-950 hover:bg-info/90"
              onClick={() => void handleStartListening()}
            >
              <Mic className="h-5 w-5" />
              Ответить
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="lg"
            disabled={phase === 'thinking'}
            className="h-14 flex-1 rounded-full text-sm font-semibold bg-info text-slate-950 hover:bg-info/90"
            onClick={() => void handleStartListening()}
          >
            <Mic className="h-5 w-5" />
            {phase === 'thinking' ? 'Консультант думает…' : 'Сказать'}
          </Button>
        )}
      </div>
      )}
    </div>
  );
}
