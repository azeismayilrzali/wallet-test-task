import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { INSTANCE_ID } from '../common/instance-id.js';
import { PrismaService } from '../prisma/prisma.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async check(): Promise<{ status: 'ok'; instance: string }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({
        status: 'error',
        instance: INSTANCE_ID,
      });
    }
    return { status: 'ok', instance: INSTANCE_ID };
  }
}
