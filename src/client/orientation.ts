export interface OrientationLockLike {
  lock?: (orientation: string) => Promise<void> | void;
}

export const PORTRAIT_OVERLAY_MAX_WIDTH = 820;

/**
 * Pure check determining whether the current viewport is a narrow portrait screen
 * (e.g. smartphone held vertically) where the rotate-to-landscape overlay should be displayed.
 */
export function isPortraitMobileViewport(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
  if (width <= 0 || height <= 0) return false;
  return height > width && width <= PORTRAIT_OVERLAY_MAX_WIDTH;
}

/**
 * Safely attempts to lock the screen orientation to landscape on supporting browsers
 * (e.g. Android Chrome / PWA). Silently ignores unsupported browsers such as iOS Safari
 * or environments that reject orientation lock outside fullscreen.
 */
export async function tryLockLandscape(
  orientationObj?: OrientationLockLike | null,
): Promise<boolean> {
  const target =
    orientationObj !== undefined
      ? orientationObj
      : typeof screen !== 'undefined'
        ? (screen.orientation as OrientationLockLike | undefined)
        : undefined;

  if (!target || typeof target.lock !== 'function') {
    return false;
  }

  try {
    await target.lock('landscape');
    return true;
  } catch {
    return false;
  }
}
