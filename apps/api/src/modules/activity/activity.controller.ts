import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { listQuerySchema, transactionQuerySchema } from '@paysplit/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import type { User } from '../../entities';
import { CurrentUser } from '../auth/decorators';
import { ActivityService } from './activity.service';

const id = new ParseUUIDPipe({ version: '4' });
const notifQuery = listQuerySchema.extend({ filter: z.enum(['all', 'unread', 'read']).default('all') });
const statementQuery = transactionQuerySchema.extend({ format: z.enum(['csv', 'pdf']).default('csv') });
const readSchema = z.object({ ids: z.union([z.array(z.string().uuid()).max(100), z.literal('all')]) });

@ApiTags('activity')
@Controller()
export class ActivityController {
  constructor(private readonly svc: ActivityService) {}

  @Get('dashboard') dashboard(@CurrentUser() u: User) {
    return this.svc.dashboard(u);
  }

  @Get('transactions') list(@CurrentUser() u: User, @Query(new ZodPipe(transactionQuerySchema)) q: z.infer<typeof transactionQuerySchema>) {
    return this.svc.list(u.id, q);
  }

  @Get('transactions/:id') get(@CurrentUser() u: User, @Param('id', id) tid: string) {
    return this.svc.get(u.id, tid);
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } }) @Get('transactions/:id/receipt.pdf')
  async receipt(@CurrentUser() u: User, @Param('id', id) tid: string, @Res({ passthrough: true }) res: Response) {
    const buf = await this.svc.receiptPdf(u, tid);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="paysplit-receipt-${tid.slice(0, 8)}.pdf"` });
    return new StreamableFile(buf);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } }) @Get('statements')
  async statement(@CurrentUser() u: User, @Query(new ZodPipe(statementQuery)) q: z.infer<typeof statementQuery>, @Res({ passthrough: true }) res: Response) {
    const { format, page: _p, pageSize: _s, ...filter } = q;
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'pdf') {
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="paysplit-statement-${stamp}.pdf"` });
      return new StreamableFile(await this.svc.statementPdf(u, filter));
    }
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="paysplit-statement-${stamp}.csv"` });
    return new StreamableFile(Buffer.from('﻿' + (await this.svc.statementCsv(u.id, filter))));
  }

  @Get('notifications') notifications(@CurrentUser() u: User, @Query(new ZodPipe(notifQuery)) q: z.infer<typeof notifQuery>) {
    return this.svc.notifications(u.id, q.filter, q.page, q.pageSize);
  }

  @HttpCode(200) @Post('notifications/read') async read(@CurrentUser() u: User, @Body(new ZodPipe(readSchema)) b: z.infer<typeof readSchema>) {
    await this.svc.markRead(u.id, b.ids);
    return { ok: true };
  }

  @Throttle({ default: { limit: 3, ttl: 60_000 } }) @Get('me/export')
  async export(@CurrentUser() u: User, @Res({ passthrough: true }) res: Response) {
    res.set({ 'Content-Disposition': `attachment; filename="paysplit-my-data.json"` });
    return this.svc.exportData(u);
  }
}
