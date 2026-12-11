export interface BeforeInstallPromptEventLike {
  preventDefault(): void;
  prompt(): Promise<void>;
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

export interface MediaQueryListLike {
  matches: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface ServiceWorkerContainerLike {
  register(scriptURL: string, options?: { scope?: string }): Promise<unknown>;
}

export interface PwaNavigatorLike {
  userAgent?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  serviceWorker?: ServiceWorkerContainerLike;
}

export interface PwaWindowLike {
  matchMedia?: (query: string) => MediaQueryListLike;
  navigator?: PwaNavigatorLike;
  addEventListener?: (type: string, listener: (event: unknown) => void) => void;
  removeEventListener?: (type: string, listener: (event: unknown) => void) => void;
}

export interface PwaElementLike {
  classList: {
    add(token: string): void;
    remove(token: string): void;
    toggle(token: string, force?: boolean): boolean;
    contains(token: string): boolean;
  };
  textContent: string | null;
  setAttribute?(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

export interface PwaInstallElements {
  installBtn: PwaElementLike;
  guidePanel: PwaElementLike;
  guideText: PwaElementLike;
  closeBtn: PwaElementLike;
}

export type PwaInstallAction = 'none' | 'native-prompt' | 'ios-guide' | 'manual-guide';

export interface PwaInstallState {
  visible: boolean;
  action: PwaInstallAction;
  guideMessage: string;
}

export const IOS_INSTALL_GUIDE_TEXT =
  'Safariの共有ボタン（□↑）→「ホーム画面に追加」で、URLバーなしの全画面アプリとして起動できます。';

export const MANUAL_INSTALL_GUIDE_TEXT =
  'ブラウザメニュー（⋮）またはSafariの共有ボタン（□↑）→「ホーム画面に追加」でアプリとして起動できます。';

export function isStandaloneMode(win?: PwaWindowLike | null): boolean {
  const target =
    win ?? (typeof window !== 'undefined' ? (window as unknown as PwaWindowLike) : null);
  if (!target) return false;

  try {
    if (target.matchMedia?.('(display-mode: standalone)')?.matches === true) {
      return true;
    }
  } catch {
    // Ignore matchMedia errors in restricted environments
  }

  return target.navigator?.standalone === true;
}

export function isIosDevice(userAgent?: string, maxTouchPoints = 0): boolean {
  if (!userAgent) return false;
  if (/iPhone|iPad|iPod/i.test(userAgent)) {
    return true;
  }
  // iPadOS 13+ desktop-class Safari reports Macintosh with touch points
  return userAgent.includes('Macintosh') && maxTouchPoints > 1;
}

export function resolvePwaInstallState(params: {
  standalone: boolean;
  installed: boolean;
  hasDeferredPrompt: boolean;
  isIos: boolean;
}): PwaInstallState {
  if (params.standalone || params.installed) {
    return {
      visible: false,
      action: 'none',
      guideMessage: '',
    };
  }

  if (params.hasDeferredPrompt) {
    return {
      visible: true,
      action: 'native-prompt',
      guideMessage: MANUAL_INSTALL_GUIDE_TEXT,
    };
  }

  if (params.isIos) {
    return {
      visible: true,
      action: 'ios-guide',
      guideMessage: IOS_INSTALL_GUIDE_TEXT,
    };
  }

  return {
    visible: true,
    action: 'manual-guide',
    guideMessage: MANUAL_INSTALL_GUIDE_TEXT,
  };
}

export async function registerServiceWorker(
  nav?: PwaNavigatorLike | null,
  swPath = '/sw.js',
): Promise<boolean> {
  const targetNav =
    nav ?? (typeof navigator !== 'undefined' ? (navigator as unknown as PwaNavigatorLike) : null);
  if (!targetNav?.serviceWorker || typeof targetNav.serviceWorker.register !== 'function') {
    return false;
  }

  try {
    await targetNav.serviceWorker.register(swPath, { scope: '/' });
    return true;
  } catch {
    // Never interrupt gameplay if SW registration fails (e.g. private mode or insecure context)
    return false;
  }
}

export type InstallClickOutcome = 'hidden' | 'prompted-accepted' | 'prompted-dismissed' | 'guide-shown';

export class PwaInstallController {
  private readonly elements: PwaInstallElements;
  private readonly win: PwaWindowLike;
  private deferredPrompt: BeforeInstallPromptEventLike | null = null;
  private installed = false;
  private state: PwaInstallState;
  private standaloneQuery: MediaQueryListLike | null = null;

  private readonly onBeforeInstallPrompt = (event: unknown): void => {
    const promptEvent = event as BeforeInstallPromptEventLike | null;
    if (!promptEvent || typeof promptEvent.prompt !== 'function') return;
    promptEvent.preventDefault();
    this.deferredPrompt = promptEvent;
    this.syncUi();
  };

  private readonly onAppInstalled = (): void => {
    this.installed = true;
    this.deferredPrompt = null;
    this.closeGuide();
    this.syncUi();
  };

  private readonly onStandaloneChange = (): void => {
    this.syncUi();
  };

  private readonly onInstallBtnClick = (): void => {
    void this.handleInstallClick();
  };

  private readonly onCloseBtnClick = (): void => {
    this.closeGuide();
  };

  constructor(elements: PwaInstallElements, win?: PwaWindowLike) {
    this.elements = elements;
    this.win = win ?? (typeof window !== 'undefined' ? (window as unknown as PwaWindowLike) : {});
    this.state = this.computeState();

    this.elements.installBtn.addEventListener('click', this.onInstallBtnClick);
    this.elements.closeBtn.addEventListener('click', this.onCloseBtnClick);
    this.win.addEventListener?.('beforeinstallprompt', this.onBeforeInstallPrompt);
    this.win.addEventListener?.('appinstalled', this.onAppInstalled);

    try {
      this.standaloneQuery = this.win.matchMedia?.('(display-mode: standalone)') ?? null;
      this.standaloneQuery?.addEventListener?.('change', this.onStandaloneChange);
    } catch {
      this.standaloneQuery = null;
    }

    this.syncUi();
  }

  getState(): PwaInstallState {
    return this.state;
  }

  private computeState(): PwaInstallState {
    const standalone = isStandaloneMode(this.win);
    const ua = this.win.navigator?.userAgent ?? '';
    const maxTouchPoints = this.win.navigator?.maxTouchPoints ?? 0;
    return resolvePwaInstallState({
      standalone,
      installed: this.installed,
      hasDeferredPrompt: this.deferredPrompt !== null,
      isIos: isIosDevice(ua, maxTouchPoints),
    });
  }

  syncUi(): void {
    this.state = this.computeState();
    this.elements.installBtn.classList.toggle('hidden', !this.state.visible);
    if (!this.state.visible) {
      this.closeGuide();
    } else if (this.state.guideMessage) {
      this.elements.guideText.textContent = this.state.guideMessage;
    }
  }

  async handleInstallClick(): Promise<InstallClickOutcome> {
    this.syncUi();
    if (!this.state.visible) {
      return 'hidden';
    }

    if (this.deferredPrompt) {
      const promptEvent = this.deferredPrompt;
      this.deferredPrompt = null;
      try {
        await promptEvent.prompt();
        const choice = promptEvent.userChoice ? await promptEvent.userChoice : undefined;
        if (choice?.outcome === 'accepted') {
          this.installed = true;
          this.closeGuide();
          this.syncUi();
          return 'prompted-accepted';
        }
      } catch {
        // Fall through and sync UI cleanly if prompt rejects
      }
      this.syncUi();
      return 'prompted-dismissed';
    }

    this.elements.guideText.textContent = this.state.guideMessage;
    const isHidden = this.elements.guidePanel.classList.contains('hidden');
    if (isHidden) {
      this.elements.guidePanel.classList.remove('hidden');
      this.elements.installBtn.setAttribute?.('aria-expanded', 'true');
    } else {
      this.closeGuide();
    }
    return 'guide-shown';
  }

  closeGuide(): void {
    this.elements.guidePanel.classList.add('hidden');
    this.elements.installBtn.setAttribute?.('aria-expanded', 'false');
  }

  dispose(): void {
    this.elements.installBtn.removeEventListener?.('click', this.onInstallBtnClick);
    this.elements.closeBtn.removeEventListener?.('click', this.onCloseBtnClick);
    this.win.removeEventListener?.('beforeinstallprompt', this.onBeforeInstallPrompt);
    this.win.removeEventListener?.('appinstalled', this.onAppInstalled);
    this.standaloneQuery?.removeEventListener?.('change', this.onStandaloneChange);
  }
}
