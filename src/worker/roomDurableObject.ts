import type {
  DurableObjectState,
  WebSocket as CfWebSocket,
} from '@cloudflare/workers-types';
import { normalizeRoomCode, RoomSession } from '../engine/roomSession.js';

declare const WebSocketPair: {
  new (): { 0: CfWebSocket; 1: CfWebSocket };
};

interface InitRequestBody {
  roomCode?: string;
}

export class KitchenRoomDO {
  private session: RoomSession | null = null;
  private connCounter = 0;

  constructor(_state: DurableObjectState) {
    // State is kept in-memory for 20Hz authoritative game loop;
    // SQLite-backed migration (`new_sqlite_classes`) enables Cloudflare Workers free tier.
  }

  private ensureSession(roomCode: string): RoomSession {
    const normalized = normalizeRoomCode(roomCode);
    if (!this.session) {
      this.session = new RoomSession({ roomCode: normalized });
    } else if (normalized.length === 4 && this.session.getRoomCode() !== normalized) {
      this.session.setRoomCode(normalized);
    }
    return this.session;
  }

  private extractRoomCode(request: Request, url: URL): string {
    const headerCode = request.headers.get('X-Room-Code');
    if (headerCode) {
      const normalized = normalizeRoomCode(headerCode);
      if (normalized.length === 4) return normalized;
    }
    const match = url.pathname.match(/\/api\/ws\/(\d{4})/);
    if (match?.[1]) {
      return match[1];
    }
    return '';
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Internal room reservation check called by POST /api/rooms
    if (request.method === 'POST' && url.pathname === '/init') {
      try {
        const body = (await request.json().catch(() => ({}))) as InitRequestBody;
        const code = normalizeRoomCode(body.roomCode ?? '');
        if (code.length !== 4) {
          return Response.json(
            { ok: false, error: '4桁のルームコードが必要です', errorCode: 'INVALID_CODE' },
            { status: 400 },
          );
        }
        const session = this.ensureSession(code);
        if (!session.reserve()) {
          return Response.json(
            { ok: false, error: 'Room code already in use' },
            { status: 409 },
          );
        }
        return Response.json({ ok: true, roomCode: code }, { status: 200 });
      } catch {
        return Response.json(
          { ok: false, error: 'ルームの初期化に失敗しました', errorCode: 'UNKNOWN' },
          { status: 500 },
        );
      }
    }

    // Optional lightweight room status inspection
    if (request.method === 'GET' && url.pathname === '/status') {
      const summary = this.session?.getRoomSummary() ?? null;
      return Response.json({
        ok: true,
        active: Boolean(this.session?.isActive()),
        summary,
      });
    }

    // WebSocket Upgrade for /api/ws/:roomCode
    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade request', { status: 426 });
    }

    const roomCode = this.extractRoomCode(request, url);
    if (roomCode.length !== 4) {
      return Response.json(
        { ok: false, error: '4桁のルームコードを指定してください', errorCode: 'INVALID_CODE' },
        { status: 400 },
      );
    }

    const session = this.ensureSession(roomCode);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.attachWebSocket(session, server);

    return new Response(null, {
      status: 101,
      webSocket: client,
    } as ResponseInit & { webSocket: CfWebSocket });
  }

  private attachWebSocket(session: RoomSession, socket: CfWebSocket): void {
    socket.accept();
    const connId = `conn_${++this.connCounter}_${Date.now().toString(36)}`;
    let closed = false;

    session.addConnection({
      id: connId,
      send: (data: string) => {
        if (!closed) {
          socket.send(data);
        }
      },
      close: (code?: number, reason?: string) => {
        if (!closed) {
          closed = true;
          try {
            socket.close(code, reason);
          } catch {
            // Ignore close errors
          }
        }
      },
    });

    const handleCloseOnce = () => {
      if (closed) return;
      closed = true;
      try {
        session.handleDisconnect(connId);
      } catch {
        // Never allow cleanup error to crash Durable Object
      }
    };

    socket.addEventListener('message', (event) => {
      try {
        const data = event.data;
        if (typeof data === 'string' || data instanceof ArrayBuffer) {
          session.handleRawMessage(connId, data);
        }
      } catch {
        // Guard against unexpected runtime errors per message
      }
    });

    socket.addEventListener('close', () => {
      handleCloseOnce();
    });

    socket.addEventListener('error', () => {
      handleCloseOnce();
    });
  }
}
