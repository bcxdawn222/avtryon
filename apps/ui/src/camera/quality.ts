import { cropFor, ORIENTATION, type Orientation } from '../orientation';

type Size = { width: number; height: number };
type Control = 'focusMode' | 'exposureMode' | 'whiteBalanceMode';
type Capabilities = MediaTrackCapabilities & Partial<Record<Control | 'resizeMode', string[]>>;
type Constraints = MediaTrackConstraints & { resizeMode?: ConstrainDOMString };
const controls: Control[] = ['focusMode', 'exposureMode', 'whiteBalanceMode'];

function candidates(caps: Capabilities, actual: MediaTrackSettings, orientation: Orientation): Size[] {
  const rotated = (actual.height ?? 0) > (actual.width ?? 0);
  const sizes: Size[] = [];
  const add = (width: number, height: number) => {
    if (width > (caps.width?.max ?? Infinity) || height > (caps.height?.max ?? Infinity)) return;
    if (width < (caps.width?.min ?? 0) || height < (caps.height?.min ?? 0)) return;
    if (!sizes.some(size => size.width === width && size.height === height)) sizes.push({ width, height });
  };
  if (actual.width && actual.height && (orientation === 'portrait' || actual.width * actual.height <= 1920 * 1080)) {
    add(actual.width, actual.height);
  }
  for (const [width, height] of [[3840, 2160], [2560, 1440], [1920, 1080], [1280, 720]] as const) {
    if (height > 1080 && (orientation === 'landscape' || rotated || !caps.width?.max && !caps.height?.max)) continue;
    if (rotated || orientation === 'portrait' && height <= 1080 && (caps.height?.max ?? 0) >= width) add(height, width);
    if (!rotated || (caps.width?.max ?? 0) >= width) add(width, height);
  }
  const detail = (size: Size) => {
    const crop = cropFor(orientation, size);
    return crop.width * crop.height;
  };
  return sizes.sort((left, right) => detail(right) - detail(left));
}

function describe(track: MediaStreamTrack, reason: string): void {
  const { width, height, frameRate } = track.getSettings();
  console.info(`camera ${reason}`, { width, height, frameRate });
}

async function selectMode(track: MediaStreamTrack, caps: Capabilities, sizes: Size[], current: () => boolean) {
  const native = caps.resizeMode?.includes('none');
  for (const minimum of [29.5, 24]) {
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
  const actual = track.getSettings();
  let sizes = candidates(caps, actual, orientation);
  if (lower) {
    const area = (actual.width ?? 0) * (actual.height ?? 0);
    sizes = sizes.filter(size => size.width * size.height < area);
    if (!sizes.length && area >= 1280 * 720) {
      const rotated = (actual.width ?? 0) < (actual.height ?? 0);
      sizes.push(rotated ? { width: 480, height: 640 } : { width: 640, height: 480 });
      sizes.push(rotated ? { width: 360, height: 640 } : { width: 640, height: 360 });
    }
  }
  await selectMode(track, caps, sizes, current);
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
  let active = true;
  let baseline: VideoFrameCallbackMetadata | undefined;
  let lowWindows = 0;
  const reset = () => {
    baseline = undefined;
    lowWindows = 0;
  };
  function measure(_now: number, frame: VideoFrameCallbackMetadata) {
    if (!active || track.readyState === 'ended') return;
    if (video.paused || document.hidden || track.muted) reset();
    else if (!baseline) baseline = frame;
    else {
      const elapsed = frame.presentationTime - baseline.presentationTime;
      if (elapsed >= 1000) {
        const fps = 1000 * (frame.presentedFrames - baseline.presentedFrames) / elapsed;
        lowWindows = elapsed < 1500 && fps > 0 && fps < 24 ? lowWindows + 1 : 0;
        baseline = frame;
        if (lowWindows === 3) {
          console.info('camera low fps', { fps });
          void configureCamera(track, () => active, ORIENTATION, true);
          return;
        }
      }
    }
    callback = video.requestVideoFrameCallback(measure);
  }
  let callback = video.requestVideoFrameCallback(measure);
  document.addEventListener('visibilitychange', reset);
  return () => {
    active = false;
    video.cancelVideoFrameCallback(callback);
    document.removeEventListener('visibilitychange', reset);
  };
}
