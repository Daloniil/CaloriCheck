import { useEffect, useRef, useState } from 'react';
import { Check, Mic, X } from 'lucide-react';
import { useVoiceCapture } from '@/features/voice-capture/model/useVoiceCapture';
import { useVoiceQueueStore } from '@/entities/diary/model/voiceQueue';
import { requestNotificationPermission } from '@/shared/lib/notifications';
import { Button } from '@/shared/ui/button';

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
  const [quickReady, setQuickReady] = useState(false);
  const quickTriggeredRef = useRef(false);

  const isRecording = status === 'recording';
  const showOverlay = isRecording || quickReady;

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

  useEffect(() => {
    if (!showOverlay) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setQuickReady(false);
        cancelRecording();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [showOverlay, cancelRecording]);

  const handleQuickStartTap = async () => {
    const started = await startRecording(false);
    if (started) {
      setQuickReady(false);
    }
  };

  const handleFinish = async () => {
    setQuickReady(false);
    void requestNotificationPermission();
    const blob = await stopRecording();
    if (blob && blob.size > 0) {
      submitVoiceBlob(blob, timezone, weightKg);
    }
  };

  const orbScale = 1 + audioLevel * 0.22;
  const haloScale = 1.18 + audioLevel * 0.42;

  return (
    <>
      {/* Minimalist bottom floating voice trigger with soft scrim */}
      <div className="fixed bottom-0 inset-x-0 z-40 pointer-events-none bg-gradient-to-t from-background via-background/85 to-transparent pb-[max(1rem,env(safe-area-inset-bottom))] pt-8 px-4">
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

          <button
            type="button"
            onClick={() => void startRecording()}
            aria-label="Записать голос"
            className="pointer-events-auto group relative flex h-16 w-16 items-center justify-center rounded-full border border-primary/45 bg-card/95 backdrop-blur-md text-primary shadow-[0_8px_32px_rgba(34,229,139,0.22)] transition-transform active:scale-95 hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="absolute inset-0 rounded-full border border-primary/20 animate-orb-breathe" />
            <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Mic className="h-5 w-5" />
            </span>
          </button>
        </div>
      </div>

      {/* Calm, Organic Conversational Voice Orb Overlay — closes immediately on Done */}
      {showOverlay && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Голосовая запись"
          className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-background/95 backdrop-blur-2xl px-6 py-10"
        >
          <div className="w-full max-w-md flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-muted-foreground">
              {isRecording ? 'Голосовая запись' : 'Быстрый запуск'}
            </span>
            <span className="font-mono text-xs tabular-nums text-primary">
              {isRecording ? formatTimer(elapsedSec) : 'Готов'}
            </span>
          </div>

          <div className="flex flex-col items-center gap-10">
            <button
              type="button"
              disabled={isRecording}
              onClick={() => void handleQuickStartTap()}
              aria-label={isRecording ? 'Идёт запись' : 'Нажать для начала записи'}
              className="relative flex h-60 w-60 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
            >
              {/* Soft ambient halo */}
              <div
                className="absolute h-52 w-52 rounded-full blur-2xl transition-transform duration-100"
                style={{
                  transform: `scale(${isRecording ? haloScale : 1.15})`,
                  background:
                    'radial-gradient(circle, rgba(34,229,139,0.32) 0%, rgba(56,189,248,0.12) 55%, transparent 75%)',
                }}
              />

              {/* Delicate reactive pulse ring */}
              <div
                className={`absolute h-44 w-44 rounded-full border border-primary/25 transition-transform duration-100 ${!isRecording ? 'animate-orb-breathe' : ''}`}
                style={{
                  transform: isRecording ? `scale(${1.06 + audioLevel * 0.3})` : undefined,
                  opacity: isRecording ? 0.35 + audioLevel * 0.5 : 0.5,
                }}
              />

              {/* Smooth organic orb core */}
              <div
                className="relative h-36 w-36 rounded-full transition-transform duration-100 flex items-center justify-center"
                style={{
                  transform: `scale(${isRecording ? orbScale : 1})`,
                  background:
                    'radial-gradient(circle at 30% 25%, #d1fae5 0%, #34d399 35%, #059669 72%, #064e3b 100%)',
                  boxShadow: `0 0 ${36 + audioLevel * 44}px rgba(52, 211, 153, ${0.32 + audioLevel * 0.35}), inset 0 2px 18px rgba(255,255,255,0.35)`,
                }}
              >
                {isRecording ? (
                  <div className="h-24 w-24 rounded-full bg-gradient-to-br from-white/25 to-transparent blur-[1px]" />
                ) : (
                  <Mic className="h-10 w-10 text-emerald-950" />
                )}
              </div>
            </button>

            <div className="text-center space-y-2 max-w-xs">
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

          <div className="w-full max-w-xs flex items-center justify-center gap-3 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            <Button
              type="button"
              variant="secondary"
              size="lg"
              className="h-14 w-14 rounded-full p-0"
              aria-label="Отменить запись"
              onClick={() => {
                setQuickReady(false);
                cancelRecording();
              }}
            >
              <X className="h-5 w-5" />
            </Button>
            {isRecording ? (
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
