import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service.js';

@Injectable()
export class AutoReengageService {
  private readonly logger = new Logger(AutoReengageService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async scan(): Promise<void> {
    const candidates = await this.prisma.conversation.findMany({
      where: {
        assignedTo: 'HUMAN',
        humanTakeoverAt: { not: null },
      },
      include: {
        salon: { select: { aiReengageMinutes: true } },
      },
    });

    const now = Date.now();
    const expiredIds = candidates
      .filter((c) => {
        const timeoutMin = c.salon.aiReengageMinutes;
        if (timeoutMin <= 0) return false;
        if (!c.humanTakeoverAt) return false;
        const elapsedMs = now - c.humanTakeoverAt.getTime();
        return elapsedMs >= timeoutMin * 60 * 1000;
      })
      .map((c) => c.id);

    if (expiredIds.length === 0) return;

    await this.prisma.conversation.updateMany({
      where: { id: { in: expiredIds } },
      data: { assignedTo: 'AI', humanTakeoverAt: null },
    });

    this.logger.log(`Auto-reengaged ${expiredIds.length} conversation(s) after takeover timeout`);
  }
}
