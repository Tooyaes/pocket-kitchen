import type { GameSnapshot, PlayerInput, PlayerSlot, RoomSummary } from './types.js';

export interface RoomJoinAck {
  ok: boolean;
  error?: string;
  roomCode?: string;
  playerId?: string;
  slot?: PlayerSlot;
  summary?: RoomSummary;
}

export interface SimpleAck {
  ok: boolean;
  error?: string;
}

export interface ClientToServerEvents {
  'room:create': (payload: { name?: string } | undefined, ack: (res: RoomJoinAck) => void) => void;
  'room:join': (payload: { roomCode: string; name?: string }, ack: (res: RoomJoinAck) => void) => void;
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
