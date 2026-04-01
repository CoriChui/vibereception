import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ErrorCodes } from '@receptionist/shared';

interface ErrorItem {
  code: string;
  message: string;
  field?: string;
}

interface ErrorsResponseObject {
  errors: ErrorItem[];
}

interface ExceptionResponseObject {
  message?: string | string[];
  error?: string;
  statusCode?: number;
}

function isErrorsResponse(obj: unknown): obj is ErrorsResponseObject {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    'errors' in obj &&
    Array.isArray((obj as ErrorsResponseObject).errors)
  );
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let errors: ErrorItem[] = [
      {
        code: ErrorCodes.INTERNAL.SERVER_ERROR,
        message: 'An unexpected error occurred',
      },
    ];

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (isErrorsResponse(exceptionResponse)) {
        // Services throw { errors: [...] } directly — pass through
        errors = exceptionResponse.errors;
      } else if (typeof exceptionResponse === 'string') {
        errors = [{ code: this.mapStatusToCode(status), message: exceptionResponse }];
      } else {
        const responseObj = exceptionResponse as ExceptionResponseObject;
        const messages = Array.isArray(responseObj.message)
          ? responseObj.message
          : [responseObj.message ?? exception.message];

        errors = messages.map((msg) => ({
          code: this.mapStatusToCode(status),
          message: msg,
        }));
      }
    }

    // Log 5xx errors with stack trace
    if (status >= 500) {
      const stack = exception instanceof Error ? exception.stack : undefined;
      const name = exception instanceof Error ? exception.constructor.name : 'UnknownError';
      const message = exception instanceof Error ? exception.message : String(exception);
      this.logger.error(`${request.method} ${request.url} ${status} — ${name}: ${message}`, stack);
    } else if (status !== 401 && status !== 404) {
      // Log 4xx errors (except 401/404 — too noisy) as warnings
      const message = errors.map((e) => e.message).join('; ');
      this.logger.warn(`${request.method} ${request.url} ${status} — ${message}`);
    }

    response.status(status).json({ errors });
  }

  private mapStatusToCode(status: number): string {
    switch (status) {
      case HttpStatus.UNAUTHORIZED:
        return ErrorCodes.AUTH.UNAUTHORIZED;
      case HttpStatus.FORBIDDEN:
        return ErrorCodes.AUTH.FORBIDDEN;
      case HttpStatus.BAD_REQUEST:
        return ErrorCodes.VALIDATION.INVALID_INPUT;
      default:
        return ErrorCodes.INTERNAL.SERVER_ERROR;
    }
  }
}
