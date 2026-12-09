import type { RoomErrorCode } from '../shared/protocol.js';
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

export const DEFAULT_LOBBY_GRACE_MS = 90_000;
export const DEFAULT_PLAYING_GRACE_MS = 60_000;

interface RoomRecord {
  roomCode: string;
  stageId: string;
  phase: GamePhase;
  soloMode: boolean;
  hostId: string;
  members: Map<string, RoomMemberInfo>;
  disconnectTimers: Map<string, ReturnType<typeof setTimeout>>;
  engine: GameEngine | null;
  tickTimer: ReturnType<typeof setInterval> | null;
}

export interface RoomManagerOptions {
  tickRateHz?: number;
  matchDurationSec?: number;
  lobbyGraceMs?: number;
  playingGraceMs?: number;
  rng?: () => number;
  onRoomUpdated?: (summary: RoomSummary) => void;
  onGameState?: (roomCode: string, snapshot: GameSnapshot) => void;
}

export interface RoomJoinOptions {
  clientId?: string;
  onBeforeBroadcast?: (roomCode: string) => void;
}

export type RoomJoinResult =
  | {
      ok: true;
      roomCode: string;
      playerId: string;
      slot: PlayerSlot;
      summary: RoomSummary;
      snapshot: GameSnapshot | null;
    }
  | {
      ok: false;
      error: string;
      errorCode: RoomErrorCode;
    };

export class RoomManager {
  private rooms = new Map<string, RoomRecord>();
  private socketToPlayer = new Map<string, string>();
  private playerToSocket = new Map<string, string>();
  private playerToRoom = new Map<string, string>();
  private tickRateHz: number;
  private matchDurationSec?: number;
  private lobbyGraceMs: number;
  private playingGraceMs: number;
  private rng: () => number;
  private onRoomUpdated?: (summary: RoomSummary) => void;
  private onGameState?: (roomCode: string, snapshot: GameSnapshot) => void;

  constructor(options: RoomManagerOptions = {}) {
    this.tickRateHz = options.tickRateHz ?? 20;
    this.matchDurationSec = options.matchDurationSec;
    this.lobbyGraceMs = options.lobbyGraceMs ?? DEFAULT_LOBBY_GRACE_MS;
    this.playingGraceMs = options.playingGraceMs ?? DEFAULT_PLAYING_GRACE_MS;
    this.rng = options.rng ?? Math.random;
    this.onRoomUpdated = options.onRoomUpdated;
    this.onGameState = options.onGameState;
  }

  private static resolvePlayerId(socketId: string, clientId?: string): string {
    const trimmed = clientId?.trim();
    if (trimmed && trimmed.length > 0 && trimmed.length <= 128) {
      return trimmed;
    }
    return socketId;
  }

  private generateRoomCode(): string {
    for (let attempt = 0; attempt < 200; attempt++) {
      const code = String(Math.floor(this.rng() * 10000)).padStart(4, '0');
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    throw new Error('Could not allocate unique 4-digit room code');
  }

  static normalizeRoomCode(raw: string): string {
    return raw.replace(/\D/g, '').slice(0, 4);
  }

  private clearMemberTimer(room: RoomRecord, playerId: string): void {
    const timer = room.disconnectTimers.get(playerId);
    if (timer) {
      clearTimeout(timer);
      room.disconnectTimers.delete(playerId);
    }
  }

  private clearAllRoomTimers(room: RoomRecord): void {
    for (const timer of room.disconnectTimers.values()) {
      clearTimeout(timer);
    }
    room.disconnectTimers.clear();
  }

  private bindSocket(socketId: string, playerId: string, roomCode: string): void {
    const prevSocket = this.playerToSocket.get(playerId);
    if (prevSocket && prevSocket !== socketId) {
      this.socketToPlayer.delete(prevSocket);
    }
    this.socketToPlayer.set(socketId, playerId);
    this.playerToSocket.set(playerId, socketId);
    this.playerToRoom.set(playerId, roomCode);
  }

  private removeMemberFromRoom(playerId: string, roomCode: string): void {
    this.playerToRoom.delete(playerId);
    const activeSocket = this.playerToSocket.get(playerId);
    if (activeSocket) {
      this.socketToPlayer.delete(activeSocket);
      this.playerToSocket.delete(playerId);
    }

    const room = this.rooms.get(roomCode);
    if (!room) return;

    this.clearMemberTimer(room, playerId);
    room.members.delete(playerId);
    if (room.engine) {
      room.engine.setPlayerConnected(playerId, false);
    }

    if (room.members.size === 0) {
      this.stopRoomLoop(room);
      this.clearAllRoomTimers(room);
      this.rooms.delete(roomCode);
      return;
    }

    // Reassign host if needed (prefer a currently connected member)
    if (room.hostId === playerId) {
      const sorted = [...room.members.values()].sort((a, b) => {
        if (a.connected !== b.connected) return a.connected ? -1 : 1;
        return a.slot - b.slot;
      });
      const nextHost = sorted[0];
      if (nextHost) {
        room.hostId = nextHost.id;
        nextHost.isHost = true;
      }
    }

    const summary = this.getRoomSummary(roomCode);
    if (summary) {
      this.onRoomUpdated?.(summary);
    }
  }

  getRoomSummary(roomCode: string): RoomSummary | null {
    const room = this.rooms.get(roomCode);
    if (!room) return null;
    return {
      roomCode: room.roomCode,
      phase: room.phase,
      stageId: room.stageId,
      soloMode: room.soloMode,
      members: [...room.members.values()]
        .sort((a, b) => a.slot - b.slot)
        .map((m) => ({ ...m })),
    };
  }

  getPlayerIdForSocket(socketId: string): string | null {
    return this.socketToPlayer.get(socketId) ?? null;
  }

  getRoomCodeForSocket(socketId: string): string | null {
    const playerId = this.socketToPlayer.get(socketId);
    if (!playerId) return null;
    return this.playerToRoom.get(playerId) ?? null;
  }

  getEngine(roomCode: string): GameEngine | null {
    return this.rooms.get(roomCode)?.engine ?? null;
  }

  getActiveRoomCount(): number {
    return this.rooms.size;
  }

  createRoom(
    socketId: string,
    name?: string,
    options?: RoomJoinOptions,
  ): { roomCode: string; playerId: string; slot: PlayerSlot; summary: RoomSummary } {
    const playerId = RoomManager.resolvePlayerId(socketId, options?.clientId);

    // Leave any previous room associated with either this socket or this persistent clientId
    this.leaveRoom(socketId);
    const prevPlayerRoom = this.playerToRoom.get(playerId);
    if (prevPlayerRoom) {
      this.removeMemberFromRoom(playerId, prevPlayerRoom);
    }

    const roomCode = this.generateRoomCode();
    const member: RoomMemberInfo = {
      id: playerId,
      slot: 1,
      name: name?.trim() || DEFAULT_NAMES[1],
      color: PLAYER_COLORS[1],
      connected: true,
      isHost: true,
    };
    const room: RoomRecord = {
      roomCode,
      stageId: 'stage_1',
      phase: 'lobby',
      soloMode: false,
      hostId: playerId,
      members: new Map([[playerId, member]]),
      disconnectTimers: new Map(),
      engine: null,
      tickTimer: null,
    };
    this.rooms.set(roomCode, room);
    this.bindSocket(socketId, playerId, roomCode);

    options?.onBeforeBroadcast?.(roomCode);
    const summary = this.getRoomSummary(roomCode)!;
    this.onRoomUpdated?.(summary);
    return { roomCode, playerId, slot: 1, summary };
  }

  joinRoom(
    rawRoomCode: string,
    socketId: string,
    name?: string,
    options?: RoomJoinOptions,
  ): RoomJoinResult {
    const roomCode = RoomManager.normalizeRoomCode(rawRoomCode);
    if (roomCode.length !== 4) {
      return {
        ok: false,
        error: '4桁のルームコードを入力してください',
        errorCode: 'INVALID_CODE',
      };
    }
    const room = this.rooms.get(roomCode);
    if (!room) {
      return {
        ok: false,
        error: `ルーム ${roomCode} が見つかりません`,
        errorCode: 'ROOM_NOT_FOUND',
      };
    }

    const playerId = RoomManager.resolvePlayerId(socketId, options?.clientId);

    // Same persistent clientId reconnecting or re-entering its own room (works in lobby, playing, finished)
    const existing = room.members.get(playerId);
    if (existing) {
      this.clearMemberTimer(room, playerId);
      existing.connected = true;
      if (name?.trim()) {
        existing.name = name.trim();
      }
      this.bindSocket(socketId, playerId, roomCode);
      if (room.engine) {
        room.engine.setPlayerConnected(playerId, true);
      }

      options?.onBeforeBroadcast?.(roomCode);
      const summary = this.getRoomSummary(roomCode)!;
      this.onRoomUpdated?.(summary);
      const snapshot = room.engine ? room.engine.getSnapshot() : null;
      if (snapshot) {
        this.onGameState?.(roomCode, snapshot);
      }
      return {
        ok: true,
        roomCode,
        playerId,
        slot: existing.slot,
        summary,
        snapshot,
      };
    }

    if (room.phase !== 'lobby') {
      return {
        ok: false,
        error: 'このルームはすでにゲーム進行中です',
        errorCode: 'GAME_IN_PROGRESS',
      };
    }
    if (room.members.size >= 2) {
      return {
        ok: false,
        error: 'このルームは満員です（最大2人）',
        errorCode: 'ROOM_FULL',
      };
    }

    this.leaveRoom(socketId);
    const prevPlayerRoom = this.playerToRoom.get(playerId);
    if (prevPlayerRoom && prevPlayerRoom !== roomCode) {
      this.removeMemberFromRoom(playerId, prevPlayerRoom);
    }

    const usedSlots = new Set([...room.members.values()].map((m) => m.slot));
    const slot: PlayerSlot = usedSlots.has(1) ? 2 : 1;
    const member: RoomMemberInfo = {
      id: playerId,
      slot,
      name: name?.trim() || DEFAULT_NAMES[slot],
      color: PLAYER_COLORS[slot],
      connected: true,
      isHost: false,
    };
    room.members.set(playerId, member);
    this.bindSocket(socketId, playerId, roomCode);

    options?.onBeforeBroadcast?.(roomCode);
    const summary = this.getRoomSummary(roomCode)!;
    this.onRoomUpdated?.(summary);
    return { ok: true, roomCode, playerId, slot, summary, snapshot: null };
  }

  rejoinRoom(
    rawRoomCode: string,
    socketId: string,
    name?: string,
    options?: RoomJoinOptions,
  ): RoomJoinResult {
    return this.joinRoom(rawRoomCode, socketId, name, options);
  }

  selectStage(
    socketId: string,
    stageId: string,
  ): { ok: true; summary: RoomSummary } | { ok: false; error: string; errorCode: RoomErrorCode } {
    const playerId = this.socketToPlayer.get(socketId);
    const roomCode = playerId ? this.playerToRoom.get(playerId) : undefined;
    if (!playerId || !roomCode) {
      return { ok: false, error: 'ルームに参加していません', errorCode: 'NOT_IN_ROOM' };
    }
    const room = this.rooms.get(roomCode);
    if (!room) {
      return { ok: false, error: 'ルームが見つかりません', errorCode: 'ROOM_NOT_FOUND' };
    }
    if (room.phase !== 'lobby') {
      return {
        ok: false,
        error: 'ゲーム中はステージを変更できません',
        errorCode: 'GAME_IN_PROGRESS',
      };
    }
    if (room.hostId !== playerId) {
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

    room.stageId = stageId;
    const summary = this.getRoomSummary(roomCode)!;
    this.onRoomUpdated?.(summary);
    return { ok: true, summary };
  }

  startGame(
    socketId: string,
    options?: { solo?: boolean },
  ): { ok: true; snapshot: GameSnapshot } | { ok: false; error: string; errorCode: RoomErrorCode } {
    const playerId = this.socketToPlayer.get(socketId);
    const roomCode = playerId ? this.playerToRoom.get(playerId) : undefined;
    if (!playerId || !roomCode) {
      return { ok: false, error: 'ルームに参加していません', errorCode: 'NOT_IN_ROOM' };
    }
    const room = this.rooms.get(roomCode);
    if (!room) {
      return { ok: false, error: 'ルームが見つかりません', errorCode: 'ROOM_NOT_FOUND' };
    }

    const solo = Boolean(options?.solo);
    const connectedCount = [...room.members.values()].filter((m) => m.connected).length;
    if (!solo && connectedCount < 2) {
      return {
        ok: false,
        error: '2人揃ってから開始するか、「1人で練習開始」を選んでください',
        errorCode: 'UNKNOWN',
      };
    }

    this.stopRoomLoop(room);
    room.soloMode = solo || room.members.size === 1;
    room.phase = 'playing';

    const members = [...room.members.values()].sort((a, b) => a.slot - b.slot);
    const activeMembers = solo ? members.filter((m) => m.id === playerId) : members;
    room.engine = new GameEngine(
      activeMembers.map((m) => ({ id: m.id, slot: m.slot, name: m.name })),
      {
        roomCode: room.roomCode,
        stageId: room.stageId,
        soloMode: room.soloMode,
        matchDurationSec: this.matchDurationSec,
        rng: this.rng,
      },
    );
    for (const m of activeMembers) {
      if (!m.connected) {
        room.engine.setPlayerConnected(m.id, false);
      }
    }

    const summary = this.getRoomSummary(roomCode)!;
    this.onRoomUpdated?.(summary);

    const snapshot = room.engine.getSnapshot();
    this.onGameState?.(roomCode, snapshot);

    this.startRoomLoop(room);
    return { ok: true, snapshot };
  }

  rematch(
    socketId: string,
  ): { ok: true; snapshot: GameSnapshot } | { ok: false; error: string; errorCode: RoomErrorCode } {
    const playerId = this.socketToPlayer.get(socketId);
    const roomCode = playerId ? this.playerToRoom.get(playerId) : undefined;
    if (!playerId || !roomCode) {
      return { ok: false, error: 'ルームに参加していません', errorCode: 'NOT_IN_ROOM' };
    }
    const room = this.rooms.get(roomCode);
    if (!room) {
      return { ok: false, error: 'ルームが見つかりません', errorCode: 'ROOM_NOT_FOUND' };
    }
    const connectedMembers = [...room.members.values()].filter((m) => m.connected);
    if (connectedMembers.length === 0) {
      return { ok: false, error: 'プレイヤーがいません', errorCode: 'UNKNOWN' };
    }

    const solo = connectedMembers.length === 1;
    return this.startGame(socketId, { solo });
  }

  returnToLobby(
    socketId: string,
  ): { ok: true; summary: RoomSummary } | { ok: false; error: string; errorCode: RoomErrorCode } {
    const playerId = this.socketToPlayer.get(socketId);
    const roomCode = playerId ? this.playerToRoom.get(playerId) : undefined;
    if (!playerId || !roomCode) {
      return { ok: false, error: 'ルームに参加していません', errorCode: 'NOT_IN_ROOM' };
    }
    const room = this.rooms.get(roomCode);
    if (!room) {
      return { ok: false, error: 'ルームが見つかりません', errorCode: 'ROOM_NOT_FOUND' };
    }

    this.stopRoomLoop(room);
    room.engine = null;
    room.phase = 'lobby';
    room.soloMode = false;

    const summary = this.getRoomSummary(roomCode)!;
    this.onRoomUpdated?.(summary);
    return { ok: true, summary };
  }

  handleInput(socketId: string, input: PlayerInput): void {
    const playerId = this.socketToPlayer.get(socketId);
    if (!playerId) return;
    const roomCode = this.playerToRoom.get(playerId);
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room?.engine || room.phase !== 'playing') return;
    room.engine.setPlayerInput(playerId, input);
  }

  handleInteract(socketId: string): void {
    const playerId = this.socketToPlayer.get(socketId);
    if (!playerId) return;
    const roomCode = this.playerToRoom.get(playerId);
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room?.engine || room.phase !== 'playing') return;
    room.engine.handleInteract(playerId);
    this.onGameState?.(roomCode, room.engine.getSnapshot());
  }

  handleActionTap(socketId: string): void {
    const playerId = this.socketToPlayer.get(socketId);
    if (!playerId) return;
    const roomCode = this.playerToRoom.get(playerId);
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room?.engine || room.phase !== 'playing') return;
    if (room.engine.handleActionTap(playerId)) {
      this.onGameState?.(roomCode, room.engine.getSnapshot());
    }
  }

  /**
   * Temporary disconnect (e.g. mobile network hiccup, iOS app switch to paste share link).
   * Preserves the room & player state for a grace period so the same clientId can seamlessly rejoin.
   */
  handleDisconnect(socketId: string): void {
    const playerId = this.socketToPlayer.get(socketId);
    if (!playerId) return;
    this.socketToPlayer.delete(socketId);

    // Ignore stale disconnect if the same clientId already reconnected on a newer socket
    if (this.playerToSocket.get(playerId) !== socketId) {
      return;
    }
    this.playerToSocket.delete(playerId);

    const roomCode = this.playerToRoom.get(playerId);
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room) {
      this.playerToRoom.delete(playerId);
      return;
    }

    const member = room.members.get(playerId);
    if (!member) {
      this.playerToRoom.delete(playerId);
      return;
    }

    member.connected = false;
    if (room.engine) {
      room.engine.setPlayerConnected(playerId, false);
    }

    const graceMs = room.phase === 'lobby' ? this.lobbyGraceMs : this.playingGraceMs;
    this.clearMemberTimer(room, playerId);

    if (graceMs <= 0) {
      this.removeMemberFromRoom(playerId, roomCode);
      return;
    }

    const timer = setTimeout(() => {
      room.disconnectTimers.delete(playerId);
      const currentRoom = this.rooms.get(roomCode);
      const currentMember = currentRoom?.members.get(playerId);
      if (currentRoom && currentMember && !currentMember.connected) {
        this.removeMemberFromRoom(playerId, roomCode);
      }
    }, graceMs);
    room.disconnectTimers.set(playerId, timer);

    const summary = this.getRoomSummary(roomCode);
    if (summary) {
      this.onRoomUpdated?.(summary);
    }
    if (room.engine) {
      this.onGameState?.(roomCode, room.engine.getSnapshot());
    }
  }

  /**
   * Explicit leave (user clicked "Leave room" or switched to another room).
   * Removes the member immediately without waiting for any grace timer.
   */
  leaveRoom(socketId: string): void {
    const playerId = this.socketToPlayer.get(socketId);
    if (!playerId) return;
    this.socketToPlayer.delete(socketId);

    if (this.playerToSocket.get(playerId) === socketId) {
      this.playerToSocket.delete(playerId);
    }

    const roomCode = this.playerToRoom.get(playerId);
    if (!roomCode) return;
    this.removeMemberFromRoom(playerId, roomCode);
  }

  private startRoomLoop(room: RoomRecord): void {
    this.stopRoomLoop(room);
    const intervalMs = Math.round(1000 / this.tickRateHz);
    const dtSec = 1 / this.tickRateHz;

    room.tickTimer = setInterval(() => {
      if (!room.engine) {
        this.stopRoomLoop(room);
        return;
      }
      room.engine.step(dtSec);
      const snapshot = room.engine.getSnapshot();
      this.onGameState?.(room.roomCode, snapshot);

      if (snapshot.phase === 'finished') {
        room.phase = 'finished';
        this.stopRoomLoop(room);
        const summary = this.getRoomSummary(room.roomCode);
        if (summary) {
          this.onRoomUpdated?.(summary);
        }
      }
    }, intervalMs);
  }

  private stopRoomLoop(room: RoomRecord): void {
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }
  }

  stopAll(): void {
    for (const room of this.rooms.values()) {
      this.stopRoomLoop(room);
      this.clearAllRoomTimers(room);
    }
    this.rooms.clear();
    this.socketToPlayer.clear();
    this.playerToSocket.clear();
    this.playerToRoom.clear();
  }
}
