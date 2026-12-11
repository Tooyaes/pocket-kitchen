import type { DurableObjectNamespace, Fetcher } from '@cloudflare/workers-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildRoomWebSocketUrl, NetworkClient } from '../src/client/network.js';
import { RoomSession } from '../src/engine/roomSession.js';
import type { GameSnapshot, RoomSummary } from '../src/shared/types.js';
import { handleWorkerFetch, type WorkerEnv } from '../src/worker/index.js';

/**
 * Lightweight in-process WebSocket mock wired directly to a RoomSession map,
 * enabling deterministic end-to-end tests of NetworkClient <-> RoomSession.
 */
class InMemoryWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readyState = InMemoryWebSocket.CONNECTING;
  url: string;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  private session: RoomSession;
  private connId: string;

  constructor(url: string, session: RoomSession, connId: string) {
    this.url = url;
    this.session = session;
    this.connId = connId;

    this.session.addConnection({
      id: this.connId,
      send: (data: string) => {
        if (this.readyState !== InMemoryWebSocket.OPEN) return;
        this.onmessage?.({ data } as MessageEvent);
      },
      close: () => {
        this.simulateDrop();
      },
    });

    queueMicrotask(() => {
      if (this.readyState !== InMemoryWebSocket.CONNECTING) return;
      this.readyState = InMemoryWebSocket.OPEN;
      this.onopen?.({} as Event);
    });
  }

  send(data: string): void {
    if (this.readyState !== InMemoryWebSocket.OPEN) {
      throw new Error('Socket not open');
    }
    this.session.handleRawMessage(this.connId, data);
  }

  close(_code?: number, _reason?: string): void {
    if (this.readyState === InMemoryWebSocket.CLOSED) return;
    this.readyState = InMemoryWebSocket.CLOSED;
    this.session.handleDisconnect(this.connId);
    this.onclose?.({} as CloseEvent);
  }

  simulateDrop(): void {
    if (this.readyState === InMemoryWebSocket.CLOSED) return;
    this.readyState = InMemoryWebSocket.CLOSED;
    this.session.handleDisconnect(this.connId);
    this.onclose?.({} as CloseEvent);
  }
}

describe('Cloudflare Worker router (src/worker/index.ts)', () => {
  it('routes /api/health, /api/rooms (with 409 retry), /api/ws/:roomCode validation, and ASSETS fallback', async () => {
    let initAttempts = 0;
    const forwardedUrls: string[] = [];

    const mockNamespace = {
      idFromName: (name: string) => ({ name }) as unknown as ReturnType<DurableObjectNamespace['idFromName']>,
      get: (id: { name: string }) => ({
        fetch: async (input: RequestInfo | URL) => {
          const req = input instanceof Request ? input : new Request(input);
          const url = new URL(req.url);
          if (url.pathname === '/init') {
            initAttempts += 1;
            // First attempt collides (409), second succeeds
            if (initAttempts === 1) {
              return Response.json({ ok: false }, { status: 409 });
            }
            return Response.json({ ok: true, roomCode: id.name }, { status: 200 });
          }
          forwardedUrls.push(`${id.name}:${url.pathname}`);
          return new Response('upgraded', { status: 200 });
        },
      }),
    } as unknown as DurableObjectNamespace;

    const mockAssets = {
      fetch: async (req: Request) =>
        new Response(`asset:${new URL(req.url).pathname}`, { status: 200 }),
    } as unknown as Fetcher;

    const env: WorkerEnv = {
      KITCHEN_ROOMS: mockNamespace,
      ASSETS: mockAssets,
    };

    // 1. GET /api/health
    const healthRes = await handleWorkerFetch(new Request('https://example.com/api/health'), env);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      service: string;
      version: string;
      runtime: string;
    };
    expect(health).toEqual({
      ok: true,
      service: 'pocket-kitchen',
      version: '1.3.0',
      runtime: 'cloudflare-workers',
    });

    // 2. POST /api/rooms retries after 409 and returns valid 4-digit roomCode
    const createRes = await handleWorkerFetch(
      new Request('https://example.com/api/rooms', { method: 'POST' }),
      env,
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { ok: boolean; roomCode: string };
    expect(created.ok).toBe(true);
    expect(created.roomCode).toMatch(/^\d{4}$/);
    expect(initAttempts).toBe(2);

    // 3. Invalid roomCode on /api/ws/:roomCode -> 400
    const badCodeRes = await handleWorkerFetch(
      new Request('https://example.com/api/ws/abc', {
        headers: { Upgrade: 'websocket' },
      }),
      env,
    );
    expect(badCodeRes.status).toBe(400);

    // 4. Missing Upgrade header -> 426
    const noUpgradeRes = await handleWorkerFetch(
      new Request('https://example.com/api/ws/4829'),
      env,
    );
    expect(noUpgradeRes.status).toBe(426);

    // 5. Valid WebSocket upgrade forwarded to matching DO
    const wsRes = await handleWorkerFetch(
      new Request('https://example.com/api/ws/4829', {
        headers: { Upgrade: 'websocket' },
      }),
      env,
    );
    expect(wsRes.status).toBe(200);
    expect(forwardedUrls).toEqual(['4829:/api/ws/4829']);

    // 6. Unknown /api/* returns JSON 404
    const api404 = await handleWorkerFetch(new Request('https://example.com/api/unknown'), env);
    expect(api404.status).toBe(404);

    // 7. Non-API paths delegate to ASSETS
    const rootRes = await handleWorkerFetch(new Request('https://example.com/'), env);
    expect(rootRes.status).toBe(200);
    expect(await rootRes.text()).toBe('asset:/');
  });
});

describe('NetworkClient (standard WebSocket client)', () => {
  const sessions = new Map<string, RoomSession>();
  const clients: NetworkClient[] = [];
  const sockets: InMemoryWebSocket[] = [];
  const origWebSocket = globalThis.WebSocket;

  afterEach(() => {
    for (const c of clients) {
      c.dispose();
    }
    clients.length = 0;
    sockets.length = 0;
    for (const s of sessions.values()) {
      s.destroy();
    }
    sessions.clear();
    globalThis.WebSocket = origWebSocket;
    vi.useRealTimers();
  });

  function setupHarness(roomCode = '4829', matchDurationSec = 10) {
    globalThis.WebSocket = InMemoryWebSocket as unknown as typeof WebSocket;
    let connSeq = 0;

    const getOrCreateSession = (code: string) => {
      let s = sessions.get(code);
      if (!s) {
        s = new RoomSession({
          roomCode: code,
          tickRateHz: 20,
          matchDurationSec,
          lobbyGraceMs: 60_000,
          playingGraceMs: 60_000,
          rng: () => 0.2,
        });
        sessions.set(code, s);
      }
      return s;
    };

    const fetchFn: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/health')) {
        return Response.json({
          ok: true,
          service: 'pocket-kitchen',
          version: '1.3.0',
          runtime: 'cloudflare-workers',
        });
      }
      if (url.endsWith('/api/rooms')) {
        const s = getOrCreateSession(roomCode);
        s.reserve();
        return Response.json({ ok: true, roomCode });
      }
      return new Response('Not Found', { status: 404 });
    };

    const webSocketFactory = (url: string): WebSocket => {
      const match = url.match(/\/api\/ws\/(\d{4})$/);
      const code = match?.[1] ?? roomCode;
      const ws = new InMemoryWebSocket(url, getOrCreateSession(code), `ws_${++connSeq}`);
      sockets.push(ws);
      return ws as unknown as WebSocket;
    };

    return { fetchFn, webSocketFactory, getOrCreateSession };
  }

  it('auto-detects ws:// for http and wss:// for https', () => {
    expect(buildRoomWebSocketUrl('4829', { protocol: 'http:', host: '127.0.0.1:8787' })).toBe(
      'ws://127.0.0.1:8787/api/ws/4829',
    );
    expect(buildRoomWebSocketUrl('4829', { protocol: 'https:', host: 'pocket.example.workers.dev' })).toBe(
      'wss://pocket.example.workers.dev/api/ws/4829',
    );
  });

  it('synchronizes 2 NetworkClients through create, join, stage select, start, disconnect auto-reconnect & rejoin', async () => {
    const { fetchFn, webSocketFactory } = setupHarness('4829', 30);

    const hostSummaries: RoomSummary[] = [];
    const guestSummaries: RoomSummary[] = [];
    const guestSnapshots: GameSnapshot[] = [];
    let guestDisconnectedCount = 0;
    let guestReconnectResolve: (() => void) | null = null;
    const guestReconnected = new Promise<void>((resolve) => {
      guestReconnectResolve = resolve;
    });

    const host = new NetworkClient(
      {
        onConnect: () => {},
        onDisconnect: () => {},
        onRoomUpdated: (s) => hostSummaries.push(s),
        onGameState: () => {},
        onRoomError: () => {},
      },
      {
        clientId: 'net-host-1',
        baseUrl: 'https://kitchen.example.workers.dev',
        skipInitialHealthCheck: true,
        heartbeatIntervalMs: 0,
        fetchFn,
        webSocketFactory,
      },
    );
    clients.push(host);

    const guest = new NetworkClient(
      {
        onConnect: () => {
          guestReconnectResolve?.();
        },
        onDisconnect: () => {
          guestDisconnectedCount += 1;
        },
        onRoomUpdated: (s) => guestSummaries.push(s),
        onGameState: (snap) => guestSnapshots.push(snap),
        onRoomError: () => {},
      },
      {
        clientId: 'net-guest-2',
        baseUrl: 'https://kitchen.example.workers.dev',
        skipInitialHealthCheck: true,
        heartbeatIntervalMs: 0,
        reconnectBaseMs: 20,
        reconnectMaxMs: 50,
        fetchFn,
        webSocketFactory,
      },
    );
    clients.push(guest);

    // 1. Host creates room & guest joins
    const created = await host.createRoom();
    expect(created.ok).toBe(true);
    expect(created.roomCode).toBe('4829');

    const joined = await guest.joinRoom('4829');
    expect(joined.ok).toBe(true);
    expect(joined.slot).toBe(2);

    // 2. Stage selection: guest rejected, host succeeds & syncs to guest
    const guestStage = await guest.selectStage('stage_3');
    expect(guestStage.ok).toBe(false);
    expect(guestStage.errorCode).toBe('NOT_HOST');

    const hostStage = await host.selectStage('stage_3');
    expect(hostStage.ok).toBe(true);
    expect(guestSummaries[guestSummaries.length - 1]?.stageId).toBe('stage_3');

    // 3. Start 2P match on Stage 3
    const started = await host.startGame(false);
    expect(started.ok).toBe(true);
    expect(guestSnapshots.length).toBeGreaterThan(0);
    expect(guestSnapshots[guestSnapshots.length - 1].stageId).toBe('stage_3');

    // 4. Simulate unexpected WebSocket drop on guest -> triggers disconnect + auto-reconnect
    const guestWs = sockets[sockets.length - 1];
    guestWs.simulateDrop();
    expect(guestDisconnectedCount).toBe(1);

    await guestReconnected;
    expect(guest.isConnected()).toBe(true);

    // 5. Rejoin preserves slot 2 and active Stage 3 playing snapshot
    const rejoined = await guest.rejoinRoom('4829');
    expect(rejoined.ok).toBe(true);
    expect(rejoined.slot).toBe(2);
    expect(rejoined.snapshot?.phase).toBe('playing');
    expect(rejoined.snapshot?.stageId).toBe('stage_3');
    expect(hostSummaries[hostSummaries.length - 1]?.members.every((m) => m.connected)).toBe(true);
  });

  it('resolves ack requests with TIMEOUT when server does not reply within timeout window', async () => {
    vi.useFakeTimers();
    globalThis.WebSocket = InMemoryWebSocket as unknown as typeof WebSocket;

    const silentSocket = {
      readyState: InMemoryWebSocket.OPEN,
      onopen: null as ((ev: Event) => void) | null,
      onmessage: null as ((ev: MessageEvent) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
      onclose: null as ((ev: CloseEvent) => void) | null,
      send: () => {
        // Intentionally silent to simulate dropped packet / hung server
      },
      close: () => {
        silentSocket.readyState = InMemoryWebSocket.CLOSED;
      },
    };

    const client = new NetworkClient(
      {
        onConnect: () => {},
        onDisconnect: () => {},
        onRoomUpdated: () => {},
        onGameState: () => {},
        onRoomError: () => {},
      },
      {
        clientId: 'timeout-test',
        baseUrl: 'http://127.0.0.1:8787',
        ackTimeoutMs: 500,
        heartbeatIntervalMs: 0,
        skipInitialHealthCheck: true,
        webSocketFactory: () => {
          queueMicrotask(() => silentSocket.onopen?.({} as Event));
          return silentSocket as unknown as WebSocket;
        },
      },
    );
    clients.push(client);

    const joinPromise = client.joinRoom('4829');
    await vi.advanceTimersByTimeAsync(600);
    const ack = await joinPromise;
    expect(ack.ok).toBe(false);
    expect(ack.errorCode).toBe('TIMEOUT');
  });
});
