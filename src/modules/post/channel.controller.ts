import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  ParseIntPipe,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePartnerChannelDto } from './dto/create-channel.dto';

@Controller('api/channels')
export class ChannelController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  create(@Body() dto: CreatePartnerChannelDto) {
    return this.prisma.partnerChannel.create({ data: dto });
  }

  @Get()
  findAll() {
    return this.prisma.partnerChannel.findMany({
      orderBy: { createdAt: 'desc' },
    });
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.prisma.partnerChannel.delete({ where: { id } });
  }
}
