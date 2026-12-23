import { INestApplication, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { corsOrigins } from './common/config.js';

/** Applies the HTTP pipeline shared by the real server and the e2e tests. */
export function configureApp(app: INestApplication) {
  // Behind a reverse proxy / load balancer, set TRUST_PROXY (e.g. "1" or
  // "loopback") so rate limits see the real client IP instead of the proxy's.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    const instance = app.getHttpAdapter().getInstance() as { set?: (key: string, value: unknown) => void };
    instance.set?.('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
  }
  app.setGlobalPrefix('api');
  app.use(helmet());
  app.enableCors({ origin: corsOrigins(), credentials: false });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  return app;
}
