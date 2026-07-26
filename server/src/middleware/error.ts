import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function badRequest(msg: string): HttpError {
  return new HttpError(400, msg);
}
export function notFound(msg = 'not found'): HttpError {
  return new HttpError(404, msg);
}
export function forbidden(msg = 'forbidden'): HttpError {
  return new HttpError(403, msg);
}
export function conflict(msg: string): HttpError {
  return new HttpError(409, msg);
}

/** Wraps an async handler so thrown errors reach the error middleware. */
export function asyncHandler<T extends Request>(
  fn: (req: T, res: Response, next: NextFunction) => Promise<unknown>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    void Promise.resolve(fn(req as T, res, next)).catch(next);
  };
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'validation failed',
      issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  const anyErr = err as { code?: string; message?: string };
  if (anyErr?.code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({ error: 'audio file too large' });
    return;
  }
  console.error('[api] unhandled error', err);
  res.status(500).json({ error: 'internal server error' });
}
