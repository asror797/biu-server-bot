import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Telegraf, Context } from 'telegraf';
import { InlineKeyboardButton } from 'telegraf/types';

@Injectable()
export class BotManagerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BotManagerService.name);
  private bots: Map<
    number,
    { telegraf: Telegraf<Context>; username: string; isMain: boolean }
  > = new Map();
  private botIndex = 0;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.loadBots();
  }

  async onModuleDestroy() {
    await this.stopAll();
  }

  /** Load all active bots from DB and start polling */
  async loadBots() {
    const dbBots = await this.prisma.bot.findMany({ where: { active: true } });

    if (dbBots.length === 0) {
      this.logger.warn('DB da aktiv bot topilmadi!');
      return;
    }

    for (const dbBot of dbBots) {
      if (this.bots.has(dbBot.id)) continue;
      await this.startBot(dbBot.id, dbBot.token, dbBot.username, dbBot.isMain);
    }

    this.logger.log(`${this.bots.size} ta bot ishga tushirildi`);
  }

  /** Start a single bot */
  private async startBot(
    id: number,
    token: string,
    username: string,
    isMain: boolean,
  ) {
    try {
      const telegraf = new Telegraf(token);

      this.registerHandlers(telegraf);

      telegraf.launch({ dropPendingUpdates: true });
      this.bots.set(id, { telegraf, username, isMain });
      this.logger.log(`Bot ishga tushdi: @${username}`);
    } catch (error: any) {
      this.logger.error(`Bot ishga tushmadi @${username}: ${error.message}`);
    }
  }

  /** Register vote handlers on a bot instance */
  private registerHandlers(bot: Telegraf<Context>) {
    // We import BotService lazily to avoid circular deps
    // Handlers just call ctx.reply — actual logic delegated via events
    bot.start(async (ctx) => {
      const payload = ctx.startPayload;

      if (!payload || !payload.startsWith('vote_')) {
        await ctx.reply(
          "Assalomu alaykum! Bu bot kanal so'rovnomalarida ovoz berish uchun ishlatiladi.",
        );
        return;
      }

      const candidateId = parseInt(payload.replace('vote_', ''), 10);
      if (isNaN(candidateId)) {
        await ctx.reply("Noto'g'ri ovoz berish havolasi.");
        return;
      }

      await this.handleVoteStart(ctx, candidateId);
    });

    bot.action(/^check_(\d+)$/, async (ctx) => {
      await ctx.answerCbQuery();
      const candidateId = parseInt(ctx.match[1], 10);
      await this.handleCheckSubscription(ctx, candidateId);
    });
  }

  /** Handle /start vote_<id> */
  private async handleVoteStart(ctx: Context, candidateId: number) {
    const from = ctx.from!;

    const candidate = await this.prisma.candidate.findUnique({
      where: { id: candidateId },
    });
    if (!candidate) {
      await ctx.reply("Noto'g'ri ovoz berish havolasi.");
      return;
    }

    const user = await this.upsertUser(from);

    const session = await this.prisma.voteSession.upsert({
      where: { userId_postId: { userId: user.id, postId: candidate.postId } },
      update: { candidateId },
      create: {
        userId: user.id,
        postId: candidate.postId,
        candidateId,
        status: 'PENDING',
      },
    });

    if (session.status === 'VOTED') {
      await ctx.reply("ℹ️ Siz bu so'rovnomada allaqachon ovoz bergansiz.");
      return;
    }

    const { subscribed, missing } = await this.checkSubscriptions(from.id);

    if (!subscribed) {
      await this.sendSubscribeMessage(ctx, candidateId, missing);
      return;
    }

    await this.prisma.voteSession.update({
      where: { id: session.id },
      data: { status: 'SUBSCRIBED' },
    });

    await this.castVote(ctx, user.id, candidateId, session.id);
  }

  /** Handle check_<candidateId> callback */
  private async handleCheckSubscription(ctx: Context, candidateId: number) {
    const from = ctx.from!;

    const candidate = await this.prisma.candidate.findUnique({
      where: { id: candidateId },
    });
    if (!candidate) return;

    const user = await this.upsertUser(from);

    const { subscribed, missing } = await this.checkSubscriptions(from.id);

    if (!subscribed) {
      const channelButtons: InlineKeyboardButton[][] = missing.map((ch) => [
        { text: `📢 ${ch.title}`, url: ch.url },
      ]);
      channelButtons.push([
        {
          text: "✅ Obuna bo'ldim — Tekshirish",
          callback_data: `check_${candidateId}`,
        },
      ]);

      await ctx.editMessageText(
        "❌ Siz hali barcha kanallarga obuna bo'lmagansiz:",
        { reply_markup: { inline_keyboard: channelButtons } },
      );
      return;
    }

    const session = await this.prisma.voteSession.findUnique({
      where: {
        userId_postId: { userId: user.id, postId: candidate.postId },
      },
    });

    if (session) {
      await this.prisma.voteSession.update({
        where: { id: session.id },
        data: { status: 'SUBSCRIBED' },
      });
    }

    await ctx.editMessageText(
      '✅ Obuna tasdiqlandi! Ovozingiz qabul qilinmoqda...',
    );
    await this.castVote(ctx, user.id, candidateId, session?.id);
  }

  private async sendSubscribeMessage(
    ctx: Context,
    candidateId: number,
    missing: { title: string; url: string }[],
  ) {
    const channelButtons: InlineKeyboardButton[][] = missing.map((ch) => [
      { text: `📢 ${ch.title}`, url: ch.url },
    ]);
    channelButtons.push([
      {
        text: "✅ Obuna bo'ldim — Tekshirish",
        callback_data: `check_${candidateId}`,
      },
    ]);

    await ctx.reply(
      "🗳 Ovoz berish uchun avval quyidagi kanallarga obuna bo'ling:",
      { reply_markup: { inline_keyboard: channelButtons } },
    );
  }

  private async castVote(
    ctx: Context,
    userId: number,
    candidateId: number,
    sessionId?: number,
  ) {
    const candidate = await this.prisma.candidate.findUnique({
      where: { id: candidateId },
      include: { post: true },
    });

    if (!candidate) {
      await ctx.reply('ℹ️ Nomzod topilmadi.');
      return;
    }

    if (!candidate.post.active) {
      await ctx.reply('ℹ️ Bu ovoz berish yakunlangan.');
      return;
    }

    const existing = await this.prisma.vote.findUnique({
      where: { userId_postId: { userId, postId: candidate.postId } },
    });

    if (existing) {
      await ctx.reply("ℹ️ Siz bu so'rovnomada allaqachon ovoz bergansiz.");
      return;
    }

    await this.prisma.vote.create({
      data: { userId, postId: candidate.postId, candidateId: candidate.id },
    });

    if (sessionId) {
      await this.prisma.voteSession.update({
        where: { id: sessionId },
        data: { status: 'VOTED' },
      });
    }

    await ctx.reply(
      `🎉 "${candidate.name}" uchun ovozingiz qabul qilindi!`,
    );

    // Update vote buttons on all channels (async, don't block reply)
    this.refreshPostMessages(candidate.postId).catch((err) =>
      this.logger.warn(`Post yangilab bo'lmadi: ${err.message}`),
    );
  }

  // ─── Shared helpers ──────────────────────────────────────

  private async upsertUser(from: {
    id: number;
    username?: string;
    first_name?: string;
    last_name?: string;
    language_code?: string;
  }) {
    return this.prisma.user.upsert({
      where: { telegramId: BigInt(from.id) },
      update: {
        username: from.username,
        firstName: from.first_name,
        lastName: from.last_name,
        languageCode: from.language_code,
      },
      create: {
        telegramId: BigInt(from.id),
        username: from.username,
        firstName: from.first_name,
        lastName: from.last_name,
        languageCode: from.language_code,
      },
    });
  }

  private async checkSubscriptions(
    telegramUserId: number,
  ): Promise<{
    subscribed: boolean;
    missing: { title: string; url: string }[];
  }> {
    // Global partner channels — same for all posts
    const channels = await this.prisma.partnerChannel.findMany();

    if (channels.length === 0) {
      return { subscribed: true, missing: [] };
    }

    const missing: { title: string; url: string }[] = [];

    // Use any available bot to check membership
    const bot = this.getAnyBot();
    if (!bot) return { subscribed: true, missing: [] };

    for (const channel of channels) {
      try {
        const member = await bot.telegram.getChatMember(
          channel.channelId,
          telegramUserId,
        );
        const isSubscribed = ['member', 'administrator', 'creator'].includes(
          member.status,
        );
        if (!isSubscribed) {
          missing.push({ title: channel.title, url: channel.url });
        }
      } catch {
        missing.push({ title: channel.title, url: channel.url });
      }
    }

    return { subscribed: missing.length === 0, missing };
  }

  // ─── Public API (PostService va boshqalar uchun) ─────────

  /** Get all bot usernames for round-robin vote buttons (all bots accept votes) */
  getBotUsernames(): string[] {
    return Array.from(this.bots.values()).map((b) => b.username);
  }

  /** Get main bot instance (for sending posts to channels, editing messages) */
  getMainBot(): Telegraf<Context> | null {
    for (const bot of this.bots.values()) {
      if (bot.isMain) return bot.telegraf;
    }
    // fallback to any bot if no main
    const first = this.bots.values().next().value;
    return first?.telegraf ?? null;
  }

  /** Get any running bot instance (for checking subscriptions etc.) */
  getAnyBot(): Telegraf<Context> | null {
    const first = this.bots.values().next().value;
    return first?.telegraf ?? null;
  }

  /** Build vote keyboard with round-robin bot distribution */
  async buildVoteKeyboard(postId: number) {
    const candidates = await this.prisma.candidate.findMany({
      where: { postId },
      include: { _count: { select: { votes: true } } },
      orderBy: { id: 'asc' },
    });

    const usernames = this.getBotUsernames();

    const keyboard = candidates.map((c, i) => {
      const botUsername =
        usernames.length > 0
          ? usernames[i % usernames.length]
          : '';
      return [
        {
          text: `${c.name} — ${c._count.votes}`,
          url: `https://t.me/${botUsername}?start=vote_${c.id}`,
        },
      ];
    });

    return { inline_keyboard: keyboard };
  }

  /** Update vote buttons on all channel messages (main bot only) */
  async refreshPostMessages(postId: number) {
    const keyboard = await this.buildVoteKeyboard(postId);

    const postChannels = await this.prisma.sentChannel.findMany({
      where: { postId, messageId: { not: null } },
    });

    // Main bot sent the messages, so main bot must edit them
    const bot = this.getMainBot();
    if (!bot) return;

    for (const pc of postChannels) {
      try {
        await bot.telegram.editMessageReplyMarkup(
          pc.channelId,
          pc.messageId!,
          undefined,
          keyboard,
        );
      } catch (error: any) {
        this.logger.warn(
          `Xabarni yangilab bo'lmadi ${pc.channelId}: ${error.message}`,
        );
      }
    }
  }

  /** Stop all bots */
  async stopAll() {
    for (const [id, { telegraf, username }] of this.bots) {
      telegraf.stop();
      this.logger.log(`Bot to'xtatildi: @${username}`);
    }
    this.bots.clear();
  }

  /** Reload bots (dashboarddan yangi bot qo'shilganda) */
  async reloadBots() {
    await this.stopAll();
    await this.loadBots();
  }
}
