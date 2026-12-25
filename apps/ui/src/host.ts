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
  /** One 10-second try-on telemetry window; numeric fields only, never media or identifiers. */
  | { t: 'tryonStats'; stats: TryonDiagnostics }
  /** Ask the desktop host to start the bundled VB-CABLE driver installer. */
  | { t: 'installAudioDriver' };

export type TryonDiagnostics = {
  readonly windowMs: number;
  readonly inputWidth: number;
  readonly inputHeight: number;
  readonly cameraFps: number | null;
  readonly sourceFps: number;
  readonly uploadWidth: number;
  readonly uploadHeight: number;
  readonly sentFps: number;
  readonly pushP95Ms: number;
  readonly pushMaxMs: number;
  readonly rateLimitedFrames: number;
  readonly uplinkCaptureFps: number | null;
  readonly uplinkEncodeFps: number | null;
  readonly uplinkSendFps: number | null;
  readonly uplinkKbps: number | null;
  readonly uplinkLossPercent: number | null;
  readonly uplinkWidth: number | null;
  readonly uplinkHeight: number | null;
  readonly downlinkDecodeFps: number | null;
  readonly downlinkRenderFps: number | null;
  readonly downlinkKbps: number | null;
  readonly downlinkLossPercent: number | null;
  readonly downlinkDelayMs: number | null;
  readonly downlinkWidth: number | null;
  readonly downlinkHeight: number | null;
  readonly sdkCameraMs: number | null;
  readonly sdkPermissionMs: number | null;
  readonly sdkSessionMs: number | null;
  readonly sdkRtcJoinMs: number | null;
  readonly sdkPublishMs: number | null;
  readonly sdkFirstFrameMs: number | null;
  readonly sdkRenderWarmupMs: number | null;
  readonly sdkTotalMs: number | null;
  readonly faceRestoration: boolean;
};

export const inHost = (): boolean => Boolean(window.chrome?.webview);

export function postToHost(message: HostMessage): void {
  window.chrome?.webview?.postMessage(message);
}
