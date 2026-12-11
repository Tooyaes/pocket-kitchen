import type {
  DurableObjectNamespace,
  ExecutionContext,
  Fetcher,
} from '@cloudflare/workers-types';
import { normalizeRoomCode } from '../engine/roomSession.js';
import type { CreateRoomResponse, HealthResponse } from '../shared/protocol.js';

export { KitchenRoomDO } from './roomDurableObject.js';

export interface WorkerEnv {
  KITCHEN_ROOMS: DurableObjectNamespace;
  ASSETS?: Fetcher;
}

const MAX_ROOM_ALLOCATION_ATTEMPTS = 25;

function randomRoomCode(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return String(arr[0] % 10000).padStart(4, '0');
  }
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0');
}

async function handleCreateRoomRequest(env: WorkerEnv): Promise<Response> {
  for (let attempt = 0; attempt < MAX_ROOM_ALLOCATION_ATTEMPTS; attempt++) {
    const roomCode = randomRoomCode();
    const id = env.KITCHEN_ROOMS.idFromName(roomCode);
    const stub = env.KITCHEN_ROOMS.get(id);

    const initRes = await stub.fetch('https://kitchen-room.internal/init', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Room-Code': roomCode,
      },
      body: JSON.stringify({ roomCode }),
    });

    if (initRes.status === 409) {
      continue;
    }

    if (initRes.ok) {
      const payload: CreateRoomResponse = { ok: true, roomCode };
      return Response.json(payload, { status: 200 });
    }
  }

  const errorPayload: CreateRoomResponse = {
    ok: false,
    error: '空いているルームコードを割り当てられませんでした。もう一度お試しください',
    errorCode: 'UNKNOWN',
  };
  return Response.json(errorPayload, { status: 503 });
}

export async function handleWorkerFetch(
  request: Request,
  env: WorkerEnv,
  _ctx?: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);

  // Health endpoint
  if (request.method === 'GET' && url.pathname === '/api/health') {
    const body: HealthResponse = {
      ok: true,
      service: 'pocket-kitchen',
      version: '1.3.0',
      runtime: 'cloudflare-workers',
    };
    return Response.json(body, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  // Allocate a unique 4-digit room code on an available Durable Object
  if (request.method === 'POST' && url.pathname === '/api/rooms') {
    return handleCreateRoomRequest(env);
  }

  // Forward WebSocket upgrade for a specific 4-digit room code to its Durable Object
  const wsMatch = url.pathname.match(/^\/api\/ws\/([^/]+)$/);
  if (wsMatch) {
    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', { status: 405 });
    }
    const rawCode = decodeURIComponent(wsMatch[1]);
    const roomCode = normalizeRoomCode(rawCode);
    if (roomCode.length !== 4 || roomCode !== rawCode) {
      return Response.json(
        { ok: false, error: '4桁のルームコードを指定してください', errorCode: 'INVALID_CODE' },
        { status: 400 },
      );
    }

    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }

    const id = env.KITCHEN_ROOMS.idFromName(roomCode);
    const stub = env.KITCHEN_ROOMS.get(id);

    // Forward original Request directly to preserve WebSocket upgrade semantics
    return stub.fetch(
      request as unknown as Parameters<typeof stub.fetch>[0],
    ) as unknown as Promise<Response>;
  }

  // Unknown API routes return clean JSON 404 instead of SPA fallback HTML
  if (url.pathname.startsWith('/api/')) {
    return Response.json({ ok: false, error: 'Not Found' }, { status: 404 });
  }

  // Serve Vite static assets (SPA fallback handled by Workers Static Assets)
  if (env.ASSETS) {
    return env.ASSETS.fetch(
      request as unknown as Parameters<Fetcher['fetch']>[0],
    ) as unknown as Promise<Response>;
  }

  return new Response('Pocket Kitchen Worker is running. Build client assets with `npm run build`.', {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

export default {
  fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    return handleWorkerFetch(request, env, ctx);
  },
};
