import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { LogLevel } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor.js';

const LOG_LEVEL_HIERARCHY: LogLevel[] = ['verbose', 'debug', 'log', 'warn', 'error'];

function getLogLevels(level: string): LogLevel[] {
  const index = LOG_LEVEL_HIERARCHY.indexOf(level as LogLevel);
  if (index === -1) return ['log', 'warn', 'error'];
  return LOG_LEVEL_HIERARCHY.slice(index);
}

async function bootstrap() {
  const logLevel = process.env.LOG_LEVEL ?? 'log';

  const app = await NestFactory.create(AppModule, {
    rawBody: true,
    logger: getLogLevels(logLevel),
  });

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(cookieParser());

  app.setGlobalPrefix('api');

  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new LoggingInterceptor());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      forbidUnknownValues: true,
    }),
  );

  const isProduction = process.env.NODE_ENV === 'production';

  // Always trust the first proxy hop: in production we're behind a load
  // balancer, in dev we're behind ngrok — both set X-Forwarded-For. Without
  // this, express-rate-limit can't identify clients and emits a noisy
  // ERR_ERL_UNEXPECTED_X_FORWARDED_FOR validation error on every request.
  (app.getHttpAdapter().getInstance() as import('express').Express).set('trust proxy', 1);

  app.enableCors({
    // In dev, allow both localhost (direct Vite access) and the ngrok URL
    // (used for OAuth flows that need same-origin cookies).
    origin: isProduction
      ? process.env.FRONTEND_URL
      : ['http://localhost:4731', process.env.FRONTEND_URL ?? 'http://localhost:4731'].filter(
          (v, i, a) => a.indexOf(v) === i,
        ),
    credentials: true,
  });

  // In dev, StrictMode double-mounts effects and HMR reloads drain any tight
  // auth bucket in seconds — raise the limit so local testing isn't blocked.
  const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: isProduction ? 10 : 200,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  });

  app.use('/api/auth', authLimiter);

  if (!isProduction) {
    const config = new DocumentBuilder().setTitle('API').setVersion('1.0').addBearerAuth().build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
}

void bootstrap();
