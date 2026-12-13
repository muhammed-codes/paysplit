import { Bank, CollectionAccountResult, NormalisedEvent, PaymentProvider, TransferOutcome } from './ports';

const BANKS: Bank[] = [
  { code: '058', name: 'Guaranty Trust Bank' },
  { code: '044', name: 'Access Bank' },
  { code: '057', name: 'Zenith Bank' },
  { code: '033', name: 'United Bank For Africa' },
  { code: '011', name: 'First Bank of Nigeria' },
];

/**
 * In-process provider for local runs and automated tests (production refuses it). It never calls the
 * outside world. Production config refuses PAYMENT_PROVIDER=noop.
 */
export class NoopPaymentProvider implements PaymentProvider {
  readonly name = 'noop';
  async createCollectionAccount(input: { firstName: string; lastName: string }): Promise<CollectionAccountResult> {
    const n = String(Math.floor(1e9 + Math.random() * 8e9));
    return { customerRef: `NOOP_${n}`, accountNumber: n, accountName: `PAYSPLIT/${input.firstName} ${input.lastName}`.toUpperCase(), bankName: 'Test Bank', ready: true };
  }
  async listBanks() {
    return BANKS;
  }
  async resolveAccount(_bankCode: string, accountNumber: string) {
    return { accountName: `TEST ACCOUNT ${accountNumber.slice(-4)}` };
  }
  async createRecipient(input: { accountNumber: string }) {
    return { recipientCode: `RCP_noop_${input.accountNumber}` };
  }
  async transfer(input: { reference: string }): Promise<TransferOutcome> {
    return { state: 'success', providerRef: `TRF_noop_${input.reference}` };
  }
  async getTransfer(reference: string): Promise<TransferOutcome> {
    return { state: 'success', providerRef: `TRF_noop_${reference}` };
  }
  verifyWebhook() {
    return false;
  }
  parseWebhook(): NormalisedEvent {
    throw new Error('Noop provider does not receive webhooks');
  }
}
