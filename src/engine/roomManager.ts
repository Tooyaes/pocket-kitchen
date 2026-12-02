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

interface RoomRecord {
  roomCode: string;
  stageId: string;
  phase: GamePhase;
  soloMode: boolean;
  hostId: string;
  members: Map<string, RoomMemberInfo>;
  engine: GameEngine | null;
  tickTimer: ReturnType<typeof setInterval> | null;
}

export interface RoomManagerOptions {
  tickRateHz?: number;
  matchDurationSec?: number;
  rng?: () => number;
  onRoomUpdated?: (summary: RoomSummary) => void;
  onGameState?: (roomCode: string, snapshot: GameSnapshot) => void;
}

export class RoomManager {
  private rooms = new Map<string, RoomRecord>();
  private socketToRoom = new Map<string, string>();
  private tickRateHz: number;
  private matchDurationSec?: number;
  private rng: () => number;
  private onRoomUpdated?: (summary: RoomSummary) => void;
  private onGameState?: (roomCode: string, snapshot: GameSnapshot) => void;

  constructor(options: RoomManagerOptions = {}) {
    this.tickRateHz = options.tickRateHz ?? 20;
    this.matchDurationSec = options.matchDurationSec;
    this.rng = options.rng ?? Math.random;
    this.onRoomUpdated = options.onRoomUpdated;
    this.onGameState = options.onGameState;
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

  getRoomCodeForSocket(socketId: string): string | null {
    return this.socketToRoom.get(socketId) ?? null;
  }

  getEngine(roomCode: string): GameEngine | null {
    return this.rooms.get(roomCode)?.engine ?? null;
  }

  getActiveRoomCount(): number {
    return this.rooms.size;
  }

  createRoom(socketId: string, name?: string): { roomCode: string; slot: PlayerSlot; summary: RoomSummary } {
    this.leaveRoom(socketId);

    const roomCode = this.generateRoomCode();
    const member: RoomMemberInfo = {
      id: socketId,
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
      hostId: socketId,
      members: new Map([[socketId, member]]),
      engine: null,
      tickTimer: null,
    };
    this.rooms.set(roomCode, room);
    this.socketToRoom.set(socketId, roomCode);

    const summary = this.getRoomSummary(roomCode)!;
    this.onRoomUpdated?.(summary);
    return { roomCode, slot: 1, summary };
  }

  joinRoom(
    rawRoomCode: string,
    socketId: string,
    name?: string,
  ): { ok: true; roomCode: string; slot: PlayerSlot; summary: RoomSummary } | { ok: false; error: string } {
    const roomCode = RoomManager.normalizeRoomCode(rawRoomCode);
    if (roomCode.length !== 4) {
      return { ok: false, error: '4桁のルームコードを入力してください' };
    }
    const room = this.rooms.get(roomCode);
    if (!room) {
      return { ok: false, error: `ルーム ${roomCode} が見つかりません` };
    }
    if (room.members.has(socketId)) {
      const existing = room.members.get(socketId)!;
      return { ok: true, roomCode, slot: existing.slot, summary: this.getRoomSummary(roomCode)! };
    }
    if (room.phase !== 'lobby') {
      return { ok: false, error: 'このルームはすでにゲーム進行中です' };
    }
    if (room.members.size >= 2) {
      return { ok: false, error: 'このルームは満員です（最大2人）' };
    }

    this.leaveRoom(socketId);

    const usedSlots = new Set([...room.members.values()].map((m) => m.slot));
    const slot: PlayerSlot = usedSlots.has(1) ? 2 : 1;
    const member: RoomMemberInfo = {
      id: socketId,
      slot,
      name: name?.trim() || DEFAULT_NAMES[slot],
      color: PLAYER_COLORS[slot],
      connected: true,
      isHost: false,
    };
    room.members.set(socketId, member);
    this.socketToRoom.set(socketId, roomCode);

    const summary = this.getRoomSummary(roomCode)!;
    this.onRoomUpdated?.(summary);
    return { ok: true, roomCode, slot, summary };
  }

  startGame(
    socketId: string,
    options?: { solo?: boolean },
  ): { ok: true; snapshot: GameSnapshot } | { ok: false; error: string } {
    const roomCode = this.socketToRoom.get(socketId);
    if (!roomCode) return { ok: false, error: 'ルームに参加していません' };
    const room = this.rooms.get(roomCode);
    if (!room) return { ok: false, error: 'ルームが見つかりません' };

    const solo = Boolean(options?.solo);
    if (!solo && room.members.size < 2) {
      return { ok: false, error: '2人揃ってから開始するか、「1人で練習開始」を選んでください' };
    }

    this.stopRoomLoop(room);
    room.soloMode = solo || room.members.size === 1;
    room.phase = 'playing';

    const members = [...room.members.values()].sort((a, b) => a.slot - b.slot);
    room.engine = new GameEngine(
      members.map((m) => ({ id: m.id, slot: m.slot, name: m.name })),
      {
        roomCode: room.roomCode,
        stageId: room.stageId,
        soloMode: room.soloMode,
        matchDurationSec: this.matchDurationSec,
        rng: this.rng,
      },
    );

    const summary = this.getRoomSummary(roomCode)!;
    this.onRoomUpdated?.(summary);

    const snapshot = room.engine.getSnapshot();
    this.onGameState?.(roomCode, snapshot);

    this.startRoomLoop(room);
    return { ok: true, snapshot };
  }

  rematch(socketId: string): { ok: true; snapshot: GameSnapshot } | { ok: false; error: string } {
    const roomCode = this.socketToRoom.get(socketId);
    if (!roomCode) return { ok: false, error: 'ルームに参加していません' };
    const room = this.rooms.get(roomCode);
    if (!room) return { ok: false, error: 'ルームが見つかりません' };
    if (room.members.size === 0) return { ok: false, error: 'プレイヤーがいません' };

    const solo = room.members.size === 1;
    return this.startGame(socketId, { solo });
  }

  returnToLobby(socketId: string): { ok: true; summary: RoomSummary } | { ok: false; error: string } {
    const roomCode = this.socketToRoom.get(socketId);
    if (!roomCode) return { ok: false, error: 'ルームに参加していません' };
    const room = this.rooms.get(roomCode);
    if (!room) return { ok: false, error: 'ルームが見つかりません' };

    this.stopRoomLoop(room);
    room.engine = null;
    room.phase = 'lobby';
    room.soloMode = false;

    const summary = this.getRoomSummary(roomCode)!;
    this.onRoomUpdated?.(summary);
    return { ok: true, summary };
  }

  handleInput(socketId: string, input: PlayerInput): void {
    const roomCode = this.socketToRoom.get(socketId);
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room?.engine || room.phase !== 'playing') return;
    room.engine.setPlayerInput(socketId, input);
  }

  handleInteract(socketId: string): void {
    const roomCode = this.socketToRoom.get(socketId);
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room?.engine || room.phase !== 'playing') return;
    room.engine.handleInteract(socketId);
    this.onGameState?.(roomCode, room.engine.getSnapshot());
  }

  handleActionTap(socketId: string): void {
    const roomCode = this.socketToRoom.get(socketId);
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room?.engine || room.phase !== 'playing') return;
    if (room.engine.handleActionTap(socketId)) {
      this.onGameState?.(roomCode, room.engine.getSnapshot());
    }
  }

  leaveRoom(socketId: string): void {
    const roomCode = this.socketToRoom.get(socketId);
    if (!roomCode) return;
    this.socketToRoom.delete(socketId);

    const room = this.rooms.get(roomCode);
    if (!room) return;

    room.members.delete(socketId);
    if (room.engine) {
      room.engine.setPlayerConnected(socketId, false);
    }

    if (room.members.size === 0) {
      this.stopRoomLoop(room);
      this.rooms.delete(roomCode);
      return;
    }

    // Reassign host if needed
    if (room.hostId === socketId) {
      const nextHost = [...room.members.values()].sort((a, b) => a.slot - b.slot)[0];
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
    }
    this.rooms.clear();
    this.socketToRoom.clear();
  }
}
