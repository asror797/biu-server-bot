import { Module } from '@nestjs/common';
import { PostController } from './post.controller';
import { ChannelController } from './channel.controller';
import { PostService } from './post.service';
import { BotModule } from '../bot/bot.module';

@Module({
  imports: [BotModule],
  controllers: [PostController, ChannelController],
  providers: [PostService],
})
export class PostModule {}
