import type {
  GameOverPayload,
  RoomClosedPayload,
  RoomErrorCode,
  RoomJoinAck,
  ServerWsMessage,
  SimpleAck,
} from '../shared/protocol.js';
import { isValidStageId } from '../shared/stages.js';
import type {
  GamePhase,
  GameSnapshot,
  PlayerInput,
  PlayerSlot,
  RoomMemberInfo,
  RoomSummary,
} from '../shared/types.js';
import { GameEngine } from './gameEngine.js';

const PLAYER_COLORS: Record<PlayerSlot, string> = {
  1: '#ef4444',
  2: '#3b82f6',
};

const DEFAULT_NAMES: Record<PlayerSlot, string> = {
  1: 'シェフ1',
  2: 'シェフ2',
};

export const SESSION_LOBBY_GRACE_MS = 90_000;
export const SESSION_PLAYING_GRACE_MS = 60_000;
export const SESSION_RESERVATION_TTL_MS = 60_000;

export interface RoomConnection {
  id: string;
  send: (data: string) => void;
  close?: (code?: number, reason?: string) => void;
}

export interface RoomSessionOptions {
  roomCode: string;
  tickRateHz?: number;
  matchDurationSec?: number;
  lobbyGraceMs?: number;
  playingGraceMs?: number;
  reservationTtlMs?: number;
  rng?: () => number;
  now?: () => number;
}

export function normalizeRoomCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 4);
}

/**
 * Pure single-room authoritative session designed for 1-room = 1-Durable Object.
 * Manages WebSocket connections, JSON protocol dispatch, 20Hz game loop,
 * persistent clientId disconnect grace periods, stage selection, and rematch.
 */
export class RoomSession {
  private roomCode: string;
  private stageId = 'stage_1';
  private phase: GamePhase = 'lobby';
  private soloMode = false;
  private hostId: string | null = null;
  private members = new Map<string, RoomMemberInfo>();
  private disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private connections = new Map<string, RoomConnection>();
  private connToPlayer = new Map<string, string>();
  private playerToConn = new Map<string, string>();

  private engine: GameEngine | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  private reserved = false;
  private reservationTimer: ReturnType<typeof setTimeout> | null = null;

  private tickRateHz: number;
  private matchDurationSec?: number;
  private lobbyGraceMs: number;
  private playingGraceMs: number;
  private reservationTtlMs: number;
  private rng: () => number;
  private now: () => number;

  constructor(options: RoomSessionOptions) {
    this.roomCode = normalizeRoomCode(options.roomCode);
    this.tickRateHz = options.tickRateHz ?? 20;
    this.matchDurationSec = options.matchDurationSec;
    this.lobbyGraceMs = options.lobbyGraceMs ?? SESSION_LOBBY_GRACE_MS;
    this.playingGraceMs = options.playingGraceMs ?? SESSION_PLAYING_GRACE_MS;
    this.reservationTtlMs = options.reservationTtlMs ?? SESSION_RESERVATION_TTL_MS;
    this.rng = options.rng ?? Math.random;
    this.now = options.now ?? (() => Date.now());
  }

  getRoomCode(): string {
    return this.roomCode;
  }

  setRoomCode(code: string): void {
    const normalized = normalizeRoomCode(code);
    if (normalized.length === 4) {
      this.roomCode = normalized;
    }
  }

  isActive(): boolean {
    return this.members.size > 0;
  }

  isOccupied(): boolean {
    return this.members.size > 0 || this.reserved;
  }

  getEngine(): GameEngine | null {
    return this.engine;
  }

  /**
   * Reserves this room code via POST /api/rooms so another concurrent caller does not collide.
   * Returns false if the room is already active or reserved.
   */
  reserve(): boolean {
    if (this.isOccupied()) {
      return false;
    }
    this.reserved = true;
    this.clearReservationTimer();
    if (this.reservationTtlMs > 0) {
      this.reservationTimer = setTimeout(() => {
        this.reservationTimer = null;
        if (this.members.size === 0) {
          this.reserved = false;
        }
      }, this.reservationTtlMs);
    }
    return true;
  }

  private clearReservationTimer(): void {
    if (this.reservationTimer) {
      clearTimeout(this.reservationTimer);
      this.reservationTimer = null;
    }
  }

  private static resolvePlayerId(connId: string, clientId?: unknown): string {
    if (typeof clientId === 'string') {
      const trimmed = clientId.trim();
      if (trimmed.length > 0 && trimmed.length <= 128) {
        return trimmed;
      }
    }
    return connId;
  }

  addConnection(conn: RoomConnection): void {
    this.connections.set(conn.id, conn);
  }

  getRoomSummary(): RoomSummary | null {
    if (this.members.size === 0) return null;
    return {
      roomCode: this.roomCode,
      phase: this.phase,
      stageId: this.stageId,
      soloMode: this.soloMode,
      members: [...this.members.values()]
        .sort((a, b) => a.slot - b.slot)
        .map((m) => ({ ...m })),
    };
  }

  private sendMessage(connId: string, msg: ServerWsMessage): void {
    const conn = this.connections.get(connId);
    if (!conn) return;
    try {
      conn.send(JSON.stringify(msg));
    } catch {
      // Ignore send errors on broken/closing sockets
    }
  }

  private broadcastToMembers(msg: ServerWsMessage): void {
    const encoded = JSON.stringify(msg);
    for (const connId of this.playerToConn.values()) {
      const conn = this.connections.get(connId);
      if (!conn) continue;
      try {
        conn.send(encoded);
      } catch {
        // Ignore send errors on individual broken sockets
      }
    }
  }

  private broadcastToAllConnections(msg: ServerWsMessage): void {
    const encoded = JSON.stringify(msg);
    for (const conn of this.connections.values()) {
      try {
        conn.send(encoded);
      } catch {
        // Ignore send errors
      }
    }
  }

  private sendAck(connId: string, reqId: string | undefined, data: RoomJoinAck | SimpleAck): void {
    if (!reqId) return;
    this.sendMessage(connId, { type: 'ack', reqId, data });
  }

  private clearMemberTimer(playerId: string): void {
    const timer = this.disconnectTimers.get(playerId);
    if (timer) {
      clearTimeout(timer);
      this.disconnectTimers.delete(playerId);
    }
  }

  private clearAllMemberTimers(): void {
    for (const timer of this.disconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.disconnectTimers.clear();
  }

  private bindConnection(connId: string, playerId: string): void {
    const prevConn = this.playerToConn.get(playerId);
    if (prevConn && prevConn !== connId) {
      this.connToPlayer.delete(prevConn);
    }
    this.connToPlayer.set(connId, playerId);
    this.playerToConn.set(playerId, connId);
  }

  private resetRoom(reason: string): void {
    this.stopLoop();
    this.clearAllMemberTimers();
    this.clearReservationTimer();
    this.reserved = false;
    this.engine = null;
    this.phase = 'lobby';
    this.stageId = 'stage_1';
    this.soloMode = false;
    this.hostId = null;
    this.members.clear();
    this.connToPlayer.clear();
    this.playerToConn.clear();

    const closedPayload: RoomClosedPayload = {
      roomCode: this.roomCode,
      reason,
    };
    this.broadcastToAllConnections({ type: 'room:closed', payload: closedPayload });
  }

  private removeMember(playerId: string, reason: string): void {
    const activeConn = this.playerToConn.get(playerId);
    if (activeConn) {
      this.connToPlayer.delete(activeConn);
      this.playerToConn.delete(playerId);
    }

    this.clearMemberTimer(playerId);
    this.members.delete(playerId);
    if (this.engine) {
      this.engine.setPlayerConnected(playerId, false);
    }

    if (this.members.size === 0) {
      this.resetRoom(reason);
      return;
    }

    if (this.hostId === playerId) {
      const sorted = [...this.members.values()].sort((a, b) => {
        if (a.connected !== b.connected) return a.connected ? -1 : 1;
        return a.slot - b.slot;
      });
      const nextHost = sorted[0];
      if (nextHost) {
        this.hostId = nextHost.id;
        nextHost.isHost = true;
      }
    }

    const summary = this.getRoomSummary();
    if (summary) {
      this.broadcastToMembers({ type: 'room:updated', payload: summary });
    }
  }

  handleRawMessage(connId: string, raw: string | ArrayBuffer): void {
    let text: string;
    if (typeof raw === 'string') {
      text = raw;
    } else if (raw instanceof ArrayBuffer) {
      text = new TextDecoder().decode(raw);
    } else {
      this.sendMessage(connId, {
        type: 'room:error',
        payload: { message: '不正なメッセージ形式です' },
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.sendMessage(connId, {
        type: 'room:error',
        payload: { message: 'JSONの解析に失敗しました' },
      });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.sendMessage(connId, {
        type: 'room:error',
        payload: { message: 'メッセージオブジェクトが不正です' },
      });
      return;
    }

    const msg = parsed as Record<string, unknown>;
    const type = typeof msg.type === 'string' ? msg.type : '';
    const reqId = typeof msg.reqId === 'string' ? msg.reqId : undefined;
    const payload =
      msg.payload && typeof msg.payload === 'object' && !Array.isArray(msg.payload)
        ? (msg.payload as Record<string, unknown>)
        : undefined;

    try {
      switch (type) {
        case 'ping': {
          const ts = typeof msg.ts === 'number' ? msg.ts : undefined;
          this.sendMessage(connId, {
            type: 'pong',
            reqId,
            ts,
            serverTs: this.now(),
          });
          return;
        }
        case 'room:create': {
          const res = this.handleCreate(
            connId,
            typeof payload?.name === 'string' ? payload.name : undefined,
            typeof payload?.clientId === 'string' ? payload.clientId : undefined,
          );
          this.sendAck(connId, reqId, res);
          return;
        }
        case 'room:join':
        case 'room:rejoin': {
          const rawCode =
            typeof payload?.roomCode === 'string' ? payload.roomCode : this.roomCode;
          const res = this.handleJoinOrRejoin(
            connId,
            rawCode,
            typeof payload?.name === 'string' ? payload.name : undefined,
            typeof payload?.clientId === 'string' ? payload.clientId : undefined,
          );
          this.sendAck(connId, reqId, res);
          return;
        }
        case 'room:selectStage': {
          const stageId = typeof payload?.stageId === 'string' ? payload.stageId : '';
          const res = this.handleSelectStage(connId, stageId);
          this.sendAck(connId, reqId, res);
          return;
        }
        case 'room:start': {
          const solo = Boolean(payload?.solo);
          const res = this.handleStartGame(connId, solo);
          this.sendAck(connId, reqId, res);
          return;
        }
        case 'room:rematch': {
          const res = this.handleRematch(connId);
          this.sendAck(connId, reqId, res);
          return;
        }
        case 'room:return_lobby': {
          const res = this.handleReturnToLobby(connId);
          this.sendAck(connId, reqId, res);
          return;
        }
        case 'room:leave': {
          this.handleLeave(connId);
          if (reqId) {
            this.sendAck(connId, reqId, { ok: true });
          }
          return;
        }
        case 'player:input': {
          if (payload) {
            this.handleInput(connId, {
              moveX: typeof payload.moveX === 'number' && Number.isFinite(payload.moveX) ? payload.moveX : 0,
              moveY: typeof payload.moveY === 'number' && Number.isFinite(payload.moveY) ? payload.moveY : 0,
              actionHeld: Boolean(payload.actionHeld),
            });
          }
          return;
        }
        case 'player:interact': {
          this.handleInteract(connId);
          return;
        }
        case 'player:action_tap': {
          this.handleActionTap(connId);
          return;
        }
        default: {
          if (reqId) {
            this.sendAck(connId, reqId, {
              ok: false,
              error: '未対応のコマンドです',
              errorCode: 'UNKNOWN',
            });
          } else {
            this.sendMessage(connId, {
              type: 'room:error',
              payload: { message: '未対応のメッセージ種別です' },
            });
          }
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'サーバー内部エラーが発生しました';
      if (reqId) {
        this.sendAck(connId, reqId, {
          ok: false,
          error: message,
          errorCode: 'UNKNOWN',
        });
      } else {
        this.sendMessage(connId, {
          type: 'room:error',
          payload: { message, errorCode: 'UNKNOWN' },
        });
      }
    }
  }

  handleCreate(connId: string, name?: string, clientId?: string): RoomJoinAck {
    if (this.roomCode.length !== 4) {
      return {
        ok: false,
        error: 'ルームコードが不正です',
        errorCode: 'INVALID_CODE',
      };
    }

    const playerId = RoomSession.resolvePlayerId(connId, clientId);

    if (this.members.size > 0) {
      // Same client re-issuing create on its own active room -> restore cleanly
      if (this.members.has(playerId)) {
        return this.handleJoinOrRejoin(connId, this.roomCode, name, clientId);
      }
      return {
        ok: false,
        error: 'このルームはすでに使用中です',
        errorCode: 'ROOM_FULL',
      };
    }

    this.clearReservationTimer();
    this.reserved = false;
    this.stageId = 'stage_1';
    this.phase = 'lobby';
    this.soloMode = false;
    this.hostId = playerId;
    this.engine = null;

    const member: RoomMemberInfo = {
      id: playerId,
      slot: 1,
      name: name?.trim() || DEFAULT_NAMES[1],
      color: PLAYER_COLORS[1],
      connected: true,
      isHost: true,
    };
    this.members.set(playerId, member);
    this.bindConnection(connId, playerId);

    const summary = this.getRoomSummary()!;
    this.broadcastToMembers({ type: 'room:updated', payload: summary });

    return {
      ok: true,
      roomCode: this.roomCode,
      playerId,
      slot: 1,
      summary,
      snapshot: null,
    };
  }

  handleJoinOrRejoin(
    connId: string,
    rawRoomCode: string,
    name?: string,
    clientId?: string,
  ): RoomJoinAck {
    const code = normalizeRoomCode(rawRoomCode);
    if (code.length !== 4) {
      return {
        ok: false,
        error: '4桁のルームコードを入力してください',
        errorCode: 'INVALID_CODE',
      };
    }
    if (code !== this.roomCode || this.members.size === 0) {
      return {
        ok: false,
        error: `ルーム ${code} が見つかりません`,
        errorCode: 'ROOM_NOT_FOUND',
      };
    }

    const playerId = RoomSession.resolvePlayerId(connId, clientId);

    // Existing persistent clientId reconnecting/rejoining (works across lobby, playing, finished)
    const existing = this.members.get(playerId);
    if (existing) {
      this.clearMemberTimer(playerId);
      existing.connected = true;
      if (name?.trim()) {
        existing.name = name.trim();
      }
      this.bindConnection(connId, playerId);
      if (this.engine) {
        this.engine.setPlayerConnected(playerId, true);
      }

      const summary = this.getRoomSummary()!;
      this.broadcastToMembers({ type: 'room:updated', payload: summary });
      const snapshot = this.engine ? this.engine.getSnapshot() : null;
      if (snapshot) {
        this.broadcastToMembers({ type: 'game:state', payload: snapshot });
      }
      return {
        ok: true,
        roomCode: this.roomCode,
        playerId,
        slot: existing.slot,
        summary,
        snapshot,
      };
    }

    if (this.phase !== 'lobby') {
      return {
        ok: false,
        error: 'このルームはすでにゲーム進行中です',
        errorCode: 'GAME_IN_PROGRESS',
      };
    }
    if (this.members.size >= 2) {
      return {
        ok: false,
        error: 'このルームは満員です（最大2人）',
        errorCode: 'ROOM_FULL',
      };
    }

    const usedSlots = new Set([...this.members.values()].map((m) => m.slot));
    const slot: PlayerSlot = usedSlots.has(1) ? 2 : 1;
    const member: RoomMemberInfo = {
      id: playerId,
      slot,
      name: name?.trim() || DEFAULT_NAMES[slot],
      color: PLAYER_COLORS[slot],
      connected: true,
      isHost: false,
    };
    this.members.set(playerId, member);
    this.bindConnection(connId, playerId);

    const summary = this.getRoomSummary()!;
    this.broadcastToMembers({ type: 'room:updated', payload: summary });
    return {
      ok: true,
      roomCode: this.roomCode,
      playerId,
      slot,
      summary,
      snapshot: null,
    };
  }

  handleSelectStage(connId: string, stageId: string): SimpleAck {
    const playerId = this.connToPlayer.get(connId);
    if (!playerId || !this.members.has(playerId)) {
      return { ok: false, error: 'ルームに参加していません', errorCode: 'NOT_IN_ROOM' };
    }
    if (this.phase !== 'lobby') {
      return {
        ok: false,
        error: 'ゲーム中はステージを変更できません',
        errorCode: 'GAME_IN_PROGRESS',
      };
    }
    if (this.hostId !== playerId) {
      return {
        ok: false,
        error: 'ホストのみステージを変更できます',
        errorCode: 'NOT_HOST',
      };
    }
    if (!isValidStageId(stageId)) {
      return {
        ok: false,
        error: '存在しないステージです',
        errorCode: 'INVALID_STAGE',
      };
    }

    this.stageId = stageId;
    const summary = this.getRoomSummary()!;
    this.broadcastToMembers({ type: 'room:updated', payload: summary });
    return { ok: true };
  }

  handleStartGame(connId: string, solo = false): SimpleAck {
    const playerId = this.connToPlayer.get(connId);
    if (!playerId || !this.members.has(playerId)) {
      return { ok: false, error: 'ルームに参加していません', errorCode: 'NOT_IN_ROOM' };
    }

    const connectedCount = [...this.members.values()].filter((m) => m.connected).length;
    if (!solo && connectedCount < 2) {
      return {
        ok: false,
        error: '2人揃ってから開始するか、「1人で練習開始」を選んでください',
        errorCode: 'UNKNOWN',
      };
    }

    this.stopLoop();
    this.soloMode = solo || this.members.size === 1;
    this.phase = 'playing';

    const members = [...this.members.values()].sort((a, b) => a.slot - b.slot);
    const activeMembers = solo ? members.filter((m) => m.id === playerId) : members;

    this.engine = new GameEngine(
      activeMembers.map((m) => ({ id: m.id, slot: m.slot, name: m.name })),
      {
        roomCode: this.roomCode,
        stageId: this.stageId,
        soloMode: this.soloMode,
        matchDurationSec: this.matchDurationSec,
        rng: this.rng,
      },
    );

    for (const m of activeMembers) {
      if (!m.connected) {
        this.engine.setPlayerConnected(m.id, false);
      }
    }

    const summary = this.getRoomSummary()!;
    this.broadcastToMembers({ type: 'room:updated', payload: summary });

    const snapshot = this.engine.getSnapshot();
    this.broadcastToMembers({ type: 'game:state', payload: snapshot });

    this.startLoop();
    return { ok: true };
  }

  handleRematch(connId: string): SimpleAck {
    const playerId = this.connToPlayer.get(connId);
    if (!playerId || !this.members.has(playerId)) {
      return { ok: false, error: 'ルームに参加していません', errorCode: 'NOT_IN_ROOM' };
    }
    const connectedMembers = [...this.members.values()].filter((m) => m.connected);
    if (connectedMembers.length === 0) {
      return { ok: false, error: 'プレイヤーがいません', errorCode: 'UNKNOWN' };
    }
    const solo = connectedMembers.length === 1;
    return this.handleStartGame(connId, solo);
  }

  handleReturnToLobby(connId: string): SimpleAck {
    const playerId = this.connToPlayer.get(connId);
    if (!playerId || !this.members.has(playerId)) {
      return { ok: false, error: 'ルームに参加していません', errorCode: 'NOT_IN_ROOM' };
    }

    this.stopLoop();
    this.engine = null;
    this.phase = 'lobby';
    this.soloMode = false;

    const summary = this.getRoomSummary()!;
    this.broadcastToMembers({ type: 'room:updated', payload: summary });
    return { ok: true };
  }

  handleInput(connId: string, input: PlayerInput): void {
    const playerId = this.connToPlayer.get(connId);
    if (!playerId || !this.engine || this.phase !== 'playing') return;
    this.engine.setPlayerInput(playerId, input);
  }

  handleInteract(connId: string): void {
    const playerId = this.connToPlayer.get(connId);
    if (!playerId || !this.engine || this.phase !== 'playing') return;
    this.engine.handleInteract(playerId);
    this.broadcastToMembers({ type: 'game:state', payload: this.engine.getSnapshot() });
  }

  handleActionTap(connId: string): void {
    const playerId = this.connToPlayer.get(connId);
    if (!playerId || !this.engine || this.phase !== 'playing') return;
    if (this.engine.handleActionTap(playerId)) {
      this.broadcastToMembers({ type: 'game:state', payload: this.engine.getSnapshot() });
    }
  }

  handleLeave(connId: string): void {
    const playerId = this.connToPlayer.get(connId);
    if (!playerId) return;
    this.connToPlayer.delete(connId);
    if (this.playerToConn.get(playerId) === connId) {
      this.playerToConn.delete(playerId);
    }
    this.removeMember(playerId, 'empty');
  }

  /**
   * Temporary WebSocket disconnect: starts grace period (lobby 90s / playing 60s)
   * so the same persistent clientId can seamlessly rejoin without losing state.
   */
  handleDisconnect(connId: string): void {
    this.connections.delete(connId);

    const playerId = this.connToPlayer.get(connId);
    if (!playerId) return;
    this.connToPlayer.delete(connId);

    // Ignore stale close event if player already reconnected on a newer connection
    if (this.playerToConn.get(playerId) !== connId) {
      return;
    }
    this.playerToConn.delete(playerId);

    const member = this.members.get(playerId);
    if (!member) return;

    member.connected = false;
    if (this.engine) {
      this.engine.setPlayerConnected(playerId, false);
    }

    const graceMs = this.phase === 'lobby' ? this.lobbyGraceMs : this.playingGraceMs;
    this.clearMemberTimer(playerId);

    if (graceMs <= 0) {
      this.removeMember(playerId, 'grace_expired');
      return;
    }

    const timer = setTimeout(() => {
      this.disconnectTimers.delete(playerId);
      const currentMember = this.members.get(playerId);
      if (currentMember && !currentMember.connected) {
        this.removeMember(playerId, 'grace_expired');
      }
    }, graceMs);
    this.disconnectTimers.set(playerId, timer);

    const summary = this.getRoomSummary();
    if (summary) {
      this.broadcastToMembers({ type: 'room:updated', payload: summary });
    }
    if (this.engine) {
      this.broadcastToMembers({ type: 'game:state', payload: this.engine.getSnapshot() });
    }
  }

  private startLoop(): void {
    this.stopLoop();
    const intervalMs = Math.round(1000 / this.tickRateHz);
    const dtSec = 1 / this.tickRateHz;

    this.tickTimer = setInterval(() => {
      if (!this.engine) {
        this.stopLoop();
        return;
      }
      this.engine.step(dtSec);
      const snapshot = this.engine.getSnapshot();
      this.broadcastToMembers({ type: 'game:state', payload: snapshot });

      if (snapshot.phase === 'finished') {
        this.phase = 'finished';
        this.stopLoop();
        if (snapshot.result) {
          const gameOverPayload: GameOverPayload = {
            roomCode: this.roomCode,
            stageId: this.stageId,
            result: snapshot.result,
            snapshot,
          };
          this.broadcastToMembers({ type: 'game:over', payload: gameOverPayload });
        }
        const summary = this.getRoomSummary();
        if (summary) {
          this.broadcastToMembers({ type: 'room:updated', payload: summary });
        }
      }
    }, intervalMs);
  }

  private stopLoop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  destroy(): void {
    this.stopLoop();
    this.clearAllMemberTimers();
    this.clearReservationTimer();
    this.reserved = false;
    this.engine = null;
    this.members.clear();
    this.connections.clear();
    this.connToPlayer.clear();
    this.playerToConn.clear();
  }
}
