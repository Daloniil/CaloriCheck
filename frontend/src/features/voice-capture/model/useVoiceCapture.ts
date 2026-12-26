import { useEffect, useRef, useState } from 'react';

export type CaptureStatus = 'idle' | 'recording' | 'error';

export function useVoiceCapture() {
  const [status, setStatus] = useState<CaptureStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const timerRef = useRef<number | null>(null);

  const stopMeter = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close();
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
  };

  useEffect(() => () => stopMeter(), []);

  const startRecording = async (silentFail = false): Promise<boolean> => {
    setError(null);
    setElapsedSec(0);
    if (!navigator.mediaDevices?.getUserMedia) {
      if (!silentFail) {
        setError('Микрофон недоступен. Открой приложение по HTTPS.');
        setStatus('error');
      }
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        audioCtxRef.current = ctx;
        const buffer = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteTimeDomainData(buffer);
          let sum = 0;
          for (let i = 0; i < buffer.length; i++) {
            const v = (buffer[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / buffer.length);
          setAudioLevel((prev) => prev * 0.65 + Math.min(1, rms * 5.2) * 0.35);
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      }

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorderRef.current = recorder;
      recorder.start();
      setStatus('recording');

      timerRef.current = window.setInterval(() => {
        setElapsedSec((prev) => prev + 1);
      }, 1000);
      return true;
    } catch {
      stopMeter();
      if (!silentFail) {
        setError('Нет доступа к микрофону. Разреши доступ в настройках браузера.');
        setStatus('error');
      }
      return false;
    }
  };

  const cancelRecording = () => {
    stopMeter();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = () => {
        recorder.stream.getTracks().forEach((t) => t.stop());
      };
      recorder.stop();
    }
    recorderRef.current = null;
    chunksRef.current = [];
    setStatus('idle');
    setError(null);
  };

  const stopRecording = async (): Promise<Blob | null> => {
    stopMeter();
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      setStatus('idle');
      return null;
    }

    const blob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        recorder.stream.getTracks().forEach((t) => t.stop());
        resolve(new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
      };
      recorder.stop();
    });

    recorderRef.current = null;
    chunksRef.current = [];
    setStatus('idle');
    return blob;
  };

  return {
    status,
    error,
    audioLevel,
    elapsedSec,
    setError,
    startRecording,
    cancelRecording,
    stopRecording,
  };
}
