import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { RoomManager } from '../engine/roomManager.js';
import type { ClientToServerEvents, ServerToClientEvents } from '../shared/protocol.js';

export interface ServerOptions {
  clientDistDir?: string;
  tickRateHz?: number;
  matchDurationSec?: number;
  lobbyGraceMs?: number;
  playingGraceMs?: number;
  rng?: () => number;
}

export interface PocketKitchenServer {
  app: express.Express;
  httpServer: http.Server;
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>;
  roomManager: RoomManager;
  close: () => Promise<void>;
}

function safeAck<T>(ack: unknown, payload: T): void {
  if (typeof ack === 'function') {
    (ack as (res: T) => void)(payload);
  }
}

function resolveDefaultClientDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../client'), // dist/server/server -> dist/client
    path.resolve(currentDir, '../../dist/client'), // src/server -> dist/client
    path.resolve(process.cwd(), 'dist/client'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return candidates[candidates.length - 1];
}

export function createPocketKitchenServer(options: ServerOptions = {}): PocketKitchenServer {
  const app = express();
  const httpServer = http.createServer(app);
  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  });

  const roomManager = new RoomManager({
    tickRateHz: options.tickRateHz ?? 20,
    matchDurationSec: options.matchDurationSec,
    lobbyGraceMs: options.lobbyGraceMs,
    playingGraceMs: options.playingGraceMs,
    rng: options.rng,
    onRoomUpdated: (summary) => {
      io.to(summary.roomCode).emit('room:updated', summary);
    },
    onGameState: (roomCode, snapshot) => {
      io.to(roomCode).emit('game:state', snapshot);
    },
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'pocket-kitchen',
      version: '1.1.0',
      activeRooms: roomManager.getActiveRoomCount(),
    });
  });

  const clientDistDir = options.clientDistDir ?? resolveDefaultClientDir();
  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io')) {
        next();
        return;
      }
      const indexPath = path.join(clientDistDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Client build not found. Run npm run build first.');
      }
    });
  } else {
    app.get('/', (_req, res) => {
      res.status(200).send('Pocket Kitchen server is running. Build client with `npm run build`.');
    });
  }

  io.on('connection', (socket) => {
    socket.on('room:create', (payload, ack) => {
      try {
        const prevRoom = roomManager.getRoomCodeForSocket(socket.id);
        if (prevRoom) {
          void socket.leave(prevRoom);
        }
        const created = roomManager.createRoom(socket.id, payload?.name, {
          clientId: payload?.clientId,
          onBeforeBroadcast: (roomCode) => {
            void socket.join(roomCode);
          },
        });
        safeAck(ack, {
          ok: true,
          roomCode: created.roomCode,
          playerId: created.playerId,
          slot: created.slot,
          summary: created.summary,
          snapshot: null,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'ルームの作成に失敗しました';
        safeAck(ack, { ok: false, error: message, errorCode: 'UNKNOWN' as const });
      }
    });

    const handleJoinOrRejoin = (
      payload: { roomCode: string; name?: string; clientId?: string } | undefined,
      ack: unknown,
    ) => {
      try {
        const prevRoom = roomManager.getRoomCodeForSocket(socket.id);
        const joined = roomManager.joinRoom(payload?.roomCode ?? '', socket.id, payload?.name, {
          clientId: payload?.clientId,
          onBeforeBroadcast: (roomCode) => {
            if (prevRoom && prevRoom !== roomCode) {
              void socket.leave(prevRoom);
            }
            void socket.join(roomCode);
          },
        });
        if (!joined.ok) {
          safeAck(ack, { ok: false, error: joined.error, errorCode: joined.errorCode });
          return;
        }
        safeAck(ack, {
          ok: true,
          roomCode: joined.roomCode,
          playerId: joined.playerId,
          slot: joined.slot,
          summary: joined.summary,
          snapshot: joined.snapshot,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'ルームへの参加に失敗しました';
        safeAck(ack, { ok: false, error: message, errorCode: 'UNKNOWN' as const });
      }
    };

    socket.on('room:join', (payload, ack) => {
      handleJoinOrRejoin(payload, ack);
    });

    socket.on('room:rejoin', (payload, ack) => {
      handleJoinOrRejoin(payload, ack);
    });

    socket.on('room:selectStage', (payload, ack) => {
      try {
        const res = roomManager.selectStage(socket.id, payload?.stageId ?? '');
        if (!res.ok) {
          safeAck(ack, { ok: false, error: res.error, errorCode: res.errorCode });
          return;
        }
        safeAck(ack, { ok: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'ステージの変更に失敗しました';
        safeAck(ack, { ok: false, error: message, errorCode: 'UNKNOWN' as const });
      }
    });

    socket.on('room:start', (payload, ack) => {
      try {
        const started = roomManager.startGame(socket.id, { solo: Boolean(payload?.solo) });
        if (!started.ok) {
          safeAck(ack, { ok: false, error: started.error, errorCode: started.errorCode });
          return;
        }
        safeAck(ack, { ok: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'ゲームの開始に失敗しました';
        safeAck(ack, { ok: false, error: message, errorCode: 'UNKNOWN' as const });
      }
    });

    socket.on('room:rematch', (ack) => {
      try {
        const res = roomManager.rematch(socket.id);
        if (!res.ok) {
          safeAck(ack, { ok: false, error: res.error, errorCode: res.errorCode });
          return;
        }
        safeAck(ack, { ok: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : '再戦の開始に失敗しました';
        safeAck(ack, { ok: false, error: message, errorCode: 'UNKNOWN' as const });
      }
    });

    socket.on('room:return_lobby', (ack) => {
      try {
        const res = roomManager.returnToLobby(socket.id);
        if (!res.ok) {
          safeAck(ack, { ok: false, error: res.error, errorCode: res.errorCode });
          return;
        }
        safeAck(ack, { ok: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'ロビーへの復帰に失敗しました';
        safeAck(ack, { ok: false, error: message, errorCode: 'UNKNOWN' as const });
      }
    });

    socket.on('room:leave', () => {
      try {
        const prevRoom = roomManager.getRoomCodeForSocket(socket.id);
        if (prevRoom) {
          void socket.leave(prevRoom);
        }
        roomManager.leaveRoom(socket.id);
      } catch {
        // Ignore cleanup errors on leave
      }
    });

    socket.on('player:input', (input) => {
      try {
        if (!input || typeof input !== 'object') return;
        roomManager.handleInput(socket.id, input);
      } catch {
        // Ignore malformed input packets
      }
    });

    socket.on('player:interact', () => {
      try {
        roomManager.handleInteract(socket.id);
      } catch {
        // Ignore transient interact errors
      }
    });

    socket.on('player:action_tap', () => {
      try {
        roomManager.handleActionTap(socket.id);
      } catch {
        // Ignore transient action errors
      }
    });

    socket.on('disconnect', () => {
      try {
        roomManager.handleDisconnect(socket.id);
      } catch {
        // Ignore cleanup errors on disconnect
      }
    });
  });

  const close = async (): Promise<void> => {
    roomManager.stopAll();
    await new Promise<void>((resolve) => {
      io.close(() => {
        if (httpServer.listening) {
          httpServer.close(() => resolve());
        } else {
          resolve();
        }
      });
    });
  };

  return { app, httpServer, io, roomManager, close };
}
