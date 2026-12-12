import { createHmac, timingSafeEqual } from 'node:crypto';

export type SimulatedPaymentStatus = 'pending' | 'confirmed' | 'failed' | 'cancelled';

export interface PaymentProviderAdapter {
  readonly provider: 'mpesa' | 'card' | 'bank';
  initiate(input: {
    businessId: string;
    branchId: string;
    saleId: string;
    amountMinor: number;
    idempotencyKey: string;
  }): Promise<{ providerReference: string; status: SimulatedPaymentStatus }>;
  verifyCallback(input: {
    rawBody: string;
    signature: string | undefined;
  }): boolean;
}

export class SimulatedProviderAdapter implements PaymentProviderAdapter {
  constructor(
    public readonly provider: 'mpesa' | 'card' | 'bank',
    private readonly signingSecret = 'biasharaone-simulated-provider-secret'
  ) {}

  async initiate(input: {
    businessId: string;
    branchId: string;
    saleId: string;
    amountMinor: number;
    idempotencyKey: string;
  }): Promise<{ providerReference: string; status: SimulatedPaymentStatus }> {
    const reference = `${this.provider.toUpperCase()}-${input.idempotencyKey.slice(0, 24)}`;
    return { providerReference: reference, status: 'pending' };
  }

  verifyCallback(input: { rawBody: string; signature: string | undefined }): boolean {
    if (!input.signature) return false;
    const expected = createHmac('sha256', this.signingSecret)
      .update(input.rawBody)
      .digest('hex');
    const supplied = Buffer.from(input.signature.replace(/^sha256=/, ''), 'hex');
    const wanted = Buffer.from(expected, 'hex');
    return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
  }
}
