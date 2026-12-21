/// <reference types="vite/client" />

declare const __UI_VERSION__: string;
/** services/api base URL, e.g. http://127.0.0.1:8310/api. */
declare const __API_BASE__: string;

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<object, object, unknown>;
  export default component;
}

// Present only inside the WebView2 host.
interface SharedBufferReceivedEvent extends Event {
  getBuffer(): ArrayBuffer;
  readonly additionalData: unknown;
}

interface HostWebView {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  addEventListener(type: 'sharedbufferreceived', listener: (event: SharedBufferReceivedEvent) => void): void;
}

interface Window {
  chrome?: { webview?: HostWebView };
}
