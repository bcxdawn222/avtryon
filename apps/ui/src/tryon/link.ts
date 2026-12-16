import type { Garment } from './api';
import { UPLOAD_FPS, UPLOAD_KBPS, uploadSize } from './format';
import { createFrameSource } from './frame-source';
import { promptFor } from './prompt';

// The only place that uses the Xmax Web SDK, loaded on first use. The SDK holds our av1 ticket as its API key and,
// through build/xmax-proxy.ts, only calls services/api.

export interface XmaxLink {
  /** Starts generating with this garment; resolves with the result video track. */
  start(garment: Garment): Promise<MediaStreamTrack>;
  /** Switches garment in the same session. */
  change(garment: Garment): Promise<void>;
  close(): Promise<void>;
}

export type LinkOptions = {
  readonly ticket: string;
  readonly model: string;
  /** Plays the camera; its frames are what gets restyled. */
  readonly video: HTMLVideoElement;
  /** The session failed on its own (network, quota, server). */
  onLost(message: string): void;
};

export type OpenLink = (options: LinkOptions) => Promise<XmaxLink>;

const CLOSE_TIMEOUT_MS = 4000;

export const openXmaxLink: OpenLink = async ({ ticket, model, video, onLost }) => {
  const sdk = await import('@xmaxai/web-sdk');
  const client = new sdk.XmaxClient(new sdk.XmaxConfiguration({
    apiKey: ticket, environment: sdk.XmaxEnvironment.china, loggerOptions: sdk.XmaxLoggerOption.none,
  }));
  // Agora is the only transport shipped (build/xmax-proxy.ts) and the only one x2.1 supports.
  const manager = client.createRealtimeManager(new sdk.RealtimeConfiguration({ model, provider: sdk.RtcProvider.agora, isAdaptiveQualityEnabled: true }));
  let closed = false;
  let remote: MediaStreamTrack | undefined;
  manager.setRemoteMediaTracksListener((tracks) => {
    remote = tracks?.videoTrack;
  });
  await manager.setStateListener((state) => {
    if (!closed && state.reason?.kind === 'failure') onLost(state.reason.error.message || String(state.reason.error.code));
  });
  await manager.setRemoteAudioVolume(0);
  const size = uploadSize({ width: video.videoWidth, height: video.videoHeight }, sdk.supportedVideoFormats(model));
  const source = createFrameSource(video, new sdk.RealtimeVideoFormat({
    ...size, fps: UPLOAD_FPS, maximumBitrate: UPLOAD_KBPS, encoderPreference: sdk.RealtimeVideoEncoderPreference.maintainFramerate,
  }));
  const local = await manager.createExternalVideoStream({ source });

  async function generate(garment: Garment): Promise<MediaStreamTrack | undefined> {
    const result = await manager.startGeneration({
      localStream: local,
      context: new sdk.RealtimeContext({ prompt: promptFor(garment.name), referencePath: garment.url }),
      restart: false,
      faceRestoration: true,
    });
    return result.videoTrack?.mediaStreamTrack ?? remote;
  }

  return {
    async start(garment) {
      const track = await generate(garment);
      if (!track) throw new Error('换装服务没有返回画面');
      return track;
    },
    async change(garment) {
      await generate(garment);
    },
    async close() {
      if (closed) return;
      closed = true;
      await source.stop().catch(() => undefined);
      await Promise.race([manager.close(), new Promise((resolve) => setTimeout(resolve, CLOSE_TIMEOUT_MS))]).catch(() => undefined);
    },
  };
};
