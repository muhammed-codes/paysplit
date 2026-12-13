import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { listQuerySchema, ruleSchema } from '@paysplit/contracts';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { requireIdempotencyKey } from '../../core/idempotency';
import type { User } from '../../entities';
import { AuthedRequest, CurrentUser, Public, SkipCsrf } from '../auth/decorators';
import { EventsService } from './events.service';
import { RulesService } from './rules.service';
import { SplitService } from './split.service';

const id = new ParseUUIDPipe({ version: '4' });

@ApiTags('rules & splits')
@Controller()
export class SplitsController {
  constructor(
    private readonly rules: RulesService,
    private readonly splits: SplitService,
  ) {}

  @Get('rules') list(@CurrentUser() u: User) {
    return this.rules.list(u.id);
  }
  @Post('rules') create(@CurrentUser() u: User, @Body(new ZodPipe(ruleSchema)) b: z.infer<typeof ruleSchema>) {
    return this.rules.create(u, b);
  }
  @Patch('rules/:id') update(@CurrentUser() u: User, @Param('id', id) rid: string, @Body(new ZodPipe(ruleSchema)) b: z.infer<typeof ruleSchema>) {
    return this.rules.update(u, rid, b);
  }
  @HttpCode(200) @Post('rules/:id/activate') activate(@CurrentUser() u: User, @Param('id', id) rid: string) {
    return this.rules.setStatus(u, rid, 'ACTIVE');
  }
  @HttpCode(200) @Post('rules/:id/pause') pause(@CurrentUser() u: User, @Param('id', id) rid: string) {
    return this.rules.setStatus(u, rid, 'PAUSED');
  }
  @HttpCode(204) @Delete('rules/:id') async remove(@CurrentUser() u: User, @Param('id', id) rid: string) {
    await this.rules.remove(u, rid);
  }

  @Get('splits/preview') preview(@CurrentUser() u: User) {
    return this.splits.preview(u);
  }
  @Throttle({ default: { limit: 5, ttl: 60_000 } }) @HttpCode(200) @Post('splits/run-now')
  runNow(@CurrentUser() u: User, @Headers('idempotency-key') key: string | undefined) {
    return this.splits.runNow(u, requireIdempotencyKey(key));
  }
  @Get('splits/runs') runs(@CurrentUser() u: User, @Query(new ZodPipe(listQuerySchema)) q: z.infer<typeof listQuerySchema>) {
    return this.splits.listRuns(u.id, q.page, q.pageSize);
  }
  @Get('splits/runs/:id') run(@CurrentUser() u: User, @Param('id', id) rid: string) {
    return this.splits.getRun(u.id, rid);
  }
}

@ApiTags('webhooks')
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly events: EventsService) {}

  @Public() @SkipCsrf() @SkipThrottle() @HttpCode(200) @Post('payments/:provider')
  async payments(@Param('provider') provider: string, @Req() req: AuthedRequest) {
    await this.events.ingest(provider, req.rawBody, req.headers);
    return { ok: true };
  }
}
