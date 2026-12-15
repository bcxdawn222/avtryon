// Messages the page sends to the .NET host. The host parses the same shape in apps/host/HostMessage.cs.
export type HostMessage = { t: 'ready'; ui: string };

export const inHost = (): boolean => Boolean(window.chrome?.webview);

export function postToHost(message: HostMessage): void {
  window.chrome?.webview?.postMessage(message);
}
