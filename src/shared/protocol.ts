import type {
  GameResult,
  GameSnapshot,
  PlayerInput,
  PlayerSlot,
  RoomSummary,
} from './types.js';

export type RoomErrorCode =
  | 'INVALID_CODE'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'GAME_IN_PROGRESS'
  | 'NOT_IN_ROOM'
  | 'NOT_HOST'
  | 'INVALID_STAGE'
  | 'TIMEOUT'
  | 'UNKNOWN';

export interface RoomJoinAck {
  ok: boolean;
  error?: string;
  errorCode?: RoomErrorCode;
  roomCode?: string;
  playerId?: string;
  slot?: PlayerSlot;
  summary?: RoomSummary;
  snapshot?: GameSnapshot | null;
}

export interface SimpleAck {
  ok: boolean;
  error?: string;
  errorCode?: RoomErrorCode;
}

export interface CreateRoomResponse {
  ok: boolean;
  roomCode?: string;
  error?: string;
  errorCode?: RoomErrorCode;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  runtime: string;
}

export interface GameOverPayload {
  roomCode: string;
  stageId: string;
  result: GameResult;
  snapshot: GameSnapshot;
}

export interface RoomClosedPayload {
  roomCode: string;
  reason: string;
}

// ==================== Standard JSON WebSocket Protocol ====================

export type ClientWsMessage =
  | {
      type: 'ping';
      reqId?: string;
      ts?: number;
    }
  | {
      type: 'room:create';
      reqId: string;
      payload?: { name?: string; clientId?: string };
    }
  | {
      type: 'room:join';
      reqId: string;
      payload: { roomCode: string; name?: string; clientId?: string };
    }
  | {
      type: 'room:rejoin';
      reqId: string;
      payload: { roomCode: string; name?: string; clientId?: string };
    }
  | {
      type: 'room:selectStage';
      reqId: string;
      payload: { stageId: string };
    }
  | {
      type: 'room:start';
      reqId: string;
      payload?: { solo?: boolean };
    }
  | {
      type: 'room:rematch';
      reqId: string;
    }
  | {
      type: 'room:return_lobby';
      reqId: string;
    }
  | {
      type: 'room:leave';
      reqId?: string;
    }
  | {
      type: 'player:input';
      payload: PlayerInput;
    }
  | {
      type: 'player:interact';
    }
  | {
      type: 'player:action_tap';
    };

export type ServerWsMessage =
  | {
      type: 'pong';
      reqId?: string;
      ts?: number;
      serverTs: number;
    }
  | {
      type: 'ack';
      reqId: string;
      data: RoomJoinAck | SimpleAck;
    }
  | {
      type: 'room:updated';
      payload: RoomSummary;
    }
  | {
      type: 'game:state';
      payload: GameSnapshot;
    }
  | {
      type: 'game:over';
      payload: GameOverPayload;
    }
  | {
      type: 'room:closed';
      payload: RoomClosedPayload;
    }
  | {
      type: 'room:error';
      payload: { message: string; errorCode?: RoomErrorCode };
    };
