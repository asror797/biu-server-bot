import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  ParseIntPipe,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BotManagerService } from './bot-manager.service';
import { IsString, IsNotEmpty, IsOptional, IsBoolean } from 'class-validator';

class CreateBotDto {
  @IsString()
  @IsNotEmpty()
  token: string;

  @IsString()
  @IsNotEmpty()
  username: string;

  @IsBoolean()
  @IsOptional()
  isMain?: boolean;
}

class UpdateBotDto {
  @IsBoolean()
  @IsOptional()
  active?: boolean;

  @IsBoolean()
  @IsOptional()
  isMain?: boolean;
}

@Controller('api/bots')
export class BotController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly botManager: BotManagerService,
  ) {}

  @Post()
  async create(@Body() dto: CreateBotDto) {
    const username = dto.username.replace(/^@/, '');

    // If setting as main, unset other main bots
    if (dto.isMain) {
      await this.prisma.bot.updateMany({
        where: { isMain: true },
        data: { isMain: false },
      });
    }

    const bot = await this.prisma.bot.create({
      data: {
        token: dto.token,
        username,
        isMain: dto.isMain ?? false,
        active: true,
      },
    });

    await this.botManager.reloadBots();
    return bot;
  }

  @Get()
  findAll() {
    return this.prisma.bot.findMany({ orderBy: { createdAt: 'desc' } });
  }

  @Patch(':id')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBotDto,
  ) {
    // If setting as main, unset other main bots
    if (dto.isMain) {
      await this.prisma.bot.updateMany({
        where: { isMain: true },
        data: { isMain: false },
      });
    }

    const bot = await this.prisma.bot.update({
      where: { id },
      data: dto,
    });

    await this.botManager.reloadBots();
    return bot;
  }

  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number) {
    const existing = await this.prisma.bot.findUnique({ where: { id } });
    if (existing?.isMain) {
      throw new BadRequestException(
        'Asosiy botni o\'chirib bo\'lmaydi. Avval boshqa botni asosiy qiling.',
      );
    }

    const bot = await this.prisma.bot.delete({ where: { id } });
    await this.botManager.reloadBots();
    return bot;
  }

  @Post('reload')
  async reload() {
    await this.botManager.reloadBots();
    return { reloaded: true, bots: this.botManager.getBotUsernames() };
  }
}
