import { createPocketKitchenServer } from './socketServer.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const server = createPocketKitchenServer();

server.httpServer.listen(PORT, HOST, () => {
  console.log(`[Pocket Kitchen] Server listening on http://${HOST}:${PORT}`);
});

const shutdown = async (signal: string) => {
  console.log(`[Pocket Kitchen] Received ${signal}, shutting down...`);
  await server.close();
  process.exit(0);
};

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
