// Messages the page sends to the .NET host. The host parses the same shape in apps/host/HostMessage.cs.
export type HostMessage =
  /** w and h: the frame size the page composes (1280x720, or 720x1280 in portrait). */
  | { t: 'ready'; ui: string; w: number; h: number }
  /** A frame is in shared buffer slot 0-2; seq is uint32; at is when it was read out, ms since the Unix epoch. */
  | { t: 'frame'; seq: number; slot: number; at: number }
  /** No frame this tick; the host counts these in its diagnostics log. */
  | { t: 'frameError' }
  /** The paused card is in shared buffer slot 3. */
  | { t: 'pausedCard'; slot: number }
  /** Ask the desktop host to start the bundled VB-CABLE driver installer. */
  | { t: 'installAudioDriver' }
  | { t: 'probeUpdate'; id: string }
  | { t: 'installUpdate'; version: string; sha256: string };

export function isUpdateAvailable(data: unknown): data is { t: 'updateAvailable'; id: string } {
  return typeof data === 'object' && data !== null && 't' in data && data.t === 'updateAvailable' &&
    'id' in data && typeof data.id === 'string';
}

export interface UpdateStatus {
  readonly t: 'updateStatus';
  readonly stage: 'downloading' | 'checking' | 'installing' | 'failed';
  readonly message: string;
}

export function isUpdateStatus(data: unknown): data is UpdateStatus {
  return typeof data === 'object' && data !== null && 't' in data && data.t === 'updateStatus' &&
    'stage' in data && (data.stage === 'downloading' || data.stage === 'checking' ||
      data.stage === 'installing' || data.stage === 'failed') &&
    'message' in data && typeof data.message === 'string';
}

export const inHost = (): boolean => Boolean(window.chrome?.webview);

export function postToHost(message: HostMessage): void {
  window.chrome?.webview?.postMessage(message);
}
