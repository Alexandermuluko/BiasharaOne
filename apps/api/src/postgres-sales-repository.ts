import { createHash, randomUUID } from 'node:crypto';
import type { Pool, QueryResultRow } from 'pg';
import { AuthorizationError, BranchAccessError } from './auth.js';
import type { BusinessPermission } from './authorization.js';
import { assertAuthenticatedPostgresTransactionClient, withAuthenticatedPostgresBusinessTransaction, type PostgresTransactionClient } from './database/postgres.js';
import { isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from './trusted-identity.js';
import { PostgresAuthorizationService } from './postgres-authorization-service.js';
import { SimulatedProviderAdapter } from './payment-provider.js';
import {
  HeldSaleConflictError,
  HeldSaleIdempotencyConflictError,
  HeldSaleNotFoundError,
  HeldSaleOwnershipError,
  InsufficientTenderError,
  RegisterAlreadyOpenError,
  RegisterShiftClosedError,
  RegisterShiftRequiredError,
  SaleAmountError,
  SaleCustomerNotFoundError,
  SaleIdempotencyConflictError,
  SaleInsufficientStockError,
  SaleProductNotFoundError,
  SaleRefundIdempotencyConflictError,
  SaleRefundInsufficientCashError,
  SaleRefundLineMismatchError,
  SaleRefundNotFoundError,
  SaleRefundQuantityExceededError,
  SaleRefundRegisterRequiredError,
  type CheckoutCommand,
  type CheckoutResult,
  type CancelHeldSaleCommand,
  type CloseShiftCommand,
  type PaymentCallbackCommand,
  type PaymentReversalCommand,
  type CustomerRepaymentCommand,
  type FinancialSummary,
  type TaxClassRecord,
  type TaxClassInput,
  type HeldSaleRecord,
  type HoldSaleCommand,
  type OpenShiftCommand,
  type RefundSaleCommand,
  type RefundSaleResult,
  type RegisterShift,
  type SalePayment,
  type SaleRecord,
  type SaleReceiptSnapshot,
  type SaleRefundRecord,
  type SalesRepository,
  type TaxPolicy,
  type TaxPolicyInput
} from './sales.js';

interface TaxPolicyRow extends QueryResultRow {
  id: string;
  business_id: string;
  name: string;
  rate_bps: number;
  price_includes_tax: boolean;
  currency: 'KES';
  updated_by: string;
  updated_at: Date | string;
}

interface ShiftRow extends QueryResultRow {
  id: string;
  business_id: string;
  branch_id: string;
  opened_by: string;
  opened_at: Date | string;
  opening_float_minor: string;
  cash_sales_minor: string;
  cash_refunds_minor: string;
  status: 'open' | 'closed';
  closed_by: string | null;
  closed_at: Date | string | null;
  counted_cash_minor: string | null;
  expected_cash_minor: string | null;
  variance_minor: string | null;
}

interface SaleRow extends QueryResultRow {
  id: string;
  sale_number: string;
  business_id: string;
  branch_id: string;
  register_shift_id: string;
  cashier_id: string;
  customer_id: string | null;
  customer_name: string | null;
  submission_key: string;
  held_sale_id: string | null;
  request_fingerprint: string;
  status: SaleRecord['status'];
  currency: 'KES';
  tax_policy_snapshot: SaleRecord['taxPolicy'];
  receipt_snapshot: SaleReceiptSnapshot;
  line_discount_minor: string;
  sale_discount_minor: string;
  discount_minor: string;
  discount_snapshot: unknown;
  tax_snapshot: unknown;
  paid_minor: string;
  outstanding_minor: string;
  credit_minor: string;
  payment_status: 'pending' | 'partial' | 'completed' | 'credit';
  subtotal_minor: string;
  tax_minor: string;
  total_minor: string;
  refunded_minor: string;
  created_at: Date | string;
}

interface SaleLineRow extends QueryResultRow {
  product_id: string;
  product_name: string;
  sku: string | null;
  quantity: number;
  unit_price_minor: string;
  subtotal_minor: string;
  tax_minor: string;
  total_minor: string;
  returned_quantity: number;
  refunded_minor: string;
  line_discount_minor: string;
  discount_snapshot: unknown;
  tax_class_id: string | null;
  tax_class_snapshot: unknown;
}

interface PaymentRow extends QueryResultRow {
  id: string;
  business_id: string;
  branch_id: string;
  sale_id: string;
  tender: 'cash' | 'mpesa' | 'card' | 'bank' | 'credit';
  amount_minor: string;
  cash_tendered_minor: string | null;
  change_minor: string | null;
  allocation_minor: string;
  provider: string | null;
  provider_reference: string | null;
  status: 'pending' | 'confirmed' | 'failed' | 'cancelled' | 'reversed';
  confirmed_at: Date | string | null;
  failed_at: Date | string | null;
  cancelled_at: Date | string | null;
  created_at: Date | string;
}

interface HeldSaleRow extends QueryResultRow {
  id: string;
  business_id: string;
  branch_id: string;
  held_by: string;
  label: string | null;
  customer_id: string | null;
  customer_name: string | null;
  status: HeldSaleRecord['status'];
  idempotency_key: string;
  request_fingerprint: string;
  completed_sale_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RefundRow extends QueryResultRow {
  id: string;
  business_id: string;
  branch_id: string;
  refund_number: string;
  sale_id: string;
  register_shift_id: string;
  currency: 'KES';
  reason: string;
  total_refund_minor: string;
  actor_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  created_at: Date | string;
}

interface ProductSaleRow extends QueryResultRow {
  id: string;
  name: string;
  sku: string | null;
  price_minor: string;
  currency: string;
}

interface TaxClassRow extends QueryResultRow {
  id: string;
  business_id: string;
  name: string;
  code: string;
  rate_bps: number;
  price_includes_tax: boolean;
  active: boolean;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function quoteSchemaName(schemaName: string): string {
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
    throw new Error('Invalid PostgreSQL schema name.');
  }
  return `"${schemaName}"`;
}

function toIsoString(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('PostgreSQL returned an invalid sales timestamp.');
  return date.toISOString();
}

function toMinor(value: string | number | null): number {
  if (value === null) return 0;
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new SaleAmountError();
  return amount;
}

function toQuantity(value: string | number): number {
  const quantity = Number(value);
  if (!Number.isFinite(quantity) || Math.abs(quantity) > 1_000_000) {
    throw new Error('PostgreSQL returned an inventory quantity outside the supported range.');
  }
  return quantity;
}

function calculateTax(amountMinor: number, rateBps: number, priceIncludesTax: boolean): number {
  if (rateBps === 0 || amountMinor === 0) return 0;
  const numerator = BigInt(amountMinor) * BigInt(rateBps);
  const denominator = BigInt(priceIncludesTax ? 10_000 + rateBps : 10_000);
  return Number((numerator + denominator / 2n) / denominator);
}

function calculateDiscount(baseMinor: number, discount: CheckoutCommand['lines'][number]['discount'] | CheckoutCommand['saleDiscount']): number {
  if (!discount) return 0;
  if (discount.type === 'fixed') {
    if (discount.amountMinor > baseMinor) throw new SaleAmountError();
    return discount.amountMinor;
  }
  const numerator = BigInt(baseMinor) * BigInt(discount.basisPoints);
  return Number((numerator + 5000n) / 10000n);
}

function allocateRefundMinor(totalMinor: number, returnedQuantity: number, soldQuantity: number): number {
  return Number(
    (BigInt(totalMinor) * BigInt(returnedQuantity) + BigInt(soldQuantity) / 2n) / BigInt(soldQuantity)
  );
}

function requestFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

function toTaxPolicy(row: TaxPolicyRow): TaxPolicy {
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    rateBps: row.rate_bps,
    priceIncludesTax: row.price_includes_tax,
    currency: row.currency,
    updatedBy: row.updated_by,
    updatedAt: toIsoString(row.updated_at)
  };
}

function toShift(row: ShiftRow): RegisterShift {
  return {
    id: row.id,
    businessId: row.business_id,
    branchId: row.branch_id,
    openedBy: row.opened_by,
    openedAt: toIsoString(row.opened_at),
    openingFloatMinor: toMinor(row.opening_float_minor),
    cashSalesMinor: toMinor(row.cash_sales_minor),
    cashRefundsMinor: toMinor(row.cash_refunds_minor),
    status: row.status,
    ...(row.closed_by ? { closedBy: row.closed_by } : {}),
    ...(row.closed_at ? { closedAt: toIsoString(row.closed_at) } : {}),
    ...(row.counted_cash_minor !== null ? { countedCashMinor: toMinor(row.counted_cash_minor) } : {}),
    ...(row.expected_cash_minor !== null ? { expectedCashMinor: toMinor(row.expected_cash_minor) } : {}),
    ...(row.variance_minor !== null ? { varianceMinor: Number(row.variance_minor) } : {})
  };
}

function toPayment(row: PaymentRow): SalePayment {
  return {
    id: row.id,
    businessId: row.business_id,
    branchId: row.branch_id,
    saleId: row.sale_id,
    tender: row.tender,
    amountMinor: toMinor(row.amount_minor),
    ...(row.cash_tendered_minor !== null ? { cashTenderedMinor: toMinor(row.cash_tendered_minor) } : {}),
    ...(row.change_minor !== null ? { changeMinor: toMinor(row.change_minor) } : {}),
    allocationMinor: toMinor(row.allocation_minor),
    status: row.status,
    ...(row.provider ? { provider: row.provider } : {}),
    ...(row.provider_reference ? { providerReference: row.provider_reference } : {}),
    ...(row.confirmed_at ? { confirmedAt: toIsoString(row.confirmed_at) } : {}),
    ...(row.failed_at ? { failedAt: toIsoString(row.failed_at) } : {}),
    ...(row.cancelled_at ? { cancelledAt: toIsoString(row.cancelled_at) } : {}),
    createdAt: toIsoString(row.created_at)
  };
}

export class PostgresSalesRepository implements SalesRepository {
  private readonly schema: string;
  private readonly authorization: PostgresAuthorizationService;

  constructor(
    private readonly pool: Pool,
    private readonly user: VerifiedAuthenticatedUser,
    private readonly branchId: string,
    schemaName = 'public',
    private readonly transactionClient?: PostgresTransactionClient
  ) {
    if (!isVerifiedAuthenticatedUser(user)) {
      throw new Error('A middleware-verified identity is required for PostgreSQL sales access.');
    }
    if (!user.branchIds.includes(branchId)) {
      throw new BranchAccessError();
    }
    this.schema = quoteSchemaName(schemaName);
    this.authorization = new PostgresAuthorizationService(pool, schemaName);
    if (transactionClient) {
      assertAuthenticatedPostgresTransactionClient(transactionClient, user, branchId, schemaName);
    }
  }

  async ensureIndexes(): Promise<void> {}

  async listTaxClasses(businessId: string): Promise<TaxClassRecord[]> {
    this.assertBusiness(businessId);
    await this.assertPermission('tax:read');
    return this.withTransaction(async client => {
      const result = await client.query<TaxClassRow>(`
        SELECT id, business_id, name, code, rate_bps, price_includes_tax,
               active, created_by, created_at, updated_at
        FROM ${this.schema}.tax_classes
        WHERE business_id = $1
        ORDER BY code
      `, [businessId]);
      return result.rows.map(row => ({
        id: row.id,
        businessId: row.business_id,
        name: row.name,
        code: row.code,
        rateBps: row.rate_bps,
        priceIncludesTax: row.price_includes_tax,
        active: row.active,
        createdAt: toIsoString(row.created_at),
        updatedAt: toIsoString(row.updated_at)
      }));
    });
  }

  async upsertTaxClass(
    businessId: string,
    actorId: string,
    input: TaxClassInput
  ): Promise<TaxClassRecord> {
    this.assertBusiness(businessId);
    this.assertActor(actorId);
    await this.assertPermission('tax:configure');
    return this.withTransaction(async client => {
      const id = input.id ?? randomUUID();
      const result = await client.query<TaxClassRow>(`
        INSERT INTO ${this.schema}.tax_classes (
          id, business_id, name, code, rate_bps, price_includes_tax,
          active, created_by, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), now())
        ON CONFLICT (business_id, code) DO UPDATE
        SET name = EXCLUDED.name,
            rate_bps = EXCLUDED.rate_bps,
            price_includes_tax = EXCLUDED.price_includes_tax,
            active = EXCLUDED.active,
            updated_at = now()
        RETURNING id, business_id, name, code, rate_bps, price_includes_tax,
                  active, created_by, created_at, updated_at
      `, [
        id, businessId, input.name, input.code, input.rateBps,
        input.priceIncludesTax, input.active ?? true, actorId
      ]);
      const row = result.rows[0];
      if (!row) throw new Error('PostgreSQL did not return the tax class.');
      await this.writeAudit(client, 'tax.class_updated', row.id);
      return {
        id: row.id,
        businessId: row.business_id,
        name: row.name,
        code: row.code,
        rateBps: row.rate_bps,
        priceIncludesTax: row.price_includes_tax,
        active: row.active,
        createdAt: toIsoString(row.created_at),
        updatedAt: toIsoString(row.updated_at)
      };
    });
  }

  async getTaxPolicy(businessId: string): Promise<TaxPolicy | null> {
    this.assertBusiness(businessId);
    await this.assertPermission('tax:read');
    return this.withTransaction(async client => {
      const result = await client.query<TaxPolicyRow>(`
        SELECT id, business_id, name, rate_bps, price_includes_tax, currency, updated_by, updated_at
        FROM ${this.schema}.tax_policies
        WHERE business_id = $1
      `, [businessId]);
      return result.rows[0] ? toTaxPolicy(result.rows[0]) : null;
    });
  }

  async setTaxPolicy(businessId: string, actorId: string, input: TaxPolicyInput): Promise<TaxPolicy> {
    this.assertBusiness(businessId);
    this.assertActor(actorId);
    if (!await this.authorization.isBusinessOwner(this.user, this.branchId, this.transactionClient)) {
      throw new AuthorizationError();
    }
    return this.withTransaction(async client => {
      const result = await client.query<TaxPolicyRow>(`
        INSERT INTO ${this.schema}.tax_policies (
          id, business_id, name, rate_bps, price_includes_tax, currency, updated_by, updated_at
        ) VALUES ($1, $2, $3, $4, $5, 'KES', $6, now())
        ON CONFLICT (business_id) DO UPDATE
        SET name = EXCLUDED.name, rate_bps = EXCLUDED.rate_bps,
            price_includes_tax = EXCLUDED.price_includes_tax,
            updated_by = EXCLUDED.updated_by, updated_at = now()
        RETURNING id, business_id, name, rate_bps, price_includes_tax, currency, updated_by, updated_at
      `, [randomUUID(), businessId, input.name, input.rateBps, input.priceIncludesTax, actorId]);
      const row = result.rows[0];
      if (!row) throw new Error('PostgreSQL did not return the saved tax policy.');
      await this.writeAudit(client, 'tax.policy_updated', row.id);
      return toTaxPolicy(row);
    });
  }

  async clearTaxPolicy(businessId: string): Promise<void> {
    this.assertBusiness(businessId);
    if (!await this.authorization.isBusinessOwner(this.user, this.branchId, this.transactionClient)) {
      throw new AuthorizationError();
    }
    await this.withTransaction(async client => {
      const result = await client.query<{ id: string }>(`
        DELETE FROM ${this.schema}.tax_policies
        WHERE business_id = $1
        RETURNING id
      `, [businessId]);
      if (result.rows[0]) await this.writeAudit(client, 'tax.policy_cleared', result.rows[0].id);
    });
  }

  async getCurrentShift(businessId: string, branchId: string): Promise<RegisterShift | null> {
    this.assertScope(businessId, branchId);
    await this.assertPermission('registers:read');
    return this.withTransaction(async client => {
      const result = await client.query<ShiftRow>(`
        SELECT id, business_id, branch_id, opened_by, opened_at, opening_float_minor,
               cash_sales_minor, cash_refunds_minor, status, closed_by, closed_at,
               counted_cash_minor, expected_cash_minor, variance_minor
        FROM ${this.schema}.register_shifts
        WHERE business_id = $1 AND branch_id = $2 AND status = 'open'
        LIMIT 1
      `, [businessId, branchId]);
      return result.rows[0] ? toShift(result.rows[0]) : null;
    });
  }

  async openShift(command: OpenShiftCommand): Promise<RegisterShift> {
    this.assertScope(command.businessId, command.branchId);
    this.assertActor(command.actorId);
    await this.assertPermission('registers:manage');
    try {
      return await this.withTransaction(async client => {
        const result = await client.query<ShiftRow>(`
          INSERT INTO ${this.schema}.register_shifts (
            id, business_id, branch_id, opened_by, opened_at,
            opening_float_minor, status
          ) VALUES ($1, $2, $3, $4, now(), $5, 'open')
          RETURNING id, business_id, branch_id, opened_by, opened_at, opening_float_minor,
                    cash_sales_minor, cash_refunds_minor, status, closed_by, closed_at,
                    counted_cash_minor, expected_cash_minor, variance_minor
        `, [randomUUID(), command.businessId, command.branchId, command.actorId, command.openingFloatMinor]);
        const row = result.rows[0];
        if (!row) throw new Error('PostgreSQL did not return the opened register shift.');
        await this.writeAudit(client, 'register.shift_opened', row.id);
        return toShift(row);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new RegisterAlreadyOpenError();
      throw error;
    }
  }

  async closeShift(command: CloseShiftCommand): Promise<RegisterShift> {
    this.assertScope(command.businessId, command.branchId);
    this.assertActor(command.actorId);
    await this.assertPermission('registers:manage');
    return this.withTransaction(async client => {
      const current = await client.query<ShiftRow>(`
        SELECT id, business_id, branch_id, opened_by, opened_at, opening_float_minor,
               cash_sales_minor, cash_refunds_minor, status, closed_by, closed_at,
               counted_cash_minor, expected_cash_minor, variance_minor
        FROM ${this.schema}.register_shifts
        WHERE business_id = $1 AND branch_id = $2 AND status = 'open'
        FOR UPDATE
      `, [command.businessId, command.branchId]);
      const shift = current.rows[0];
      if (!shift) throw new RegisterShiftClosedError();
      const expected = BigInt(shift.opening_float_minor) +
        BigInt(shift.cash_sales_minor) - BigInt(shift.cash_refunds_minor);
      const variance = BigInt(command.countedCashMinor) - expected;
      if (expected < 0n || expected > BigInt(Number.MAX_SAFE_INTEGER) ||
        variance < BigInt(Number.MIN_SAFE_INTEGER) || variance > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new SaleAmountError();
      }
      const result = await client.query<ShiftRow>(`
        UPDATE ${this.schema}.register_shifts
        SET status = 'closed', closed_by = $4, closed_at = now(),
            counted_cash_minor = $5, expected_cash_minor = $6, variance_minor = $7
        WHERE business_id = $1 AND branch_id = $2 AND id = $3 AND status = 'open'
        RETURNING id, business_id, branch_id, opened_by, opened_at, opening_float_minor,
                  cash_sales_minor, cash_refunds_minor, status, closed_by, closed_at,
                  counted_cash_minor, expected_cash_minor, variance_minor
      `, [
        command.businessId, command.branchId, shift.id, command.actorId,
        command.countedCashMinor, expected.toString(), variance.toString()
      ]);
      const row = result.rows[0];
      if (!row) throw new RegisterShiftClosedError();
      if (variance !== 0n) {
        if (!command.varianceReason) {
          throw new Error('A variance reason is required when counted cash differs from expected cash.');
        }
        await client.query(`
          INSERT INTO ${this.schema}.cash_variance_records (
            id, business_id, branch_id, register_shift_id, counted_cash_minor,
            expected_cash_minor, variance_minor, reason, actor_id, idempotency_key, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
        `, [
          randomUUID(), command.businessId, command.branchId, shift.id,
          command.countedCashMinor, expected.toString(), variance.toString(),
          command.varianceReason, command.actorId, `shift-close:${shift.id}`
        ]);
      }
      await this.writeAudit(client, 'register.shift_closed', row.id);
      return toShift(row);
    });
  }

  async listSales(businessId: string, branchId: string): Promise<SaleRecord[]> {
    this.assertScope(businessId, branchId);
    await this.assertPermission('sales:read');
    return this.withTransaction(async client => {
      const result = await client.query<SaleRow>(`
        SELECT ${this.saleColumns('sale')}
        FROM ${this.schema}.sales sale
        WHERE sale.business_id = $1 AND sale.branch_id = $2
        ORDER BY sale.created_at DESC, sale.id DESC
        LIMIT 100
      `, [businessId, branchId]);
      const sales: SaleRecord[] = [];
      for (const row of result.rows) sales.push(await this.toSale(client, row));
      return sales;
    });
  }

  async listSaleRefunds(businessId: string, branchId: string): Promise<SaleRefundRecord[]> {
    this.assertScope(businessId, branchId);
    await this.assertPermission('sales:read');
    return this.withTransaction(async client => {
      const result = await client.query<RefundRow>(`
        SELECT id, business_id, branch_id, refund_number, sale_id, register_shift_id,
               currency, reason, total_refund_minor, actor_id, idempotency_key,
               request_fingerprint, created_at
        FROM ${this.schema}.sale_refunds
        WHERE business_id = $1 AND branch_id = $2
        ORDER BY created_at DESC, id DESC
        LIMIT 100
      `, [businessId, branchId]);
      const refunds: SaleRefundRecord[] = [];
      for (const row of result.rows) refunds.push(await this.toRefund(client, row));
      return refunds;
    });
  }

  async listHeldSales(businessId: string, branchId: string): Promise<HeldSaleRecord[]> {
    this.assertScope(businessId, branchId);
    await this.assertPermission('sales:read');
    return this.withTransaction(async client => {
      const result = await client.query<HeldSaleRow>(`
        SELECT id, business_id, branch_id, held_by, label, customer_id, customer_name,
               status, idempotency_key, request_fingerprint, completed_sale_id, created_at, updated_at
        FROM ${this.schema}.held_sales
        WHERE business_id = $1 AND branch_id = $2 AND status = 'held'
        ORDER BY updated_at DESC, id DESC
        LIMIT 100
      `, [businessId, branchId]);
      const records: HeldSaleRecord[] = [];
      for (const row of result.rows) records.push(await this.toHeldSale(client, row));
      return records;
    });
  }

  async holdSale(command: HoldSaleCommand): Promise<HeldSaleRecord> {
    this.assertScope(command.businessId, command.branchId);
    this.assertActor(command.actorId);
    await this.assertPermission('sales:create');
    const fingerprint = requestFingerprint({
      businessId: command.businessId,
      branchId: command.branchId,
      actorId: command.actorId,
      label: command.label ?? null,
      customerId: command.customerId ?? null,
      lines: command.lines
    });
    try {
      return await this.withTransaction(async client => {
        const existing = await client.query<HeldSaleRow>(`
          SELECT id, business_id, branch_id, held_by, label, customer_id, customer_name,
                 status, idempotency_key, request_fingerprint, completed_sale_id, created_at, updated_at
          FROM ${this.schema}.held_sales
          WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
          FOR UPDATE
        `, [command.businessId, command.branchId, command.idempotencyKey]);
        if (existing.rows[0]) return this.replayHeldSale(client, existing.rows[0], fingerprint);

        const customer = await this.getActiveCustomer(client, command.businessId, command.customerId);
        const lines: HeldSaleRecord['lines'] = [];
        for (const input of command.lines) {
          const product = await this.getProduct(client, command.businessId, input.productId);
          if (!product) throw new SaleProductNotFoundError();
          lines.push({ productId: product.id, productName: product.name, quantity: input.quantity });
        }

        const id = randomUUID();
        const inserted = await client.query<HeldSaleRow>(`
          INSERT INTO ${this.schema}.held_sales (
            id, business_id, branch_id, held_by, label, customer_id, customer_name,
            status, idempotency_key, request_fingerprint, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'held', $8, $9, now(), now())
          RETURNING id, business_id, branch_id, held_by, label, customer_id, customer_name,
                    status, idempotency_key, request_fingerprint, completed_sale_id, created_at, updated_at
        `, [
          id, command.businessId, command.branchId, command.actorId, command.label ?? null,
          customer?.id ?? null, customer?.name ?? null, command.idempotencyKey, fingerprint
        ]);
        for (const line of lines) {
          await client.query(`
            INSERT INTO ${this.schema}.held_sale_lines (
              business_id, branch_id, held_sale_id, product_id, product_name, quantity
            ) VALUES ($1, $2, $3, $4, $5, $6)
          `, [command.businessId, command.branchId, id, line.productId, line.productName, line.quantity]);
        }
        await this.writeAudit(client, 'sales.hold_created', id);
        const row = inserted.rows[0];
        if (!row) throw new Error('PostgreSQL did not return the held sale.');
        return { ...(await this.toHeldSale(client, row)), lines };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.withTransaction(async client => {
        const duplicate = await client.query<HeldSaleRow>(`
          SELECT id, business_id, branch_id, held_by, label, customer_id, customer_name,
                 status, idempotency_key, request_fingerprint, completed_sale_id, created_at, updated_at
          FROM ${this.schema}.held_sales
          WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
        `, [command.businessId, command.branchId, command.idempotencyKey]);
        if (!duplicate.rows[0]) throw error;
        return this.replayHeldSale(client, duplicate.rows[0], fingerprint);
      });
    }
  }

  async cancelHeldSale(command: CancelHeldSaleCommand): Promise<HeldSaleRecord> {
    this.assertScope(command.businessId, command.branchId);
    this.assertActor(command.actorId);
    await this.assertPermission('sales:create');
    return this.withTransaction(async client => {
      const result = await client.query<HeldSaleRow>(`
        SELECT id, business_id, branch_id, held_by, label, customer_id, customer_name,
               status, idempotency_key, request_fingerprint, completed_sale_id, created_at, updated_at
        FROM ${this.schema}.held_sales
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.heldSaleId]);
      const row = result.rows[0];
      if (!row) throw new HeldSaleNotFoundError();
      const canCancelOthers = await this.authorization.hasPermission(
        this.user,
        this.branchId,
        'sales:cancel_any',
        client
      );
      if (!canCancelOthers && row.held_by !== command.actorId) throw new HeldSaleOwnershipError();
      if (row.status === 'cancelled') return this.toHeldSale(client, row);
      if (row.status !== 'held') throw new HeldSaleConflictError();
      const updated = await client.query<HeldSaleRow>(`
        UPDATE ${this.schema}.held_sales
        SET status = 'cancelled', updated_at = now()
        WHERE business_id = $1 AND branch_id = $2 AND id = $3 AND status = 'held'
        RETURNING id, business_id, branch_id, held_by, label, customer_id, customer_name,
                  status, idempotency_key, request_fingerprint, completed_sale_id, created_at, updated_at
      `, [command.businessId, command.branchId, row.id]);
      if (!updated.rows[0]) throw new HeldSaleConflictError();
      await this.writeAudit(client, 'sales.hold_cancelled', row.id);
      return this.toHeldSale(client, updated.rows[0]);
    });
  }

  async checkout(command: CheckoutCommand): Promise<CheckoutResult> {
    this.assertScope(command.businessId, command.branchId);
    this.assertActor(command.actorId);
    await this.assertPermission('sales:create');
    const fingerprint = requestFingerprint({
      businessId: command.businessId,
      branchId: command.branchId,
      actorId: command.actorId,
      ...(command.holdId ? { holdId: command.holdId } : {}),
      lines: command.lines,
      customerId: command.customerId ?? null,
      cashTenderedMinor: command.cashTenderedMinor
    });
    try {
      return await this.withTransaction(async client => {
        const existing = await client.query<SaleRow>(`
          SELECT ${this.saleColumns('sale')}
          FROM ${this.schema}.sales sale
          WHERE sale.business_id = $1 AND sale.branch_id = $2 AND sale.submission_key = $3
          FOR UPDATE
        `, [command.businessId, command.branchId, command.submissionKey]);
        if (existing.rows[0]) return this.replaySale(client, existing.rows[0], fingerprint);

        let held: HeldSaleRow | undefined;
        if (command.holdId) {
          const heldResult = await client.query<HeldSaleRow>(`
            SELECT id, business_id, branch_id, held_by, label, customer_id, customer_name,
                   status, idempotency_key, request_fingerprint, completed_sale_id, created_at, updated_at
            FROM ${this.schema}.held_sales
            WHERE business_id = $1 AND branch_id = $2 AND id = $3
            FOR UPDATE
          `, [command.businessId, command.branchId, command.holdId]);
          held = heldResult.rows[0];
          if (!held) throw new HeldSaleNotFoundError();
          if (held.status !== 'held') throw new HeldSaleConflictError();
          if (command.customerId && command.customerId !== held.customer_id) {
            throw new HeldSaleConflictError();
          }
          const heldLines = await client.query<{ product_id: string; quantity: number }>(`
            SELECT product_id, quantity
            FROM ${this.schema}.held_sale_lines
            WHERE business_id = $1 AND branch_id = $2 AND held_sale_id = $3
          `, [command.businessId, command.branchId, held.id]);
          if (heldLines.rowCount !== command.lines.length || command.lines.some(line =>
            !heldLines.rows.some(heldLine =>
              heldLine.product_id === line.productId && heldLine.quantity === line.quantity
            )
          )) {
            throw new HeldSaleConflictError();
          }
        }

        const taxPolicy = await this.getTaxPolicyInTransaction(client, command.businessId);
        const shiftResult = await client.query<ShiftRow>(`
          SELECT id, business_id, branch_id, opened_by, opened_at, opening_float_minor,
                 cash_sales_minor, cash_refunds_minor, status, closed_by, closed_at,
                 counted_cash_minor, expected_cash_minor, variance_minor
          FROM ${this.schema}.register_shifts
          WHERE business_id = $1 AND branch_id = $2 AND status = 'open'
          FOR UPDATE
        `, [command.businessId, command.branchId]);
        const shift = shiftResult.rows[0];
        if (!shift) throw new RegisterShiftRequiredError();
        const customer = await this.getActiveCustomer(
          client,
          command.businessId,
          command.customerId ?? held?.customer_id ?? undefined
        );

        const lines: SaleRecord['lines'] = [];
        let subtotalMinor = 0;
        let taxMinor = 0;
        let totalMinor = 0;
        let lineDiscountMinor = 0;
        for (const inputLine of command.lines) {
          const product = await this.getProduct(client, command.businessId, inputLine.productId, true);
          if (!product) throw new SaleProductNotFoundError();
          if (product.currency !== 'KES' || (taxPolicy && product.currency !== taxPolicy.currency)) {
            throw new SaleAmountError();
          }
          const grossMinor = product.priceMinor * inputLine.quantity;
          if (!Number.isSafeInteger(grossMinor)) throw new SaleAmountError();
          const taxClass = await this.getTaxClassInTransaction(
            client,
            command.businessId,
            inputLine.taxClassId ?? command.taxClassId
          );
          if ((inputLine.taxClassId || command.taxClassId) && !taxClass) {
            throw new SaleAmountError();
          }
          const rateBps = taxClass?.rate_bps ?? taxPolicy?.rateBps ?? 0;
          const priceIncludesTax = taxClass?.price_includes_tax ?? taxPolicy?.priceIncludesTax ?? false;
          const discountMinor = calculateDiscount(grossMinor, inputLine.discount);
          const discountedGrossMinor = grossMinor - discountMinor;
          const lineTaxMinor = calculateTax(discountedGrossMinor, rateBps, priceIncludesTax);
          const lineSubtotalMinor = priceIncludesTax
            ? discountedGrossMinor - lineTaxMinor
            : discountedGrossMinor;
          const lineTotalMinor = priceIncludesTax
            ? discountedGrossMinor
            : discountedGrossMinor + lineTaxMinor;
          if (!Number.isSafeInteger(lineTotalMinor) ||
            !Number.isSafeInteger(subtotalMinor + lineSubtotalMinor) ||
            !Number.isSafeInteger(taxMinor + lineTaxMinor) ||
            !Number.isSafeInteger(totalMinor + lineTotalMinor)) {
            throw new SaleAmountError();
          }
          subtotalMinor += lineSubtotalMinor;
          taxMinor += lineTaxMinor;
          totalMinor += lineTotalMinor;
          lineDiscountMinor += discountMinor;
          lines.push({
            productId: product.id,
            productName: product.name,
            ...(product.sku ? { sku: product.sku } : {}),
            quantity: inputLine.quantity,
            unitPriceMinor: product.priceMinor,
            subtotalMinor: lineSubtotalMinor,
            taxMinor: lineTaxMinor,
            totalMinor: lineTotalMinor,
            returnedQuantity: 0,
            refundedMinor: 0,
            lineDiscountMinor: discountMinor,
            ...(inputLine.discount ? { discountSnapshot: { ...inputLine.discount } } : {}),
            ...(taxClass ? {
              taxClassId: taxClass.id,
              taxClassSnapshot: {
                id: taxClass.id,
                code: taxClass.code,
                name: taxClass.name,
                rateBps: taxClass.rate_bps,
                priceIncludesTax: taxClass.price_includes_tax
              }
            } : {})
          });
        }
        const saleDiscountMinor = calculateDiscount(subtotalMinor, command.saleDiscount);
        if (!Number.isSafeInteger(subtotalMinor - saleDiscountMinor) ||
          !Number.isSafeInteger(totalMinor - saleDiscountMinor)) {
          throw new SaleAmountError();
        }
        subtotalMinor -= saleDiscountMinor;
        totalMinor -= saleDiscountMinor;
        if (totalMinor < 0) throw new SaleAmountError();
        const advancedPayments = command.payments ?? [];
        let paidMinor = 0;
        let creditMinor = 0;
        let outstandingMinor = 0;
        let cashTenderedMinor = command.cashTenderedMinor ?? 0;
        let paymentStatus: SaleRecord['paymentStatus'] = 'completed';
        const paymentAllocations: Array<{
          tender: 'cash' | 'mpesa' | 'card' | 'bank' | 'credit';
          amountMinor: number;
          cashTenderedMinor?: number | undefined;
          provider?: string | undefined;
          providerReference?: string | undefined;
          idempotencyKey?: string | undefined;
          status: 'confirmed' | 'pending';
        }> = [];
        if (advancedPayments.length) {
          let allocationTotal = 0;
          for (const allocation of advancedPayments) {
            if (!Number.isSafeInteger(allocationTotal + allocation.amountMinor)) throw new SaleAmountError();
            allocationTotal += allocation.amountMinor;
            if (allocation.tender === 'cash') {
              const tendered = allocation.cashTenderedMinor ?? allocation.amountMinor;
              if (tendered < allocation.amountMinor) throw new InsufficientTenderError();
              cashTenderedMinor += tendered;
              paidMinor += allocation.amountMinor;
              paymentAllocations.push({
                tender: 'cash',
                amountMinor: allocation.amountMinor,
                cashTenderedMinor: tendered,
                idempotencyKey: allocation.idempotencyKey,
                status: 'confirmed'
              });
            } else if (allocation.tender === 'credit') {
              if (!customer) throw new SaleCustomerNotFoundError();
              creditMinor += allocation.amountMinor;
              paymentAllocations.push({
                tender: 'credit',
                amountMinor: allocation.amountMinor,
                idempotencyKey: allocation.idempotencyKey,
                status: 'confirmed'
              });
            } else {
              if (!allocation.provider && allocation.tender !== 'bank') throw new SaleAmountError();
              paymentAllocations.push({
                tender: allocation.tender,
                amountMinor: allocation.amountMinor,
                provider: allocation.provider ?? allocation.tender,
                providerReference: allocation.providerReference,
                idempotencyKey: allocation.idempotencyKey,
                status: 'pending'
              });
            }
          }
          if (allocationTotal > totalMinor) throw new SaleAmountError();
          outstandingMinor = totalMinor - paidMinor - creditMinor;
          if (creditMinor > 0) {
            const creditLimitRow = await client.query<{ credit_limit_minor: string }>(`
              SELECT credit_limit_minor
              FROM ${this.schema}.parties
              WHERE business_id = $1 AND id = $2 AND kind = 'customer' AND active = true
            `, [command.businessId, customer!.id]);
            const creditLimit = toMinor(creditLimitRow.rows[0]?.credit_limit_minor ?? '0');
            const balanceRow = await client.query<{ balance_minor: string }>(`
              SELECT COALESCE(balance_minor, 0)::text AS balance_minor
              FROM ${this.schema}.customer_account_balances
              WHERE business_id = $1 AND branch_id = $2 AND customer_id = $3
            `, [command.businessId, command.branchId, customer!.id]);
            const currentBalance = toMinor(balanceRow.rows[0]?.balance_minor ?? '0');
            if (creditLimit === 0 || currentBalance + creditMinor > creditLimit) {
              throw new SaleAmountError();
            }
          }
          paymentStatus = outstandingMinor === 0
            ? (creditMinor > 0 ? 'credit' : 'completed')
            : (paidMinor > 0 || creditMinor > 0 ? 'partial' : 'pending');
        } else {
          cashTenderedMinor = command.cashTenderedMinor ?? totalMinor;
          if (cashTenderedMinor < totalMinor) throw new InsufficientTenderError();
          paidMinor = totalMinor;
          outstandingMinor = 0;
          paymentStatus = 'completed';
          paymentAllocations.push({
            tender: 'cash',
            amountMinor: totalMinor,
            cashTenderedMinor,
            idempotencyKey: `cash:${randomUUID()}`,
            status: 'confirmed'
          });
        }

        const saleId = randomUUID();
        const saleNumber = `S-${saleId.replaceAll('-', '').slice(0, 12).toUpperCase()}`;
        const createdAt = new Date().toISOString();
        const receiptSnapshot: SaleReceiptSnapshot = {
          saleNumber,
          currency: 'KES',
          saleDate: createdAt,
          business: await this.getBusinessSnapshot(client, command.businessId),
          branch: await this.getBranchSnapshot(client, command.businessId, command.branchId),
          cashier: await this.getCashierSnapshot(command.actorId),
          customer: customer ? { id: customer.id, name: customer.name } : null,
          taxPolicy: taxPolicy ? {
            name: taxPolicy.name,
            rateBps: taxPolicy.rateBps,
            priceIncludesTax: taxPolicy.priceIncludesTax
          } : null,
          lines: lines.map(line => ({
            productId: line.productId,
            description: line.productName,
            sku: line.sku ?? null,
            quantity: line.quantity,
            unitPriceMinor: line.unitPriceMinor,
            subtotalMinor: line.subtotalMinor,
            taxMinor: line.taxMinor,
            totalMinor: line.totalMinor
          })),
          payments: paymentAllocations.map(allocation => ({
            tender: allocation.tender,
            amountMinor: allocation.amountMinor,
            ...(allocation.cashTenderedMinor !== undefined
              ? {
                  cashTenderedMinor: allocation.cashTenderedMinor,
                  changeMinor: allocation.cashTenderedMinor - allocation.amountMinor
                }
              : {}),
            allocationMinor: allocation.amountMinor,
            status: allocation.status,
            ...(allocation.provider ? { provider: allocation.provider } : {}),
            ...(allocation.providerReference ? { providerReference: allocation.providerReference } : {})
          })),
          subtotalMinor,
          taxMinor,
          totalMinor
        };
        const saleResult = await client.query<SaleRow>(`
          INSERT INTO ${this.schema}.sales (
            id, business_id, branch_id, register_shift_id, cashier_id,
            customer_id, customer_name, submission_key, held_sale_id,
            request_fingerprint, status, currency, tax_policy_snapshot,
            subtotal_minor, tax_minor, total_minor, refunded_minor, created_at,
            sale_number, receipt_snapshot,
            paid_minor, outstanding_minor, credit_minor, payment_status,
            discount_minor, line_discount_minor, sale_discount_minor,
            discount_snapshot, tax_snapshot
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'completed', 'KES',
                    $11::jsonb, $12, $13, $14, 0, $15, $16, $17::jsonb,
                    $19, $20, $21, $22, $23, $24, $25,
                    $26::jsonb, $18::jsonb)
          RETURNING ${this.saleColumns()}
        `, [
          saleId, command.businessId, command.branchId, shift.id, command.actorId,
          customer?.id ?? null, customer?.name ?? null, command.submissionKey,
          held?.id ?? null, fingerprint,
          taxPolicy ? JSON.stringify({
            name: taxPolicy.name,
            rateBps: taxPolicy.rateBps,
            priceIncludesTax: taxPolicy.priceIncludesTax
          }) : null,
          subtotalMinor, taxMinor, totalMinor, createdAt, saleNumber,
          JSON.stringify(receiptSnapshot),
          taxPolicy ? JSON.stringify({
            name: taxPolicy.name,
            rateBps: taxPolicy.rateBps,
            priceIncludesTax: taxPolicy.priceIncludesTax
          }) : '{}',
          paidMinor,
          outstandingMinor,
          creditMinor,
          paymentStatus,
          lineDiscountMinor + saleDiscountMinor,
          lineDiscountMinor,
          saleDiscountMinor,
          JSON.stringify({
            lineDiscountMinor,
            saleDiscountMinor,
            discountMinor: lineDiscountMinor + saleDiscountMinor
          })
        ]);
        const saleRow = saleResult.rows[0];
        if (!saleRow) throw new Error('PostgreSQL did not return the completed sale.');

        const movements: CheckoutResult['movements'] = [];
        for (const line of lines) {
          const balance = await client.query<{ on_hand: number }>(`
            UPDATE ${this.schema}.inventory_balances
            SET on_hand = on_hand - $4, updated_at = now()
            WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
              AND on_hand >= $4
            RETURNING on_hand
          `, [command.businessId, command.branchId, line.productId, line.quantity]);
          if (!balance.rows[0]) throw new SaleInsufficientStockError();
          const movement = {
            id: randomUUID(),
            business_id: command.businessId,
            branch_id: command.branchId,
            product_id: line.productId,
            quantity_delta: -line.quantity,
            reason: `Sale ${saleNumber}`,
            movement_type: 'sale',
            source_document_id: saleId,
            actor_id: command.actorId,
            idempotency_key: `sale:${saleId}:${line.productId}`,
            balance_after: balance.rows[0].on_hand,
            created_at: createdAt
          };
          const movementValues = [
            movement.id,
            movement.business_id,
            movement.branch_id,
            movement.product_id,
            movement.quantity_delta,
            movement.reason,
            movement.movement_type,
            movement.source_document_id,
            movement.actor_id,
            movement.idempotency_key,
            movement.balance_after,
            movement.created_at
          ];
          await client.query(`
            INSERT INTO ${this.schema}.stock_movements (
              id, business_id, branch_id, product_id, quantity_delta, reason,
              movement_type, source_document_id, actor_id, idempotency_key,
              balance_after, created_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          `, movementValues);
          movements.push({
            id: movement.id,
            productId: movement.product_id,
            branchId: movement.branch_id,
            quantityDelta: movement.quantity_delta,
            reason: movement.reason,
            type: 'sale',
            sourceDocumentId: movement.source_document_id,
            actorId: movement.actor_id,
            idempotencyKey: movement.idempotency_key,
            balanceAfter: movement.balance_after,
            createdAt: movement.created_at
          });
          await client.query(`
            INSERT INTO ${this.schema}.sale_lines (
              business_id, branch_id, sale_id, product_id, product_name, sku,
              quantity, returned_quantity, unit_price_minor, subtotal_minor,
              tax_minor, total_minor, refunded_minor, line_discount_minor,
              discount_snapshot, tax_class_id, tax_class_snapshot
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $10, $11, 0,
                      $12, $13::jsonb, $14, $15::jsonb)
          `, [
            command.businessId, command.branchId, saleId, line.productId,
            line.productName, line.sku ?? null, line.quantity, line.unitPriceMinor,
            line.subtotalMinor, line.taxMinor, line.totalMinor,
            line.lineDiscountMinor ?? 0,
            line.discountSnapshot ? JSON.stringify(line.discountSnapshot) : null,
            line.taxClassId ?? null,
            line.taxClassSnapshot ? JSON.stringify(line.taxClassSnapshot) : null
          ]);
        }
        const payments: SalePayment[] = [];
        for (const [index, allocation] of paymentAllocations.entries()) {
          const paymentId = randomUUID();
          const paymentKey = allocation.idempotencyKey ?? `${allocation.tender}:${saleId}:${index}`;
          const providerReference = allocation.providerReference ?? null;
          const cashTendered = allocation.cashTenderedMinor ?? null;
          const changeMinor = cashTendered === null ? null : cashTendered - allocation.amountMinor;
          const result = await client.query<PaymentRow>(`
            INSERT INTO ${this.schema}.sale_payments (
              id, business_id, branch_id, sale_id, tender, amount_minor,
              cash_tendered_minor, change_minor, allocation_minor, status,
              provider, provider_reference, idempotency_key, request_fingerprint,
              confirmed_at, created_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $6, $9,
              $10, $11, $12, $13, $14, $15
            )
            RETURNING id, business_id, branch_id, sale_id, tender, amount_minor,
                      cash_tendered_minor, change_minor, allocation_minor,
                      provider, provider_reference, status, confirmed_at,
                      failed_at, cancelled_at, created_at
          `, [
            paymentId, command.businessId, command.branchId, saleId,
            allocation.tender, allocation.amountMinor, cashTendered, changeMinor,
            allocation.status, allocation.provider ?? null, providerReference,
            paymentKey, fingerprint,
            allocation.status === 'confirmed' ? createdAt : null, createdAt
          ]);
          const payment = result.rows[0];
          if (!payment) throw new Error('PostgreSQL did not return the sale payment.');
          payments.push(toPayment(payment));
          await client.query(`
            INSERT INTO ${this.schema}.payment_events (
              id, business_id, branch_id, sale_id, payment_id, event_type,
              provider, provider_reference, payload, actor_id, trace_id, created_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)
          `, [
            randomUUID(), command.businessId, command.branchId, saleId, paymentId,
            allocation.status === 'confirmed' ? 'confirmed' : 'initiated',
            allocation.provider ?? null, providerReference,
            JSON.stringify({ tender: allocation.tender, amountMinor: allocation.amountMinor }),
            command.actorId, null, createdAt
          ]);
          if (allocation.tender === 'credit' && customer) {
            const balanceResult = await client.query<{ balance_minor: string }>(`
              INSERT INTO ${this.schema}.customer_account_balances (
                business_id, branch_id, customer_id, balance_minor, updated_at
              ) VALUES ($1, $2, $3, $4, now())
              ON CONFLICT (business_id, branch_id, customer_id) DO UPDATE
              SET balance_minor = customer_account_balances.balance_minor + EXCLUDED.balance_minor,
                  updated_at = now()
              RETURNING balance_minor
            `, [command.businessId, command.branchId, customer.id, allocation.amountMinor]);
            const balanceAfter = toMinor(balanceResult.rows[0]?.balance_minor ?? '0');
            await client.query(`
              INSERT INTO ${this.schema}.customer_account_movements (
                id, business_id, branch_id, customer_id, movement_type,
                debit_minor, credit_minor, balance_after_minor,
                source_document_id, actor_id, idempotency_key, created_at
              ) VALUES ($1, $2, $3, $4, 'sale', $5, 0, $6, $7, $8, $9, $10)
            `, [
              randomUUID(), command.businessId, command.branchId, customer.id,
              allocation.amountMinor, balanceAfter, saleId, command.actorId,
              `credit-sale:${saleId}:${paymentId}`, createdAt
            ]);
          }
        }
        const shiftUpdate = await client.query(`
          UPDATE ${this.schema}.register_shifts
          SET cash_sales_minor = cash_sales_minor + $4
          WHERE business_id = $1 AND branch_id = $2 AND id = $3 AND status = 'open'
        `, [command.businessId, command.branchId, shift.id,
          paymentAllocations
            .filter(allocation => allocation.tender === 'cash')
            .reduce((sum, allocation) => sum + allocation.amountMinor, 0)]);
        if (shiftUpdate.rowCount !== 1) throw new RegisterShiftRequiredError();
        if (held) {
          const heldUpdate = await client.query(`
            UPDATE ${this.schema}.held_sales
            SET status = 'completed', completed_sale_id = $4, updated_at = now()
            WHERE business_id = $1 AND branch_id = $2 AND id = $3 AND status = 'held'
          `, [command.businessId, command.branchId, held.id, saleId]);
          if (heldUpdate.rowCount !== 1) throw new HeldSaleConflictError();
        }
        await this.writeAudit(client, 'sales.sale_completed', saleId);
        return {
          sale: await this.toSale(client, saleRow, lines),
          payment: payments[0] ?? (() => { throw new Error('The sale did not produce a payment allocation.'); })(),
          payments,
          movements
        };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.withTransaction(async client => {
        const existing = await client.query<SaleRow>(`
          SELECT ${this.saleColumns('sale')}
          FROM ${this.schema}.sales sale
          WHERE sale.business_id = $1 AND sale.branch_id = $2 AND sale.submission_key = $3
        `, [command.businessId, command.branchId, command.submissionKey]);
        if (existing.rows[0]) return this.replaySale(client, existing.rows[0], fingerprint);
        if (command.holdId) throw new HeldSaleConflictError();
        throw error;
      });
    }
  }

  async refundSale(command: RefundSaleCommand): Promise<RefundSaleResult> {
    this.assertScope(command.businessId, command.branchId);
    this.assertActor(command.actorId);
    await this.assertPermission('sales:refund');
    const fingerprint = requestFingerprint({
      businessId: command.businessId,
      branchId: command.branchId,
      saleId: command.saleId,
      actorId: command.actorId,
      reason: command.reason,
      lines: command.lines
    });
    return this.withTransaction(async client => {
      const saleResult = await client.query<SaleRow>(`
        SELECT ${this.saleColumns('sale')}
        FROM ${this.schema}.sales sale
        WHERE sale.business_id = $1 AND sale.branch_id = $2 AND sale.id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.saleId]);
      const sale = saleResult.rows[0];
      if (!sale) throw new SaleRefundNotFoundError();
      const existing = await client.query<RefundRow>(`
        SELECT id, business_id, branch_id, refund_number, sale_id, register_shift_id,
               currency, reason, total_refund_minor, actor_id, idempotency_key,
               request_fingerprint, created_at
        FROM ${this.schema}.sale_refunds
        WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      if (existing.rows[0]) return this.replayRefund(client, existing.rows[0], fingerprint);

      const shiftResult = await client.query<ShiftRow>(`
        SELECT id, business_id, branch_id, opened_by, opened_at, opening_float_minor,
               cash_sales_minor, cash_refunds_minor, status, closed_by, closed_at,
               counted_cash_minor, expected_cash_minor, variance_minor
        FROM ${this.schema}.register_shifts
        WHERE business_id = $1 AND branch_id = $2 AND status = 'open'
        FOR UPDATE
      `, [command.businessId, command.branchId]);
      const shift = shiftResult.rows[0];
      if (!shift) throw new SaleRefundRegisterRequiredError();

      const payment = await client.query<{ id: string }>(`
        SELECT id FROM ${this.schema}.sale_payments
        WHERE business_id = $1 AND branch_id = $2 AND sale_id = $3
          AND tender = 'cash' AND status = 'confirmed'
      `, [command.businessId, command.branchId, sale.id]);
      const creditMinor = toMinor(sale.credit_minor);
      if (!payment.rowCount && creditMinor === 0) throw new SaleRefundNotFoundError();
      if (creditMinor > 0 && !sale.customer_id) throw new SaleCustomerNotFoundError();

      const lineResult = await client.query<SaleLineRow>(`
        SELECT product_id, product_name, sku, quantity, unit_price_minor,
               subtotal_minor, tax_minor, total_minor, returned_quantity, refunded_minor
        FROM ${this.schema}.sale_lines
        WHERE business_id = $1 AND branch_id = $2 AND sale_id = $3
        ORDER BY product_id
        FOR UPDATE
      `, [command.businessId, command.branchId, sale.id]);
      const saleLines = new Map(lineResult.rows.map(line => [line.product_id, line]));
      const refundLines: SaleRefundRecord['lines'] = [];
      let totalRefundMinor = 0;
      for (const requested of command.lines) {
        const line = saleLines.get(requested.productId);
        if (!line) throw new SaleRefundLineMismatchError();
        const newReturnedQuantity = line.returned_quantity + requested.quantity;
        if (newReturnedQuantity > line.quantity) throw new SaleRefundQuantityExceededError();
        const cumulativeAmount = allocateRefundMinor(
          toMinor(line.total_minor), newReturnedQuantity, line.quantity
        );
        const previousAmount = toMinor(line.refunded_minor);
        const amountMinor = cumulativeAmount - previousAmount;
        if (!Number.isSafeInteger(amountMinor) || amountMinor < 0 ||
          !Number.isSafeInteger(totalRefundMinor + amountMinor)) throw new SaleAmountError();
        totalRefundMinor += amountMinor;
        line.returned_quantity = newReturnedQuantity;
        line.refunded_minor = String(cumulativeAmount);
        refundLines.push({
          productId: line.product_id,
          productName: line.product_name,
          quantity: requested.quantity,
          amountMinor
        });
      }
      let customerBalanceBeforeMinor = 0;
      let customerCreditOffsetMinor = 0;
      if (creditMinor > 0 && sale.customer_id) {
        const account = await client.query<{ balance_minor: string }>(`
          SELECT balance_minor::text AS balance_minor
          FROM ${this.schema}.customer_account_balances
          WHERE business_id = $1 AND branch_id = $2 AND customer_id = $3
          FOR UPDATE
        `, [command.businessId, command.branchId, sale.customer_id]);
        customerBalanceBeforeMinor = toMinor(account.rows[0]?.balance_minor ?? '0');
        if (customerBalanceBeforeMinor < 0) throw new SaleAmountError();
        customerCreditOffsetMinor = Math.min(totalRefundMinor, customerBalanceBeforeMinor);
      }
      const cashRefundMinor = totalRefundMinor - customerCreditOffsetMinor;
      const availableCash = BigInt(shift.opening_float_minor) +
        BigInt(shift.cash_sales_minor) - BigInt(shift.cash_refunds_minor);
      if (cashRefundMinor > 0 && availableCash < BigInt(cashRefundMinor)) {
        throw new SaleRefundInsufficientCashError();
      }

      const refundId = randomUUID();
      const refundNumber = `RF-${refundId.replaceAll('-', '').slice(0, 10).toUpperCase()}`;
      const createdAt = new Date().toISOString();
      const refundResult = await client.query<RefundRow>(`
        INSERT INTO ${this.schema}.sale_refunds (
          id, business_id, branch_id, refund_number, sale_id, register_shift_id,
          currency, reason, total_refund_minor, actor_id, idempotency_key,
          request_fingerprint, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING id, business_id, branch_id, refund_number, sale_id, register_shift_id,
                  currency, reason, total_refund_minor, actor_id, idempotency_key,
                  request_fingerprint, created_at
      `, [
        refundId, command.businessId, command.branchId, refundNumber, sale.id,
        shift.id, sale.currency, command.reason, totalRefundMinor, command.actorId,
        command.idempotencyKey, fingerprint, createdAt
      ]);
      const refund = refundResult.rows[0];
      if (!refund) throw new Error('PostgreSQL did not return the sale refund.');

      const movements: RefundSaleResult['movements'] = [];
      for (const [index, line] of refundLines.entries()) {
        await client.query(`
          INSERT INTO ${this.schema}.sale_refund_lines (
            business_id, branch_id, refund_id, product_id, product_name, quantity, amount_minor
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, [
          command.businessId, command.branchId, refundId, line.productId,
          line.productName, line.quantity, line.amountMinor
        ]);
        const balance = await client.query<{ on_hand: number }>(`
          UPDATE ${this.schema}.inventory_balances
          SET on_hand = on_hand + $4, updated_at = now()
          WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
          RETURNING on_hand
        `, [command.businessId, command.branchId, line.productId, line.quantity]);
        if (!balance.rows[0]) throw new Error('The branch stock balance is missing for a returned sale item.');
        const movementId = randomUUID();
        const movementKey = `refund:${refundId}:${index}`;
        await client.query(`
          INSERT INTO ${this.schema}.stock_movements (
            id, business_id, branch_id, product_id, quantity_delta, reason,
            movement_type, source_document_id, actor_id, idempotency_key,
            balance_after, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, 'sale_return', $7, $8, $9, $10, $11)
        `, [
          movementId, command.businessId, command.branchId, line.productId, line.quantity,
          `Sale refund ${refundNumber}: ${command.reason}`, refundId, command.actorId,
          movementKey, balance.rows[0].on_hand, createdAt
        ]);
        movements.push({
          id: movementId,
          productId: line.productId,
          branchId: command.branchId,
          quantityDelta: line.quantity,
          reason: `Sale refund ${refundNumber}: ${command.reason}`,
          type: 'sale_return',
          sourceDocumentId: refundId,
          actorId: command.actorId,
          idempotencyKey: movementKey,
          balanceAfter: balance.rows[0].on_hand,
          createdAt
        });
        const original = saleLines.get(line.productId);
        if (!original) throw new SaleRefundLineMismatchError();
        await client.query(`
          UPDATE ${this.schema}.sale_lines
          SET returned_quantity = $4, refunded_minor = $5
          WHERE business_id = $1 AND branch_id = $2 AND sale_id = $3 AND product_id = $6
        `, [
          command.businessId, command.branchId, sale.id, original.returned_quantity,
          original.refunded_minor, line.productId
        ]);
      }
      if (customerCreditOffsetMinor > 0 && sale.customer_id) {
        const balanceAfter = customerBalanceBeforeMinor - customerCreditOffsetMinor;
        const balanceUpdate = await client.query(`
          UPDATE ${this.schema}.customer_account_balances
          SET balance_minor = $4, updated_at = now()
          WHERE business_id = $1 AND branch_id = $2 AND customer_id = $3
        `, [command.businessId, command.branchId, sale.customer_id, balanceAfter]);
        if (balanceUpdate.rowCount !== 1) throw new SaleCustomerNotFoundError();
        await client.query(`
          INSERT INTO ${this.schema}.customer_account_movements (
            id, business_id, branch_id, customer_id, movement_type,
            debit_minor, credit_minor, balance_after_minor,
            source_document_id, actor_id, idempotency_key, created_at
          ) VALUES ($1, $2, $3, $4, 'refund', 0, $5, $6, $7, $8, $9, $10)
        `, [
          randomUUID(), command.businessId, command.branchId, sale.customer_id,
          customerCreditOffsetMinor, balanceAfter, refundId, command.actorId,
          `credit-refund:${refundId}`, createdAt
        ]);
      }
      const newRefundedMinor = toMinor(sale.refunded_minor) + totalRefundMinor;
      if (!Number.isSafeInteger(newRefundedMinor)) throw new SaleAmountError();
      const status = lineResult.rows.every(line =>
        (saleLines.get(line.product_id)?.returned_quantity ?? line.returned_quantity) >= line.quantity
      ) ? 'refunded' : 'partially_refunded';
      const newPaidMinor = Math.max(0, toMinor(sale.paid_minor) - cashRefundMinor);
      const newOutstandingMinor = Math.max(
        0,
        toMinor(sale.total_minor) - newRefundedMinor - newPaidMinor - toMinor(sale.credit_minor)
      );
      await client.query(`
        UPDATE ${this.schema}.sales
        SET status = $4, refunded_minor = $5, paid_minor = $6,
            outstanding_minor = $7
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [
        command.businessId, command.branchId, sale.id, status, newRefundedMinor,
        newPaidMinor, newOutstandingMinor
      ]);
      const shiftUpdate = await client.query(`
        UPDATE ${this.schema}.register_shifts
        SET cash_refunds_minor = cash_refunds_minor + $4
        WHERE business_id = $1 AND branch_id = $2 AND id = $3 AND status = 'open'
      `, [command.businessId, command.branchId, shift.id, cashRefundMinor]);
      if (shiftUpdate.rowCount !== 1) throw new SaleRefundRegisterRequiredError();
      await this.writeAudit(client, 'sales.refund_created', refundId);
      return {
        refund: await this.toRefund(client, refund),
        sale: await this.toSale(client, {
          ...sale,
          status,
          refunded_minor: String(newRefundedMinor),
          paid_minor: String(newPaidMinor),
          outstanding_minor: String(newOutstandingMinor)
        }),
        movements
      };
    });
  }

  async confirmPaymentCallback(command: PaymentCallbackCommand): Promise<SalePayment> {
    this.assertScope(command.businessId, command.branchId);
    this.assertActor(command.actorId);
    await this.assertPermission('sales:create');
    const adapter = new SimulatedProviderAdapter(command.provider);
    if (!adapter.verifyCallback({ rawBody: command.rawBody, signature: command.signature })) {
      throw new Error('The payment provider callback signature is invalid.');
    }
    const callbackHash = createHash('sha256')
      .update(`${command.callbackId}:${command.rawBody}`)
      .digest('hex');
    return this.withTransaction(async client => {
      const existingEvent = await client.query<{ id: string }>(`
        SELECT id FROM ${this.schema}.payment_events
        WHERE business_id = $1 AND branch_id = $2 AND callback_hash = $3
      `, [command.businessId, command.branchId, callbackHash]);
      if (existingEvent.rows[0]) {
        const existingPayment = await client.query<PaymentRow>(`
          SELECT id, business_id, branch_id, sale_id, tender, amount_minor,
                 cash_tendered_minor, change_minor, allocation_minor,
                 provider, provider_reference, status, confirmed_at,
                 failed_at, cancelled_at, created_at
          FROM ${this.schema}.sale_payments
          WHERE business_id = $1 AND branch_id = $2 AND id = $3
        `, [command.businessId, command.branchId, command.paymentId]);
        if (!existingPayment.rows[0]) throw new Error('The duplicate callback payment was not found.');
        return toPayment(existingPayment.rows[0]);
      }

      const paymentResult = await client.query<PaymentRow>(`
        SELECT id, business_id, branch_id, sale_id, tender, amount_minor,
               cash_tendered_minor, change_minor, allocation_minor,
               provider, provider_reference, status, confirmed_at,
               failed_at, cancelled_at, created_at
        FROM ${this.schema}.sale_payments
        WHERE business_id = $1 AND branch_id = $2 AND sale_id = $3 AND id = $4
        FOR UPDATE
      `, [command.businessId, command.branchId, command.saleId, command.paymentId]);
      const payment = paymentResult.rows[0];
      if (!payment ||
        payment.provider !== command.provider ||
        payment.provider_reference !== command.providerReference ||
        payment.status !== 'pending') {
        throw new Error('The payment callback does not match a pending payment.');
      }

      const now = new Date().toISOString();
      if (command.status === 'confirmed') {
        await client.query(`
          UPDATE ${this.schema}.sale_payments
          SET status = 'confirmed', provider_reference = $4,
              confirmed_at = $5, metadata = metadata || $6::jsonb
          WHERE business_id = $1 AND branch_id = $2 AND id = $3 AND status = 'pending'
        `, [
          command.businessId, command.branchId, payment.id,
          command.providerReference, now,
          JSON.stringify({ callbackId: command.callbackId })
        ]);
      } else if (command.status === 'failed') {
        await client.query(`
          UPDATE ${this.schema}.sale_payments
          SET status = 'failed', provider_reference = $4,
              failed_at = $5, metadata = metadata || $6::jsonb
          WHERE business_id = $1 AND branch_id = $2 AND id = $3 AND status = 'pending'
        `, [
          command.businessId, command.branchId, payment.id,
          command.providerReference, now,
          JSON.stringify({ callbackId: command.callbackId })
        ]);
      } else {
        await client.query(`
          UPDATE ${this.schema}.sale_payments
          SET status = 'cancelled', provider_reference = $4,
              cancelled_at = $5, metadata = metadata || $6::jsonb
          WHERE business_id = $1 AND branch_id = $2 AND id = $3 AND status = 'pending'
        `, [
          command.businessId, command.branchId, payment.id,
          command.providerReference, now,
          JSON.stringify({ callbackId: command.callbackId })
        ]);
      }

      await client.query(`
        INSERT INTO ${this.schema}.payment_events (
          id, business_id, branch_id, sale_id, payment_id, event_type,
          provider, provider_reference, callback_hash, payload, actor_id, trace_id, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13)
      `, [
        randomUUID(), command.businessId, command.branchId, command.saleId,
        payment.id,
        command.status === 'confirmed' ? 'callback_accepted' : 'callback_rejected',
        command.provider, command.providerReference, callbackHash,
        JSON.stringify({ status: command.status, callbackId: command.callbackId }),
        command.actorId, null, now
      ]);

      if (command.status === 'confirmed') {
        const salePayment = await client.query<{ paid_minor: string; credit_minor: string; outstanding_minor: string; total_minor: string }>(`
          SELECT total_minor::text AS total_minor,
                 COALESCE((SELECT sum(allocation_minor) FROM ${this.schema}.sale_payments
                   WHERE business_id = $1 AND branch_id = $2 AND sale_id = $3
                     AND status = 'confirmed' AND tender <> 'credit'), 0)::text AS paid_minor,
                 COALESCE((SELECT sum(allocation_minor) FROM ${this.schema}.sale_payments
                   WHERE business_id = $1 AND branch_id = $2 AND sale_id = $3
                     AND status = 'confirmed' AND tender = 'credit'), 0)::text AS credit_minor,
                 0::text AS outstanding_minor
          FROM ${this.schema}.sales
          WHERE business_id = $1 AND branch_id = $2 AND id = $3
        `, [command.businessId, command.branchId, command.saleId]);
        const totals = salePayment.rows[0];
        if (totals) {
          const paid = toMinor(totals.paid_minor);
          const credit = toMinor(totals.credit_minor);
          const outstanding = Math.max(0, toMinor(totals.total_minor) - paid - credit);
          await client.query(`
            UPDATE ${this.schema}.sales
            SET paid_minor = $4::bigint, credit_minor = $5::bigint, outstanding_minor = $6::bigint,
                payment_status = CASE WHEN $6::bigint = 0 THEN 'completed' ELSE 'partial' END
            WHERE business_id = $1 AND branch_id = $2 AND id = $3
          `, [
            command.businessId, command.branchId, command.saleId,
            paid, credit, outstanding
          ]);
        }
      }

      const updated = await client.query<PaymentRow>(`
        SELECT id, business_id, branch_id, sale_id, tender, amount_minor,
               cash_tendered_minor, change_minor, allocation_minor,
               provider, provider_reference, status, confirmed_at,
               failed_at, cancelled_at, created_at
        FROM ${this.schema}.sale_payments
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, payment.id]);
      if (!updated.rows[0]) throw new Error('The updated payment was not found.');
      await this.writeAudit(client, 'payments.callback_applied', payment.id);
      return toPayment(updated.rows[0]);
    });
  }

  async reversePayment(command: PaymentReversalCommand): Promise<{ id: string; amountMinor: number; status: 'pending' | 'confirmed' | 'failed' }> {
    this.assertScope(command.businessId, command.branchId);
    this.assertActor(command.actorId);
    await this.assertPermission('sales:refund');
    const fingerprint = requestFingerprint(command);
    return this.withTransaction(async client => {
      const existing = await client.query<{ id: string; amount_minor: string; status: 'pending' | 'confirmed' | 'failed' }>(`
        SELECT id, amount_minor::text AS amount_minor, status
        FROM ${this.schema}.payment_reversals
        WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      if (existing.rows[0]) {
        if (existing.rows[0].amount_minor !== String(command.amountMinor)) {
          throw new Error('This reversal idempotency key was used for a different amount.');
        }
        return {
          id: existing.rows[0].id,
          amountMinor: toMinor(existing.rows[0].amount_minor),
          status: existing.rows[0].status
        };
      }
      const payment = await client.query<PaymentRow>(`
        SELECT id, business_id, branch_id, sale_id, tender, amount_minor,
               cash_tendered_minor, change_minor, allocation_minor,
               provider, provider_reference, status, confirmed_at,
               failed_at, cancelled_at, created_at
        FROM ${this.schema}.sale_payments
        WHERE business_id = $1 AND branch_id = $2 AND sale_id = $3 AND id = $4
        FOR UPDATE
      `, [command.businessId, command.branchId, command.saleId, command.paymentId]);
      if (!payment.rows[0] || payment.rows[0].status !== 'confirmed') {
        throw new Error('Only confirmed payments can be reversed.');
      }
      const reversed = await client.query<{ amount: string }>(`
        SELECT COALESCE(sum(amount_minor), 0)::text AS amount
        FROM ${this.schema}.payment_reversals
        WHERE business_id = $1 AND branch_id = $2 AND payment_id = $3
          AND status = 'confirmed'
      `, [command.businessId, command.branchId, command.paymentId]);
      const reversedMinor = toMinor(reversed.rows[0]?.amount ?? '0');
      if (reversedMinor + command.amountMinor > toMinor(payment.rows[0].allocation_minor)) {
        throw new Error('The reversal amount exceeds the confirmed payment.');
      }
      const id = randomUUID();
      const reversalNumber = `PR-${id.replaceAll('-', '').slice(0, 12).toUpperCase()}`;
      await client.query(`
        INSERT INTO ${this.schema}.payment_reversals (
          id, business_id, branch_id, sale_id, payment_id, register_shift_id,
          reversal_number, reason, amount_minor, provider, provider_reference,
          status, idempotency_key, request_fingerprint, actor_id, confirmed_at, created_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          (SELECT register_shift_id FROM ${this.schema}.sales WHERE business_id = $2 AND id = $4),
          $6, $7, $8, $9, $10, 'confirmed', $11, $12, $13, now(), now()
        )
      `, [
        id, command.businessId, command.branchId, command.saleId, command.paymentId,
        reversalNumber, command.reason, command.amountMinor,
        payment.rows[0].provider, command.providerReference ?? payment.rows[0].provider_reference,
        command.idempotencyKey, fingerprint, command.actorId
      ]);
      if (reversedMinor + command.amountMinor === toMinor(payment.rows[0].allocation_minor)) {
        await client.query(`
          UPDATE ${this.schema}.sale_payments
          SET status = 'reversed', cancelled_at = NULL
          WHERE business_id = $1 AND branch_id = $2 AND id = $3
        `, [command.businessId, command.branchId, command.paymentId]);
      }
      await client.query(`
        INSERT INTO ${this.schema}.payment_events (
          id, business_id, branch_id, sale_id, payment_id, event_type,
          provider, provider_reference, payload, actor_id, trace_id, created_at
        ) VALUES ($1, $2, $3, $4, $5, 'reversed', $6, $7, $8::jsonb, $9, $10, now())
      `, [
        randomUUID(), command.businessId, command.branchId, command.saleId,
        command.paymentId, payment.rows[0].provider,
        command.providerReference ?? payment.rows[0].provider_reference,
        JSON.stringify({ reversalId: id, amountMinor: command.amountMinor }),
        command.actorId, null
      ]);
      await this.writeAudit(client, 'payments.reversed', id);
      return { id, amountMinor: command.amountMinor, status: 'confirmed' };
    });
  }

  async repayCustomerAccount(command: CustomerRepaymentCommand): Promise<{ customerId: string; balanceAfterMinor: number }> {
    this.assertScope(command.businessId, command.branchId);
    this.assertActor(command.actorId);
    await this.assertPermission('customers:write');
    return this.withTransaction(async client => {
      const customer = await this.getActiveCustomer(client, command.businessId, command.customerId);
      if (!customer) throw new SaleCustomerNotFoundError();
      const existing = await client.query<{ id: string }>(`
        SELECT id FROM ${this.schema}.customer_account_movements
        WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      if (existing.rows[0]) {
        const balance = await client.query<{ balance_minor: string }>(`
          SELECT balance_minor::text AS balance_minor
          FROM ${this.schema}.customer_account_balances
          WHERE business_id = $1 AND branch_id = $2 AND customer_id = $3
        `, [command.businessId, command.branchId, command.customerId]);
        return { customerId: command.customerId, balanceAfterMinor: toMinor(balance.rows[0]?.balance_minor ?? '0') };
      }
      const balance = await client.query<{ balance_minor: string }>(`
        SELECT balance_minor::text AS balance_minor
        FROM ${this.schema}.customer_account_balances
        WHERE business_id = $1 AND branch_id = $2 AND customer_id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.customerId]);
      const current = toMinor(balance.rows[0]?.balance_minor ?? '0');
      if (command.amountMinor > current) throw new Error('The repayment exceeds the customer outstanding balance.');
      const balanceAfter = current - command.amountMinor;
      await client.query(`
        INSERT INTO ${this.schema}.customer_account_balances (
          business_id, branch_id, customer_id, balance_minor, updated_at
        ) VALUES ($1, $2, $3, $4, now())
        ON CONFLICT (business_id, branch_id, customer_id) DO UPDATE
        SET balance_minor = EXCLUDED.balance_minor, updated_at = now()
      `, [command.businessId, command.branchId, command.customerId, balanceAfter]);
      await client.query(`
        INSERT INTO ${this.schema}.customer_account_movements (
          id, business_id, branch_id, customer_id, movement_type,
          debit_minor, credit_minor, balance_after_minor,
          source_document_id, actor_id, idempotency_key, created_at
        ) VALUES ($1, $2, $3, $4, 'payment', 0, $5, $6, $7, $8, $9, now())
      `, [
        randomUUID(), command.businessId, command.branchId, command.customerId,
        command.amountMinor, balanceAfter,
        command.reference ?? null, command.actorId, command.idempotencyKey
      ]);
      await this.writeAudit(client, 'customers.repayment', command.customerId);
      return { customerId: command.customerId, balanceAfterMinor: balanceAfter };
    });
  }

  async getFinancialSummary(
    businessId: string,
    branchId: string,
    dateFrom: string,
    dateTo: string
  ): Promise<FinancialSummary> {
    this.assertScope(businessId, branchId);
    await this.assertPermission('sales:read');
    return this.withTransaction(async client => {
      const result = await client.query<{
        total_sales: string; confirmed_sales: string; refunds: string;
        discounts: string; tax: string; cash: string; non_cash: string;
        outstanding: string; pending: string;
      }>(`
        SELECT
          COALESCE(sum(total_minor), 0)::text AS total_sales,
          COALESCE(sum(total_minor - refunded_minor), 0)::text AS confirmed_sales,
          COALESCE((SELECT sum(total_refund_minor) FROM ${this.schema}.sale_refunds
            WHERE business_id = $1 AND branch_id = $2 AND created_at >= $3::timestamptz AND created_at < $4::timestamptz), 0)::text AS refunds,
          COALESCE(sum(discount_minor), 0)::text AS discounts,
          COALESCE(sum(tax_minor), 0)::text AS tax,
          COALESCE((SELECT sum(allocation_minor) FROM ${this.schema}.sale_payments
            WHERE business_id = $1 AND branch_id = $2 AND tender = 'cash' AND status = 'confirmed'
              AND created_at >= $3::timestamptz AND created_at < $4::timestamptz), 0)::text AS cash,
          COALESCE((SELECT sum(allocation_minor) FROM ${this.schema}.sale_payments
            WHERE business_id = $1 AND branch_id = $2 AND tender IN ('mpesa','card','bank') AND status = 'confirmed'
              AND created_at >= $3::timestamptz AND created_at < $4::timestamptz), 0)::text AS non_cash,
          COALESCE((SELECT sum(balance_minor) FROM ${this.schema}.customer_account_balances
            WHERE business_id = $1 AND branch_id = $2), 0)::text AS outstanding,
          COALESCE((SELECT sum(allocation_minor) FROM ${this.schema}.sale_payments
            WHERE business_id = $1 AND branch_id = $2 AND status = 'pending'
              AND created_at >= $3::timestamptz AND created_at < $4::timestamptz), 0)::text AS pending
        FROM ${this.schema}.sales
        WHERE business_id = $1 AND branch_id = $2
          AND created_at >= $3::timestamptz AND created_at < $4::timestamptz
      `, [businessId, branchId, dateFrom, dateTo]);
      const row = result.rows[0];
      return {
        businessId,
        branchId,
        dateFrom,
        dateTo,
        totalSalesMinor: toMinor(row?.total_sales ?? '0'),
        confirmedSalesMinor: toMinor(row?.confirmed_sales ?? '0'),
        refundsMinor: toMinor(row?.refunds ?? '0'),
        netSalesMinor: toMinor(row?.total_sales ?? '0') - toMinor(row?.refunds ?? '0'),
        discountsMinor: toMinor(row?.discounts ?? '0'),
        taxMinor: toMinor(row?.tax ?? '0'),
        cashCollectedMinor: toMinor(row?.cash ?? '0'),
        nonCashCollectedMinor: toMinor(row?.non_cash ?? '0'),
        outstandingCustomerMinor: toMinor(row?.outstanding ?? '0'),
        pendingPaymentMinor: toMinor(row?.pending ?? '0')
      };
    });
  }

  private async replaySale(
    client: PostgresTransactionClient,
    row: SaleRow,
    fingerprint: string
  ): Promise<CheckoutResult> {
    if (row.request_fingerprint !== fingerprint) throw new SaleIdempotencyConflictError();
    const payment = await client.query<PaymentRow>(`
      SELECT id, business_id, branch_id, sale_id, tender, amount_minor,
             cash_tendered_minor, change_minor, allocation_minor,
             provider, provider_reference, status, confirmed_at,
             failed_at, cancelled_at, created_at
      FROM ${this.schema}.sale_payments
      WHERE business_id = $1 AND branch_id = $2 AND sale_id = $3
    `, [row.business_id, row.branch_id, row.id]);
    const movements = await client.query<{
      id: string; product_id: string; branch_id: string; quantity_delta: string;
      reason: string; source_document_id: string; actor_id: string;
      idempotency_key: string; balance_after: string; created_at: Date | string;
    }>(`
      SELECT id, product_id, branch_id, quantity_delta, reason, source_document_id,
             actor_id, idempotency_key, balance_after, created_at
      FROM ${this.schema}.stock_movements
      WHERE business_id = $1 AND branch_id = $2
        AND source_document_id = $3 AND movement_type = 'sale'
      ORDER BY product_id
    `, [row.business_id, row.branch_id, row.id]);
    const pay = payment.rows[0];
    if (!pay) throw new Error('The completed sale is missing its payment record.');
    const sale = await this.toSale(client, row);
    if (movements.rows.length !== sale.lines.length ||
      movements.rows.some(movement => !sale.lines.some(line => line.productId === movement.product_id))) {
      throw new Error('The completed sale is missing one or more inventory movement records.');
    }
    return {
      sale,
      payment: toPayment(pay),
      payments: payment.rows.map(toPayment),
      movements: movements.rows.map(movement => ({
        id: movement.id,
        productId: movement.product_id,
        branchId: movement.branch_id,
        quantityDelta: toQuantity(movement.quantity_delta),
        reason: movement.reason,
        type: 'sale',
        sourceDocumentId: movement.source_document_id,
        actorId: movement.actor_id,
        idempotencyKey: movement.idempotency_key,
        balanceAfter: toQuantity(movement.balance_after),
        createdAt: toIsoString(movement.created_at)
      }))
    };
  }

  private async replayHeldSale(
    client: PostgresTransactionClient,
    row: HeldSaleRow,
    fingerprint: string
  ): Promise<HeldSaleRecord> {
    if (row.request_fingerprint !== fingerprint) throw new HeldSaleIdempotencyConflictError();
    return this.toHeldSale(client, row);
  }

  private async replayRefund(
    client: PostgresTransactionClient,
    row: RefundRow,
    fingerprint: string
  ): Promise<RefundSaleResult> {
    if (row.request_fingerprint !== fingerprint) throw new SaleRefundIdempotencyConflictError();
    const saleResult = await client.query<SaleRow>(`
      SELECT ${this.saleColumns('sale')}
      FROM ${this.schema}.sales sale
      WHERE sale.business_id = $1 AND sale.branch_id = $2 AND sale.id = $3
    `, [row.business_id, row.branch_id, row.sale_id]);
    const sale = saleResult.rows[0];
    if (!sale) throw new SaleRefundNotFoundError();
    const movementResult = await client.query<{
      id: string; product_id: string; branch_id: string; quantity_delta: string;
      reason: string; source_document_id: string; actor_id: string;
      idempotency_key: string; balance_after: string; created_at: Date | string;
    }>(`
      SELECT id, product_id, branch_id, quantity_delta, reason, source_document_id,
             actor_id, idempotency_key, balance_after, created_at
      FROM ${this.schema}.stock_movements
      WHERE business_id = $1 AND branch_id = $2
        AND source_document_id = $3 AND movement_type = 'sale_return'
      ORDER BY product_id
    `, [row.business_id, row.branch_id, row.id]);
    return {
      refund: await this.toRefund(client, row),
      sale: await this.toSale(client, sale),
      movements: movementResult.rows.map(movement => ({
        id: movement.id,
        productId: movement.product_id,
        branchId: movement.branch_id,
        quantityDelta: toQuantity(movement.quantity_delta),
        reason: movement.reason,
        type: 'sale_return',
        sourceDocumentId: movement.source_document_id,
        actorId: movement.actor_id,
        idempotencyKey: movement.idempotency_key,
        balanceAfter: toQuantity(movement.balance_after),
        createdAt: toIsoString(movement.created_at)
      }))
    };
  }

  private async toSale(
    client: PostgresTransactionClient,
    row: SaleRow,
    knownLines?: SaleRecord['lines']
  ): Promise<SaleRecord> {
    const lines = knownLines ?? (await client.query<SaleLineRow>(`
      SELECT product_id, product_name, sku, quantity, unit_price_minor,
           subtotal_minor, tax_minor, total_minor, returned_quantity, refunded_minor,
           line_discount_minor, discount_snapshot, tax_class_id, tax_class_snapshot
      FROM ${this.schema}.sale_lines
      WHERE business_id = $1 AND branch_id = $2 AND sale_id = $3
      ORDER BY product_id
    `, [row.business_id, row.branch_id, row.id])).rows.map(line => ({
      productId: line.product_id,
      productName: line.product_name,
      ...(line.sku ? { sku: line.sku } : {}),
      quantity: line.quantity,
      unitPriceMinor: toMinor(line.unit_price_minor),
      subtotalMinor: toMinor(line.subtotal_minor),
      taxMinor: toMinor(line.tax_minor),
      totalMinor: toMinor(line.total_minor),
      returnedQuantity: line.returned_quantity,
      refundedMinor: toMinor(line.refunded_minor),
      lineDiscountMinor: toMinor(line.line_discount_minor),
      ...(line.discount_snapshot ? { discountSnapshot: line.discount_snapshot } : {}),
      ...(line.tax_class_id ? { taxClassId: line.tax_class_id } : {}),
      ...(line.tax_class_snapshot ? { taxClassSnapshot: line.tax_class_snapshot } : {})
    }));
    return {
      id: row.id,
      saleNumber: row.sale_number,
      businessId: row.business_id,
      branchId: row.branch_id,
      registerShiftId: row.register_shift_id,
      cashierId: row.cashier_id,
      ...(row.customer_id ? { customerId: row.customer_id } : {}),
      ...(row.customer_name ? { customerName: row.customer_name } : {}),
      submissionKey: row.submission_key,
      ...(row.held_sale_id ? { heldSaleId: row.held_sale_id } : {}),
      status: row.status,
      currency: row.currency,
      taxPolicy: row.tax_policy_snapshot,
      lines,
      subtotalMinor: toMinor(row.subtotal_minor),
      taxMinor: toMinor(row.tax_minor),
      totalMinor: toMinor(row.total_minor),
      refundedMinor: toMinor(row.refunded_minor),
      createdAt: toIsoString(row.created_at),
      receiptSnapshot: row.receipt_snapshot,
      lineDiscountMinor: toMinor(row.line_discount_minor),
      saleDiscountMinor: toMinor(row.sale_discount_minor),
      discountMinor: toMinor(row.discount_minor),
      discountSnapshot: row.discount_snapshot,
      taxSnapshot: row.tax_snapshot,
      paidMinor: toMinor(row.paid_minor),
      outstandingMinor: toMinor(row.outstanding_minor),
      creditMinor: toMinor(row.credit_minor),
      paymentStatus: row.payment_status
    };
  }

  private async toRefund(client: PostgresTransactionClient, row: RefundRow): Promise<SaleRefundRecord> {
    const lines = await client.query<{
      product_id: string; product_name: string; quantity: number; amount_minor: string;
    }>(`
      SELECT product_id, product_name, quantity, amount_minor
      FROM ${this.schema}.sale_refund_lines
      WHERE business_id = $1 AND branch_id = $2 AND refund_id = $3
      ORDER BY product_id
    `, [row.business_id, row.branch_id, row.id]);
    return {
      id: row.id,
      businessId: row.business_id,
      branchId: row.branch_id,
      refundNumber: row.refund_number,
      saleId: row.sale_id,
      registerShiftId: row.register_shift_id,
      currency: row.currency,
      reason: row.reason,
      lines: lines.rows.map(line => ({
        productId: line.product_id,
        productName: line.product_name,
        quantity: line.quantity,
        amountMinor: toMinor(line.amount_minor)
      })),
      totalRefundMinor: toMinor(row.total_refund_minor),
      actorId: row.actor_id,
      idempotencyKey: row.idempotency_key,
      createdAt: toIsoString(row.created_at)
    };
  }

  private async toHeldSale(client: PostgresTransactionClient, row: HeldSaleRow): Promise<HeldSaleRecord> {
    const lines = await client.query<{
      product_id: string; product_name: string; quantity: number;
    }>(`
      SELECT product_id, product_name, quantity
      FROM ${this.schema}.held_sale_lines
      WHERE business_id = $1 AND branch_id = $2 AND held_sale_id = $3
      ORDER BY product_id
    `, [row.business_id, row.branch_id, row.id]);
    return {
      id: row.id,
      businessId: row.business_id,
      branchId: row.branch_id,
      heldBy: row.held_by,
      ...(row.label ? { label: row.label } : {}),
      ...(row.customer_id ? { customerId: row.customer_id } : {}),
      ...(row.customer_name ? { customerName: row.customer_name } : {}),
      lines: lines.rows.map(line => ({
        productId: line.product_id, productName: line.product_name, quantity: line.quantity
      })),
      status: row.status,
      idempotencyKey: row.idempotency_key,
      ...(row.completed_sale_id ? { completedSaleId: row.completed_sale_id } : {}),
      createdAt: toIsoString(row.created_at),
      updatedAt: toIsoString(row.updated_at)
    };
  }

  private async getActiveCustomer(
    client: PostgresTransactionClient,
    businessId: string,
    customerId: string | undefined
  ): Promise<{ id: string; name: string } | null> {
    if (!customerId) return null;
    const result = await client.query<{ id: string; name: string }>(`
      SELECT id, name FROM ${this.schema}.parties
      WHERE business_id = $1 AND id = $2 AND kind = 'customer' AND active = true
    `, [businessId, customerId]);
    if (!result.rows[0]) throw new SaleCustomerNotFoundError();
    return result.rows[0];
  }

  private async getProduct(
    client: PostgresTransactionClient,
    businessId: string,
    productId: string,
    lock = false
  ): Promise<{ id: string; name: string; sku: string | null; priceMinor: number; currency: string } | null> {
    const result = await client.query<ProductSaleRow>(`
      SELECT id, name, sku, price_minor, currency
      FROM ${this.schema}.products
      WHERE business_id = $1 AND id = $2 AND active = true
      ${lock ? 'FOR UPDATE' : ''}
    `, [businessId, productId]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      sku: row.sku,
      priceMinor: toMinor(row.price_minor),
      currency: row.currency
    };
  }

  private async getTaxPolicyInTransaction(
    client: PostgresTransactionClient,
    businessId: string
  ): Promise<TaxPolicy | null> {
    const result = await client.query<TaxPolicyRow>(`
      SELECT id, business_id, name, rate_bps, price_includes_tax, currency, updated_by, updated_at
      FROM ${this.schema}.tax_policies
      WHERE business_id = $1
    `, [businessId]);
    return result.rows[0] ? toTaxPolicy(result.rows[0]) : null;
  }

  private async getTaxClassInTransaction(
    client: PostgresTransactionClient,
    businessId: string,
    taxClassId: string | undefined
  ): Promise<TaxClassRow | null> {
    if (!taxClassId) return null;
    const result = await client.query<TaxClassRow>(`
      SELECT id, business_id, name, code, rate_bps, price_includes_tax,
             active, created_by, created_at, updated_at
      FROM ${this.schema}.tax_classes
      WHERE business_id = $1 AND id = $2 AND active = true
    `, [businessId, taxClassId]);
    return result.rows[0] ?? null;
  }

  private async getBusinessSnapshot(
    client: PostgresTransactionClient,
    businessId: string
  ): Promise<SaleReceiptSnapshot['business']> {
    const result = await client.query<{ id: string; name: string }>(`
      SELECT id, name FROM ${this.schema}.businesses WHERE id = $1
    `, [businessId]);
    if (!result.rows[0]) throw new Error('The active business receipt details could not be read.');
    return result.rows[0];
  }

  private async getBranchSnapshot(
    client: PostgresTransactionClient,
    businessId: string,
    branchId: string
  ): Promise<SaleReceiptSnapshot['branch']> {
    const result = await client.query<{ id: string; name: string; code: string }>(`
      SELECT id, name, code FROM ${this.schema}.branches
      WHERE business_id = $1 AND id = $2
    `, [businessId, branchId]);
    if (!result.rows[0]) throw new BranchAccessError();
    return result.rows[0];
  }

  private async getCashierSnapshot(actorId: string): Promise<SaleReceiptSnapshot['cashier']> {
    this.assertActor(actorId);
    return { id: actorId, name: this.user.fullName };
  }

  private saleColumns(alias = ''): string {
    const prefix = alias ? `${alias}.` : '';
    return [
      'id', 'sale_number', 'business_id', 'branch_id', 'register_shift_id',
      'cashier_id', 'customer_id', 'customer_name', 'submission_key',
      'held_sale_id', 'request_fingerprint', 'status', 'currency',
      'tax_policy_snapshot', 'receipt_snapshot', 'subtotal_minor', 'tax_minor',
      'total_minor', 'refunded_minor', 'created_at',
      'line_discount_minor', 'sale_discount_minor', 'discount_minor',
      'discount_snapshot', 'tax_snapshot', 'paid_minor', 'outstanding_minor',
      'credit_minor', 'payment_status'
    ].map(column => `${prefix}${column}`).join(', ');
  }

  private withTransaction<T>(operation: (client: PostgresTransactionClient) => Promise<T>): Promise<T> {
    if (this.transactionClient) return operation(this.transactionClient);
    return withAuthenticatedPostgresBusinessTransaction(
      this.pool, this.user, this.branchId, operation, { schemaName: this.schema.slice(1, -1) }
    );
  }

  private assertScope(businessId: string, branchId: string): void {
    this.assertBusiness(businessId);
    if (branchId !== this.branchId || !this.user.branchIds.includes(branchId)) {
      throw new BranchAccessError();
    }
  }

  private assertBusiness(businessId: string): void {
    if (businessId !== this.user.businessId) {
      throw new Error('The requested business does not match the authenticated PostgreSQL identity.');
    }
  }

  private assertActor(actorId: string): void {
    if (actorId !== this.user.id) throw new AuthorizationError();
  }

  private async assertPermission(permission: BusinessPermission): Promise<void> {
    await this.authorization.requirePermission(
      this.user,
      this.branchId,
      permission,
      this.transactionClient
    );
  }

  private async writeAudit(
    client: PostgresTransactionClient,
    action: string,
    entityId: string
  ): Promise<void> {
    await client.query(`
      INSERT INTO ${this.schema}.audit_logs (
        id, business_id, branch_id, actor_id, action, entity_type, entity_id, outcome, details
      ) VALUES ($1, $2, $3, $4, $5, 'sales', $6, 'success', '{}'::jsonb)
    `, [randomUUID(), this.user.businessId, this.branchId, this.user.id, action, entityId]);
  }
}
