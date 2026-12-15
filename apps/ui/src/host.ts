// Messages the page sends to the .NET host. The host parses the same shape in apps/host/HostMessage.cs.
export type HostMessage =
  | { t: 'ready'; ui: string }
  /** A frame is in shared buffer slot 0-2; seq is uint32; at is when it was read out, ms since the Unix epoch. */
  | { t: 'frame'; seq: number; slot: number; at: number }
  /** No frame this tick; the host counts these in its diagnostics log. */
  | { t: 'frameError' }
  /** The paused card is in shared buffer slot 3. */
  | { t: 'pausedCard'; slot: number };

export const inHost = (): boolean => Boolean(window.chrome?.webview);

export function postToHost(message: HostMessage): void {
  window.chrome?.webview?.postMessage(message);
}
