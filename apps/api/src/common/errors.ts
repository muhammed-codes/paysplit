import { HttpException, HttpStatus } from '@nestjs/common';

/** Typed application error; the filter turns it into { code, message, fields }. */
export class AppError extends HttpException {
  constructor(
    public readonly code: string,
    message: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
    public readonly fields?: Record<string, string>,
  ) {
    super({ code, message, fields }, status);
  }
}

export const notFound = (what = 'Record') => new AppError('NOT_FOUND', `${what} not found`, HttpStatus.NOT_FOUND);
export const conflict = (code: string, message: string) => new AppError(code, message, HttpStatus.CONFLICT);
export const forbidden = (code: string, message: string) => new AppError(code, message, HttpStatus.FORBIDDEN);
