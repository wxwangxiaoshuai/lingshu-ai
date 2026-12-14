import { normalizeMimeType } from '@lingshu/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface RecordedAudioPayload {
  readonly file: File;
  readonly durationSeconds: number;
  readonly previewUrl: string;
}

export interface UseAudioRecorderOptions {
  readonly maxDurationSeconds: number;
  readonly allowedMimeTypes: readonly string[];
  readonly onMaxDurationReached?: (payload: RecordedAudioPayload) => void;
  readonly onError?: (message: string) => void;
}

const PREFERRED_RECORD_MIMES = [
  'audio/mp4',
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

function pickRecordingMimeType(allowedMimeTypes: readonly string[]): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  const allowedSet = new Set(allowedMimeTypes.map(normalizeMimeType));
  for (const candidate of PREFERRED_RECORD_MIMES) {
    const base = normalizeMimeType(candidate);
    if (allowedSet.size > 0 && !allowedSet.has(base)) continue;
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  for (const candidate of PREFERRED_RECORD_MIMES) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return '';
}

function extFromMime(mime: string): string {
  const base = normalizeMimeType(mime);
  if (base === 'audio/mp4' || base === 'audio/x-m4a') return 'm4a';
  if (base === 'audio/ogg') return 'ogg';
  if (base === 'audio/wav') return 'wav';
  return 'webm';
}

/**
 * 浏览器端一键录音 Hook：
 * - 自动探测安全上下文与 MediaRecorder 编码交集（兼容 Safari audio/mp4 与 Chrome audio/webm）；
 * - 到达上限自动硬停并回调；取消或组件卸载立即释放全部麦克风轨道（零泄漏）。
 */
export function useAudioRecorder(options: UseAudioRecorderOptions) {
  const [recording, setRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef<number>(0);
  const mimeRef = useRef<string>('audio/webm');
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const supported =
    typeof window !== 'undefined' &&
    Boolean(window.isSecureContext) &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const cleanupResources = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    recorderRef.current = null;
    chunksRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      cleanupResources();
    };
  }, [cleanupResources]);

  const stopAndBuildPayload = useCallback((): Promise<RecordedAudioPayload | null> => {
    return new Promise((resolve) => {
      const rec = recorderRef.current;
      if (!rec || rec.state === 'inactive') {
        cleanupResources();
        setRecording(false);
        resolve(null);
        return;
      }

      const startedAt = startedAtRef.current;
      const negotiatedMime = mimeRef.current || rec.mimeType || 'audio/webm';

      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: normalizeMimeType(negotiatedMime) || 'audio/webm' });
        const durationSeconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        cleanupResources();
        setRecording(false);
        if (blob.size === 0) {
          resolve(null);
          return;
        }
        const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
        const ext = extFromMime(blob.type);
        const file = new File([blob], `语音录音_${stamp}.${ext}`, { type: blob.type });
        const previewUrl = URL.createObjectURL(blob);
        resolve({ file, durationSeconds, previewUrl });
      };

      try {
        rec.stop();
      } catch {
        cleanupResources();
        setRecording(false);
        resolve(null);
      }
    });
  }, [cleanupResources]);

  const cancel = useCallback(() => {
    const rec = recorderRef.current;
    if (rec) {
      rec.onstop = null;
      if (rec.state !== 'inactive') {
        try {
          rec.stop();
        } catch {
          // 忽略已停止异常
        }
      }
    }
    cleanupResources();
    setRecording(false);
    setElapsedSeconds(0);
  }, [cleanupResources]);

  const start = useCallback(async () => {
    if (!supported) {
      optionsRef.current.onError?.('当前浏览器或非 HTTPS 环境暂不支持录音，请改用上传音频文件');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chosenMime = pickRecordingMimeType(optionsRef.current.allowedMimeTypes);
      const rec = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);

      streamRef.current = stream;
      recorderRef.current = rec;
      chunksRef.current = [];
      mimeRef.current = chosenMime || rec.mimeType || 'audio/webm';
      startedAtRef.current = Date.now();

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      rec.start(250);
      setElapsedSeconds(0);
      setRecording(true);

      timerRef.current = setInterval(() => {
        const secs = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setElapsedSeconds(secs);
        if (secs >= optionsRef.current.maxDurationSeconds) {
          if (timerRef.current !== null) {
            clearInterval(timerRef.current);
            timerRef.current = null;
          }
          void stopAndBuildPayload().then((payload) => {
            if (payload) {
              optionsRef.current.onMaxDurationReached?.(payload);
            }
          });
        }
      }, 250);
    } catch {
      cleanupResources();
      setRecording(false);
      optionsRef.current.onError?.('无法访问麦克风，请检查浏览器录音权限');
    }
  }, [supported, cleanupResources, stopAndBuildPayload]);

  return {
    supported,
    recording,
    elapsedSeconds,
    start,
    cancel,
    stopAndCapture: stopAndBuildPayload,
  };
}
