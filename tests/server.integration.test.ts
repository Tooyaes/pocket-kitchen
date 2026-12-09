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

  async function startTestServer(
    matchDurationSec = 1.2,
    extra: { lobbyGraceMs?: number; playingGraceMs?: number } = {},
  ): Promise<string> {
    server = createPocketKitchenServer({
      tickRateHz: 20,
      matchDurationSec,
      lobbyGraceMs: extra.lobbyGraceMs,
      playingGraceMs: extra.playingGraceMs,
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

  it('supports host lobby grace period and mid-game guest auto-rejoin via persistent clientId', async () => {
    const baseUrl = await startTestServer(15, { lobbyGraceMs: 5000, playingGraceMs: 5000 });

    const host1 = await connectClient(baseUrl);
    const created = await new Promise<{ ok: boolean; roomCode?: string; playerId?: string }>((resolve) => {
      host1.emit('room:create', { clientId: 'host-persist-1' }, resolve);
    });
    expect(created.ok).toBe(true);
    expect(created.playerId).toBe('host-persist-1');
    const roomCode = created.roomCode!;

    // Host temporarily disconnects (simulating iOS app switch to paste link)
    host1.disconnect();
    await new Promise((r) => setTimeout(r, 80));

    // Guest joins while host is within grace period -> succeeds
    const guest1 = await connectClient(baseUrl);
    const guestJoined = await new Promise<{ ok: boolean; slot?: number; playerId?: string }>((resolve) => {
      guest1.emit('room:join', { roomCode, clientId: 'guest-persist-2' }, resolve);
    });
    expect(guestJoined.ok).toBe(true);
    expect(guestJoined.slot).toBe(2);
    expect(guestJoined.playerId).toBe('guest-persist-2');

    // Host reconnects on a new socket with same clientId -> rejoins slot 1
    const host2 = await connectClient(baseUrl);
    const hostRejoined = await new Promise<{ ok: boolean; slot?: number }>((resolve) => {
      host2.emit('room:rejoin', { roomCode, clientId: 'host-persist-1' }, resolve);
    });
    expect(hostRejoined.ok).toBe(true);
    expect(hostRejoined.slot).toBe(1);

    // Start 2P game
    const p2Start = waitForEvent<GameSnapshot>(guest1, 'game:state', (s) => s.phase === 'playing');
    const started = await new Promise<{ ok: boolean }>((resolve) => {
      host2.emit('room:start', { solo: false }, resolve);
    });
    expect(started.ok).toBe(true);
    const initialSnap = await p2Start;
    const p2InitialX = initialSnap.players.find((p) => p.id === 'guest-persist-2')!.x;

    // Guest disconnects mid-game -> host observes P2 connected=false (still present in snapshot)
    const hostSeesP2Disconnected = waitForEvent<GameSnapshot>(
      host2,
      'game:state',
      (s) => s.players.some((p) => p.id === 'guest-persist-2' && !p.connected),
    );
    guest1.disconnect();
    const discSnap = await hostSeesP2Disconnected;
    expect(discSnap.players).toHaveLength(2);

    // Guest reconnects on a brand new socket with same clientId -> resumes control!
    const guest2 = await connectClient(baseUrl);
    const guestRejoined = await new Promise<{
      ok: boolean;
      slot?: number;
      snapshot?: GameSnapshot | null;
    }>((resolve) => {
      guest2.emit('room:rejoin', { roomCode, clientId: 'guest-persist-2' }, resolve);
    });
    expect(guestRejoined.ok).toBe(true);
    expect(guestRejoined.slot).toBe(2);
    expect(guestRejoined.snapshot?.phase).toBe('playing');

    const hostSeesP2Moving = waitForEvent<GameSnapshot>(
      host2,
      'game:state',
      (s) => {
        const p2 = s.players.find((p) => p.id === 'guest-persist-2');
        return Boolean(p2 && p2.connected && p2.x < p2InitialX - 0.15);
      },
    );
    guest2.emit('player:input', { moveX: -1, moveY: 0, actionHeld: false });
    const movedSnap = await hostSeesP2Moving;
    const restoredP2 = movedSnap.players.find((p) => p.id === 'guest-persist-2')!;
    expect(restoredP2.connected).toBe(true);
    expect(restoredP2.x).toBeLessThan(p2InitialX - 0.15);
  });

  it('cleans up room after grace period expires and returns ROOM_NOT_FOUND', async () => {
    const baseUrl = await startTestServer(10, { lobbyGraceMs: 140, playingGraceMs: 140 });

    const host = await connectClient(baseUrl);
    const created = await new Promise<{ ok: boolean; roomCode?: string }>((resolve) => {
      host.emit('room:create', { clientId: 'host-expire' }, resolve);
    });
    expect(created.ok).toBe(true);

    host.disconnect();
    await new Promise((r) => setTimeout(r, 260));

    const lateGuest = await connectClient(baseUrl);
    const res = await new Promise<{ ok: boolean; errorCode?: string }>((resolve) => {
      lateGuest.emit('room:join', { roomCode: created.roomCode!, clientId: 'guest-late' }, resolve);
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('ROOM_NOT_FOUND');
  });

  it('synchronizes lobby stage selection from host to guest, rejects non-host selection, and preserves selected stage across start and rematch', async () => {
    const baseUrl = await startTestServer(10);
    const host = await connectClient(baseUrl);
    const guest = await connectClient(baseUrl);

    const created = await new Promise<{ ok: boolean; roomCode?: string }>((resolve) => {
      host.emit('room:create', { clientId: 'host-stage-1' }, resolve);
    });
    expect(created.ok).toBe(true);

    const joined = await new Promise<{ ok: boolean }>((resolve) => {
      guest.emit('room:join', { roomCode: created.roomCode!, clientId: 'guest-stage-2' }, resolve);
    });
    expect(joined.ok).toBe(true);

    // Non-host attempt to change stage is rejected
    const guestRejected = await new Promise<{ ok: boolean; errorCode?: string }>((resolve) => {
      guest.emit('room:selectStage', { stageId: 'stage_3' }, resolve);
    });
    expect(guestRejected.ok).toBe(false);
    expect(guestRejected.errorCode).toBe('NOT_HOST');

    // Host selects Stage 3 -> guest receives real-time room:updated with stage_3
    const guestSeesStage3 = waitForEvent<RoomSummary>(
      guest,
      'room:updated',
      (s) => s.stageId === 'stage_3',
    );
    const hostSelected = await new Promise<{ ok: boolean }>((resolve) => {
      host.emit('room:selectStage', { stageId: 'stage_3' }, resolve);
    });
    expect(hostSelected.ok).toBe(true);
    const syncedSummary = await guestSeesStage3;
    expect(syncedSummary.stageId).toBe('stage_3');

    // Start 2P game -> both clients receive playing snapshot on Stage 3 with pizza orders
    const guestStartSnap = waitForEvent<GameSnapshot>(
      guest,
      'game:state',
      (s) => s.phase === 'playing' && s.stageId === 'stage_3',
    );
    const started = await new Promise<{ ok: boolean }>((resolve) => {
      host.emit('room:start', { solo: false }, resolve);
    });
    expect(started.ok).toBe(true);
    const snap = await guestStartSnap;
    expect(snap.stageId).toBe('stage_3');
    expect(
      snap.orders.every((o) =>
        ['margherita_pizza', 'pepperoni_pizza', 'veggie_pizza'].includes(o.recipeId),
      ),
    ).toBe(true);

    // Rematch keeps Stage 3
    const rematchSnapPromise = waitForEvent<GameSnapshot>(
      host,
      'game:state',
      (s) => s.phase === 'playing' && s.stageId === 'stage_3' && s.tick === 0,
    );
    const rematchAck = await new Promise<{ ok: boolean }>((resolve) => {
      guest.emit('room:rematch', resolve);
    });
    expect(rematchAck.ok).toBe(true);
    const rematchSnap = await rematchSnapPromise;
    expect(rematchSnap.stageId).toBe('stage_3');
  });
});
