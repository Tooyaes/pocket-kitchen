import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  IOS_INSTALL_GUIDE_TEXT,
  isIosDevice,
  isStandaloneMode,
  PwaInstallController,
  registerServiceWorker,
  type BeforeInstallPromptEventLike,
  type PwaElementLike,
  type PwaWindowLike,
} from '../src/client/pwa.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngHeader(filePath: string): {
  width: number;
  height: number;
  colorType: number;
} {
  const buf = readFileSync(filePath);
  expect(buf.length).toBeGreaterThan(26);
  expect(buf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf.readUInt8(25);
  return { width, height, colorType };
}

class FakeClassList {
  private readonly tokens = new Set<string>();

  constructor(initial: string[] = []) {
    for (const token of initial) {
      this.tokens.add(token);
    }
  }

  add(token: string): void {
    this.tokens.add(token);
  }

  remove(token: string): void {
    this.tokens.delete(token);
  }

  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(token)) {
        this.tokens.delete(token);
        return false;
      }
      this.tokens.add(token);
      return true;
    }
    if (force) {
      this.tokens.add(token);
      return true;
    }
    this.tokens.delete(token);
    return false;
  }

  contains(token: string): boolean {
    return this.tokens.has(token);
  }
}

class FakePwaElement implements PwaElementLike {
  classList: FakeClassList;
  textContent: string | null = '';
  attrs = new Map<string, string>();
  private listeners = new Map<string, Set<() => void>>();

  constructor(initialClasses: string[] = []) {
    this.classList = new FakeClassList(initialClasses);
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  click(): void {
    for (const listener of this.listeners.get('click') ?? []) {
      listener();
    }
  }
}

function createFakeWindow(options: {
  standaloneMedia?: boolean;
  navigatorStandalone?: boolean;
  userAgent?: string;
  maxTouchPoints?: number;
}) {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  let standaloneMatches = options.standaloneMedia ?? false;

  const win: PwaWindowLike = {
    navigator: {
      userAgent: options.userAgent ?? 'Mozilla/5.0',
      maxTouchPoints: options.maxTouchPoints ?? 0,
      standalone: options.navigatorStandalone,
    },
    matchMedia: (query: string) => ({
      matches: query === '(display-mode: standalone)' ? standaloneMatches : false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.get(type)?.delete(listener);
    },
  };

  return {
    win,
    setStandaloneMedia: (val: boolean) => {
      standaloneMatches = val;
    },
    dispatch: (type: string, event: unknown) => {
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
    },
  };
}

describe('PWA manifest, icons, and HTML metadata', () => {
  it('provides a valid public/manifest.webmanifest with required fields and existing icon files', () => {
    const manifestPath = path.join(PUBLIC_DIR, 'manifest.webmanifest');
    expect(existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as {
      name: string;
      short_name: string;
      description: string;
      start_url: string;
      scope: string;
      display: string;
      orientation: string;
      background_color: string;
      theme_color: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    expect(manifest.name).toBe('Pocket Kitchen');
    expect(manifest.short_name).toBe('PocketKitchen');
    expect(manifest.description).toBeTruthy();
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.orientation).toBe('landscape');
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);

    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);
    const bySrc = new Map(manifest.icons.map((i) => [i.src, i]));
    expect(bySrc.get('/icons/icon-192.png')).toMatchObject({
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any',
    });
    expect(bySrc.get('/icons/icon-512.png')).toMatchObject({
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any',
    });
    expect(bySrc.get('/icons/icon-maskable-512.png')).toMatchObject({
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    });

    for (const icon of manifest.icons) {
      const relative = icon.src.replace(/^\/+/, '');
      const fullPath = path.join(PUBLIC_DIR, relative);
      expect(existsSync(fullPath)).toBe(true);
    }
  });

  it('has valid PNG headers and exact dimensions for all icons and valid SVG master icon', () => {
    const svgPath = path.join(PUBLIC_DIR, 'icons', 'icon.svg');
    expect(existsSync(svgPath)).toBe(true);
    const svg = readFileSync(svgPath, 'utf-8');
    expect(svg).toContain('<svg');
    expect(svg).toContain('viewBox="0 0 512 512"');

    const appleIcon = readPngHeader(path.join(PUBLIC_DIR, 'icons', 'apple-touch-icon.png'));
    expect(appleIcon.width).toBe(180);
    expect(appleIcon.height).toBe(180);
    // Color type 2 = truecolor RGB (no alpha transparency for iOS home screen)
    expect(appleIcon.colorType).toBe(2);

    const icon192 = readPngHeader(path.join(PUBLIC_DIR, 'icons', 'icon-192.png'));
    expect(icon192.width).toBe(192);
    expect(icon192.height).toBe(192);

    const icon512 = readPngHeader(path.join(PUBLIC_DIR, 'icons', 'icon-512.png'));
    expect(icon512.width).toBe(512);
    expect(icon512.height).toBe(512);

    const maskable512 = readPngHeader(path.join(PUBLIC_DIR, 'icons', 'icon-maskable-512.png'));
    expect(maskable512.width).toBe(512);
    expect(maskable512.height).toBe(512);
  });

  it('includes all required PWA meta and link tags in index.html', () => {
    const html = readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf-8');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/icons/icon.svg"');
    expect(html).toContain(
      '<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png"',
    );
    expect(html).toContain('<meta name="theme-color" content="#1c1917"');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes"');
    expect(html).toContain('<meta name="mobile-web-app-capable" content="yes"');
    expect(html).toContain(
      '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"',
    );
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="PocketKitchen"');
  });
});

describe('PWA client logic (src/client/pwa.ts)', () => {
  it('hides install button automatically when launched in standalone mode (CSS media or iOS navigator.standalone)', () => {
    const mediaStandalone = createFakeWindow({ standaloneMedia: true });
    expect(isStandaloneMode(mediaStandalone.win)).toBe(true);

    const el1 = {
      installBtn: new FakePwaElement(['hidden']),
      guidePanel: new FakePwaElement(['hidden']),
      guideText: new FakePwaElement(),
      closeBtn: new FakePwaElement(),
    };
    const ctrl1 = new PwaInstallController(el1, mediaStandalone.win);
    expect(ctrl1.getState().visible).toBe(false);
    expect(el1.installBtn.classList.contains('hidden')).toBe(true);
    expect(el1.guidePanel.classList.contains('hidden')).toBe(true);
    ctrl1.dispose();

    const iosStandalone = createFakeWindow({
      navigatorStandalone: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    });
    expect(isStandaloneMode(iosStandalone.win)).toBe(true);

    const el2 = {
      installBtn: new FakePwaElement(['hidden']),
      guidePanel: new FakePwaElement(['hidden']),
      guideText: new FakePwaElement(),
      closeBtn: new FakePwaElement(),
    };
    const ctrl2 = new PwaInstallController(el2, iosStandalone.win);
    expect(ctrl2.getState().visible).toBe(false);
    expect(el2.installBtn.classList.contains('hidden')).toBe(true);
    ctrl2.dispose();
  });

  it('captures Android beforeinstallprompt, triggers native prompt on click, and hides after acceptance', async () => {
    const fakeWin = createFakeWindow({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile',
    });
    const elements = {
      installBtn: new FakePwaElement(['hidden']),
      guidePanel: new FakePwaElement(['hidden']),
      guideText: new FakePwaElement(),
      closeBtn: new FakePwaElement(),
    };

    const ctrl = new PwaInstallController(elements, fakeWin.win);
    expect(elements.installBtn.classList.contains('hidden')).toBe(false);

    const preventDefault = vi.fn();
    const prompt = vi.fn().mockResolvedValue(undefined);
    const promptEvent: BeforeInstallPromptEventLike = {
      preventDefault,
      prompt,
      userChoice: Promise.resolve({ outcome: 'accepted', platform: 'web' }),
    };

    fakeWin.dispatch('beforeinstallprompt', promptEvent);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(ctrl.getState().action).toBe('native-prompt');

    const outcome = await ctrl.handleInstallClick();
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(outcome).toBe('prompted-accepted');
    expect(ctrl.getState().visible).toBe(false);
    expect(elements.installBtn.classList.contains('hidden')).toBe(true);
    expect(elements.guidePanel.classList.contains('hidden')).toBe(true);
    ctrl.dispose();
  });

  it('shows compact iOS Safari guide panel on click and closes it cleanly', async () => {
    const iosUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    expect(isIosDevice(iosUa, 5)).toBe(true);
    expect(isIosDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true);
    expect(isIosDevice('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5)).toBe(false);

    const fakeWin = createFakeWindow({ userAgent: iosUa, maxTouchPoints: 5 });
    const elements = {
      installBtn: new FakePwaElement(['hidden']),
      guidePanel: new FakePwaElement(['hidden']),
      guideText: new FakePwaElement(),
      closeBtn: new FakePwaElement(),
    };

    const ctrl = new PwaInstallController(elements, fakeWin.win);
    expect(ctrl.getState().visible).toBe(true);
    expect(ctrl.getState().action).toBe('ios-guide');
    expect(elements.installBtn.classList.contains('hidden')).toBe(false);
    expect(elements.guidePanel.classList.contains('hidden')).toBe(true);

    const outcome = await ctrl.handleInstallClick();
    expect(outcome).toBe('guide-shown');
    expect(elements.guidePanel.classList.contains('hidden')).toBe(false);
    expect(elements.guideText.textContent).toBe(IOS_INSTALL_GUIDE_TEXT);

    // Close button hides the guide panel
    elements.closeBtn.click();
    expect(elements.guidePanel.classList.contains('hidden')).toBe(true);
    ctrl.dispose();
  });

  it('registers /sw.js safely and ignores unsupported or failing environments', async () => {
    const registerOk = vi.fn().mockResolvedValue({ scope: '/' });
    await expect(registerServiceWorker({ serviceWorker: { register: registerOk } })).resolves.toBe(
      true,
    );
    expect(registerOk).toHaveBeenCalledWith('/sw.js', { scope: '/' });

    const registerFail = vi.fn().mockRejectedValue(new Error('SW blocked'));
    await expect(registerServiceWorker({ serviceWorker: { register: registerFail } })).resolves.toBe(
      false,
    );

    await expect(registerServiceWorker({})).resolves.toBe(false);
    await expect(registerServiceWorker(null)).resolves.toBe(false);
  });
});

describe('Service Worker safety rules (public/sw.js)', () => {
  function loadServiceWorkerHarness(origin = 'https://pocket-kitchen.example') {
    const swCode = readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf-8');
    const listeners = new Map<string, (event: unknown) => void>();
    const cacheStorage = new Map<string, Map<string, Response>>();

    const openCache = async (name: string) => {
      let store = cacheStorage.get(name);
      if (!store) {
        store = new Map();
        cacheStorage.set(name, store);
      }
      return {
        addAll: async (urls: string[]) => {
          for (const u of urls) {
            store.set(new URL(u, origin).toString(), new Response(`precached:${u}`, { status: 200 }));
          }
        },
        put: async (req: Request | string, res: Response) => {
          const key = typeof req === 'string' ? new URL(req, origin).toString() : req.url;
          store.set(key, res);
        },
      };
    };

    const cachesMock = {
      open: openCache,
      keys: async () => Array.from(cacheStorage.keys()),
      delete: async (name: string) => cacheStorage.delete(name),
      match: async (req: Request | string) => {
        const key = typeof req === 'string' ? new URL(req, origin).toString() : req.url;
        for (const store of cacheStorage.values()) {
          const hit = store.get(key);
          if (hit) return hit.clone();
        }
        return undefined;
      },
    };

    const skipWaiting = vi.fn().mockResolvedValue(undefined);
    const claim = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi.fn();

    const selfMock = {
      location: { origin },
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners.set(type, fn);
      },
      skipWaiting,
      clients: { claim },
    };

    vm.runInNewContext(swCode, {
      self: selfMock,
      caches: cachesMock,
      fetch: fetchMock,
      URL,
      Response,
    });

    return { listeners, cacheStorage, skipWaiting, claim, fetchMock };
  }

  it('never intercepts or caches /api/*, non-GET requests, WebSocket upgrades, cross-origin, or /sw.js', () => {
    const { listeners, fetchMock } = loadServiceWorkerHarness('https://pocket-kitchen.example');
    const fetchListener = listeners.get('fetch');
    expect(fetchListener).toBeTypeOf('function');

    const bypassRequests: Array<Partial<Request>> = [
      new Request('https://pocket-kitchen.example/api/health', { method: 'GET' }),
      new Request('https://pocket-kitchen.example/api/rooms', { method: 'POST' }),
      new Request('https://pocket-kitchen.example/api/ws/4829', {
        method: 'GET',
        headers: { Upgrade: 'websocket' },
      }),
      new Request('https://pocket-kitchen.example/', { method: 'POST' }),
      new Request('https://pocket-kitchen.example/sw.js', { method: 'GET' }),
      new Request('https://cdn.other-domain.example/app.js', { method: 'GET' }),
      new Request('https://pocket-kitchen.example/realtime', {
        method: 'GET',
        headers: { Upgrade: 'websocket' },
      }),
    ];

    for (const request of bypassRequests) {
      const respondWith = vi.fn();
      fetchListener!({ request, respondWith });
      expect(respondWith).not.toHaveBeenCalled();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses skipWaiting on install, cleans stale caches + claims clients on activate, and uses Network-First for HTML navigation', async () => {
    const origin = 'https://pocket-kitchen.example';
    const { listeners, cacheStorage, skipWaiting, claim, fetchMock } =
      loadServiceWorkerHarness(origin);

    // Seed an old cache to verify activate removes it
    cacheStorage.set('pocket-kitchen-v1.0.0', new Map());

    // 1. install
    const installPromises: Promise<unknown>[] = [];
    listeners.get('install')!({ waitUntil: (p: Promise<unknown>) => installPromises.push(p) });
    await Promise.all(installPromises);
    expect(skipWaiting).toHaveBeenCalledTimes(1);

    // 2. activate
    const activatePromises: Promise<unknown>[] = [];
    listeners.get('activate')!({ waitUntil: (p: Promise<unknown>) => activatePromises.push(p) });
    await Promise.all(activatePromises);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(cacheStorage.has('pocket-kitchen-v1.0.0')).toBe(false);

    // 3. HTML navigation online -> Network-First returns fresh network response
    const freshHtml = new Response('<html>v1.3 fresh</html>', { status: 200 });
    fetchMock.mockResolvedValueOnce(freshHtml);
    let capturedResponse: Promise<Response> | null = null;
    listeners.get('fetch')!({
      request: {
        url: `${origin}/`,
        method: 'GET',
        mode: 'navigate',
        destination: 'document',
        headers: new Headers(),
      },
      respondWith: (p: Promise<Response>) => {
        capturedResponse = p;
      },
    });
    expect(capturedResponse).not.toBeNull();
    const onlineRes = await capturedResponse!;
    expect(await onlineRes.text()).toBe('<html>v1.3 fresh</html>');

    // 4. HTML navigation offline -> falls back to cached '/'
    fetchMock.mockRejectedValueOnce(new Error('Network offline'));
    capturedResponse = null;
    listeners.get('fetch')!({
      request: {
        url: `${origin}/?room=4829`,
        method: 'GET',
        mode: 'navigate',
        destination: 'document',
        headers: new Headers(),
      },
      respondWith: (p: Promise<Response>) => {
        capturedResponse = p;
      },
    });
    const offlineRes = await capturedResponse!;
    expect(offlineRes.status).toBe(200);
    expect(await offlineRes.text()).toContain('precached:/');
  });
});
