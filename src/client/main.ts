import './styles.css';
import { getRecipeById } from '../shared/recipes.js';
import { getStageById, STAGE_LIST } from '../shared/stages.js';
import type { GameSnapshot, RoomSummary } from '../shared/types.js';
import { InputController } from './input.js';
import {
  buildShareUrl,
  copyTextWithFallback,
  getRoomCodeFromUrl,
  NetworkClient,
} from './network.js';
import { OrdersHudController } from './ordersHud.js';
import { isPortraitMobileViewport, tryLockLandscape } from './orientation.js';
import { PwaInstallController, registerServiceWorker } from './pwa.js';
import { KitchenRenderer } from './renderer.js';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing DOM element #${id}`);
  return node as T;
}

const rotateOverlay = el<HTMLElement>('rotate-overlay');
const lobbyScreen = el<HTMLElement>('lobby-screen');
const gameScreen = el<HTMLElement>('game-screen');
const resultModal = el<HTMLElement>('result-modal');

const connPill = el<HTMLElement>('connection-pill');
const lobbyError = el<HTMLElement>('lobby-error');
const entryPanel = el<HTMLElement>('entry-panel');
const waitingPanel = el<HTMLElement>('waiting-panel');

const btnCreateRoom = el<HTMLButtonElement>('btn-create-room');
const joinForm = el<HTMLFormElement>('join-form');
const inputRoomCode = el<HTMLInputElement>('input-room-code');
const btnJoinRoom = el<HTMLButtonElement>('btn-join-room');

const displayRoomCode = el<HTMLElement>('display-room-code');
const shareUrlInput = el<HTMLInputElement>('share-url-input');
const btnCopyLink = el<HTMLButtonElement>('btn-copy-link');
const copyFeedback = el<HTMLElement>('copy-feedback');

const slot1El = el<HTMLElement>('slot-1');
const slot2El = el<HTMLElement>('slot-2');
const stagePickerHint = el<HTMLElement>('stage-picker-hint');
const stageOptionsEl = el<HTMLElement>('stage-options');
const guideTitle = el<HTMLElement>('guide-title');
const guideBadge = el<HTMLElement>('guide-badge');
const guideDesc = el<HTMLElement>('guide-desc');
const guideRecipeList = el<HTMLElement>('guide-recipe-list');
const guideTip = el<HTMLElement>('guide-tip');
const btnStartCoop = el<HTMLButtonElement>('btn-start-coop');
const btnStartSolo = el<HTMLButtonElement>('btn-start-solo');
const btnLeaveRoom = el<HTMLButtonElement>('btn-leave-room');

const ordersBar = el<HTMLElement>('orders-bar');
const hudRoom = el<HTMLElement>('hud-room');
const hudScore = el<HTMLElement>('hud-score');
const hudServed = el<HTMLElement>('hud-served');
const hudTimer = el<HTMLElement>('hud-timer');
const hudTimerChip = el<HTMLElement>('hud-timer-chip');
const toastBanner = el<HTMLElement>('toast-banner');

const resultStageName = el<HTMLElement>('result-stage-name');
const resultStars = el<HTMLElement>('result-stars');
const resultScore = el<HTMLElement>('result-score');
const resultServed = el<HTMLElement>('result-served');
const resultMissed = el<HTMLElement>('result-missed');
const resultStreak = el<HTMLElement>('result-streak');
const btnRematch = el<HTMLButtonElement>('btn-rematch');
const btnBackLobby = el<HTMLButtonElement>('btn-back-lobby');

const canvasShell = el<HTMLElement>('canvas-shell');
const canvas = el<HTMLCanvasElement>('game-canvas');
const renderer = new KitchenRenderer(canvas, canvasShell);
const ordersHud = new OrdersHudController(ordersBar);

let currentRoomCode: string | null = null;
let selectedStageId = 'stage_1';
let isLocalHost = false;
let latestSnapshot: GameSnapshot | null = null;
let lastEventId: string | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let resizeRafId: number | null = null;
let resizeFollowupTimer: ReturnType<typeof setTimeout> | null = null;
let autoJoinAttempted = false;
let isPortraitBlocked = false;
let rejoinInFlight = false;

const stageButtonById = new Map<string, HTMLButtonElement>();

function initStageSelector(): void {
  stageOptionsEl.innerHTML = '';
  stageButtonById.clear();

  for (const [index, stage] of STAGE_LIST.entries()) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stage-option';
    btn.dataset.stageId = stage.id;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(stage.id === selectedStageId));

    const top = document.createElement('span');
    top.className = 'stage-option-top';
    const icon = document.createElement('span');
    icon.className = 'stage-option-icon';
    icon.textContent = stage.themeIcon;
    const badge = document.createElement('span');
    badge.className = `stage-option-badge ${stage.soloPassages ? 'coop' : 'open'}`;
    badge.textContent = stage.badge;
    top.append(icon, badge);

    const label = document.createElement('span');
    label.className = 'stage-option-name';
    label.textContent = `S${index + 1} ${stage.shortName}`;

    btn.append(top, label);
    btn.addEventListener('click', async () => {
      if (!currentRoomCode || !isLocalHost || stage.id === selectedStageId) return;
      showLobbyError(null);
      const res = await network.selectStage(stage.id);
      if (!res.ok) {
        showLobbyError(res.error ?? 'ステージを変更できませんでした');
      }
    });

    stageOptionsEl.append(btn);
    stageButtonById.set(stage.id, btn);
  }
}

function renderStageGuide(stageId: string): void {
  const stage = getStageById(stageId);
  guideTitle.textContent = `${stage.themeIcon} ${stage.name}`;
  guideBadge.textContent = stage.badge;
  guideBadge.className = `guide-badge ${stage.soloPassages ? 'coop' : 'open'}`;
  guideDesc.textContent = stage.description;
  guideTip.textContent = stage.guideTip;

  guideRecipeList.innerHTML = '';
  for (const recipeId of stage.recipeIds) {
    const recipe = getRecipeById(recipeId);
    if (!recipe) continue;
    const pill = document.createElement('div');
    pill.className = 'recipe-pill';
    const strong = document.createElement('strong');
    strong.textContent = recipe.shortName;
    const span = document.createElement('span');
    const ingLabels = recipe.requirements.map((r) => r.label).join(' + ');
    span.textContent = recipe.requiresOven ? `${ingLabels} → 🔥オーブン` : ingLabels;
    pill.append(strong, span);
    guideRecipeList.append(pill);
  }
}

function updateStageSelectionUI(stageId: string, host: boolean): void {
  selectedStageId = stageId;
  isLocalHost = host;
  stagePickerHint.textContent = host ? 'ホスト操作：タップで切替' : 'ホストが選択中（同期表示）';

  for (const [id, btn] of stageButtonById.entries()) {
    const active = id === stageId;
    btn.classList.toggle('selected', active);
    btn.setAttribute('aria-checked', String(active));
    btn.disabled = !host;
  }
  renderStageGuide(stageId);
}

initStageSelector();
renderStageGuide('stage_1');

const network = new NetworkClient({
  onConnect: () => {
    connPill.textContent = 'オンライン接続済み';
    connPill.className = 'conn-pill connected';

    // Automatically rejoin the current room after transient mobile / network disconnect
    if (currentRoomCode) {
      void rejoinExistingRoom(currentRoomCode);
      return;
    }

    // Auto-join if ?room=XXXX is present in URL on first connect
    const urlRoom = getRoomCodeFromUrl();
    if (urlRoom && !autoJoinAttempted && !currentRoomCode) {
      autoJoinAttempted = true;
      inputRoomCode.value = urlRoom;
      void joinExistingRoom(urlRoom);
    }
  },
  onDisconnect: () => {
    connPill.textContent = '再接続中...';
    connPill.className = 'conn-pill disconnected';
    if (!gameScreen.classList.contains('hidden')) {
      showToast('通信が切れました。再接続中...', 'warn');
    }
  },
  onConnectError: () => {
    connPill.textContent = '接続エラー・再試行中...';
    connPill.className = 'conn-pill disconnected';
  },
  onRoomUpdated: (summary) => {
    handleRoomSummary(summary);
  },
  onGameState: (snapshot) => {
    handleGameSnapshot(snapshot);
  },
  onRoomClosed: () => {
    if (currentRoomCode) {
      resetToLobbyEntry('ルームが終了しました。新しく作成するか再参加してください');
    }
  },
  onRoomError: (message) => {
    showLobbyError(message);
  },
});

const joyZoneEl = el('joystick-zone');
const btnInteractEl = el('btn-interact');
const btnActionEl = el('btn-action');

const inputController = new InputController(
  {
    joyZone: joyZoneEl,
    joyBase: el('joystick-base'),
    joyKnob: el('joystick-knob'),
    btnInteract: btnInteractEl,
    btnAction: btnActionEl,
  },
  {
    onInputChange: (input) => network.sendInput(input),
    onInteract: () => network.sendInteract(),
    onActionTap: () => network.sendActionTap(),
  },
);

function blurActiveInputAndResetScroll(): void {
  const active = document.activeElement as HTMLElement | null;
  if (active && typeof active.blur === 'function' && active !== document.body) {
    active.blur();
  }
  window.scrollTo(0, 0);
}

function isGamePlayable(): boolean {
  return (
    !isPortraitBlocked &&
    !gameScreen.classList.contains('hidden') &&
    resultModal.classList.contains('hidden') &&
    latestSnapshot?.phase === 'playing'
  );
}

function scheduleCanvasResize(): void {
  if (!latestSnapshot || gameScreen.classList.contains('hidden')) return;
  if (window.visualViewport && window.visualViewport.scale > 1.05) return;

  if (resizeRafId === null) {
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = null;
      if (latestSnapshot && !gameScreen.classList.contains('hidden')) {
        renderer.resize(latestSnapshot.width, latestSnapshot.height);
      }
    });
  }
  if (resizeFollowupTimer) clearTimeout(resizeFollowupTimer);
  resizeFollowupTimer = setTimeout(() => {
    resizeFollowupTimer = null;
    if (latestSnapshot && !gameScreen.classList.contains('hidden')) {
      renderer.resize(latestSnapshot.width, latestSnapshot.height);
    }
  }, 180);
}

function syncOrientationState(): void {
  isPortraitBlocked = isPortraitMobileViewport(window.innerWidth, window.innerHeight);
  rotateOverlay.classList.toggle('hidden', !isPortraitBlocked);
  inputController.setEnabled(isGamePlayable());
  if (!isPortraitBlocked) {
    scheduleCanvasResize();
  }
}

function showLobbyError(msg: string | null): void {
  if (!msg) {
    lobbyError.classList.add('hidden');
    lobbyError.textContent = '';
    return;
  }
  lobbyError.textContent = msg;
  lobbyError.classList.remove('hidden');
}

function showToast(message: string, tone: 'success' | 'warn' | 'danger' | '' = ''): void {
  toastBanner.textContent = message;
  toastBanner.className = `toast-banner ${tone}`.trim();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastBanner.classList.add('hidden');
  }, 2200);
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function showLobbyView(): void {
  lobbyScreen.classList.remove('hidden');
  gameScreen.classList.add('hidden');
  resultModal.classList.add('hidden');
  inputController.setEnabled(false);
}

function resetToLobbyEntry(errorMessage?: string): void {
  currentRoomCode = null;
  selectedStageId = 'stage_1';
  isLocalHost = false;
  latestSnapshot = null;
  lastEventId = null;
  ordersHud.clear();
  hudRoom.textContent = '----';
  entryPanel.classList.remove('hidden');
  waitingPanel.classList.add('hidden');
  renderStageGuide('stage_1');
  showLobbyView();
  window.history.replaceState({}, '', window.location.pathname);
  if (errorMessage) {
    showLobbyError(errorMessage);
  }
}

function showGameView(): void {
  blurActiveInputAndResetScroll();
  lobbyScreen.classList.add('hidden');
  gameScreen.classList.remove('hidden');
  resultModal.classList.add('hidden');
  inputController.setEnabled(isGamePlayable());
  // Synchronous resize right after unhiding prevents a 1-frame zoomed/unscaled canvas flash
  if (latestSnapshot) {
    renderer.resize(latestSnapshot.width, latestSnapshot.height);
  }
  scheduleCanvasResize();
}

function handleRoomSummary(summary: RoomSummary): void {
  currentRoomCode = summary.roomCode;
  hudRoom.textContent = summary.roomCode;
  showLobbyError(null);

  entryPanel.classList.add('hidden');
  waitingPanel.classList.remove('hidden');
  displayRoomCode.textContent = summary.roomCode;
  shareUrlInput.value = buildShareUrl(summary.roomCode);

  const p1 = summary.members.find((m) => m.slot === 1);
  const p2 = summary.members.find((m) => m.slot === 2);
  const myId = network.getClientId();
  const amHost = summary.members.some((m) => m.id === myId && m.isHost);

  updateStageSelectionUI(summary.stageId, amHost);
  updateSlotCard(slot1El, p1, myId, 'プレイヤー1（赤シェフ）', '待機中...');
  updateSlotCard(slot2El, p2, myId, 'プレイヤー2（青シェフ）', '2人目を待っています...');

  const connectedCount = summary.members.filter((m) => m.connected).length;
  btnStartCoop.disabled = connectedCount < 2;
  btnStartSolo.classList.toggle('hidden', summary.members.length >= 2);

  if (summary.phase === 'lobby') {
    latestSnapshot = null;
    ordersHud.clear();
    showLobbyView();
  }
}

function updateSlotCard(
  card: HTMLElement,
  member: RoomSummary['members'][number] | undefined,
  myId: string | undefined,
  fallbackTitle: string,
  emptyStatus: string,
): void {
  const nameEl = card.querySelector('.slot-name')!;
  const statusEl = card.querySelector('.slot-status')!;

  if (member) {
    card.classList.add('joined');
    card.classList.remove('empty');
    nameEl.textContent = member.id === myId ? `${fallbackTitle} (あなた)` : fallbackTitle;
    if (!member.connected) {
      statusEl.textContent = '一時切断・再接続待ち...';
    } else {
      statusEl.textContent = member.isHost ? '参加済み・ホスト' : '参加済み';
    }
  } else {
    card.classList.remove('joined');
    card.classList.add('empty');
    nameEl.textContent = fallbackTitle;
    statusEl.textContent = emptyStatus;
  }
}

function handleGameSnapshot(snapshot: GameSnapshot): void {
  const wasHidden = gameScreen.classList.contains('hidden');
  latestSnapshot = snapshot;

  if (snapshot.phase === 'playing') {
    if (wasHidden || !resultModal.classList.contains('hidden')) {
      showGameView();
    } else {
      inputController.setEnabled(isGamePlayable());
    }
  } else if (snapshot.phase === 'finished' && snapshot.result) {
    if (wasHidden) {
      showGameView();
    }
    inputController.setEnabled(false);
    const r = snapshot.result;
    resultStageName.textContent = getStageById(snapshot.stageId).name;
    resultStars.textContent = '★'.repeat(r.stars) + '☆'.repeat(3 - r.stars);
    resultScore.textContent = String(r.score);
    resultServed.textContent = String(r.servedCount);
    resultMissed.textContent = String(r.missedCount);
    resultStreak.textContent = String(r.bestStreak);
    resultModal.classList.remove('hidden');
  }

  updateHud(snapshot);

  // Surface latest feedback toast
  const newest = snapshot.events[snapshot.events.length - 1];
  if (newest && newest.id !== lastEventId) {
    lastEventId = newest.id;
    const tone =
      newest.kind === 'serve_success'
        ? 'success'
        : newest.kind === 'burn_warning'
          ? 'warn'
          : newest.kind === 'burnt' || newest.kind === 'serve_fail' || newest.kind === 'order_expired'
            ? 'danger'
            : '';
    showToast(newest.message, tone);
  }
}

function updateHud(snapshot: GameSnapshot): void {
  hudRoom.textContent = snapshot.roomCode;
  hudScore.textContent = String(snapshot.score);
  hudServed.textContent = String(snapshot.servedCount);
  hudTimer.textContent = formatTimer(snapshot.timeRemaining);
  hudTimerChip.classList.toggle('low', snapshot.timeRemaining <= 30);

  ordersHud.update(snapshot.orders);
}

async function joinExistingRoom(code: string): Promise<void> {
  showLobbyError(null);
  btnJoinRoom.disabled = true;
  const res = await network.joinRoom(code);
  btnJoinRoom.disabled = false;
  if (!res.ok) {
    showLobbyError(res.error ?? 'ルームに参加できませんでした');
    return;
  }
  if (res.summary) {
    handleRoomSummary(res.summary);
  }
  if (res.snapshot) {
    handleGameSnapshot(res.snapshot);
  }
}

async function rejoinExistingRoom(code: string): Promise<void> {
  if (rejoinInFlight) return;
  rejoinInFlight = true;
  const wasInGame = !gameScreen.classList.contains('hidden');
  const res = await network.rejoinRoom(code);
  rejoinInFlight = false;

  if (!res.ok) {
    if (res.errorCode === 'TIMEOUT') {
      if (wasInGame) {
        showToast('再接続がタイムアウトしました。通信環境を確認してください', 'warn');
      } else {
        showLobbyError(res.error ?? '再接続がタイムアウトしました');
      }
      return;
    }
    resetToLobbyEntry(
      res.error
        ? `${res.error}（新しくルームを作成するか、もう一度参加してください）`
        : 'ルームが終了しました。新しく作成するか再参加してください',
    );
    return;
  }

  if (res.summary) {
    handleRoomSummary(res.summary);
  }
  if (res.snapshot) {
    handleGameSnapshot(res.snapshot);
  }
  if (wasInGame) {
    showToast('再接続しました', 'success');
  }
}

// ==================== UI Event Bindings ====================

btnCreateRoom.addEventListener('click', async () => {
  void tryLockLandscape();
  showLobbyError(null);
  btnCreateRoom.disabled = true;
  const res = await network.createRoom();
  btnCreateRoom.disabled = false;
  if (!res.ok) {
    showLobbyError(res.error ?? 'ルームを作成できませんでした');
    return;
  }
  if (res.summary) {
    handleRoomSummary(res.summary);
  }
});

joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  blurActiveInputAndResetScroll();
  void tryLockLandscape();
  const code = inputRoomCode.value.replace(/\D/g, '').slice(0, 4);
  if (code.length !== 4) {
    showLobbyError('4桁の数字コードを入力してください');
    return;
  }
  void joinExistingRoom(code);
});

inputRoomCode.addEventListener('input', () => {
  inputRoomCode.value = inputRoomCode.value.replace(/\D/g, '').slice(0, 4);
});

btnCopyLink.addEventListener('click', async () => {
  if (!currentRoomCode) return;
  const url = buildShareUrl(currentRoomCode);
  const ok = await copyTextWithFallback(url);
  copyFeedback.textContent = ok
    ? '共有リンクをコピーしました！2台目のスマホで開いてください'
    : 'URL欄を選択してコピーしてください';
  setTimeout(() => {
    copyFeedback.textContent = '';
  }, 3000);
});

btnStartCoop.addEventListener('click', async () => {
  void tryLockLandscape();
  showLobbyError(null);
  const res = await network.startGame(false);
  if (!res.ok) {
    showLobbyError(res.error ?? 'ゲームを開始できませんでした');
  }
});

btnStartSolo.addEventListener('click', async () => {
  void tryLockLandscape();
  showLobbyError(null);
  const res = await network.startGame(true);
  if (!res.ok) {
    showLobbyError(res.error ?? '練習モードを開始できませんでした');
  }
});

btnLeaveRoom.addEventListener('click', () => {
  network.leaveRoom();
  resetToLobbyEntry();
});

btnRematch.addEventListener('click', async () => {
  void tryLockLandscape();
  const res = await network.rematch();
  if (!res.ok) {
    showToast(res.error ?? '再戦を開始できませんでした', 'danger');
  }
});

btnBackLobby.addEventListener('click', async () => {
  const res = await network.returnToLobby();
  if (!res.ok) {
    showToast(res.error ?? 'ロビーに戻れませんでした', 'danger');
  }
});

// ==================== Mobile / iOS Safari Zoom & Gesture Protection ====================

const preventGesture = (e: Event) => {
  e.preventDefault();
};
document.addEventListener('gesturestart', preventGesture, { passive: false });
document.addEventListener('gesturechange', preventGesture, { passive: false });
document.addEventListener('gestureend', preventGesture, { passive: false });

function isGameControlTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  return (
    joyZoneEl.contains(target) || btnInteractEl.contains(target) || btnActionEl.contains(target)
  );
}

let lastGameTouchEndMs = 0;

// Prevent accidental multi-touch pinch zoom outside the joystick & action buttons
// while preserving simultaneous 2-thumb joystick + action button play.
gameScreen.addEventListener(
  'touchstart',
  (e) => {
    if (e.touches.length <= 1) return;
    const allChangedAreControls = Array.from(e.changedTouches).every((t) =>
      isGameControlTarget(t.target),
    );
    if (!allChangedAreControls) {
      e.preventDefault();
    }
  },
  { passive: false },
);

// Prevent pinch zoom & rubber-band viewport scroll during gameplay without blocking PointerEvents
gameScreen.addEventListener(
  'touchmove',
  (e) => {
    e.preventDefault();
  },
  { passive: false },
);

// Prevent iOS Safari double-tap zoom on rapid tapping (e.g. Chop / Wash button)
gameScreen.addEventListener(
  'touchend',
  (e) => {
    const now = Date.now();
    if (e.touches.length === 0 && now - lastGameTouchEndMs <= 300) {
      e.preventDefault();
    }
    lastGameTouchEndMs = now;
  },
  { passive: false },
);

window.addEventListener('resize', syncOrientationState);
window.addEventListener('orientationchange', syncOrientationState);
window.visualViewport?.addEventListener('resize', syncOrientationState);

if (typeof ResizeObserver !== 'undefined') {
  const shellObserver = new ResizeObserver(() => {
    scheduleCanvasResize();
  });
  shellObserver.observe(canvasShell);
}

// Initial orientation evaluation
syncOrientationState();

// PWA install helper & safe Service Worker registration
new PwaInstallController({
  installBtn: el<HTMLButtonElement>('btn-pwa-install'),
  guidePanel: el<HTMLElement>('pwa-install-guide'),
  guideText: el<HTMLElement>('pwa-guide-text'),
  closeBtn: el<HTMLButtonElement>('btn-pwa-guide-close'),
});
void registerServiceWorker();

// 60fps render loop
function renderLoop(nowMs: number): void {
  if (latestSnapshot && !gameScreen.classList.contains('hidden')) {
    renderer.render(latestSnapshot, network.getClientId(), nowMs);
  }
  requestAnimationFrame(renderLoop);
}
requestAnimationFrame(renderLoop);
