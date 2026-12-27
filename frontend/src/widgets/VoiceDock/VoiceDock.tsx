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
  const [closingMode, setClosingMode] = useState<'none' | 'done' | 'cancel'>('none');
  const quickTriggeredRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  const isRecording = status === 'recording';
  const showOverlay = isRecording || quickReady || closingMode !== 'none';

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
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
    closeTimerRef.current = window.setTimeout(() => {
      setClosingMode('none');
    }, 220);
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
    setClosingMode('done');
    setQuickReady(false);
    void requestNotificationPermission();
    const blob = await stopRecording();
    if (blob && blob.size > 0) {
      submitVoiceBlob(blob, timezone, weightKg);
    }
    closeTimerRef.current = window.setTimeout(() => {
      setClosingMode('none');
    }, 340);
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

      {/* Calm, Organic Conversational Voice Orb Overlay — smooth glide-out transition on Done */}
      {showOverlay && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Голосовая запись"
          className={`fixed inset-0 z-50 flex flex-col items-center justify-between bg-background/95 backdrop-blur-2xl px-6 py-10 transition-all ease-out ${
            closingMode === 'done'
              ? 'duration-300 opacity-0 pointer-events-none'
              : closingMode === 'cancel'
                ? 'duration-200 opacity-0 scale-[0.97] pointer-events-none'
                : 'animate-overlay-enter'
          }`}
        >
          <div className="w-full max-w-md flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-muted-foreground">
              {closingMode === 'done'
                ? 'Отправлено в обработку'
                : isRecording
                  ? 'Голосовая запись'
                  : 'Быстрый запуск'}
            </span>
            <span className="font-mono text-xs tabular-nums text-primary">
              {closingMode === 'done' ? '✓' : isRecording ? formatTimer(elapsedSec) : 'Готов'}
            </span>
          </div>

          <div
            className={`flex flex-col items-center gap-10 transition-all duration-300 ease-out ${
              closingMode === 'done' ? '-translate-y-16 scale-75 opacity-0' : 'translate-y-0 scale-100 opacity-100'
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

              {/* Concentric soundwave ripples while speaking */}
              {isRecording && (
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
                {closingMode === 'done' ? (
                  <Check className="relative z-10 h-11 w-11 text-emerald-950 stroke-[2.5]" />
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
            {isRecording || closingMode === 'done' ? (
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
