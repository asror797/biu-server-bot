import { Module } from '@nestjs/common';
import { BotManagerService } from './bot-manager.service';
import { BotController } from './bot.controller';

@Module({
  controllers: [BotController],
  providers: [BotManagerService],
  exports: [BotManagerService],
})
export class BotModule {}
