import type { RequestHandler, Router } from 'express';
import type { Environment } from '../config';

interface HealthOptions {
  env: Environment;
  getDatabaseStatus: () => 'connected' | 'disconnected';
}

export function createHealthHandler(options: HealthOptions): RequestHandler {
  return (_request, response) => {
    const database = options.getDatabaseStatus();
    const status = database === 'connected' ? 'healthy' : 'degraded';

    response.status(database === 'connected' ? 200 : 503).json({
      success: database === 'connected',
      data: {
        status,
        environment: options.env.NODE_ENV,
        database,
        timestamp: new Date().toISOString(),
      },
    });
  };
}
