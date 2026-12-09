import type { GameSnapshot, PlayerInput, PlayerSlot, RoomSummary } from './types.js';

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

export interface ClientToServerEvents {
  'room:create': (
    payload: { name?: string; clientId?: string } | undefined,
    ack: (res: RoomJoinAck) => void,
  ) => void;
  'room:join': (
    payload: { roomCode: string; name?: string; clientId?: string },
    ack: (res: RoomJoinAck) => void,
  ) => void;
  'room:rejoin': (
    payload: { roomCode: string; name?: string; clientId?: string },
    ack: (res: RoomJoinAck) => void,
  ) => void;
  'room:selectStage': (
    payload: { stageId: string },
    ack: (res: SimpleAck) => void,
  ) => void;
  'room:start': (payload: { solo?: boolean } | undefined, ack: (res: SimpleAck) => void) => void;
  'room:rematch': (ack: (res: SimpleAck) => void) => void;
  'room:return_lobby': (ack: (res: SimpleAck) => void) => void;
  'room:leave': () => void;
  'player:input': (input: PlayerInput) => void;
  'player:interact': () => void;
  'player:action_tap': () => void;
}

export interface ServerToClientEvents {
  'room:updated': (summary: RoomSummary) => void;
  'game:state': (snapshot: GameSnapshot) => void;
  'room:error': (payload: { message: string }) => void;
}
