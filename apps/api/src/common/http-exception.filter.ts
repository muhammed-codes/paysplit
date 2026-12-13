import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import type { Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'object' && body && 'code' in body) return res.status(status).json(body);
      const message =
        typeof body === 'string' ? body : Array.isArray((body as { message?: unknown }).message)
          ? String((body as { message: string[] }).message[0])
          : String((body as { message?: string }).message ?? exception.message);
      const code = status === 429 ? 'RATE_LIMITED' : status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHENTICATED' : 'REQUEST_FAILED';
      return res.status(status).json({ code, message: status === 429 ? 'Too many attempts. Please wait a minute and try again.' : message });
    }
    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    Sentry.captureException(exception);
    return res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' });
  }
}
