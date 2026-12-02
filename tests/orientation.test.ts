import { describe, expect, it, vi } from 'vitest';
import { isPortraitMobileViewport, tryLockLandscape } from '../src/client/orientation.js';

describe('orientation helpers', () => {
  it('detects narrow portrait mobile viewports and allows landscape & desktop screens', () => {
    // Smartphones held vertically -> should show rotate overlay
    expect(isPortraitMobileViewport(375, 667)).toBe(true);
    expect(isPortraitMobileViewport(390, 844)).toBe(true);
    expect(isPortraitMobileViewport(430, 932)).toBe(true);

    // Smartphones held horizontally (landscape) -> playable
    expect(isPortraitMobileViewport(667, 375)).toBe(false);
    expect(isPortraitMobileViewport(844, 390)).toBe(false);
    expect(isPortraitMobileViewport(932, 430)).toBe(false);

    // Desktop browsers -> never blocked
    expect(isPortraitMobileViewport(1280, 720)).toBe(false);
    expect(isPortraitMobileViewport(1440, 900)).toBe(false);
    expect(isPortraitMobileViewport(1024, 1280)).toBe(false);

    // Invalid dimensions
    expect(isPortraitMobileViewport(0, 800)).toBe(false);
    expect(isPortraitMobileViewport(Number.NaN, 800)).toBe(false);
  });

  it('locks orientation to landscape when supported and safely ignores unsupported/rejected browsers', async () => {
    const lockOk = vi.fn().mockResolvedValue(undefined);
    await expect(tryLockLandscape({ lock: lockOk })).resolves.toBe(true);
    expect(lockOk).toHaveBeenCalledWith('landscape');

    const lockReject = vi.fn().mockRejectedValue(new Error('Not supported outside fullscreen'));
    await expect(tryLockLandscape({ lock: lockReject })).resolves.toBe(false);

    // iOS Safari / environments without lock()
    await expect(tryLockLandscape({})).resolves.toBe(false);
    await expect(tryLockLandscape(null)).resolves.toBe(false);
  });
});
