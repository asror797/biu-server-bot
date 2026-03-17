import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BotManagerService } from '../bot/bot-manager.service';
import { createReadStream } from 'fs';
import { resolve } from 'path';

interface CreatePostInput {
  title: string;
  body?: string;
  candidates: string[];
  imagePath?: string;
}

@Injectable()
export class PostService {
  private readonly logger = new Logger(PostService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly botManager: BotManagerService,
  ) {}

  async create(input: CreatePostInput) {
    return this.prisma.post.create({
      data: {
        title: input.title,
        body: input.body,
        image: input.imagePath || null,
        sent: false,
        candidates: {
          create: input.candidates.map((name) => ({ name })),
        },
      },
      include: { candidates: true, sentChannels: true },
    });
  }

  /** Send post to ALL partner channels */
  async send(id: number) {
    const post = await this.prisma.post.findUnique({
      where: { id },
      include: { candidates: true },
    });

    if (!post) throw new BadRequestException('Post topilmadi.');
    if (post.sent) throw new BadRequestException('Bu post allaqachon yuborilgan.');

    // Get all global partner channels
    const partnerChannels = await this.prisma.partnerChannel.findMany();
    if (partnerChannels.length === 0) {
      throw new BadRequestException(
        "Hamkor kanallar qo'shilmagan. Avval kanal qo'shing.",
      );
    }

    const bot = this.botManager.getMainBot();
    if (!bot) {
      throw new BadRequestException("Asosiy bot topilmadi.");
    }

    let telegramBody = '';
    if (post.body) {
      telegramBody = post.body
        .replace(/<p>/g, '')
        .replace(/<\/p>/g, '\n')
        .replace(/<br\s*\/?>/g, '\n')
        .replace(/<strong>/g, '<b>')
        .replace(/<\/strong>/g, '</b>')
        .replace(/<em>/g, '<i>')
        .replace(/<\/em>/g, '</i>')
        .replace(/<(?!\/?(?:b|i|u|s|a|code|pre)[ >])[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    const caption = telegramBody
      ? `${telegramBody}\n\n👇 Ovoz berish uchun tugmani bosing:`
      : `📋 <b>${post.title}</b>\n\n👇 Ovoz berish uchun tugmani bosing:`;

    const keyboard = await this.botManager.buildVoteKeyboard(post.id);

    let sentCount = 0;

    for (const ch of partnerChannels) {
      try {
        let messageId: number;

        if (post.image) {
          const photoPath = resolve(post.image);
          const sent = await bot.telegram.sendPhoto(
            ch.channelId,
            { source: createReadStream(photoPath) },
            { caption, parse_mode: 'HTML', reply_markup: keyboard },
          );
          messageId = sent.message_id;
        } else {
          const sent = await bot.telegram.sendMessage(ch.channelId, caption, {
            parse_mode: 'HTML',
            reply_markup: keyboard,
          });
          messageId = sent.message_id;
        }

        // Track sent message
        await this.prisma.sentChannel.upsert({
          where: {
            postId_channelId: { postId: post.id, channelId: ch.channelId },
          },
          update: { messageId },
          create: {
            postId: post.id,
            channelId: ch.channelId,
            messageId,
          },
        });

        sentCount++;
      } catch (error: any) {
        this.logger.error(
          `Kanalga yuborib bo'lmadi ${ch.channelId}: ${error.message}`,
        );
      }
    }

    await this.prisma.post.update({
      where: { id },
      data: { sent: true },
    });

    return { sent: true, sentCount, totalChannels: partnerChannels.length };
  }

  async findAll() {
    return this.prisma.post.findMany({
      include: {
        candidates: {
          include: { _count: { select: { votes: true } } },
        },
        sentChannels: true,
        _count: { select: { votes: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: number) {
    return this.prisma.post.findUnique({
      where: { id },
      include: {
        candidates: {
          include: { _count: { select: { votes: true } } },
        },
        sentChannels: true,
        _count: { select: { votes: true } },
      },
    });
  }

  async deactivate(id: number) {
    return this.prisma.post.update({
      where: { id },
      data: { active: false },
    });
  }
}
