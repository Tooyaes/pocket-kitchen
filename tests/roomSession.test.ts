import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIngredientItem } from '../src/engine/kitchenLogic.js';
import {
  RoomSession,
  SESSION_LOBBY_GRACE_MS,
  SESSION_PLAYING_GRACE_MS,
} from '../src/engine/roomSession.js';
import type { RoomJoinAck, ServerWsMessage, SimpleAck } from '../src/shared/protocol.js';

interface FakeClient {
  id: string;
  messages: ServerWsMessage[];
  send: (msg: Record<string, unknown>) => void;
  request: <T extends RoomJoinAck | SimpleAck>(
    type: string,
    payload?: Record<string, unknown>,
  ) => T;
  disconnect: () => void;
}

function attachFakeClient(session: RoomSession, id: string): FakeClient {
  const messages: ServerWsMessage[] = [];
  let reqSeq = 0;

  session.addConnection({
    id,
    send: (raw) => {
      messages.push(JSON.parse(raw) as ServerWsMessage);
    },
  });

  return {
    id,
    messages,
    send: (msg) => {
      session.handleRawMessage(id, JSON.stringify(msg));
    },
    request: <T extends RoomJoinAck | SimpleAck>(
      type: string,
      payload?: Record<string, unknown>,
    ): T => {
      const reqId = `${id}_req_${++reqSeq}`;
      session.handleRawMessage(id, JSON.stringify({ type, reqId, payload }));
      const ackMsg = [...messages]
        .reverse()
        .find((m): m is Extract<ServerWsMessage, { type: 'ack' }> => m.type === 'ack' && m.reqId === reqId);
      if (!ackMsg) {
        throw new Error(`No ack received for ${type} (${reqId})`);
      }
      return ackMsg.data as T;
    },
    disconnect: () => {
      session.handleDisconnect(id);
    },
  };
}

describe('RoomSession (Durable Object single-room WebSocket protocol)', () => {
  let session: RoomSession | null = null;

  afterEach(() => {
    session?.destroy();
    session = null;
    vi.useRealTimers();
  });

  it('handles reservation, create, 2-player join, 3rd-player rejection, stage selection sync, and host transfer on leave', () => {
    session = new RoomSession({ roomCode: '4829', rng: () => 0.1 });

    // Reservation succeeds once and blocks concurrent reservation
    expect(session.reserve()).toBe(true);
    expect(session.isOccupied()).toBe(true);
    expect(session.reserve()).toBe(false);

    const host = attachFakeClient(session, 'c1');
    const guest = attachFakeClient(session, 'c2');
    const third = attachFakeClient(session, 'c3');

    // Join before room:create returns ROOM_NOT_FOUND
    const prematureJoin = guest.request<RoomJoinAck>('room:join', {
      roomCode: '4829',
      clientId: 'guest-id',
    });
    expect(prematureJoin.ok).toBe(false);
    expect(prematureJoin.errorCode).toBe('ROOM_NOT_FOUND');

    // Host creates room
    const created = host.request<RoomJoinAck>('room:create', { clientId: 'host-id' });
    expect(created.ok).toBe(true);
    expect(created.roomCode).toBe('4829');
    expect(created.slot).toBe(1);
    expect(created.summary?.stageId).toBe('stage_1');

    // Guest joins room -> both receive room:updated
    const joined = guest.request<RoomJoinAck>('room:join', {
      roomCode: '4829',
      clientId: 'guest-id',
    });
    expect(joined.ok).toBe(true);
    expect(joined.slot).toBe(2);
    expect(joined.summary?.members).toHaveLength(2);

    // 3rd player rejected as ROOM_FULL
    const fullRes = third.request<RoomJoinAck>('room:join', {
      roomCode: '4829',
      clientId: 'third-id',
    });
    expect(fullRes.ok).toBe(false);
    expect(fullRes.errorCode).toBe('ROOM_FULL');

    // Non-host stage selection rejected
    const nonHostStage = guest.request<SimpleAck>('room:selectStage', { stageId: 'stage_3' });
    expect(nonHostStage.ok).toBe(false);
    expect(nonHostStage.errorCode).toBe('NOT_HOST');

    // Invalid stage rejected
    const badStage = host.request<SimpleAck>('room:selectStage', { stageId: 'stage_999' });
    expect(badStage.ok).toBe(false);
    expect(badStage.errorCode).toBe('INVALID_STAGE');

    // Host selects stage_3 -> guest receives real-time room:updated
    const hostStage = host.request<SimpleAck>('room:selectStage', { stageId: 'stage_3' });
    expect(hostStage.ok).toBe(true);
    const guestStageUpdates = guest.messages.filter(
      (m): m is Extract<ServerWsMessage, { type: 'room:updated' }> =>
        m.type === 'room:updated' && m.payload.stageId === 'stage_3',
    );
    expect(guestStageUpdates.length).toBeGreaterThanOrEqual(1);

    // Host leaves explicitly -> guest becomes host
    host.send({ type: 'room:leave' });
    const summaryAfterHostLeft = session.getRoomSummary()!;
    expect(summaryAfterHostLeft.members).toHaveLength(1);
    expect(summaryAfterHostLeft.members[0].id).toBe('guest-id');
    expect(summaryAfterHostLeft.members[0].isHost).toBe(true);

    // Guest leaves -> room resets and broadcasts room:closed
    guest.send({ type: 'room:leave' });
    expect(session.isActive()).toBe(false);
    expect(guest.messages.some((m) => m.type === 'room:closed')).toBe(true);
  });

  it('runs 20Hz match loop on Stage 3, syncs movement, pushes game:over, and supports one-tap rematch & return_lobby', () => {
    vi.useFakeTimers();
    session = new RoomSession({
      roomCode: '7310',
      tickRateHz: 20,
      matchDurationSec: 0.5,
      rng: () => 0.25,
    });

    const host = attachFakeClient(session, 'h1');
    const guest = attachFakeClient(session, 'g1');
    host.request<RoomJoinAck>('room:create', { clientId: 'host-3' });
    guest.request<RoomJoinAck>('room:join', { roomCode: '7310', clientId: 'guest-3' });
    expect(host.request<SimpleAck>('room:selectStage', { stageId: 'stage_3' }).ok).toBe(true);

    // Start 2P match
    const startAck = host.request<SimpleAck>('room:start', { solo: false });
    expect(startAck.ok).toBe(true);

    // Mid-game stage change is blocked
    const midGameStage = host.request<SimpleAck>('room:selectStage', { stageId: 'stage_1' });
    expect(midGameStage.ok).toBe(false);
    expect(midGameStage.errorCode).toBe('GAME_IN_PROGRESS');

    const initialState = guest.messages.find(
      (m): m is Extract<ServerWsMessage, { type: 'game:state' }> => m.type === 'game:state',
    )!;
    expect(initialState.payload.stageId).toBe('stage_3');
    expect(
      initialState.payload.orders.every((o) =>
        ['margherita_pizza', 'pepperoni_pizza', 'veggie_pizza'].includes(o.recipeId),
      ),
    ).toBe(true);
    const startX = initialState.payload.players[0].x;

    // Host moves right and advances 200ms
    host.send({ type: 'player:input', payload: { moveX: 1, moveY: 0, actionHeld: false } });
    vi.advanceTimersByTime(200);

    const movedStates = guest.messages.filter(
      (m): m is Extract<ServerWsMessage, { type: 'game:state' }> =>
        m.type === 'game:state' && m.payload.players[0].x > startX + 0.1,
    );
    expect(movedStates.length).toBeGreaterThan(0);

    // Advance past match end -> game:over pushed to both players
    vi.advanceTimersByTime(500);
    const gameOver = guest.messages.find(
      (m): m is Extract<ServerWsMessage, { type: 'game:over' }> => m.type === 'game:over',
    );
    expect(gameOver).toBeDefined();
    expect(gameOver!.payload.stageId).toBe('stage_3');
    expect(gameOver!.payload.snapshot.phase).toBe('finished');

    // Guest triggers rematch -> Stage 3 preserved, score reset
    const rematchAck = guest.request<SimpleAck>('room:rematch');
    expect(rematchAck.ok).toBe(true);
    const lastState = [...host.messages]
      .reverse()
      .find((m): m is Extract<ServerWsMessage, { type: 'game:state' }> => m.type === 'game:state')!;
    expect(lastState.payload.phase).toBe('playing');
    expect(lastState.payload.stageId).toBe('stage_3');
    expect(lastState.payload.tick).toBe(0);

    // Return to lobby
    const lobbyAck = host.request<SimpleAck>('room:return_lobby');
    expect(lobbyAck.ok).toBe(true);
    expect(session.getRoomSummary()?.phase).toBe('lobby');
  });

  it('preserves lobby (90s) and playing (60s) disconnect grace periods, restores position & heldItem on rejoin, and expires cleanly', () => {
    vi.useFakeTimers();
    session = new RoomSession({
      roomCode: '5512',
      tickRateHz: 20,
      matchDurationSec: 120,
      rng: () => 0.4,
    });

    // 1. Lobby grace period (default 90s): host disconnects, guest joins, host rejoins at 80s
    const host1 = attachFakeClient(session, 'h_sock_1');
    host1.request<RoomJoinAck>('room:create', { clientId: 'persist-host' });
    host1.disconnect();

    vi.advanceTimersByTime(SESSION_LOBBY_GRACE_MS - 10_000);
    expect(session.isActive()).toBe(true);

    const guest1 = attachFakeClient(session, 'g_sock_1');
    const guestJoin = guest1.request<RoomJoinAck>('room:join', {
      roomCode: '5512',
      clientId: 'persist-guest',
    });
    expect(guestJoin.ok).toBe(true);
    expect(guestJoin.slot).toBe(2);

    const host2 = attachFakeClient(session, 'h_sock_2');
    const hostRejoin = host2.request<RoomJoinAck>('room:rejoin', {
      roomCode: '5512',
      clientId: 'persist-host',
    });
    expect(hostRejoin.ok).toBe(true);
    expect(hostRejoin.slot).toBe(1);
    expect(hostRejoin.summary?.members.every((m) => m.connected)).toBe(true);

    // 2. Start 2P game and mutate guest position & held item
    expect(host2.request<SimpleAck>('room:start', { solo: false }).ok).toBe(true);
    const engine = session.getEngine()!;
    const p2 = engine.getPlayer('persist-guest')!;
    p2.x = 6.25;
    p2.y = 5.25;
    p2.heldItem = createIngredientItem('cheese');

    // Guest disconnects mid-game
    guest1.disconnect();
    expect(engine.getPlayer('persist-guest')?.connected).toBe(false);

    // Guest rejoins after 45s (within 60s playing grace period)
    vi.advanceTimersByTime(SESSION_PLAYING_GRACE_MS - 15_000);
    const guest2 = attachFakeClient(session, 'g_sock_2');
    const guestRejoin = guest2.request<RoomJoinAck>('room:rejoin', {
      roomCode: '5512',
      clientId: 'persist-guest',
    });
    expect(guestRejoin.ok).toBe(true);
    expect(guestRejoin.slot).toBe(2);
    const restored = guestRejoin.snapshot?.players.find((p) => p.id === 'persist-guest')!;
    expect(restored.connected).toBe(true);
    expect(restored.x).toBe(6.25);
    expect(restored.y).toBe(5.25);
    expect(restored.heldItem?.kind).toBe('ingredient');

    // Stale disconnect from old socket must NOT affect reconnected guest
    guest1.disconnect();
    expect(engine.getPlayer('persist-guest')?.connected).toBe(true);

    // Both disconnect and exceed 60s grace period -> room cleaned up
    host2.disconnect();
    guest2.disconnect();
    vi.advanceTimersByTime(SESSION_PLAYING_GRACE_MS);
    expect(session.isActive()).toBe(false);

    const lateClient = attachFakeClient(session, 'late_1');
    const lateJoin = lateClient.request<RoomJoinAck>('room:join', {
      roomCode: '5512',
      clientId: 'late-id',
    });
    expect(lateJoin.ok).toBe(false);
    expect(lateJoin.errorCode).toBe('ROOM_NOT_FOUND');
  });

  it('handles ping/pong heartbeat and never crashes on malformed JSON or unknown commands', () => {
    session = new RoomSession({ roomCode: '1024', now: () => 1_700_000_000_000 });
    const client = attachFakeClient(session, 'c1');

    // Ping / pong
    client.send({ type: 'ping', reqId: 'p1', ts: 12345 });
    expect(client.messages[0]).toEqual({
      type: 'pong',
      reqId: 'p1',
      ts: 12345,
      serverTs: 1_700_000_000_000,
    });

    // Malformed JSON -> room:error, no throw
    expect(() => session!.handleRawMessage('c1', '{not valid json')).not.toThrow();
    expect(client.messages.some((m) => m.type === 'room:error')).toBe(true);

    // Non-object JSON -> room:error, no throw
    expect(() => session!.handleRawMessage('c1', '["array"]')).not.toThrow();

    // Unknown command with reqId -> error ack
    const unknownAck = client.request<SimpleAck>('room:does_not_exist');
    expect(unknownAck.ok).toBe(false);
    expect(unknownAck.errorCode).toBe('UNKNOWN');

    // Session still works normally afterward
    const created = client.request<RoomJoinAck>('room:create', { clientId: 'healthy-host' });
    expect(created.ok).toBe(true);
  });
});
