import { useEffect, useRef, useState } from 'react';
import { Check, Lock, Mic, Sparkles, X } from 'lucide-react';
import { useVoiceCapture } from '@/features/voice-capture/model/useVoiceCapture';
import { useVoiceQueueStore } from '@/entities/diary/model/voiceQueue';
import { useSubscriptionStore } from '@/entities/subscription/model/store';
import { useCoachStore } from '@/entities/coach/model/store';
import { requestNotificationPermission } from '@/shared/lib/notifications';
import { Button } from '@/shared/ui/button';
import { FreeMicIcon } from '@/shared/ui/mic-icons';
import { CoachChatModal } from '@/widgets/CoachChat/CoachChatModal';

interface VoiceDockProps {
  timezone: string;
  weightKg: number;
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function VoiceDock({ timezone, weightKg }: VoiceDockProps) {
  const {
    status,
    error,
    audioLevel,
    elapsedSec,
    setError,
    startRecording,
    cancelRecording,
    stopRecording,
  } = useVoiceCapture();
  const submitVoiceBlob = useVoiceQueueStore((s) => s.submitVoiceBlob);
  const subscription = useSubscriptionStore((s) => s.subscription);
  const openPaywall = useSubscriptionStore((s) => s.openPaywall);
  const coachConversationsCount = useCoachStore((s) => s.conversations.length);
  const isPro = Boolean(subscription?.is_pro);

  const [coachOpen, setCoachOpen] = useState(false);
  const [quickReady, setQuickReady] = useState(false);
  const [closingMode, setClosingMode] = useState<'none' | 'confirm' | 'fly' | 'cancel'>('none');
  const quickTriggeredRef = useRef(false);
  const closeTimersRef = useRef<number[]>([]);

  const hasCoachHistory = coachConversationsCount > 0;

  const handleRecordClick = () => {
    void startRecording();
  };

  const handleCoachClick = () => {
    if (isPro || hasCoachHistory) {
      setCoachOpen(true);
    } else {
      openPaywall();
    }
  };

  const isRecording = status === 'recording';
  const isDoneFlow = closingMode === 'confirm' || closingMode === 'fly';
  const showOverlay = isRecording || quickReady || closingMode !== 'none';

  useEffect(() => {
    return () => {
      closeTimersRef.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  // Instant lock-screen / iOS Shortcuts launch via /?voice=1 or /#voice
  useEffect(() => {
    if (quickTriggeredRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const shouldQuickLaunch =
      params.get('voice') === '1' ||
      params.get('voice') === 'true' ||
      window.location.hash === '#voice';
    if (!shouldQuickLaunch) return;

    quickTriggeredRef.current = true;
    window.history.replaceState({}, '', window.location.pathname);

    void (async () => {
      const started = await startRecording(true);
      if (!started) {
        // iOS Safari may require a direct tap before getUserMedia — open one-tap ready orb
        setQuickReady(true);
      }
    })();
  }, []);

  const handleCancel = () => {
    if (closingMode !== 'none') return;
    setClosingMode('cancel');
    setQuickReady(false);
    cancelRecording();
    closeTimersRef.current.push(
      window.setTimeout(() => {
        setClosingMode('none');
      }, 240),
    );
  };

  useEffect(() => {
    if (!showOverlay) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [showOverlay]);

  const handleQuickStartTap = async () => {
    const started = await startRecording(false);
    if (started) {
      setQuickReady(false);
    }
  };

  const handleFinish = async () => {
    if (closingMode !== 'none') return;
    // Phase 1 (0–180ms): crisp confirmation check + emerald ripple inside orb
    setClosingMode('confirm');
    setQuickReady(false);
    void requestNotificationPermission();
    const blobPromise = stopRecording();

    // Phase 2 (180–540ms): orb smoothly glides upward to the top progress pill as backdrop dissolves
    closeTimersRef.current.push(
      window.setTimeout(() => {
        setClosingMode('fly');
      }, 180),
    );

    const blob = await blobPromise;
    if (blob && blob.size > 0) {
      submitVoiceBlob(blob, timezone, weightKg);
    }

    closeTimersRef.current.push(
      window.setTimeout(() => {
        setClosingMode('none');
      }, 540),
    );
  };

  const orbScale = 1 + audioLevel * 0.22;
  const haloScale = 1.18 + audioLevel * 0.42;

  return (
    <>
      {/* Minimalist bottom floating unified voice orb + mode pill */}
      <div className="fixed bottom-0 inset-x-0 z-40 pointer-events-none bg-gradient-to-t from-background via-background/85 to-transparent pb-[max(0.85rem,env(safe-area-inset-bottom))] pt-8 px-4">
        <div className="mx-auto max-w-lg flex flex-col items-center gap-2">
          {error && !isRecording && (
            <div
              role="alert"
              className="pointer-events-auto w-full flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-card/95 backdrop-blur-md px-3 py-2 text-xs text-destructive"
            >
              <span>{error}</span>
              <button
                type="button"
                className="p-1.5 -mr-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Скрыть ошибку"
                onClick={() => setError(null)}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Spatially separated dock: Center Green Mic Orb + Bottom-Right Blue AI Orb */}
          <div className="relative w-full flex items-center justify-center">
            {/* Center: Primary Green Voice Recording Orb */}
            <button
              type="button"
              onClick={handleRecordClick}
              aria-label="Записать еду или тренировку голосом"
              title="Записать голосом"
              className={`pointer-events-auto group relative flex h-16 w-16 items-center justify-center rounded-full border transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                isRecording
                  ? 'border-destructive/70 bg-destructive/20 shadow-[0_0_28px_rgba(239,68,68,0.42)]'
                  : 'border-primary/55 bg-background/90 shadow-[0_0_28px_rgba(34,229,139,0.32)] hover:border-primary'
              }`}
            >
              <span
                className={`absolute inset-0 rounded-full border animate-orb-breathe ${
                  isRecording ? 'border-destructive/40' : 'border-primary/25'
                }`}
              />
              <span
                className={`relative flex h-12 w-12 items-center justify-center rounded-full transition-transform group-hover:scale-[1.04] ${
                  isRecording
                    ? 'bg-destructive text-white'
                    : 'bg-primary text-primary-foreground'
                }`}
              >
                <FreeMicIcon state={isRecording ? 'recording' : 'idle'} className="h-5 w-5" />
              </span>
            </button>

            {/* Bottom-Right: Dedicated Blue AI Coach FAB (Sparkles icon — clearly AI, not a 2nd mic) */}
            <button
              type="button"
              onClick={handleCoachClick}
              aria-label={
                isPro
                  ? 'Открыть AI-Коуча'
                  : hasCoachHistory
                    ? 'Открыть историю AI-Коуча (только чтение)'
                    : 'AI-Коуч (Pro)'
              }
              title={isPro ? 'AI-Коуч' : 'AI-Коуч (Pro)'}
              className={`pointer-events-auto absolute right-0 bottom-5 group flex h-12 w-12 items-center justify-center rounded-full border transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                isPro
                  ? 'border-sky-400/65 bg-gradient-to-br from-sky-400 to-blue-600 text-white shadow-[0_6px_24px_rgba(56,189,248,0.38)] hover:brightness-110'
                  : 'border-sky-400/40 bg-card/95 backdrop-blur-md text-sky-400 shadow-[0_6px_20px_rgba(0,0,0,0.45)] hover:border-sky-400/70'
              }`}
            >
              <Sparkles className="h-5 w-5 transition-transform group-hover:scale-110" />
              {!isPro && !hasCoachHistory && (
                <span
                  aria-hidden="true"
                  className="absolute -top-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border border-sky-400/50 bg-background text-sky-400 shadow-xs"
                >
                  <Lock className="h-2.5 w-2.5" />
                </span>
              )}
            </button>
          </div>
        </div>
      </div>

      <CoachChatModal
        open={coachOpen}
        timezone={timezone}
        readOnly={!isPro}
        onOpenPaywall={() => {
          setCoachOpen(false);
          openPaywall();
        }}
        onClose={() => setCoachOpen(false)}
      />

      {/* Calm, Organic Conversational Voice Orb Overlay — 2-phase cinematic glide-out to main screen */}
      {showOverlay && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Голосовая запись"
          className={`fixed inset-0 z-50 flex flex-col items-center justify-between px-6 py-10 transition-all ${
            closingMode === 'fly'
              ? 'duration-[360ms] ease-[cubic-bezier(0.32,0.72,0,1)] bg-background/0 backdrop-blur-0 opacity-0 pointer-events-none'
              : closingMode === 'cancel'
                ? 'duration-200 ease-out bg-background/0 backdrop-blur-0 opacity-0 scale-[0.95] pointer-events-none'
                : 'bg-background/95 backdrop-blur-2xl animate-overlay-enter'
          }`}
        >
          <div
            className={`w-full max-w-md flex items-center justify-between transition-all duration-200 ${
              isDoneFlow ? 'opacity-0 -translate-y-2' : 'opacity-100 translate-y-0'
            }`}
          >
            <span className="text-xs font-medium tracking-wide text-muted-foreground">
              {isRecording ? 'Голосовая запись' : 'Быстрый запуск'}
            </span>
            <span className="font-mono text-xs tabular-nums text-primary">
              {isRecording ? formatTimer(elapsedSec) : 'Готов'}
            </span>
          </div>

          <div
            className={`flex flex-col items-center gap-10 transition-all ${
              closingMode === 'fly'
                ? 'duration-[360ms] ease-[cubic-bezier(0.32,0.72,0,1)] -translate-y-[38vh] scale-[0.26] opacity-0'
                : closingMode === 'confirm'
                  ? 'duration-150 ease-out scale-[1.04]'
                  : 'duration-200 translate-y-0 scale-100 opacity-100'
            }`}
          >
            <button
              type="button"
              disabled={isRecording}
              onClick={() => void handleQuickStartTap()}
              aria-label={isRecording ? 'Идёт запись' : 'Нажать для начала записи'}
              className="relative flex h-64 w-64 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
            >
              {/* Soft dual-tone ambient aurora halo */}
              <div
                className="absolute h-56 w-56 rounded-full blur-3xl transition-transform duration-150 ease-out"
                style={{
                  transform: `scale(${isRecording ? haloScale : 1.12})`,
                  background:
                    'radial-gradient(circle at 40% 35%, rgba(34,229,139,0.38) 0%, rgba(56,189,248,0.22) 50%, transparent 76%)',
                }}
              />

              {/* Concentric soundwave ripples while speaking or confirmation burst on Done */}
              {isDoneFlow && (
                <div className="absolute h-40 w-40 rounded-full border-2 border-primary animate-confirm-ring" />
              )}
              {isRecording && !isDoneFlow && (
                <>
                  <div
                    className="absolute h-40 w-40 rounded-full border border-primary/35 animate-orb-ripple"
                    style={{ opacity: 0.25 + audioLevel * 0.6 }}
                  />
                  <div
                    className="absolute h-40 w-40 rounded-full border border-info/30 animate-orb-ripple-delayed"
                    style={{ opacity: 0.2 + audioLevel * 0.5 }}
                  />
                </>
              )}

              {/* Delicate reactive pulse ring */}
              <div
                className={`absolute h-44 w-44 rounded-full border border-primary/30 transition-transform duration-100 ease-out ${!isRecording ? 'animate-orb-breathe' : ''}`}
                style={{
                  transform: isRecording ? `scale(${1.05 + audioLevel * 0.28})` : undefined,
                  opacity: isRecording ? 0.35 + audioLevel * 0.55 : 0.55,
                }}
              />

              {/* Living fluid organic orb core */}
              <div
                className="relative h-36 w-36 transition-transform duration-100 ease-out flex items-center justify-center"
                style={{ transform: `scale(${isRecording ? orbScale : 1})` }}
              >
                {/* Morphing liquid shell */}
                <div
                  className="absolute inset-0 overflow-hidden animate-orb-morph"
                  style={{
                    background:
                      'radial-gradient(circle at 28% 24%, #ecfdf5 0%, #34d399 28%, #059669 64%, #042f2e 100%)',
                    boxShadow: `0 0 ${38 + audioLevel * 52}px rgba(34, 229, 139, ${0.34 + audioLevel * 0.38}), 0 0 ${24 + audioLevel * 30}px rgba(56, 189, 248, ${0.18 + audioLevel * 0.25}), inset 0 2px 22px rgba(255,255,255,0.42)`,
                  }}
                >
                  {/* Swirling internal aurora layer */}
                  <div
                    className="absolute -inset-6 animate-orb-aurora opacity-75 blur-md"
                    style={{
                      background:
                        'conic-gradient(from 0deg, rgba(167,243,208,0.65), rgba(56,189,248,0.45), rgba(16,185,129,0.15), rgba(52,211,153,0.6), rgba(167,243,208,0.65))',
                    }}
                  />
                  {/* Soft specular glass highlight */}
                  <div className="absolute top-2.5 left-4 h-12 w-16 rounded-full bg-white/30 blur-md rotate-[-20deg]" />
                </div>

                {/* Live 5-bar reactive voice waveform inside orb */}
                {isDoneFlow ? (
                  <Check className="relative z-10 h-12 w-12 text-emerald-950 stroke-[2.75] animate-check-pop" />
                ) : isRecording ? (
                  <div className="relative z-10 flex items-center gap-1.5 h-10" aria-hidden="true">
                    {[0.55, 0.9, 1.15, 0.85, 0.5].map((weight, idx) => {
                      const barH = Math.max(8, Math.min(36, 10 + audioLevel * 32 * weight));
                      return (
                        <span
                          key={idx}
                          className="w-1.5 rounded-full bg-emerald-950/75 transition-[height] duration-75 ease-out"
                          style={{ height: `${barH}px` }}
                        />
                      );
                    })}
                  </div>
                ) : (
                  <Mic className="relative z-10 h-10 w-10 text-emerald-950" />
                )}
              </div>
            </button>

            <div
              className={`text-center space-y-2 max-w-xs transition-all duration-200 ${
                isDoneFlow ? 'opacity-0 translate-y-2' : 'opacity-100 translate-y-0'
              }`}
            >
              <p className="text-lg font-semibold tracking-tight text-foreground">
                {isRecording ? 'Слушаю' : 'Нажми, чтобы говорить'}
              </p>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {isRecording
                  ? 'Расскажи, что ты съел, какую тренировку сделал или что нужно изменить'
                  : 'Один тап по орбу запустит микрофон'}
              </p>
              {error && !isRecording && (
                <p role="alert" className="text-xs text-destructive pt-1">
                  {error}
                </p>
              )}
            </div>
          </div>

          <div
            className={`w-full max-w-xs flex items-center justify-center gap-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] transition-all duration-200 ${
              closingMode !== 'none' ? 'opacity-0 translate-y-4' : 'opacity-100 translate-y-0'
            }`}
          >
            <Button
              type="button"
              variant="secondary"
              size="lg"
              className="h-14 w-14 rounded-full p-0"
              aria-label="Отменить запись"
              onClick={handleCancel}
            >
              <X className="h-5 w-5" />
            </Button>
            {isRecording || isDoneFlow ? (
              <Button
                type="button"
                size="lg"
                className="h-14 flex-1 rounded-full text-sm font-semibold"
                onClick={() => void handleFinish()}
              >
                <Check className="h-5 w-5" />
                Готово
              </Button>
            ) : (
              <Button
                type="button"
                size="lg"
                className="h-14 flex-1 rounded-full text-sm font-semibold"
                onClick={() => void handleQuickStartTap()}
              >
                <Mic className="h-5 w-5" />
                Начать запись
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
