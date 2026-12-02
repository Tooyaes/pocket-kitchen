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
  rng?: () => number;
}

export interface PocketKitchenServer {
  app: express.Express;
  httpServer: http.Server;
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>;
  roomManager: RoomManager;
  close: () => Promise<void>;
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
      version: '1.0.0',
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
        const created = roomManager.createRoom(socket.id, payload?.name);
        void socket.join(created.roomCode);
        ack({
          ok: true,
          roomCode: created.roomCode,
          playerId: socket.id,
          slot: created.slot,
          summary: created.summary,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'ルームの作成に失敗しました';
        ack({ ok: false, error: message });
      }
    });

    socket.on('room:join', (payload, ack) => {
      const prevRoom = roomManager.getRoomCodeForSocket(socket.id);
      const joined = roomManager.joinRoom(payload?.roomCode ?? '', socket.id, payload?.name);
      if (!joined.ok) {
        ack({ ok: false, error: joined.error });
        return;
      }
      if (prevRoom && prevRoom !== joined.roomCode) {
        void socket.leave(prevRoom);
      }
      void socket.join(joined.roomCode);
      ack({
        ok: true,
        roomCode: joined.roomCode,
        playerId: socket.id,
        slot: joined.slot,
        summary: joined.summary,
      });
    });

    socket.on('room:start', (payload, ack) => {
      const started = roomManager.startGame(socket.id, { solo: Boolean(payload?.solo) });
      if (!started.ok) {
        ack({ ok: false, error: started.error });
        return;
      }
      ack({ ok: true });
    });

    socket.on('room:rematch', (ack) => {
      const res = roomManager.rematch(socket.id);
      if (!res.ok) {
        ack({ ok: false, error: res.error });
        return;
      }
      ack({ ok: true });
    });

    socket.on('room:return_lobby', (ack) => {
      const res = roomManager.returnToLobby(socket.id);
      if (!res.ok) {
        ack({ ok: false, error: res.error });
        return;
      }
      ack({ ok: true });
    });

    socket.on('room:leave', () => {
      const prevRoom = roomManager.getRoomCodeForSocket(socket.id);
      if (prevRoom) {
        void socket.leave(prevRoom);
      }
      roomManager.leaveRoom(socket.id);
    });

    socket.on('player:input', (input) => {
      if (!input || typeof input !== 'object') return;
      roomManager.handleInput(socket.id, input);
    });

    socket.on('player:interact', () => {
      roomManager.handleInteract(socket.id);
    });

    socket.on('player:action_tap', () => {
      roomManager.handleActionTap(socket.id);
    });

    socket.on('disconnect', () => {
      roomManager.leaveRoom(socket.id);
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
