import './styles.css';
import { getRecipeById } from '../shared/recipes.js';
import type { GameSnapshot, RoomSummary } from '../shared/types.js';
import { InputController } from './input.js';
import {
  buildShareUrl,
  copyTextWithFallback,
  getRoomCodeFromUrl,
  NetworkClient,
} from './network.js';
import { isPortraitMobileViewport, tryLockLandscape } from './orientation.js';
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

let currentRoomCode: string | null = null;
let latestSnapshot: GameSnapshot | null = null;
let lastEventId: string | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let resizeFollowupTimer: ReturnType<typeof setTimeout> | null = null;
let autoJoinAttempted = false;
let isPortraitBlocked = false;

const network = new NetworkClient({
  onConnect: () => {
    connPill.textContent = 'オンライン接続済み';
    connPill.className = 'conn-pill connected';

    // Auto-join if ?room=XXXX is present in URL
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
  },
  onRoomUpdated: (summary) => {
    handleRoomSummary(summary);
  },
  onGameState: (snapshot) => {
    handleGameSnapshot(snapshot);
  },
  onRoomError: (message) => {
    showLobbyError(message);
  },
});

const inputController = new InputController(
  {
    joyZone: el('joystick-zone'),
    joyBase: el('joystick-base'),
    joyKnob: el('joystick-knob'),
    btnInteract: el('btn-interact'),
    btnAction: el('btn-action'),
  },
  {
    onInputChange: (input) => network.sendInput(input),
    onInteract: () => network.sendInteract(),
    onActionTap: () => network.sendActionTap(),
  },
);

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
  const { width, height } = latestSnapshot;
  requestAnimationFrame(() => {
    if (!gameScreen.classList.contains('hidden')) {
      renderer.resize(width, height);
    }
  });
  if (resizeFollowupTimer) clearTimeout(resizeFollowupTimer);
  resizeFollowupTimer = setTimeout(() => {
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

function showGameView(): void {
  lobbyScreen.classList.add('hidden');
  gameScreen.classList.remove('hidden');
  resultModal.classList.add('hidden');
  inputController.setEnabled(isGamePlayable());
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
  const myId = network.getSocketId();

  updateSlotCard(slot1El, p1, myId, 'プレイヤー1（赤シェフ）', '待機中...');
  updateSlotCard(slot2El, p2, myId, 'プレイヤー2（青シェフ）', '2人目を待っています...');

  btnStartCoop.disabled = summary.members.length < 2;
  btnStartSolo.classList.toggle('hidden', summary.members.length >= 2);

  if (summary.phase === 'lobby') {
    latestSnapshot = null;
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
    statusEl.textContent = member.isHost ? '参加済み・ホスト' : '参加済み';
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
    }
  } else if (snapshot.phase === 'finished' && snapshot.result) {
    inputController.setEnabled(false);
    const r = snapshot.result;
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

  ordersBar.innerHTML = '';
  for (const order of snapshot.orders) {
    const recipe = getRecipeById(order.recipeId);
    if (!recipe) continue;

    const ratio = Math.max(0, Math.min(1, order.timeRemaining / Math.max(1, order.timeLimit)));
    const barColor = ratio > 0.5 ? '#22c55e' : ratio > 0.25 ? '#f59e0b' : '#ef4444';

    const card = document.createElement('div');
    card.className = `order-card${ratio <= 0.25 ? ' urgent' : ''}`;

    const header = document.createElement('div');
    header.className = 'order-header';
    const title = document.createElement('span');
    title.className = 'order-title';
    title.textContent = recipe.shortName;
    const sec = document.createElement('span');
    sec.className = 'order-time-sec';
    sec.textContent = `${Math.ceil(order.timeRemaining)}s`;
    header.append(title, sec);

    const ingList = document.createElement('div');
    ingList.className = 'order-ingredients';
    for (const req of recipe.requirements) {
      const badge = document.createElement('span');
      badge.className = 'ing-badge';
      const dot = document.createElement('span');
      dot.className = `ing-dot ${req.ingredient}`;
      badge.append(dot, document.createTextNode(req.label));
      ingList.append(badge);
    }

    const track = document.createElement('div');
    track.className = 'order-bar-track';
    const fill = document.createElement('div');
    fill.className = 'order-bar-fill';
    fill.style.width = `${Math.round(ratio * 100)}%`;
    fill.style.background = barColor;
    track.append(fill);

    card.append(header, ingList, track);
    ordersBar.append(card);
  }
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
  currentRoomCode = null;
  latestSnapshot = null;
  hudRoom.textContent = '----';
  entryPanel.classList.remove('hidden');
  waitingPanel.classList.add('hidden');
  window.history.replaceState({}, '', window.location.pathname);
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

// Prevent pinch zoom & double-tap zoom on iOS Safari
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('gesturechange', (e) => e.preventDefault());

window.addEventListener('resize', syncOrientationState);
window.addEventListener('orientationchange', syncOrientationState);
window.visualViewport?.addEventListener('resize', syncOrientationState);

// Initial orientation evaluation
syncOrientationState();

// 60fps render loop
function renderLoop(nowMs: number): void {
  if (latestSnapshot && !gameScreen.classList.contains('hidden')) {
    renderer.render(latestSnapshot, network.getSocketId(), nowMs);
  }
  requestAnimationFrame(renderLoop);
}
requestAnimationFrame(renderLoop);
