import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { createApp } from './app';
import { loadEnv } from './config';
import { connectDatabase, disconnectDatabase, getDatabaseStatus } from './database/mongoose';
import { ReviewProgressService } from './realtime/review-progress-service';
import { createReviewSocketServer } from './realtime/socket-server';
import { createLogger } from './utils/logger';
import { AuthService } from './auth/auth-service';
import { MongoAuthRepository } from './auth/auth-repository';

async function start(): Promise<{ server: Server; logger: ReturnType<typeof createLogger> }> {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const reviewProgress = new ReviewProgressService();
  const authService = new AuthService(env, new MongoAuthRepository());

  await connectDatabase(env, logger);

  const app = createApp({
    env,
    logger,
    getDatabaseStatus,
    reviewProgress,
    authService,
  });

  const server = createServer(app);
  const allowedOrigins = env.CORS_ORIGINS === '*'
    ? '*'
    : env.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean);
  const socketServer = createReviewSocketServer(server, {
    allowedOrigins,
    progress: reviewProgress,
    authenticateSession: (sessionToken) => authService.authenticate(sessionToken),
  });
  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'Backend started');
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutdown requested');

    void (async () => {
      let exitCode = 0;
      try {
        await socketServer.close();
        if (server.listening) {
          await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
          });
        }
      } catch (error) {
        logger.error({ err: error }, 'HTTP server shutdown failed');
        exitCode = 1;
      }

      try {
        await disconnectDatabase(logger);
      } catch (error) {
        logger.error({ err: error }, 'Database shutdown failed');
        exitCode = 1;
      }
      process.exit(exitCode);
    })().catch((error: unknown) => {
      logger.error({ err: error }, 'Backend shutdown failed');
      process.exit(1);
    });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  return { server, logger };
}

start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown startup error';
  process.stderr.write(`Fatal: ${message}\n`);
  process.exitCode = 1;
});
