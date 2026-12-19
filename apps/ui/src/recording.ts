import { ref } from 'vue';
import { compositor } from './output';

// Records the compositor's preview canvas, which is the same picture sent to the virtual camera (including beauty,
// AI label and PiP). Uses the browser MediaRecorder: MP4 when the WebView supports it, otherwise WebM.

export const recording = ref(false);
export const recordingMs = ref(0);
export const recordError = ref('');
let recorder: MediaRecorder | null = null;
let chunks: Blob[] = [];
let timer = 0;
let startedAt = 0;
let stream: MediaStream | null = null;

const stamp = (d = new Date()): string =>
  `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;

function pickMime(): { mime: string; ext: 'mp4' | 'webm' } {
  const candidates: [string, 'mp4' | 'webm'][] = [
    ['video/mp4;codecs=avc1.42E01E', 'mp4'],
    ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9', 'webm'],
    ['video/webm;codecs=vp8', 'webm'],
    ['video/webm', 'webm'],
  ];
  for (const [mime, ext] of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  }
  return { mime: '', ext: 'webm' };
}

export function startRecording(): void {
  if (recording.value) return;
  recordError.value = '';
  const canvas = compositor.canvas;
  const capture = (canvas as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream }).captureStream;
  if (typeof MediaRecorder === 'undefined' || typeof capture !== 'function') {
    recordError.value = '当前浏览器不支持录制';
    return;
  }
  try {
    stream = canvas.captureStream!(30);
    const picked = pickMime();
    recorder = new MediaRecorder(stream, {
      ...(picked.mime ? { mimeType: picked.mime } : {}),
      videoBitsPerSecond: 6_000_000,
    });
    chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onerror = () => {
      recordError.value = '录制出错';
      finish();
    };
    recorder.onstop = () => {
      const type = picked.mime || 'video/webm';
      const blob = new Blob(chunks, { type });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `MiraLive-${stamp()}.${picked.ext}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      finish();
    };
    recorder.start(500);
    recording.value = true;
    startedAt = performance.now();
    recordingMs.value = 0;
    timer = window.setInterval(() => {
      recordingMs.value = Math.round(performance.now() - startedAt);
    }, 250);
  } catch {
    recordError.value = '当前环境不能录制画面';
    finish();
  }
}

function finish(): void {
  if (timer) window.clearInterval(timer);
  timer = 0;
  recording.value = false;
  recordingMs.value = 0;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  recorder = null;
  chunks = [];
}

export function stopRecording(): void {
  if (recorder && recorder.state !== 'inactive') {
    recorder.stop();
  } else {
    finish();
  }
}
