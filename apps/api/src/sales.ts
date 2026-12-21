import { z } from 'zod';
import type { StockMovement } from './inventory.js';

export const taxPolicySchema = z.object({
  name: z.string().trim().min(2).max(80),
  rateBps: z.number().int().min(0).max(10_000),
  priceIncludesTax: z.boolean()
}).strict();

export const openShiftSchema = z.object({
  openingFloatMinor: z.number().int().min(0).max(2_000_000_000)
}).strict();

export const closeShiftSchema = z.object({
  countedCashMinor: z.number().int().min(0).max(2_000_000_000),
  varianceReason: z.string().trim().min(3).max(240).optional()
}).strict();

export const fixedOrPercentageDiscountSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('fixed'),
    amountMinor: z.number().int().min(0).max(2_000_000_000)
  }).strict(),
  z.object({
    type: z.literal('percentage'),
    basisPoints: z.number().int().min(0).max(10_000)
  }).strict()
]);

export const paymentAllocationSchema = z.object({
  tender: z.enum(['cash', 'mpesa', 'card', 'bank', 'credit']),
  amountMinor: z.number().int().min(0).max(2_000_000_000),
  cashTenderedMinor: z.number().int().min(0).max(2_000_000_000).optional(),
  provider: z.string().trim().min(2).max(40).optional(),
  providerReference: z.string().trim().min(1).max(160).optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional()
}).strict();

export const taxClassSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(2).max(80),
  code: z.string().trim().min(1).max(24),
  rateBps: z.number().int().min(0).max(10_000),
  priceIncludesTax: z.boolean(),
  active: z.boolean().optional()
}).strict();

export const paymentCallbackSchema = z.object({
  callbackId: z.string().trim().min(8).max(128),
  saleId: z.string().trim().min(1).max(64),
  paymentId: z.string().trim().min(1).max(64),
  provider: z.enum(['mpesa', 'card', 'bank']),
  providerReference: z.string().trim().min(1).max(160),
  status: z.enum(['confirmed', 'failed', 'cancelled']),
  rawBody: z.string().min(2).max(32768),
  signature: z.string().trim().min(16).max(256).optional()
}).strict();

export const paymentReversalSchema = z.object({
  saleId: z.string().trim().min(1).max(64),
  paymentId: z.string().trim().min(1).max(64),
  amountMinor: z.number().int().min(1).max(2_000_000_000),
  reason: z.string().trim().min(3).max(240),
  idempotencyKey: z.string().trim().min(8).max(128),
  providerReference: z.string().trim().min(1).max(160).optional()
}).strict();

export const customerRepaymentSchema = z.object({
  customerId: z.string().trim().min(1).max(64),
  amountMinor: z.number().int().min(1).max(2_000_000_000),
  tender: z.enum(['cash', 'bank']),
  reference: z.string().trim().min(1).max(160).optional(),
  idempotencyKey: z.string().trim().min(8).max(128)
}).strict();

export const checkoutSaleSchema = z.object({
  submissionKey: z.string().trim().min(8).max(128),
  holdId: z.string().trim().min(1).max(64).optional(),
  lines: z.array(z.object({
    productId: z.string().trim().min(1).max(64),
    quantity: z.number().int().min(1).max(1_000_000),
    discount: fixedOrPercentageDiscountSchema.optional(),
    taxClassId: z.string().trim().min(1).max(64).optional()
  }).strict()).min(1).max(100)
    .refine(lines => new Set(lines.map(line => line.productId)).size === lines.length, 'Each product may appear only once per sale.'),
  customerId: z.string().trim().min(1).max(64).optional(),
  saleDiscount: fixedOrPercentageDiscountSchema.optional(),
  taxClassId: z.string().trim().min(1).max(64).optional(),
  cashTenderedMinor: z.number().int().min(0).max(2_000_000_000).optional(),
  payments: z.array(paymentAllocationSchema).min(1).max(10).optional()
}).strict();

export const holdSaleSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  label: z.string().trim().max(120).optional(),
  customerId: z.string().trim().min(1).max(64).optional(),
  lines: z.array(z.object({
    productId: z.string().trim().min(1).max(64),
    quantity: z.number().int().min(1).max(1_000_000)
  }).strict()).min(1).max(100)
    .refine(lines => new Set(lines.map(line => line.productId)).size === lines.length, 'Each product may appear only once per held sale.')
}).strict();

export const refundSaleSchema = z.object({
  reason: z.string().trim().min(3).max(240),
  idempotencyKey: z.string().trim().min(8).max(128),
  lines: z.array(z.object({
    productId: z.string().trim().min(1).max(64),
    quantity: z.number().int().min(1).max(1_000_000)
  }).strict()).min(1).max(100)
    .refine(lines => new Set(lines.map(line => line.productId)).size === lines.length, 'Each product may appear only once per refund.')
}).strict();

export type TaxPolicyInput = z.infer<typeof taxPolicySchema>;
export type CheckoutSaleInput = z.infer<typeof checkoutSaleSchema>;
export type HoldSaleInput = z.infer<typeof holdSaleSchema>;
export type RefundSaleInput = z.infer<typeof refundSaleSchema>;
export type FixedOrPercentageDiscountInput = z.infer<typeof fixedOrPercentageDiscountSchema>;
export type PaymentAllocationInput = z.infer<typeof paymentAllocationSchema>;
export type TaxClassInput = z.infer<typeof taxClassSchema>;

export interface TaxClassRecord {
  id: string;
  businessId: string;
  name: string;
  code: string;
  rateBps: number;
  priceIncludesTax: boolean;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TaxPolicy extends TaxPolicyInput {
  id: string;
  businessId: string;
  currency: 'KES';
  updatedBy: string;
  updatedAt: string;
}

export interface RegisterShift {
  id: string;
  businessId: string;
  branchId: string;
  openedBy: string;
  openedAt: string;
  openingFloatMinor: number;
  cashSalesMinor: number;
  cashRefundsMinor?: number;
  status: 'open' | 'closed';
  closedBy?: string;
  closedAt?: string;
  countedCashMinor?: number;
  expectedCashMinor?: number;
  varianceMinor?: number;
  varianceReason?: string;
}

export interface SaleLine {
  productId: string;
  productName: string;
  sku?: string;
  quantity: number;
  unitPriceMinor: number;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  returnedQuantity?: number;
  refundedMinor?: number;
  lineDiscountMinor?: number;
  discountSnapshot?: unknown;
  taxClassId?: string;
  taxClassSnapshot?: unknown;
}

export interface SaleRecord {
  id: string;
  saleNumber?: string;
  businessId: string;
  branchId: string;
  registerShiftId: string;
  cashierId: string;
  customerId?: string;
  customerName?: string;
  submissionKey: string;
  heldSaleId?: string;
  status: 'completed' | 'partially_refunded' | 'refunded';
  currency: 'KES';
  taxPolicy: { name: string; rateBps: number; priceIncludesTax: boolean } | null;
  lines: SaleLine[];
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  refundedMinor?: number;
  createdAt: string;
  receiptSnapshot?: SaleReceiptSnapshot;
  lineDiscountMinor?: number;
  saleDiscountMinor?: number;
  discountMinor?: number;
  discountSnapshot?: unknown;
  taxSnapshot?: unknown;
  paidMinor?: number;
  outstandingMinor?: number;
  creditMinor?: number;
  paymentStatus?: 'pending' | 'partial' | 'completed' | 'credit';
}

export interface SaleReceiptSnapshot {
  saleNumber: string;
  currency: 'KES';
  saleDate: string;
  business: { id: string; name: string };
  branch: { id: string; name: string; code: string };
  cashier: { id: string; name: string };
  customer: { id: string; name: string } | null;
  taxPolicy: SaleRecord['taxPolicy'];
  lines: Array<{
    productId: string;
    description: string;
    sku: string | null;
    quantity: number;
    unitPriceMinor: number;
    subtotalMinor: number;
    taxMinor: number;
    totalMinor: number;
  }>;
  payments: Array<{
    tender: 'cash' | 'mpesa' | 'card' | 'bank' | 'credit';
    amountMinor: number;
    cashTenderedMinor?: number;
    changeMinor?: number;
    allocationMinor?: number;
    status: 'pending' | 'confirmed' | 'failed' | 'cancelled' | 'reversed';
    provider?: string;
    providerReference?: string;
  }>;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
}

export interface HeldSaleRecord {
  id: string;
  businessId: string;
  branchId: string;
  heldBy: string;
  label?: string;
  customerId?: string;
  customerName?: string;
  lines: Array<{ productId: string; productName: string; quantity: number }>;
  status: 'held' | 'completed' | 'cancelled';
  idempotencyKey: string;
  completedSaleId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HoldSaleCommand extends HoldSaleInput {
  businessId: string;
  branchId: string;
  actorId: string;
}

export interface CancelHeldSaleCommand {
  businessId: string;
  branchId: string;
  heldSaleId: string;
  actorId: string;
  canCancelOthers: boolean;
}

export interface SaleRefundRecord {
  id: string;
  businessId: string;
  branchId: string;
  refundNumber: string;
  saleId: string;
  registerShiftId: string;
  currency: 'KES';
  reason: string;
  lines: Array<{
    productId: string;
    productName: string;
    quantity: number;
    amountMinor: number;
  }>;
  totalRefundMinor: number;
  actorId: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface RefundSaleCommand extends RefundSaleInput {
  saleId: string;
  businessId: string;
  branchId: string;
  actorId: string;
}

export interface RefundSaleResult {
  refund: SaleRefundRecord;
  sale: SaleRecord;
  movements: StockMovement[];
}

export interface SalePayment {
  id: string;
  businessId: string;
  branchId: string;
  saleId: string;
  tender: 'cash' | 'mpesa' | 'card' | 'bank' | 'credit';
  amountMinor: number;
  cashTenderedMinor?: number;
  changeMinor?: number;
  allocationMinor: number;
  status: 'pending' | 'confirmed' | 'failed' | 'cancelled' | 'reversed';
  provider?: string;
  providerReference?: string;
  confirmedAt?: string;
  failedAt?: string;
  cancelledAt?: string;
  createdAt: string;
}

export interface CheckoutResult {
  sale: SaleRecord;
  payment: SalePayment;
  payments?: SalePayment[];
  movements: StockMovement[];
}

export interface CheckoutCommand extends CheckoutSaleInput {
  businessId: string;
  branchId: string;
  actorId: string;
}

export interface OpenShiftCommand {
  businessId: string;
  branchId: string;
  actorId: string;
  openingFloatMinor: number;
}

export interface CloseShiftCommand {
  businessId: string;
  branchId: string;
  actorId: string;
  countedCashMinor: number;
  varianceReason?: string | undefined;
}

export interface PaymentCallbackCommand {
  businessId: string;
  branchId: string;
  actorId: string;
  saleId: string;
  paymentId: string;
  provider: 'mpesa' | 'card' | 'bank';
  providerReference: string;
  status: 'confirmed' | 'failed' | 'cancelled';
  callbackId: string;
  rawBody: string;
  signature?: string | undefined;
}

export interface PaymentReversalCommand {
  businessId: string;
  branchId: string;
  actorId: string;
  saleId: string;
  paymentId: string;
  amountMinor: number;
  reason: string;
  idempotencyKey: string;
  providerReference?: string | undefined;
}

export interface CustomerRepaymentCommand {
  businessId: string;
  branchId: string;
  actorId: string;
  customerId: string;
  amountMinor: number;
  tender: 'cash' | 'bank';
  reference?: string | undefined;
  idempotencyKey: string;
}

export interface FinancialSummary {
  businessId: string;
  branchId: string;
  branchName: string;
  dateFrom: string;
  dateTo: string;
  totalTransactions: number;
  averageTransactionMinor: number;
  itemsSold: number;
  refundedTransactions: number;
  grossSalesMinor: number;
  totalSalesMinor: number;
  confirmedSalesMinor: number;
  refundsMinor: number;
  netSalesMinor: number;
  discountsMinor: number;
  taxMinor: number;
  cashCollectedMinor: number;
  nonCashCollectedMinor: number;
  mpesaCollectedMinor: number;
  creditSalesMinor: number;
  customerRepaymentsMinor: number;
  outstandingCustomerMinor: number;
  pendingPaymentMinor: number;
  failedPaymentMinor: number;
  inventoryMetricsAvailable: false;
  purchasingMetricsAvailable: false;
}

export type AnalyticsGranularity = 'day' | 'week' | 'month' | 'year';

export interface ProductPerformance {
  productId: string;
  name: string;
  sku: string | null;
  categoryName: string | null;
  quantitySold: number;
  quantityReturned: number;
  netQuantity: number;
  grossSalesMinor: number;
  discountsMinor: number;
  refundsMinor: number;
  netSalesMinor: number;
  averageSellingPriceMinor: number | null;
  grossMarginMinor: number | null;
  performance: 'high' | 'moderate' | 'low' | 'no_sales';
}

export interface AnalyticsCategoryPerformance {
  categoryName: string;
  productCount: number;
  quantitySold: number;
  quantityReturned: number;
  discountsMinor: number;
  netSalesMinor: number;
}

export interface AnalyticsTrendPoint {
  periodStart: string;
  transactionCount: number;
  quantitySold: number;
  quantityReturned: number;
  grossSalesMinor: number;
  discountsMinor: number;
  refundsMinor: number;
  netSalesMinor: number;
  cashCollectedMinor: number;
  mpesaCollectedMinor: number;
}

export interface AnalyticsComparison {
  currentNetSalesMinor: number;
  previousNetSalesMinor: number;
  growthPercent: number | null;
  currentTransactions: number;
  previousTransactions: number;
}

export interface SalesAnalytics {
  businessId: string;
  branchId: string;
  branchName: string;
  dateFrom: string;
  dateTo: string;
  granularity: AnalyticsGranularity;
  comparison: AnalyticsComparison;
  branchPerformance: Array<{
    branchId: string;
    branchName: string;
    netSalesMinor: number;
    transactionCount: number;
    cashCollectedMinor: number;
    mpesaCollectedMinor: number;
  }>;
  products: ProductPerformance[];
  categories: AnalyticsCategoryPerformance[];
  trends: AnalyticsTrendPoint[];
}

export interface WorkspaceDraftSnapshot {
  key: string;
  payload: Record<string, unknown>;
  revision: number;
  updatedAt: string;
}

export class WorkspaceDraftConflictError extends Error {
  constructor(readonly currentRevision: number | null) {
    super('This draft changed in another window. Reload it before saving again.');
    this.name = 'WorkspaceDraftConflictError';
  }
}

export interface SalesRepository {
  ensureIndexes(): Promise<void>;
  getTaxPolicy(businessId: string): Promise<TaxPolicy | null>;
  setTaxPolicy(businessId: string, actorId: string, input: TaxPolicyInput): Promise<TaxPolicy>;
  clearTaxPolicy(businessId: string): Promise<void>;
  getCurrentShift(businessId: string, branchId: string): Promise<RegisterShift | null>;
  openShift(command: OpenShiftCommand): Promise<RegisterShift>;
  closeShift(command: CloseShiftCommand): Promise<RegisterShift>;
  listSales(businessId: string, branchId: string): Promise<SaleRecord[]>;
  listSaleRefunds(businessId: string, branchId: string): Promise<SaleRefundRecord[]>;
  listHeldSales(businessId: string, branchId: string): Promise<HeldSaleRecord[]>;
  holdSale(command: HoldSaleCommand): Promise<HeldSaleRecord>;
  cancelHeldSale(command: CancelHeldSaleCommand): Promise<HeldSaleRecord>;
  checkout(command: CheckoutCommand): Promise<CheckoutResult>;
  refundSale(command: RefundSaleCommand): Promise<RefundSaleResult>;
  confirmPaymentCallback?(command: PaymentCallbackCommand): Promise<SalePayment>;
  reversePayment?(command: PaymentReversalCommand): Promise<{ id: string; amountMinor: number; status: 'pending' | 'confirmed' | 'failed' }>;
  repayCustomerAccount?(command: CustomerRepaymentCommand): Promise<{ customerId: string; balanceAfterMinor: number }>;
  getFinancialSummary?(businessId: string, branchId: string, dateFrom: string, dateTo: string): Promise<FinancialSummary>;
  getSalesAnalytics?(
    businessId: string,
    branchId: string,
    dateFrom: string,
    dateTo: string,
    granularity: AnalyticsGranularity,
    search?: string,
    categoryName?: string
  ): Promise<SalesAnalytics>;
  getWorkspaceDraft?(
    businessId: string,
    branchId: string,
    actorId: string,
    key: string
  ): Promise<WorkspaceDraftSnapshot | null>;
  saveWorkspaceDraft?(
    businessId: string,
    branchId: string,
    actorId: string,
    key: string,
    payload: Record<string, unknown>,
    expectedRevision: number
  ): Promise<WorkspaceDraftSnapshot>;
  deleteWorkspaceDraft?(
    businessId: string,
    branchId: string,
    actorId: string,
    key: string,
    expectedRevision: number
  ): Promise<void>;
  listAuditLogs?(businessId: string, branchId: string, dateFrom: string, dateTo: string, limit: number): Promise<Array<{
    id: string;
    actorId: string;
    action: string;
    entityType: string;
    entityId: string;
    outcome: string;
    createdAt: string;
  }>>;
  listTaxClasses?(businessId: string): Promise<TaxClassRecord[]>;
  upsertTaxClass?(businessId: string, actorId: string, input: TaxClassInput): Promise<TaxClassRecord>;
}

export class SaleProductNotFoundError extends Error {
  constructor() {
    super('A selected product is not available in this business.');
    this.name = 'SaleProductNotFoundError';
  }
}

export class SaleCustomerNotFoundError extends Error {
  constructor() {
    super('The selected customer is not available in this business.');
    this.name = 'SaleCustomerNotFoundError';
  }
}

export class RegisterShiftRequiredError extends Error {
  constructor() {
    super('Open this branch register before completing a sale.');
    this.name = 'RegisterShiftRequiredError';
  }
}

export class RegisterAlreadyOpenError extends Error {
  constructor() {
    super('A register shift is already open for this branch.');
    this.name = 'RegisterAlreadyOpenError';
  }
}

export class RegisterShiftClosedError extends Error {
  constructor() {
    super('There is no open register shift to close for this branch.');
    this.name = 'RegisterShiftClosedError';
  }
}

export class SaleIdempotencyConflictError extends Error {
  constructor() {
    super('This sale submission key was already used for a different checkout.');
    this.name = 'SaleIdempotencyConflictError';
  }
}

export class InsufficientTenderError extends Error {
  constructor() {
    super('Cash tendered is less than the sale total.');
    this.name = 'InsufficientTenderError';
  }
}

export class SaleInsufficientStockError extends Error {
  constructor() {
    super('There is not enough stock to complete this sale.');
    this.name = 'SaleInsufficientStockError';
  }
}

export class SaleAmountError extends Error {
  constructor() {
    super('The sale total exceeds the supported monetary range.');
    this.name = 'SaleAmountError';
  }
}

export class SaleCreditLimitExceededError extends Error {
  constructor() {
    super('This credit sale would exceed the customer credit limit.');
    this.name = 'SaleCreditLimitExceededError';
  }
}

export class SaleRefundNotFoundError extends Error {
  constructor() {
    super('The selected sale is not available in this branch.');
    this.name = 'SaleRefundNotFoundError';
  }
}

export class SaleRefundRegisterRequiredError extends Error {
  constructor() {
    super('Open this branch register before issuing a cash refund.');
    this.name = 'SaleRefundRegisterRequiredError';
  }
}

export class SaleRefundIdempotencyConflictError extends Error {
  constructor() {
    super('This refund idempotency key was already used for a different request.');
    this.name = 'SaleRefundIdempotencyConflictError';
  }
}

export class SaleRefundLineMismatchError extends Error {
  constructor() {
    super('A selected product was not included in the original sale.');
    this.name = 'SaleRefundLineMismatchError';
  }
}

export class SaleRefundQuantityExceededError extends Error {
  constructor() {
    super('The refund quantity exceeds the quantity sold, less previous refunds.');
    this.name = 'SaleRefundQuantityExceededError';
  }
}

export class SaleRefundInsufficientCashError extends Error {
  constructor() {
    super('The open register does not have enough cash to issue this refund.');
    this.name = 'SaleRefundInsufficientCashError';
  }
}

export class HeldSaleNotFoundError extends Error {
  constructor() {
    super('The held sale is not available in this branch.');
    this.name = 'HeldSaleNotFoundError';
  }
}

export class HeldSaleConflictError extends Error {
  constructor() {
    super('This held sale has already been completed or cancelled.');
    this.name = 'HeldSaleConflictError';
  }
}

export class HeldSaleOwnershipError extends Error {
  constructor() {
    super('Cashiers may cancel only their own held sales.');
    this.name = 'HeldSaleOwnershipError';
  }
}

export class HeldSaleIdempotencyConflictError extends Error {
  constructor() {
    super('This hold idempotency key was already used for a different request.');
    this.name = 'HeldSaleIdempotencyConflictError';
  }
}
