import type {
  ClientWsMessage,
  CreateRoomResponse,
  GameOverPayload,
  RoomClosedPayload,
  RoomJoinAck,
  ServerWsMessage,
  SimpleAck,
} from '../shared/protocol.js';
import type { GameSnapshot, PlayerInput, RoomSummary } from '../shared/types.js';

const CLIENT_ID_STORAGE_KEY = 'pocket_kitchen_client_id';
const DEFAULT_ACK_TIMEOUT_MS = 8000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000;
const DEFAULT_PONG_TIMEOUT_MS = 10_000;
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 8000;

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

export function buildRoomWebSocketUrl(
  roomCode: string,
  locationLike?: { protocol: string; host: string },
): string {
  const loc =
    locationLike ??
    (typeof window !== 'undefined'
      ? window.location
      : { protocol: 'http:', host: '127.0.0.1:8787' });
  const wsProtocol = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProtocol}//${loc.host}/api/ws/${roomCode}`;
}

export interface NetworkCallbacks {
  onConnect: () => void;
  onDisconnect: () => void;
  onConnectError?: (err: Error) => void;
  onRoomUpdated: (summary: RoomSummary) => void;
  onGameState: (snapshot: GameSnapshot) => void;
  onGameOver?: (payload: GameOverPayload) => void;
  onRoomClosed?: (payload: RoomClosedPayload) => void;
  onRoomError: (message: string) => void;
}

export interface NetworkClientOptions {
  clientId?: string;
  baseUrl?: string;
  ackTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  pongTimeoutMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  skipInitialHealthCheck?: boolean;
  fetchFn?: typeof fetch;
  webSocketFactory?: (url: string) => WebSocket;
}

interface PendingRequest {
  resolve: (data: RoomJoinAck | SimpleAck) => void;
  timer: ReturnType<typeof setTimeout>;
  timeoutValue: RoomJoinAck | SimpleAck;
}

export class NetworkClient {
  private callbacks: NetworkCallbacks;
  private clientId: string;
  private ws: WebSocket | null = null;
  private activeRoomCode: string | null = null;
  private shouldReconnect = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private healthRetryTimer: ReturnType<typeof setTimeout> | null = null;

  private reqCounter = 0;
  private pendingRequests = new Map<string, PendingRequest>();
  private disposed = false;

  private baseUrl?: string;
  private ackTimeoutMs: number;
  private heartbeatIntervalMs: number;
  private pongTimeoutMs: number;
  private reconnectBaseMs: number;
  private reconnectMaxMs: number;
  private fetchFn: typeof fetch;
  private webSocketFactory: (url: string) => WebSocket;

  private handleOnlineBound = () => {
    if (this.shouldReconnect && this.activeRoomCode && !this.isConnected()) {
      this.clearReconnectTimer();
      this.reconnectAttempt = 0;
      void this.attemptReconnect();
    }
  };

  constructor(callbacks: NetworkCallbacks, options: NetworkClientOptions = {}) {
    this.callbacks = callbacks;
    this.clientId = options.clientId ?? getOrCreateClientId();
    this.baseUrl = options.baseUrl;
    this.ackTimeoutMs = options.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.pongTimeoutMs = options.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS;
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.webSocketFactory = options.webSocketFactory ?? ((url) => new WebSocket(url));

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', this.handleOnlineBound);
    }

    if (!options.skipInitialHealthCheck) {
      void this.checkServerHealth();
    }
  }

  getClientId(): string {
    return this.clientId;
  }

  getSocketId(): string | undefined {
    return this.activeRoomCode ? `${this.activeRoomCode}:${this.clientId}` : undefined;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private resolveHttpUrl(path: string): string {
    if (this.baseUrl) {
      return `${this.baseUrl.replace(/\/$/, '')}${path}`;
    }
    return path;
  }

  private resolveWsUrl(roomCode: string): string {
    if (this.baseUrl) {
      const parsed = new URL(this.baseUrl);
      return buildRoomWebSocketUrl(roomCode, parsed);
    }
    return buildRoomWebSocketUrl(roomCode);
  }

  private async checkServerHealth(): Promise<void> {
    if (this.disposed) return;
    try {
      const res = await this.fetchFn(this.resolveHttpUrl('/api/health'), {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error(`Health check failed (${res.status})`);
      }
      if (!this.disposed && !this.activeRoomCode) {
        this.callbacks.onConnect();
      }
    } catch (err) {
      if (this.disposed || this.activeRoomCode) return;
      const error = err instanceof Error ? err : new Error('Server connection error');
      this.callbacks.onConnectError?.(error);
      this.healthRetryTimer = setTimeout(() => {
        this.healthRetryTimer = null;
        void this.checkServerHealth();
      }, 2000);
    }
  }

  private nextReqId(): string {
    this.reqCounter += 1;
    return `req_${this.reqCounter}_${Date.now().toString(36)}`;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private startHeartbeat(socket: WebSocket): void {
    this.clearHeartbeat();
    if (this.heartbeatIntervalMs <= 0) return;

    this.heartbeatTimer = setInterval(() => {
      if (this.ws !== socket || socket.readyState !== WebSocket.OPEN) {
        this.clearHeartbeat();
        return;
      }
      try {
        const pingMsg: ClientWsMessage = { type: 'ping', ts: Date.now() };
        socket.send(JSON.stringify(pingMsg));
      } catch {
        socket.close(4000, 'Ping send failed');
        return;
      }

      if (this.pongTimer) clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => {
        this.pongTimer = null;
        if (this.ws === socket && socket.readyState === WebSocket.OPEN) {
          socket.close(4000, 'Heartbeat timeout');
        }
      }, this.pongTimeoutMs);
    }, this.heartbeatIntervalMs);
  }

  private resetPongWatchdog(): void {
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private flushPendingRequestsAsTimeout(): void {
    for (const [reqId, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timer);
      this.pendingRequests.delete(reqId);
      pending.resolve(pending.timeoutValue);
    }
  }

  private closeCurrentSocket(suppressEvents = true): void {
    this.clearHeartbeat();
    const prev = this.ws;
    this.ws = null;
    if (!prev) return;

    if (suppressEvents) {
      prev.onopen = null;
      prev.onmessage = null;
      prev.onerror = null;
      prev.onclose = null;
    }
    try {
      if (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING) {
        prev.close(1000, 'Client disconnect');
      }
    } catch {
      // Ignore close errors
    }
  }

  private openSocket(roomCode: string, notifyConnectOnOpen: boolean): Promise<WebSocket> {
    this.clearReconnectTimer();
    this.closeCurrentSocket(true);

    const url = this.resolveWsUrl(roomCode);
    const socket = this.webSocketFactory(url);
    this.ws = socket;

    return new Promise<WebSocket>((resolve, reject) => {
      let settled = false;
      const openTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (this.ws === socket) {
          this.closeCurrentSocket(true);
        }
        reject(new Error('WebSocket connection timeout'));
      }, this.ackTimeoutMs);

      socket.onopen = () => {
        if (this.ws !== socket) {
          socket.close(1000, 'Superseded');
          return;
        }
        if (!settled) {
          settled = true;
          clearTimeout(openTimer);
          resolve(socket);
        }
        this.reconnectAttempt = 0;
        this.startHeartbeat(socket);
        if (notifyConnectOnOpen) {
          this.callbacks.onConnect();
        }
      };

      socket.onmessage = (event) => {
        if (this.ws !== socket) return;
        this.handleSocketMessage(event.data);
      };

      socket.onerror = () => {
        if (this.ws !== socket) return;
        const err = new Error('WebSocket connection error');
        if (!settled) {
          settled = true;
          clearTimeout(openTimer);
          reject(err);
        }
        this.callbacks.onConnectError?.(err);
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.ws = null;
        this.clearHeartbeat();
        this.flushPendingRequestsAsTimeout();

        if (!settled) {
          settled = true;
          clearTimeout(openTimer);
          reject(new Error('WebSocket closed before opening'));
        }

        if (this.shouldReconnect && this.activeRoomCode && !this.disposed) {
          this.callbacks.onDisconnect();
          this.scheduleReconnect();
        }
      };
    });
  }

  private scheduleReconnect(): void {
    if (this.disposed || !this.shouldReconnect || !this.activeRoomCode) return;
    this.clearReconnectTimer();

    const expDelay = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * Math.pow(2, this.reconnectAttempt),
    );
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.attemptReconnect();
    }, expDelay);
  }

  private async attemptReconnect(): Promise<void> {
    if (this.disposed || !this.shouldReconnect || !this.activeRoomCode) return;
    const roomCode = this.activeRoomCode;
    try {
      await this.openSocket(roomCode, true);
    } catch {
      // onclose or catch will schedule next backoff attempt
      if (this.shouldReconnect && this.activeRoomCode && !this.disposed && !this.reconnectTimer) {
        this.scheduleReconnect();
      }
    }
  }

  private handleSocketMessage(raw: unknown): void {
    this.resetPongWatchdog();

    if (typeof raw !== 'string') return;
    let msg: ServerWsMessage;
    try {
      msg = JSON.parse(raw) as ServerWsMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'pong':
        return;
      case 'ack': {
        const pending = this.pendingRequests.get(msg.reqId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingRequests.delete(msg.reqId);
          pending.resolve(msg.data);
        }
        return;
      }
      case 'room:updated':
        this.callbacks.onRoomUpdated(msg.payload);
        return;
      case 'game:state':
        this.callbacks.onGameState(msg.payload);
        return;
      case 'game:over':
        this.callbacks.onGameOver?.(msg.payload);
        return;
      case 'room:closed':
        this.shouldReconnect = false;
        this.activeRoomCode = null;
        this.clearReconnectTimer();
        this.closeCurrentSocket(true);
        this.callbacks.onRoomClosed?.(msg.payload);
        return;
      case 'room:error':
        this.callbacks.onRoomError(msg.payload.message);
        return;
    }
  }

  private sendRaw(msg: ClientWsMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private sendWithAck<T extends RoomJoinAck | SimpleAck>(
    buildMessage: (reqId: string) => ClientWsMessage,
    timeoutValue: T,
    timeoutMs = this.ackTimeoutMs,
  ): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve(timeoutValue);
    }

    const reqId = this.nextReqId();
    return new Promise<T>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(reqId);
        resolve(timeoutValue);
      }, timeoutMs);

      this.pendingRequests.set(reqId, {
        resolve: (data) => resolve(data as T),
        timer,
        timeoutValue,
      });

      const ok = this.sendRaw(buildMessage(reqId));
      if (!ok) {
        clearTimeout(timer);
        this.pendingRequests.delete(reqId);
        resolve(timeoutValue);
      }
    });
  }

  async createRoom(name?: string): Promise<RoomJoinAck> {
    const timeoutAck: RoomJoinAck = {
      ok: false,
      error: 'サーバー応答がタイムアウトしました。通信環境を確認して再試行してください',
      errorCode: 'TIMEOUT',
    };

    let roomCode: string | undefined;
    try {
      const controller = new AbortController();
      const fetchTimer = setTimeout(() => controller.abort(), this.ackTimeoutMs);
      let res: Response;
      try {
        res = await this.fetchFn(this.resolveHttpUrl('/api/rooms'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(fetchTimer);
      }

      const data = (await res.json()) as CreateRoomResponse;
      if (!res.ok || !data.ok || !data.roomCode) {
        return {
          ok: false,
          error: data.error ?? 'ルームの作成に失敗しました',
          errorCode: data.errorCode ?? 'UNKNOWN',
        };
      }
      roomCode = data.roomCode;
    } catch {
      return timeoutAck;
    }

    this.shouldReconnect = false;
    this.activeRoomCode = null;
    try {
      await this.openSocket(roomCode, false);
    } catch {
      return timeoutAck;
    }

    const ack = await this.sendWithAck<RoomJoinAck>(
      (reqId) => ({
        type: 'room:create',
        reqId,
        payload: { name, clientId: this.clientId },
      }),
      timeoutAck,
    );

    if (ack.ok && ack.roomCode) {
      this.activeRoomCode = ack.roomCode;
      this.shouldReconnect = true;
    } else {
      this.shouldReconnect = false;
      this.activeRoomCode = null;
      this.closeCurrentSocket(true);
    }
    return ack;
  }

  async joinRoom(roomCode: string, name?: string): Promise<RoomJoinAck> {
    const normalized = roomCode.replace(/\D/g, '').slice(0, 4);
    if (normalized.length !== 4) {
      return {
        ok: false,
        error: '4桁のルームコードを入力してください',
        errorCode: 'INVALID_CODE',
      };
    }

    const timeoutAck: RoomJoinAck = {
      ok: false,
      error: 'サーバー応答がタイムアウトしました。もう一度お試しください',
      errorCode: 'TIMEOUT',
    };

    this.shouldReconnect = false;
    this.activeRoomCode = null;
    try {
      await this.openSocket(normalized, false);
    } catch {
      return timeoutAck;
    }

    const ack = await this.sendWithAck<RoomJoinAck>(
      (reqId) => ({
        type: 'room:join',
        reqId,
        payload: { roomCode: normalized, name, clientId: this.clientId },
      }),
      timeoutAck,
    );

    if (ack.ok && ack.roomCode) {
      this.activeRoomCode = ack.roomCode;
      this.shouldReconnect = true;
    } else {
      this.shouldReconnect = false;
      this.activeRoomCode = null;
      this.closeCurrentSocket(true);
    }
    return ack;
  }

  async rejoinRoom(roomCode: string, name?: string): Promise<RoomJoinAck> {
    const normalized = roomCode.replace(/\D/g, '').slice(0, 4);
    if (normalized.length !== 4) {
      return {
        ok: false,
        error: '4桁のルームコードを入力してください',
        errorCode: 'INVALID_CODE',
      };
    }

    const timeoutAck: RoomJoinAck = {
      ok: false,
      error: '再接続がタイムアウトしました',
      errorCode: 'TIMEOUT',
    };

    // Ensure WebSocket is open for this room before sending room:rejoin
    if (!this.isConnected() || this.activeRoomCode !== normalized) {
      this.activeRoomCode = normalized;
      this.shouldReconnect = true;
      try {
        await this.openSocket(normalized, false);
      } catch {
        return timeoutAck;
      }
    }

    const ack = await this.sendWithAck<RoomJoinAck>(
      (reqId) => ({
        type: 'room:rejoin',
        reqId,
        payload: { roomCode: normalized, name, clientId: this.clientId },
      }),
      timeoutAck,
    );

    if (ack.ok && ack.roomCode) {
      this.activeRoomCode = ack.roomCode;
      this.shouldReconnect = true;
    } else if (ack.errorCode !== 'TIMEOUT') {
      this.shouldReconnect = false;
      this.activeRoomCode = null;
      this.clearReconnectTimer();
      this.closeCurrentSocket(true);
    }
    return ack;
  }

  selectStage(stageId: string): Promise<SimpleAck> {
    return this.sendWithAck<SimpleAck>(
      (reqId) => ({
        type: 'room:selectStage',
        reqId,
        payload: { stageId },
      }),
      {
        ok: false,
        error: 'ステージ変更リクエストがタイムアウトしました',
        errorCode: 'TIMEOUT',
      },
    );
  }

  startGame(solo = false): Promise<SimpleAck> {
    return this.sendWithAck<SimpleAck>(
      (reqId) => ({
        type: 'room:start',
        reqId,
        payload: { solo },
      }),
      {
        ok: false,
        error: '開始リクエストがタイムアウトしました',
        errorCode: 'TIMEOUT',
      },
    );
  }

  rematch(): Promise<SimpleAck> {
    return this.sendWithAck<SimpleAck>(
      (reqId) => ({
        type: 'room:rematch',
        reqId,
      }),
      {
        ok: false,
        error: '再戦リクエストがタイムアウトしました',
        errorCode: 'TIMEOUT',
      },
    );
  }

  returnToLobby(): Promise<SimpleAck> {
    return this.sendWithAck<SimpleAck>(
      (reqId) => ({
        type: 'room:return_lobby',
        reqId,
      }),
      {
        ok: false,
        error: 'ロビー復帰リクエストがタイムアウトしました',
        errorCode: 'TIMEOUT',
      },
    );
  }

  leaveRoom(): void {
    this.shouldReconnect = false;
    this.activeRoomCode = null;
    this.clearReconnectTimer();
    this.sendRaw({ type: 'room:leave' });
    this.flushPendingRequestsAsTimeout();
    this.closeCurrentSocket(true);
  }

  sendInput(input: PlayerInput): void {
    this.sendRaw({ type: 'player:input', payload: input });
  }

  sendInteract(): void {
    this.sendRaw({ type: 'player:interact' });
  }

  sendActionTap(): void {
    this.sendRaw({ type: 'player:action_tap' });
  }

  dispose(): void {
    this.disposed = true;
    this.shouldReconnect = false;
    this.activeRoomCode = null;
    this.clearReconnectTimer();
    if (this.healthRetryTimer) {
      clearTimeout(this.healthRetryTimer);
      this.healthRetryTimer = null;
    }
    this.flushPendingRequestsAsTimeout();
    this.closeCurrentSocket(true);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this.handleOnlineBound);
    }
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
