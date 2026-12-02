import { io, type Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  RoomJoinAck,
  ServerToClientEvents,
  SimpleAck,
} from '../shared/protocol.js';
import type { GameSnapshot, PlayerInput, RoomSummary } from '../shared/types.js';

export interface NetworkCallbacks {
  onConnect: () => void;
  onDisconnect: () => void;
  onRoomUpdated: (summary: RoomSummary) => void;
  onGameState: (snapshot: GameSnapshot) => void;
  onRoomError: (message: string) => void;
}

export class NetworkClient {
  private socket: Socket<ServerToClientEvents, ClientToServerEvents>;

  constructor(callbacks: NetworkCallbacks) {
    this.socket = io({
      transports: ['websocket', 'polling'],
    });

    this.socket.on('connect', () => callbacks.onConnect());
    this.socket.on('disconnect', () => callbacks.onDisconnect());
    this.socket.on('room:updated', (summary) => callbacks.onRoomUpdated(summary));
    this.socket.on('game:state', (snapshot) => callbacks.onGameState(snapshot));
    this.socket.on('room:error', (payload) => callbacks.onRoomError(payload.message));
  }

  getSocketId(): string | undefined {
    return this.socket.id;
  }

  isConnected(): boolean {
    return this.socket.connected;
  }

  createRoom(name?: string): Promise<RoomJoinAck> {
    return new Promise((resolve) => {
      this.socket.emit('room:create', { name }, (ack) => resolve(ack));
    });
  }

  joinRoom(roomCode: string, name?: string): Promise<RoomJoinAck> {
    return new Promise((resolve) => {
      this.socket.emit('room:join', { roomCode, name }, (ack) => resolve(ack));
    });
  }

  startGame(solo = false): Promise<SimpleAck> {
    return new Promise((resolve) => {
      this.socket.emit('room:start', { solo }, (ack) => resolve(ack));
    });
  }

  rematch(): Promise<SimpleAck> {
    return new Promise((resolve) => {
      this.socket.emit('room:rematch', (ack) => resolve(ack));
    });
  }

  returnToLobby(): Promise<SimpleAck> {
    return new Promise((resolve) => {
      this.socket.emit('room:return_lobby', (ack) => resolve(ack));
    });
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
  document.body.removeChild(textarea);
  return ok;
}
