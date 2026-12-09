import { io, type Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  RoomJoinAck,
  ServerToClientEvents,
  SimpleAck,
} from '../shared/protocol.js';
import type { GameSnapshot, PlayerInput, RoomSummary } from '../shared/types.js';

const CLIENT_ID_STORAGE_KEY = 'pocket_kitchen_client_id';
const DEFAULT_ACK_TIMEOUT_MS = 8000;

let fallbackClientId: string | null = null;

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getOrCreateClientId(): string {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const existing = window.sessionStorage.getItem(CLIENT_ID_STORAGE_KEY);
      if (existing && existing.trim().length > 0) {
        return existing;
      }
      const created = generateUuid();
      window.sessionStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
      return created;
    }
  } catch {
    // Fallback to in-memory UUID when sessionStorage is blocked (e.g. private mode / sandboxed webview)
  }
  if (!fallbackClientId) {
    fallbackClientId = generateUuid();
  }
  return fallbackClientId;
}

export interface NetworkCallbacks {
  onConnect: () => void;
  onDisconnect: () => void;
  onConnectError?: (err: Error) => void;
  onRoomUpdated: (summary: RoomSummary) => void;
  onGameState: (snapshot: GameSnapshot) => void;
  onRoomError: (message: string) => void;
}

export class NetworkClient {
  private socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  private clientId: string;

  constructor(callbacks: NetworkCallbacks) {
    this.clientId = getOrCreateClientId();
    // Use Socket.IO default polling-first upgrade for resilience on Render & mobile networks
    this.socket = io({
      transports: ['polling', 'websocket'],
    });

    this.socket.on('connect', () => callbacks.onConnect());
    this.socket.on('disconnect', () => callbacks.onDisconnect());
    this.socket.on('connect_error', (err) => callbacks.onConnectError?.(err));
    this.socket.on('room:updated', (summary) => callbacks.onRoomUpdated(summary));
    this.socket.on('game:state', (snapshot) => callbacks.onGameState(snapshot));
    this.socket.on('room:error', (payload) => callbacks.onRoomError(payload.message));
  }

  getClientId(): string {
    return this.clientId;
  }

  getSocketId(): string | undefined {
    return this.socket.id;
  }

  isConnected(): boolean {
    return this.socket.connected;
  }

  private emitWithAck<T>(
    invoke: (ack: (res: T) => void) => void,
    timeoutValue: T,
    timeoutMs = DEFAULT_ACK_TIMEOUT_MS,
  ): Promise<T> {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(timeoutValue);
      }, timeoutMs);

      invoke((ack) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ack);
      });
    });
  }

  createRoom(name?: string): Promise<RoomJoinAck> {
    return this.emitWithAck<RoomJoinAck>(
      (ack) => this.socket.emit('room:create', { name, clientId: this.clientId }, ack),
      {
        ok: false,
        error: 'サーバー応答がタイムアウトしました。通信環境を確認して再試行してください',
        errorCode: 'TIMEOUT',
      },
    );
  }

  joinRoom(roomCode: string, name?: string): Promise<RoomJoinAck> {
    return this.emitWithAck<RoomJoinAck>(
      (ack) => this.socket.emit('room:join', { roomCode, name, clientId: this.clientId }, ack),
      {
        ok: false,
        error: 'サーバー応答がタイムアウトしました。もう一度お試しください',
        errorCode: 'TIMEOUT',
      },
    );
  }

  rejoinRoom(roomCode: string, name?: string): Promise<RoomJoinAck> {
    return this.emitWithAck<RoomJoinAck>(
      (ack) => this.socket.emit('room:rejoin', { roomCode, name, clientId: this.clientId }, ack),
      {
        ok: false,
        error: '再接続がタイムアウトしました',
        errorCode: 'TIMEOUT',
      },
    );
  }

  selectStage(stageId: string): Promise<SimpleAck> {
    return this.emitWithAck<SimpleAck>(
      (ack) => this.socket.emit('room:selectStage', { stageId }, ack),
      {
        ok: false,
        error: 'ステージ変更リクエストがタイムアウトしました',
        errorCode: 'TIMEOUT',
      },
    );
  }

  startGame(solo = false): Promise<SimpleAck> {
    return this.emitWithAck<SimpleAck>(
      (ack) => this.socket.emit('room:start', { solo }, ack),
      {
        ok: false,
        error: '開始リクエストがタイムアウトしました',
        errorCode: 'TIMEOUT',
      },
    );
  }

  rematch(): Promise<SimpleAck> {
    return this.emitWithAck<SimpleAck>(
      (ack) => this.socket.emit('room:rematch', ack),
      {
        ok: false,
        error: '再戦リクエストがタイムアウトしました',
        errorCode: 'TIMEOUT',
      },
    );
  }

  returnToLobby(): Promise<SimpleAck> {
    return this.emitWithAck<SimpleAck>(
      (ack) => this.socket.emit('room:return_lobby', ack),
      {
        ok: false,
        error: 'ロビー復帰リクエストがタイムアウトしました',
        errorCode: 'TIMEOUT',
      },
    );
  }

  leaveRoom(): void {
    this.socket.emit('room:leave');
  }

  sendInput(input: PlayerInput): void {
    this.socket.emit('player:input', input);
  }

  sendInteract(): void {
    this.socket.emit('player:interact');
  }

  sendActionTap(): void {
    this.socket.emit('player:action_tap');
  }
}

export function getRoomCodeFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('room');
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  return digits.length === 4 ? digits : null;
}

export function buildShareUrl(roomCode: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('room', roomCode);
  return url.toString();
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy copy
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.fontSize = '16px'; // Prevent iOS Safari auto-zoom on focus
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  textarea.blur();
  document.body.removeChild(textarea);
  return ok;
}
