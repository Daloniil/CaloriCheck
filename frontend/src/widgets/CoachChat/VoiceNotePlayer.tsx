import { useEffect, useRef, useState } from 'react';
import { Loader2, Pause, Play } from 'lucide-react';
import { getStoredToken } from '@/shared/api/client';

interface VoiceNotePlayerProps {
  audioUrl: string;
  durationMs?: number;
}

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const WAVE_BARS = [35, 65, 90, 50, 80, 100, 60, 40, 85, 70, 55, 95, 45, 75, 60, 40];

export function VoiceNotePlayer({ audioUrl, durationMs = 0 }: VoiceNotePlayerProps) {
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [totalMs, setTotalMs] = useState(durationMs);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
      }
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
      }
    };
  }, []);

  const togglePlay = async () => {
    if (playing && audioRef.current) {
      audioRef.current.pause();
      setPlaying(false);
      return;
    }

    if (!blobUrlRef.current) {
      setLoading(true);
      try {
        const token = getStoredToken();
        const res = await fetch(audioUrl, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error('Audio fetch failed');
        const blob = await res.blob();
        blobUrlRef.current = URL.createObjectURL(blob);
      } catch {
        setLoading(false);
        return;
      }
      setLoading(false);
    }

    if (!audioRef.current) {
      const el = new Audio();
      el.setAttribute('playsinline', 'true');
      el.src = blobUrlRef.current;
      el.onloadedmetadata = () => {
        if (Number.isFinite(el.duration) && el.duration > 0) {
          setTotalMs(Math.round(el.duration * 1000));
        }
      };
      el.ontimeupdate = () => {
        if (el.duration > 0) {
          setProgress(Math.min(1, el.currentTime / el.duration));
        }
      };
      el.onended = () => {
        setPlaying(false);
        setProgress(0);
      };
      el.onerror = () => {
        setPlaying(false);
      };
      audioRef.current = el;
    }

    try {
      await audioRef.current.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  };

  const activeBars = Math.round(progress * WAVE_BARS.length);

  return (
    <div className="flex items-center gap-2.5 min-w-[180px] py-0.5">
      <button
        type="button"
        onClick={() => void togglePlay()}
        disabled={loading}
        aria-label={playing ? 'Пауза' : 'Воспроизвести голосовое сообщение'}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-info text-slate-950 hover:bg-info/90 transition-colors disabled:opacity-60"
      >
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : playing ? (
          <Pause className="h-3.5 w-3.5 fill-current" />
        ) : (
          <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
        )}
      </button>

      <div className="flex items-center gap-[3px] flex-1 h-6" aria-hidden="true">
        {WAVE_BARS.map((h, i) => (
          <span
            key={i}
            className={`w-[3px] rounded-full transition-colors ${
              i < activeBars ? 'bg-info' : 'bg-foreground/30'
            }`}
            style={{ height: `${Math.max(20, h)}%` }}
          />
        ))}
      </div>

      <span className="font-mono text-[10px] tabular-nums text-muted-foreground shrink-0">
        {formatDurationMs(totalMs)}
      </span>
    </div>
  );
}
