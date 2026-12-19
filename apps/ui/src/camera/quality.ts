import { cropFor, isPortrait, ORIENTATION, type Orientation } from '../orientation';

type Size = { width: number; height: number };
type Control = 'focusMode' | 'exposureMode' | 'whiteBalanceMode';
type Capabilities = MediaTrackCapabilities & Partial<Record<Control | 'resizeMode', string[]>>;
type Constraints = MediaTrackConstraints & { resizeMode?: ConstrainDOMString };
const controls: Control[] = ['focusMode', 'exposureMode', 'whiteBalanceMode'];
const modes = [[3840, 2160], [2560, 1440], [1920, 1080], [1280, 720]] as const;

function pixels(settings: MediaTrackSettings): number {
  return (settings.width ?? 0) * (settings.height ?? 0);
}

function candidates(caps: Capabilities, actual: MediaTrackSettings, orientation: Orientation, lower: boolean): Size[] {
  const rotated = (actual.height ?? 0) > (actual.width ?? 0);
  const sizes: Size[] = [];
  const add = (width: number, height: number) => {
    if (width > (caps.width?.max ?? Infinity) || height > (caps.height?.max ?? Infinity)) return;
    if (width < (caps.width?.min ?? 0) || height < (caps.height?.min ?? 0)) return;
    if (!sizes.some(size => size.width === width && size.height === height)) sizes.push({ width, height });
  };
  if (lower) {
    for (const [width, height] of modes) {
      if (width * height >= pixels(actual)) continue;
      if (rotated) add(height, width);
      else add(width, height);
    }
    return sizes;
  }
  if (actual.width && actual.height && (isPortrait(orientation) || actual.width * actual.height <= 1920 * 1080)) {
    add(actual.width, actual.height);
  }
  for (const [width, height] of modes) {
    if (height > 1080 && (!isPortrait(orientation) || rotated || !caps.width?.max && !caps.height?.max)) continue;
    if (rotated || isPortrait(orientation) && height <= 1080 && (caps.height?.max ?? 0) >= width) add(height, width);
    if (!rotated || (caps.width?.max ?? 0) >= width) add(width, height);
  }
  const detail = (size: Size) => {
    const crop = cropFor(orientation, size);
    return crop.width * crop.height;
  };
  return sizes.sort((left, right) => detail(right) - detail(left));
}

function describe(track: MediaStreamTrack, reason: string): void {
  const requested: Constraints = track.getConstraints();
  const actual: MediaTrackSettings & { resizeMode?: string } = track.getSettings();
  const fields = ['width', 'height', 'frameRate', 'resizeMode'] as const;
  console.info(`camera ${reason}`, {
    requested: Object.fromEntries(fields.map(key => [key, requested[key] ?? 'not requested'])),
    actual: Object.fromEntries(fields.map(key => [key, actual[key] ?? 'not reported'])),
  });
}

async function selectMode(track: MediaStreamTrack, caps: Capabilities, sizes: Size[], current: () => boolean, lower: boolean) {
  const native = caps.resizeMode?.includes('none');
  for (const minimum of lower ? [24] : [29.5, 24]) {
    if ((caps.frameRate?.max ?? 30) < minimum) continue;
    for (const { width, height } of sizes) {
      if (!current() || track.readyState === 'ended') return;
      const matches = () => {
        const settings: MediaTrackSettings & { resizeMode?: string } = track.getSettings();
        return settings.width === width && settings.height === height && (settings.frameRate ?? 0) >= minimum
          && (!native || settings.resizeMode === 'none');
      };
      if (matches()) return;
      const constraints: Constraints = {
        width: { exact: width }, height: { exact: height }, frameRate: { min: minimum, ideal: 30 },
        ...(native ? { resizeMode: { exact: 'none' } } : {}),
      };
      try {
        await track.applyConstraints(constraints);
      } catch (error) {
        if (error instanceof DOMException && (error.name === 'OverconstrainedError' || error.name === 'ConstraintNotSatisfiedError')) continue;
        console.warn('camera mode unavailable');
        return;
      }
      if (matches()) return;
    }
  }
}

export async function configureCamera(track: MediaStreamTrack, current: () => boolean, orientation = ORIENTATION, lower = false) {
  const caps: Capabilities = track.getCapabilities?.() ?? {};
  const sizes = candidates(caps, track.getSettings(), orientation, lower);
  await selectMode(track, caps, sizes, current, lower);
  if (!current()) return;
  const advanced: (MediaTrackConstraintSet & Partial<Record<Control, string>>)[] = [];
  for (const key of controls) {
    if (caps[key]?.includes('continuous')) advanced.push({ [key]: 'continuous' });
  }
  if (advanced.length) {
    try {
      await track.applyConstraints({ ...track.getConstraints(), advanced });
    } catch {
      console.warn('camera continuous controls unavailable');
    }
  }
  if (current()) describe(track, lower ? 'after low fps' : 'opened');
}

export function monitorCamera(video: HTMLVideoElement, track: MediaStreamTrack): () => void {
  const floor = 1280 * 720;
  if (pixels(track.getSettings()) <= floor) return () => {};
  let active = true;
  let callback: number | undefined;
  let baseline: VideoFrameCallbackMetadata | undefined;
  let lowMs = 0;
  const current = () => active && track.readyState !== 'ended';
  const reset = () => {
    baseline = undefined;
    lowMs = 0;
  };
  function stop() {
    active = false;
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    callback = undefined;
    document.removeEventListener('visibilitychange', reset);
    video.removeEventListener('pause', reset);
    track.removeEventListener('mute', reset);
  }
  function schedule() {
    const id = video.requestVideoFrameCallback((_now, frame) => {
      if (callback !== id || !current()) return;
      callback = undefined;
      void measure(frame);
    });
    callback = id;
  }
  async function measure(frame: VideoFrameCallbackMetadata) {
    if (video.paused || document.hidden || track.muted) reset();
    else if (!baseline) baseline = frame;
    else {
      const elapsed = frame.presentationTime - baseline.presentationTime;
      if (elapsed >= 1000) {
        const fps = 1000 * (frame.presentedFrames - baseline.presentedFrames) / elapsed;
        lowMs = fps < 24 ? lowMs + elapsed : 0;
        baseline = frame;
        if (lowMs >= 3000) {
          const before = pixels(track.getSettings());
          console.info('camera low fps', { fps });
          await configureCamera(track, current, ORIENTATION, true);
          if (!current()) return;
          const after = pixels(track.getSettings());
          if (after <= floor || after >= before) return stop();
          reset();
        }
      }
    }
    schedule();
  }
  schedule();
  document.addEventListener('visibilitychange', reset);
  video.addEventListener('pause', reset);
  track.addEventListener('mute', reset);
  return stop;
}
