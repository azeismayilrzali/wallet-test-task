import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppModule } from './app.module.js';
import { INSTANCE_ID } from './common/instance-id.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.use((_req: IncomingMessage, res: ServerResponse, next: () => void) => {
    res.setHeader('X-Instance-Id', INSTANCE_ID);
    next();
  });
  await app.listen(process.env.PORT ?? 3000);
}

await bootstrap();
