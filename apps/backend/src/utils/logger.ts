import pino from 'pino';

export function createLogger(level: string, stream?: pino.DestinationStream) {
  return pino({
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.url',
        'req.headers.x-review-access-token',
        'req.headers.x-review-history-capability',
        'res.headers.set-cookie',
        'req.body.references.*.capability',
        'headers.authorization',
        'headers.cookie',
        'headers.x-review-history-capability',
        'body.references.*.capability',
        'res.headers.x-review-history-capability',
        'token',
        'password',
        'secret',
      ],
      censor: '[REDACTED]',
    },
  }, stream);
}
