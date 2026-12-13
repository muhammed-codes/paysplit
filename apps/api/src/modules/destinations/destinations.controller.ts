import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { beneficiarySchema, beneficiaryUpdateSchema, resolveAccountSchema, walletSchema, walletWithdrawSchema } from '@paysplit/contracts';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { requireIdempotencyKey } from '../../core/idempotency';
import type { User } from '../../entities';
import { CurrentUser } from '../auth/decorators';
import { DestinationsService } from './destinations.service';

const id = new ParseUUIDPipe({ version: '4' });

@ApiTags('destinations')
@Controller()
export class DestinationsController {
  constructor(private readonly svc: DestinationsService) {}

  @Get('wallets') wallets(@CurrentUser() u: User) {
    return this.svc.listWallets(u.id);
  }
  @Get('wallets/:id') wallet(@CurrentUser() u: User, @Param('id', id) wid: string) {
    return this.svc.getWallet(u.id, wid);
  }
  @Post('wallets') createWallet(@CurrentUser() u: User, @Body(new ZodPipe(walletSchema)) b: z.infer<typeof walletSchema>) {
    return this.svc.createWallet(u.id, b);
  }
  @Patch('wallets/:id') updateWallet(@CurrentUser() u: User, @Param('id', id) wid: string, @Body(new ZodPipe(walletSchema)) b: z.infer<typeof walletSchema>) {
    return this.svc.updateWallet(u.id, wid, b);
  }
  @HttpCode(204) @Delete('wallets/:id') async deleteWallet(@CurrentUser() u: User, @Param('id', id) wid: string) {
    await this.svc.deleteWallet(u.id, wid);
  }
  @HttpCode(200) @Post('wallets/:id/withdraw')
  withdraw(
    @CurrentUser() u: User,
    @Param('id', id) wid: string,
    @Body(new ZodPipe(walletWithdrawSchema)) b: z.infer<typeof walletWithdrawSchema>,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.svc.withdrawToSalary(u, wid, b.amountKobo, requireIdempotencyKey(key));
  }

  @Get('banks') banks(@CurrentUser() u: User) {
    return this.svc.banks(u);
  }
  @Throttle({ default: { limit: 20, ttl: 60_000 } }) @HttpCode(200) @Post('beneficiaries/resolve')
  resolve(@CurrentUser() u: User, @Body(new ZodPipe(resolveAccountSchema)) b: z.infer<typeof resolveAccountSchema>) {
    return this.svc.resolve(u, b.bankCode, b.accountNumber);
  }
  @Get('beneficiaries') beneficiaries(@CurrentUser() u: User) {
    return this.svc.listBeneficiaries(u.id);
  }
  @Get('beneficiaries/:id') beneficiary(@CurrentUser() u: User, @Param('id', id) bid: string) {
    return this.svc.getBeneficiary(u.id, bid);
  }
  @Post('beneficiaries') createBeneficiary(@CurrentUser() u: User, @Body(new ZodPipe(beneficiarySchema)) b: z.infer<typeof beneficiarySchema>) {
    return this.svc.createBeneficiary(u, b);
  }
  @Patch('beneficiaries/:id')
  updateBeneficiary(@CurrentUser() u: User, @Param('id', id) bid: string, @Body(new ZodPipe(beneficiaryUpdateSchema)) b: z.infer<typeof beneficiaryUpdateSchema>) {
    return this.svc.updateBeneficiary(u.id, bid, b);
  }
  @HttpCode(204) @Delete('beneficiaries/:id') async deleteBeneficiary(@CurrentUser() u: User, @Param('id', id) bid: string) {
    await this.svc.deleteBeneficiary(u.id, bid);
  }
}
