import { io, type Socket } from 'socket.io-client';
import type {
  ReviewProgressClientToServerEvents,
  ReviewProgressServerToClientEvents,
} from '@ai-pr-reviewer/shared/review-progress';

export interface ReviewSocketCredentials {
  reviewId: string;
  accessToken: string;
}

export function createReviewSocket(credentials: ReviewSocketCredentials) {
  const apiBase = new URL(import.meta.env.VITE_API_BASE_URL || '/api/v1', window.location.href);
  const socket: Socket<
    ReviewProgressServerToClientEvents,
    ReviewProgressClientToServerEvents
  > = io(apiBase.origin, {
    path: '/api/socket.io',
    auth: credentials,
    withCredentials: true,
    autoConnect: false,
  });
  return socket;
}
