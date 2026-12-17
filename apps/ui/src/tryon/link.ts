import { ORIENTATION, cropFor } from '../orientation';
import { UPLOAD_FPS, UPLOAD_KBPS, uploadSize } from './format';
import { createFrameSource } from './frame-source';
import { promptOf, type Look } from './look';
import type { LinkStatsPatch } from './stats';

// The only place that uses the Xmax Web SDK, loaded on first use. The SDK holds our av1 ticket as its API key and,
// through build/xmax-proxy.ts, only calls services/api.

export interface XmaxLink {
  /** Starts generating this look; resolves with the result video track. */
  start(look: Look): Promise<MediaStreamTrack>;
  /** Switches look in the same session (only between looks of the same ticket, see sameTicket). */
  change(look: Look): Promise<void>;
  close(): Promise<void>;
}

export type LinkOptions = {
  readonly ticket: string;
  readonly model: string;
  /** Plays the camera; its frames are what gets restyled. */
  readonly video: HTMLVideoElement;
  /** The session failed on its own (network, quota, server). */
  onLost(message: string): void;
  /** Periodic uplink/downlink video statistics from the realtime transport. */
  onStats?(patch: LinkStatsPatch): void;
};

export type OpenLink = (options: LinkOptions) => Promise<XmaxLink>;

const CLOSE_TIMEOUT_MS = 4000;

export const openXmaxLink: OpenLink = async ({ ticket, model, video, onLost, onStats }) => {
  const sdk = await import('@xmaxai/web-sdk');
  const client = new sdk.XmaxClient(new sdk.XmaxConfiguration({
    apiKey: ticket, environment: sdk.XmaxEnvironment.china, loggerOptions: sdk.XmaxLoggerOption.none,
  }));
  // Agora is the only transport shipped (build/xmax-proxy.ts) and the only one x2.1 supports.
  const manager = client.createRealtimeManager(new sdk.RealtimeConfiguration({ model, provider: sdk.RtcProvider.agora, isAdaptiveQualityEnabled: true }));
  // The SDK only enters Generating, and only then sends the heartbeats services/api bills by, after its own view has
  // shown the result for 750 ms (requestVideoFrameCallback plus render warmup). So its view plays the result as well,
  // tiny and almost transparent: under display:none or opacity 0 no frame is ever presented. Our output still takes
  // the result track itself (sourceFor in camera/feed.ts).
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  Object.assign(host.style, { position: 'fixed', right: '0', bottom: '0', width: '2px', height: '2px', opacity: '0.01', overflow: 'hidden', pointerEvents: 'none' });
  document.body.append(host);
  const view = new sdk.XmaxRealtimeVideoView({ videoContentMode: sdk.VideoContentMode.fill, isInteractionEnabled: false, fadeInDurationMs: 0 });
  // The SDK's root has no height of its own; its video is absolutely positioned inside.
  Object.assign(view.element.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
  view.attach(host);
  let closed = false;
  let remote: MediaStreamTrack | undefined;
  manager.setRemoteMediaTracksListener((tracks) => {
    remote = tracks?.videoTrack;
  });
  await manager.setStateListener((state) => {
    if (!closed && state.reason?.kind === 'failure') onLost(state.reason.error.message || String(state.reason.error.code));
  });
  if (onStats) {
    await manager.setDownlinkVideoStatisticsListener((s) => {
      if (closed) return;
      onStats({
        arrivalFps: s ? (s.decodeFrameRate ?? s.renderFrameRate ?? null) : null,
        delayMs: s ? (s.endToEndDelayMs ?? null) : null,
        downlinkKbps: s ? (s.bitrateKbps ?? null) : null,
      });
    });
    await manager.setUplinkVideoStatisticsListener((s) => {
      if (closed) return;
      onStats({
        uplinkKbps: s ? (s.bitrateKbps ?? null) : null,
      });
    });
  }
  await manager.setRemoteAudioVolume(0);
  const crop = cropFor(ORIENTATION, { width: video.videoWidth, height: video.videoHeight });
  const size = uploadSize({ width: crop.width, height: crop.height }, sdk.supportedVideoFormats(model));
  const source = createFrameSource(video, new sdk.RealtimeVideoFormat({
    ...size, fps: UPLOAD_FPS, maximumBitrate: UPLOAD_KBPS, encoderPreference: sdk.RealtimeVideoEncoderPreference.maintainFramerate,
  }));
  const local = await manager.createExternalVideoStream({ source });

  async function generate(look: Look): Promise<MediaStreamTrack | undefined> {
    const result = await manager.startGeneration({
      localStream: local,
      context: new sdk.RealtimeContext({ prompt: promptOf(look), referencePath: look.url }),
      restart: false,
      faceRestoration: true,
    });
    if (view.track !== result.videoTrack) view.track = result.videoTrack;
    return result.videoTrack?.mediaStreamTrack ?? remote;
  }

  return {
    async start(look) {
      const track = await generate(look);
      if (!track) throw new Error('换装服务没有返回画面');
      return track;
    },
    async change(look) {
      await generate(look);
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        view.detach();
      } catch {
        // already gone with the page
      }
      host.remove();
      await source.stop().catch(() => undefined);
      await Promise.race([manager.close(), new Promise((resolve) => setTimeout(resolve, CLOSE_TIMEOUT_MS))]).catch(() => undefined);
    },
  };
};
