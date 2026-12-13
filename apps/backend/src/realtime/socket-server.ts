import type { Server as HttpServer } from 'node:http';
import {
  Server as SocketIoServer,
  type Socket,
} from 'socket.io';
import type {
  ReviewProgressClientToServerEvents,
  ReviewProgressEvent,
  ReviewProgressServerToClientEvents,
  ReviewProgressSocketData,
} from '@ai-pr-reviewer/shared/review-progress';
import { z } from 'zod';
import {
  ReviewProgressService,
  reviewRoomName,
} from './review-progress-service';
import { getCookieFromHeader, SESSION_COOKIE_NAME } from '../auth/cookies';
import type { AuthenticatedSession } from '../auth/auth-types';

type ReviewSocket = Socket<
  ReviewProgressClientToServerEvents,
  ReviewProgressServerToClientEvents,
  Record<string, never>,
  ReviewProgressSocketData
>;
type ReviewIo = SocketIoServer<
  ReviewProgressClientToServerEvents,
  ReviewProgressServerToClientEvents,
  Record<string, never>,
  ReviewProgressSocketData
>;

const subscriptionRequestSchema = z.object({
  reviewId: z.string().uuid(),
}).strict();

const socketCapabilitySchema = z.object({
  reviewId: z.string().uuid(),
  accessToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();

export function createReviewSocketServer(
  httpServer: HttpServer,
  options: {
    allowedOrigins: string | string[];
    progress: ReviewProgressService;
    authenticateSession: (sessionToken: string | undefined) => Promise<AuthenticatedSession | null>;
  },
) {
  const io = new SocketIoServer<
    ReviewProgressClientToServerEvents,
    ReviewProgressServerToClientEvents,
    Record<string, never>,
    ReviewProgressSocketData
  >(httpServer, {
    path: '/api/socket.io',
    cors: {
      origin: options.allowedOrigins,
      credentials: options.allowedOrigins !== '*',
    },
  });

  const unsubscribe = options.progress.onEvent((event) => {
    emitToRoom(io, event);
  });

  io.use((socket, next) => {
    void options.authenticateSession(
      getCookieFromHeader(socket.handshake.headers.cookie, SESSION_COOKIE_NAME),
    ).then((session) => {
      if (!session) {
        next(new Error('Authentication is required'));
        return;
      }
      socket.data.authenticatedUserId = session.user.id;
      next();
    }, () => {
      next(new Error('Authentication could not be completed'));
    });
  });

  io.on('connection', (socket) => {
    socket.on('review:subscribe', async (request, acknowledge) => {
      const parsedRequest = subscriptionRequestSchema.safeParse(request);
      const capability = socketCapabilitySchema.safeParse(socket.handshake.auth);
      if (!parsedRequest.success
        || !capability.success
        || parsedRequest.data.reviewId !== capability.data.reviewId) {
        acknowledge({ ok: false, code: 'INVALID_SUBSCRIPTION' });
        return;
      }

      const initial = options.progress.getSubscription(
        socket.data.authenticatedUserId ?? '',
        parsedRequest.data.reviewId,
        capability.data.accessToken,
      );
      if (!initial) {
        acknowledge({ ok: false, code: 'INVALID_SUBSCRIPTION' });
        return;
      }

      const previousReviewId = socket.data.authorizedReviewId;
      if (previousReviewId && previousReviewId !== parsedRequest.data.reviewId) {
        await socket.leave(reviewRoomName(previousReviewId));
      }
      await socket.join(initial.roomName);
      const authorized = options.progress.getSubscription(
        socket.data.authenticatedUserId ?? '',
        parsedRequest.data.reviewId,
        capability.data.accessToken,
      );
      if (!authorized) {
        await socket.leave(initial.roomName);
        socket.data.authorizedReviewId = undefined;
        acknowledge({ ok: false, code: 'INVALID_SUBSCRIPTION' });
        return;
      }

      socket.data.authorizedReviewId = parsedRequest.data.reviewId;
      acknowledge({ ok: true });
      for (const event of authorized.events) emitToSocket(socket, event);
    });

    socket.on('disconnect', () => {
      socket.data.authorizedReviewId = undefined;
    });
  });

  return {
    io,
    close: async () => {
      unsubscribe();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    },
  };
}

function emitToRoom(
  io: ReviewIo,
  event: ReviewProgressEvent,
): void {
  const room = reviewRoomName(event.reviewId);
  switch (event.type) {
    case 'review:started':
      io.to(room).emit(event.type, event);
      break;
    case 'agent:started':
      io.to(room).emit(event.type, event);
      break;
    case 'agent:completed':
      io.to(room).emit(event.type, event);
      break;
    case 'agent:failed':
      io.to(room).emit(event.type, event);
      break;
    case 'review:consolidating':
      io.to(room).emit(event.type, event);
      break;
    case 'review:completed':
      io.to(room).emit(event.type, event);
      break;
    case 'review:partial':
      io.to(room).emit(event.type, event);
      break;
    case 'review:failed':
      io.to(room).emit(event.type, event);
      break;
  }
}

function emitToSocket(socket: ReviewSocket, event: ReviewProgressEvent): void {
  switch (event.type) {
    case 'review:started':
      socket.emit(event.type, event);
      break;
    case 'agent:started':
      socket.emit(event.type, event);
      break;
    case 'agent:completed':
      socket.emit(event.type, event);
      break;
    case 'agent:failed':
      socket.emit(event.type, event);
      break;
    case 'review:consolidating':
      socket.emit(event.type, event);
      break;
    case 'review:completed':
      socket.emit(event.type, event);
      break;
    case 'review:partial':
      socket.emit(event.type, event);
      break;
    case 'review:failed':
      socket.emit(event.type, event);
      break;
  }
}
