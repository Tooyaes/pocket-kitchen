import type { AddressInfo } from 'node:net';
import { io as createClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { createPocketKitchenServer, type PocketKitchenServer } from '../src/server/socketServer.js';
import type { ClientToServerEvents, ServerToClientEvents } from '../src/shared/protocol.js';
import type { GameSnapshot, RoomSummary } from '../src/shared/types.js';

type TestClient = Socket<ServerToClientEvents, ClientToServerEvents>;

function waitForEvent<T>(
  socket: TestClient,
  event: keyof ServerToClientEvents,
  predicate: (data: T) => boolean = () => true,
  timeoutMs = 5000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler as never);
      reject(new Error(`Timed out waiting for event "${String(event)}"`));
    }, timeoutMs);

    const handler = (data: T) => {
      if (predicate(data)) {
        clearTimeout(timer);
        socket.off(event, handler as never);
        resolve(data);
      }
    };
    socket.on(event, handler as never);
  });
}

describe('Express + Socket.IO server integration', () => {
  let server: PocketKitchenServer | null = null;
  const clients: TestClient[] = [];

  afterEach(async () => {
    for (const c of clients) {
      c.disconnect();
    }
    clients.length = 0;
    if (server) {
      await server.close();
      server = null;
    }
  });

  async function startTestServer(matchDurationSec = 1.2): Promise<string> {
    server = createPocketKitchenServer({
      tickRateHz: 20,
      matchDurationSec,
      rng: () => 0.2567,
    });
    await new Promise<void>((resolve) => {
      server!.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.httpServer.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  function connectClient(baseUrl: string): Promise<TestClient> {
    const client: TestClient = createClient(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
    });
    clients.push(client);
    return new Promise((resolve, reject) => {
      client.once('connect', () => resolve(client));
      client.once('connect_error', reject);
    });
  }

  it('serves /api/health and synchronizes 2 players through room join, movement, match finish, and rematch', async () => {
    const baseUrl = await startTestServer(0.9);

    // 1. Health endpoint
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as { ok: boolean; service: string };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.service).toBe('pocket-kitchen');

    // 2. Connect 2 clients
    const p1 = await connectClient(baseUrl);
    const p2 = await connectClient(baseUrl);

    // 3. P1 creates room -> 4-digit code
    const created = await new Promise<{ ok: boolean; roomCode?: string }>((resolve) => {
      p1.emit('room:create', {}, resolve);
    });
    expect(created.ok).toBe(true);
    expect(created.roomCode).toMatch(/^\d{4}$/);

    // 4. P2 joins room -> P1 receives room:updated with 2 members
    const p1LobbyUpdate = waitForEvent<RoomSummary>(
      p1,
      'room:updated',
      (s) => s.members.length === 2,
    );
    const joined = await new Promise<{ ok: boolean; slot?: number }>((resolve) => {
      p2.emit('room:join', { roomCode: created.roomCode! }, resolve);
    });
    expect(joined.ok).toBe(true);
    expect(joined.slot).toBe(2);
    const summary = await p1LobbyUpdate;
    expect(summary.members).toHaveLength(2);

    // 5. Start 2-player game -> both clients receive playing snapshots
    const p2StartState = waitForEvent<GameSnapshot>(
      p2,
      'game:state',
      (s) => s.phase === 'playing',
    );
    const started = await new Promise<{ ok: boolean }>((resolve) => {
      p1.emit('room:start', { solo: false }, resolve);
    });
    expect(started.ok).toBe(true);
    const initialSnap = await p2StartState;
    expect(initialSnap.players).toHaveLength(2);
    const startX = initialSnap.players[0].x;

    // 6. P1 moves right -> P2 observes synchronized position update
    const p2MovedState = waitForEvent<GameSnapshot>(
      p2,
      'game:state',
      (s) => s.players[0].x > startX + 0.15,
    );
    p1.emit('player:input', { moveX: 1, moveY: 0, actionHeld: false });
    const movedSnap = await p2MovedState;
    expect(movedSnap.players[0].x).toBeGreaterThan(startX + 0.15);

    // 7. Wait for match timer to expire -> both clients receive finished state with result
    const p2Finished = waitForEvent<GameSnapshot>(
      p2,
      'game:state',
      (s) => s.phase === 'finished' && s.result !== null,
      4000,
    );
    const finishedSnap = await p2Finished;
    expect(finishedSnap.result).not.toBeNull();
    expect(finishedSnap.timeRemaining).toBe(0);

    // 8. P2 triggers one-tap rematch -> P1 receives fresh playing snapshot
    const p1RematchState = waitForEvent<GameSnapshot>(
      p1,
      'game:state',
      (s) => s.phase === 'playing' && s.timeRemaining > 0.5,
    );
    const rematchAck = await new Promise<{ ok: boolean }>((resolve) => {
      p2.emit('room:rematch', resolve);
    });
    expect(rematchAck.ok).toBe(true);
    const rematchSnap = await p1RematchState;
    expect(rematchSnap.score).toBe(0);
    expect(rematchSnap.players).toHaveLength(2);
  });

  it('allows single player to start solo practice mode over Socket.IO', async () => {
    const baseUrl = await startTestServer(5);
    const p1 = await connectClient(baseUrl);

    const created = await new Promise<{ ok: boolean; roomCode?: string }>((resolve) => {
      p1.emit('room:create', {}, resolve);
    });
    expect(created.ok).toBe(true);

    const statePromise = waitForEvent<GameSnapshot>(
      p1,
      'game:state',
      (s) => s.phase === 'playing' && s.soloMode === true,
    );
    const started = await new Promise<{ ok: boolean }>((resolve) => {
      p1.emit('room:start', { solo: true }, resolve);
    });
    expect(started.ok).toBe(true);
    const snap = await statePromise;
    expect(snap.players).toHaveLength(1);
    expect(snap.soloMode).toBe(true);
  });
});
