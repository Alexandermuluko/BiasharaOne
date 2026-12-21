import { z } from 'zod';

function supportsInventoryScale(value: number): boolean {
  const text = value.toString();
  const fraction = text.split('.')[1] ?? '';
  return !text.includes('e') && fraction.length <= 3;
}

const nonNegativeQuantitySchema = z.number().finite().min(0).max(1_000_000)
  .refine(supportsInventoryScale, 'Quantities may use at most three decimal places.');
const positiveQuantitySchema = nonNegativeQuantitySchema.min(Number.MIN_VALUE);

export const adjustInventorySchema = z.object({
  productId: z.string().trim().min(1).max(64),
  quantityDelta: z.number().finite().min(-1_000_000).max(1_000_000)
    .refine(supportsInventoryScale, 'Quantities may use at most three decimal places.')
    .refine(value => value !== 0),
  reason: z.string().trim().min(3).max(240),
  idempotencyKey: z.string().trim().min(8).max(128)
}).strict();

const receivingLineSchema = z.object({
  productId: z.string().trim().min(1).max(64),
  quantity: positiveQuantitySchema,
  rejectedQuantity: nonNegativeQuantitySchema.optional(),
  unitOfMeasure: z.string().trim().min(1).max(24).optional(),
  unitCostMinor: z.number().int().min(0).max(2_000_000_000)
}).strict();

const purchaseOrderLineSchema = z.object({
  productId: z.string().trim().min(1).max(64),
  quantity: positiveQuantitySchema,
  unitOfMeasure: z.string().trim().min(1).max(24).optional(),
  unitCostMinor: z.number().int().min(0).max(2_000_000_000)
}).strict();

export const createPurchaseOrderSchema = z.object({
  supplierId: z.string().trim().min(1).max(64),
  currency: z.string().trim().length(3).default('KES'),
  idempotencyKey: z.string().trim().min(8).max(128),
  expectedDeliveryDate: z.string().date().optional(),
  discountMinor: z.number().int().min(0).max(2_000_000_000).optional(),
  taxMinor: z.number().int().min(0).max(2_000_000_000).optional(),
  taxConfiguration: z.record(z.string(), z.unknown()).optional(),
  lines: z.array(purchaseOrderLineSchema).min(1).max(100)
    .refine(lines => new Set(lines.map(line => line.productId)).size === lines.length, 'Each product may appear only once per purchase order.')
}).strict();

export const updatePurchaseOrderSchema = createPurchaseOrderSchema.omit({ idempotencyKey: true });

export const approvePurchaseOrderOverReceiptSchema = z.object({
  reason: z.string().trim().min(3).max(240),
  idempotencyKey: z.string().trim().min(8).max(128),
  lines: z.array(z.object({
    productId: z.string().trim().min(1).max(64),
    additionalQuantity: positiveQuantitySchema
  }).strict()).min(1).max(100)
    .refine(lines => new Set(lines.map(line => line.productId)).size === lines.length,
      'Each purchase-order product may appear only once per approval.')
}).strict();

export const productUnitConversionSchema = z.object({
  unitOfMeasure: z.string().trim().min(1).max(24),
  baseUnitsPerUnit: positiveQuantitySchema
}).strict();

export const receiveGoodsSchema = z.object({
  supplierId: z.string().trim().min(1).max(64),
  purchaseOrderId: z.string().trim().min(1).max(64).optional(),
  documentNumber: z.string().trim().min(1).max(80),
  deliveryReference: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(500).optional(),
  currency: z.string().trim().length(3).default('KES'),
  idempotencyKey: z.string().trim().min(8).max(128),
  lines: z.array(receivingLineSchema).min(1).max(100)
    .refine(lines => new Set(lines.map(line => line.productId)).size === lines.length, 'Each product may appear only once per receiving document.')
}).strict();

const supplierReturnLineSchema = z.object({
  productId: z.string().trim().min(1).max(64),
  quantity: positiveQuantitySchema
}).strict();

export const createSupplierReturnSchema = z.object({
  receivingId: z.string().trim().min(1).max(64),
  reason: z.string().trim().min(3).max(240),
  idempotencyKey: z.string().trim().min(8).max(128),
  lines: z.array(supplierReturnLineSchema).min(1).max(100)
    .refine(lines => new Set(lines.map(line => line.productId)).size === lines.length, 'Each product may appear only once per supplier return.')
}).strict();

const stockTransferLineSchema = z.object({
  productId: z.string().trim().min(1).max(64),
  quantity: positiveQuantitySchema
}).strict();

export const createStockTransferSchema = z.object({
  destinationBranchId: z.string().trim().min(1).max(64),
  idempotencyKey: z.string().trim().min(8).max(128),
  lines: z.array(stockTransferLineSchema).min(1).max(100)
    .refine(lines => new Set(lines.map(line => line.productId)).size === lines.length, 'Each product may appear only once per transfer.')
}).strict();

const stockTransferReceiptLineSchema = z.object({
  productId: z.string().trim().min(1).max(64),
  acceptedQuantity: nonNegativeQuantitySchema,
  rejectedQuantity: nonNegativeQuantitySchema
    .default(0)
}).strict().refine(line => line.acceptedQuantity + line.rejectedQuantity > 0, 'Enter an accepted or rejected quantity.');

export const receiveStockTransferSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  rejectionReason: z.string().trim().min(3).max(240).optional(),
  lines: z.array(stockTransferReceiptLineSchema).min(1).max(100)
    .refine(lines => new Set(lines.map(line => line.productId)).size === lines.length, 'Each product may appear only once per receipt.')
}).strict().refine(
  input => !input.lines.some(line => line.rejectedQuantity > 0) || Boolean(input.rejectionReason),
  { path: ['rejectionReason'], message: 'Provide a reason when rejecting transfer quantities.' }
);

export type StockAdjustmentInput = z.infer<typeof adjustInventorySchema>;
export type CreatePurchaseOrderInput = z.infer<typeof createPurchaseOrderSchema>;
export type UpdatePurchaseOrderInput = z.infer<typeof updatePurchaseOrderSchema>;
export type ReceiveGoodsInput = z.infer<typeof receiveGoodsSchema>;
export type CreateSupplierReturnInput = z.infer<typeof createSupplierReturnSchema>;
export type CreateStockTransferInput = z.infer<typeof createStockTransferSchema>;
export type ReceiveStockTransferInput = z.infer<typeof receiveStockTransferSchema>;
export type ProductUnitConversionInput = z.infer<typeof productUnitConversionSchema>;

export const startInventoryCountSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128)
}).strict();

export const inventoryCountLineSchema = z.object({
  countedOnHand: nonNegativeQuantitySchema
}).strict();

export const lowStockThresholdSchema = z.object({
  threshold: nonNegativeQuantitySchema.nullable()
}).strict();

export const supplierPayableSettlementSchema = z.object({
  supplierId: z.string().trim().min(1).max(64),
  sourceDocumentId: z.string().trim().min(1).max(64).optional(),
  method: z.enum(['cash', 'bank', 'mpesa', 'card', 'supplier_credit']),
  amountMinor: z.number().int().min(1).max(2_000_000_000),
  reference: z.string().trim().max(160).optional(),
  reason: z.string().trim().max(240).optional(),
  idempotencyKey: z.string().trim().min(8).max(128)
}).strict();

export const supplierPayableSettlementReverseSchema = z.object({
  reason: z.string().trim().min(3).max(240),
  idempotencyKey: z.string().trim().min(8).max(128)
}).strict();

export const supplierReturnSettlementSchema = z.object({
  method: z.enum(['supplier_credit', 'cash', 'bank', 'mpesa', 'card']),
  amountMinor: z.number().int().min(1).max(2_000_000_000),
  reference: z.string().trim().max(160).optional(),
  reason: z.string().trim().max(240).optional(),
  idempotencyKey: z.string().trim().min(8).max(128)
}).strict();

export const supplierReturnSettlementReverseSchema = supplierPayableSettlementReverseSchema;

export const transferActionSchema = z.object({
  reason: z.string().trim().min(3).max(240).optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional()
}).strict();

export interface InventoryBalance {
  productId: string;
  branchId: string;
  name: string;
  sku?: string;
  priceMinor: number;
  currency: string;
  unitOfMeasure?: string;
  onHand: number;
  updatedAt: string | null;
}

export class SupplierReturnReceivingNotFoundError extends Error {
  constructor() {
    super('The original receiving document is not available in this branch.');
    this.name = 'SupplierReturnReceivingNotFoundError';
  }
}

export class SupplierReturnNotFoundError extends Error {
  constructor() {
    super('The supplier return was not found in the selected branch.');
    this.name = 'SupplierReturnNotFoundError';
  }
}

export class StockTransferNotFoundError extends Error {
  constructor() {
    super('The stock transfer is not available in this business.');
    this.name = 'StockTransferNotFoundError';
  }
}

export class StockTransferBranchMismatchError extends Error {
  constructor() {
    super('The selected branch is not authorized for this stock transfer.');
    this.name = 'StockTransferBranchMismatchError';
  }
}

export class StockTransferStateError extends Error {
  constructor(message = 'This stock transfer no longer accepts receipts.') {
    super(message);
    this.name = 'StockTransferStateError';
  }
}

export class StockTransferLineMismatchError extends Error {
  constructor() {
    super('A selected product was not included in this stock transfer.');
    this.name = 'StockTransferLineMismatchError';
  }
}

export class StockTransferQuantityExceededError extends Error {
  constructor() {
    super('Accepted and rejected quantities cannot exceed the remaining transfer quantity.');
    this.name = 'StockTransferQuantityExceededError';
  }
}

export class StockTransferInsufficientStockError extends Error {
  constructor() {
    super('The source branch does not have enough stock to dispatch this transfer.');
    this.name = 'StockTransferInsufficientStockError';
  }
}

export class SupplierReturnLineMismatchError extends Error {
  constructor() {
    super('A selected product was not included in the original receiving document.');
    this.name = 'SupplierReturnLineMismatchError';
  }
}

export class SupplierReturnQuantityExceededError extends Error {
  constructor() {
    super('The return quantity exceeds the quantity received, less previous returns.');
    this.name = 'SupplierReturnQuantityExceededError';
  }
}

export class SupplierReturnInsufficientStockError extends Error {
  constructor() {
    super('The branch does not have enough stock to return these goods.');
    this.name = 'SupplierReturnInsufficientStockError';
  }
}

export class SupplierReturnAmountError extends Error {
  constructor() {
    super('The supplier return total exceeds the supported monetary range.');
    this.name = 'SupplierReturnAmountError';
  }
}

export interface StockMovement {
  id: string;
  productId: string;
  branchId: string;
  quantityDelta: number;
  reason: string;
  type: 'adjustment' | 'receiving' | 'supplier_return' | 'sale' | 'sale_return' | 'transfer_dispatch' | 'transfer_receipt' | 'transfer_rejected' | 'count_reconciliation';
  sourceDocumentId: string | null;
  actorId: string;
  idempotencyKey: string;
  balanceAfter: number;
  unitCostMinor?: number | null;
  createdAt: string;
}

export interface InventoryAdjustmentResult {
  movement: StockMovement;
  balance: number;
}

export interface InventoryAdjustmentCommand extends StockAdjustmentInput {
  businessId: string;
  branchId: string;
  actorId: string;
}

export interface InventoryCountLine {
  productId: string;
  productName: string;
  expectedOnHand: number;
  countedOnHand: number | null;
  appliedDelta: number;
}

export interface InventoryCountRecord {
  id: string;
  businessId: string;
  branchId: string;
  status: 'open' | 'submitted' | 'approved' | 'reconciled' | 'cancelled' | 'reversed';
  idempotencyKey: string;
  startedBy: string;
  reconciledBy: string | null;
  cancelledBy?: string | null;
  submittedBy?: string | null;
  approvedBy?: string | null;
  reversedBy?: string | null;
  startedAt: string;
  reconciledAt: string | null;
  cancelledAt?: string | null;
  submittedAt?: string | null;
  approvedAt?: string | null;
  reversedAt?: string | null;
  lines: InventoryCountLine[];
}

export interface StartInventoryCountCommand {
  businessId: string;
  branchId: string;
  actorId: string;
  idempotencyKey: string;
}

export interface RecordInventoryCountLineCommand {
  businessId: string;
  branchId: string;
  countId: string;
  productId: string;
  actorId: string;
  countedOnHand: number;
}

export interface ReconcileInventoryCountCommand {
  businessId: string;
  branchId: string;
  countId: string;
  actorId: string;
}

export interface InventoryCountActionCommand {
  businessId: string;
  branchId: string;
  countId: string;
  actorId: string;
}

export interface ProductUnitConversion {
  productId: string;
  unitOfMeasure: string;
  baseUnitsPerUnit: number;
}

export interface SetProductUnitConversionCommand extends ProductUnitConversionInput {
  businessId: string;
  branchId: string;
  productId: string;
  actorId: string;
}

export interface LowStockThresholdRecord {
  productId: string;
  branchId: string;
  threshold: number;
  updatedBy: string;
  updatedAt: string;
}

export interface SetLowStockThresholdCommand {
  businessId: string;
  branchId: string;
  productId: string;
  threshold: number | null;
  actorId: string;
}

export interface InventoryControlsRepository {
  listLowStock(businessId: string, branchId: string): Promise<InventoryBalance[]>;
  setLowStockThreshold(command: SetLowStockThresholdCommand): Promise<LowStockThresholdRecord | null>;
  startInventoryCount(command: StartInventoryCountCommand): Promise<InventoryCountRecord>;
  listInventoryCounts(businessId: string, branchId: string): Promise<InventoryCountRecord[]>;
  recordInventoryCountLine(command: RecordInventoryCountLineCommand): Promise<InventoryCountRecord>;
  submitInventoryCount?(command: InventoryCountActionCommand): Promise<InventoryCountRecord>;
  approveInventoryCount?(command: InventoryCountActionCommand): Promise<InventoryCountRecord>;
  reconcileInventoryCount(command: ReconcileInventoryCountCommand): Promise<InventoryCountRecord>;
  cancelInventoryCount?(command: InventoryCountActionCommand): Promise<InventoryCountRecord>;
  reverseInventoryCount?(command: InventoryCountActionCommand): Promise<InventoryCountRecord>;
  listProductUnitConversions?(businessId: string, branchId: string, productId: string): Promise<ProductUnitConversion[]>;
  setProductUnitConversion?(command: SetProductUnitConversionCommand): Promise<ProductUnitConversion>;
}

export interface ReceivingLine {
  productId: string;
  productName: string;
  quantity: number;
  rejectedQuantity?: number;
  unitOfMeasure?: string;
  baseQuantity?: number;
  returnedQuantity: number;
  unitCostMinor: number;
  lineTotalMinor: number;
}

export interface ReceivingRecord {
  id: string;
  businessId: string;
  branchId: string;
  supplierId: string;
  supplierName: string;
  purchaseOrderId: string | null;
  documentNumber: string;
  deliveryReference?: string | null;
  notes?: string | null;
  currency: string;
  status: 'received';
  lines: ReceivingLine[];
  totalCostMinor: number;
  actorId: string;
  idempotencyKey: string;
  createdAt: string;
}

export type PurchaseOrderStatus = 'draft' | 'approved' | 'partially_received' | 'received' | 'cancelled';

export interface PurchaseOrderLine {
  productId: string;
  productName: string;
  quantity: number;
  unitOfMeasure?: string;
  baseUnitsPerUnit?: number;
  receivedQuantity: number;
  unitCostMinor: number;
  lineTotalMinor: number;
}

export interface PurchaseOrder {
  id: string;
  businessId: string;
  branchId: string;
  orderNumber: string;
  supplierId: string;
  supplierName: string;
  currency: string;
  status: PurchaseOrderStatus;
  lines: PurchaseOrderLine[];
  totalCostMinor: number;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  cancelledBy?: string | null;
  cancelledAt?: string | null;
  createdAt: string;
  updatedAt: string;
  expectedDeliveryDate?: string;
  discountMinor?: number;
  taxMinor?: number;
  taxConfiguration?: Record<string, unknown>;
}

export interface CreatePurchaseOrderCommand extends CreatePurchaseOrderInput {
  businessId: string;
  branchId: string;
  actorId: string;
}

export interface UpdatePurchaseOrderCommand extends UpdatePurchaseOrderInput {
  businessId: string;
  branchId: string;
  purchaseOrderId: string;
  actorId: string;
}

export interface CancelPurchaseOrderCommand {
  businessId: string;
  branchId: string;
  purchaseOrderId: string;
  actorId: string;
}

export interface ApprovePurchaseOrderCommand {
  businessId: string;
  branchId: string;
  purchaseOrderId: string;
  actorId: string;
}

export interface ApprovePurchaseOrderOverReceiptCommand {
  businessId: string;
  branchId: string;
  purchaseOrderId: string;
  actorId: string;
  reason: string;
  idempotencyKey: string;
  lines: Array<{ productId: string; additionalQuantity: number }>;
}

export interface PurchaseOrderOverReceiptApproval {
  id: string;
  purchaseOrderId: string;
  productId: string;
  additionalQuantity: number;
  reason: string;
  actorId: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface ReceiveGoodsCommand extends ReceiveGoodsInput {
  businessId: string;
  branchId: string;
  actorId: string;
}

export interface ReceiveGoodsResult {
  receiving: ReceivingRecord;
  movements: StockMovement[];
}

export interface SupplierReturnLine {
  productId: string;
  productName: string;
  quantity: number;
  unitCostMinor: number;
  lineTotalMinor: number;
}

export interface SupplierReturnRecord {
  id: string;
  businessId: string;
  branchId: string;
  returnNumber: string;
  receivingId: string;
  receivingDocumentNumber: string;
  supplierId: string;
  supplierName: string;
  currency: string;
  status: 'returned';
  reason: string;
  lines: SupplierReturnLine[];
  totalCostMinor: number;
  actorId: string;
  idempotencyKey: string;
  createdAt: string;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  approvedBy?: string | null;
  approvedAt?: string | null;
  settlementStatus?: 'unsettled' | 'partially_settled' | 'settled';
  settledMinor?: number;
}

export interface CreateSupplierReturnCommand extends CreateSupplierReturnInput {
  businessId: string;
  branchId: string;
  actorId: string;
}

export interface CreateSupplierReturnResult {
  supplierReturn: SupplierReturnRecord;
  movements: StockMovement[];
}

export type StockTransferStatus =
  | 'draft'
  | 'submitted'
  | 'approved'
  | 'dispatched'
  | 'in_transit'
  | 'partially_received'
  | 'completed'
  | 'cancelled';

export interface StockTransferLine {
  productId: string;
  productName: string;
  quantity: number;
  acceptedQuantity: number;
  rejectedQuantity: number;
}

export interface StockTransferReceipt {
  id: string;
  transferId: string;
  businessId: string;
  sourceBranchId: string;
  destinationBranchId: string;
  receivedBy: string;
  lines: Array<{ productId: string; acceptedQuantity: number; rejectedQuantity: number }>;
  rejectionReason?: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface StockTransferRecord {
  id: string;
  businessId: string;
  sourceBranchId: string;
  destinationBranchId: string;
  status: StockTransferStatus;
  lines: StockTransferLine[];
  createdBy: string;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
  receipts: StockTransferReceipt[];
}

export interface CreateStockTransferCommand extends CreateStockTransferInput {
  businessId: string;
  sourceBranchId: string;
  actorId: string;
}

export interface ReceiveStockTransferCommand extends ReceiveStockTransferInput {
  businessId: string;
  branchId: string;
  transferId: string;
  actorId: string;
}

export interface StockTransferResult {
  transfer: StockTransferRecord;
  movements: StockMovement[];
}

export interface StockTransferReceiptResult extends StockTransferResult {
  receipt: StockTransferReceipt;
}

export interface SupplierPayableSettlement {
  id: string;
  supplierId: string;
  sourceDocumentId: string | null;
  settlementNumber: string;
  method: 'cash' | 'bank' | 'mpesa' | 'card' | 'supplier_credit';
  amountMinor: number;
  status: 'posted' | 'reversed';
  reference?: string;
  reason?: string;
  idempotencyKey: string;
  actorId: string;
  reversedBy?: string;
  reversedAt?: string;
  reversalReason?: string;
  createdAt: string;
}

export interface SupplierPayableSettlementCommand {
  businessId: string;
  branchId: string;
  supplierId: string;
  sourceDocumentId?: string | undefined;
  method: SupplierPayableSettlement['method'];
  amountMinor: number;
  reference?: string | undefined;
  reason?: string | undefined;
  idempotencyKey: string;
  actorId: string;
}

export interface SupplierReturnSettlement {
  id: string;
  supplierReturnId: string;
  supplierId: string;
  settlementNumber: string;
  method: 'supplier_credit' | 'cash' | 'bank' | 'mpesa' | 'card';
  amountMinor: number;
  status: 'posted' | 'reversed';
  reference?: string;
  reason?: string;
  idempotencyKey: string;
  actorId: string;
  reversedBy?: string;
  reversedAt?: string;
  reversalReason?: string;
  createdAt: string;
}

export interface SupplierReturnSettlementCommand {
  businessId: string;
  branchId: string;
  supplierReturnId: string;
  method: SupplierReturnSettlement['method'];
  amountMinor: number;
  reference?: string | undefined;
  reason?: string | undefined;
  idempotencyKey: string;
  actorId: string;
}

export interface SupplierPurchaseHistoryEntry {
  id: string;
  documentType: 'purchase_order' | 'receiving';
  documentNumber: string;
  status: string;
  totalCostMinor: number;
  createdAt: string;
  purchaseOrderId: string | null;
}

export interface SupplierAccountTransaction {
  id: string;
  sourceDocumentId: string | null;
  debitMinor: number;
  creditMinor: number;
  balanceMinor: number;
  createdAt: string;
}

export interface SupplierAccountStatement {
  balanceMinor: number;
  transactions: SupplierAccountTransaction[];
}

export interface SupplierHistoryOptions {
  page: number;
  pageSize: number;
}

export interface InventoryRepository {
  ensureIndexes(): Promise<void>;
  listBalances(businessId: string, branchId: string): Promise<InventoryBalance[]>;
  listMovements(businessId: string, branchId: string, productId?: string): Promise<StockMovement[]>;
  adjust(command: InventoryAdjustmentCommand): Promise<InventoryAdjustmentResult>;
  listReceivings(businessId: string, branchId: string): Promise<ReceivingRecord[]>;
  listPurchaseOrders(businessId: string, branchId: string): Promise<PurchaseOrder[]>;
  createPurchaseOrder(command: CreatePurchaseOrderCommand): Promise<PurchaseOrder>;
  updatePurchaseOrder(command: UpdatePurchaseOrderCommand): Promise<PurchaseOrder>;
  cancelPurchaseOrder(command: CancelPurchaseOrderCommand): Promise<PurchaseOrder>;
  approvePurchaseOrder(command: ApprovePurchaseOrderCommand): Promise<PurchaseOrder>;
  approvePurchaseOrderOverReceipt?(command: ApprovePurchaseOrderOverReceiptCommand): Promise<{
    purchaseOrder: PurchaseOrder;
    approvals: PurchaseOrderOverReceiptApproval[];
  }>;
  receive(command: ReceiveGoodsCommand): Promise<ReceiveGoodsResult>;
  listSupplierReturns(businessId: string, branchId: string): Promise<SupplierReturnRecord[]>;
  returnGoods(command: CreateSupplierReturnCommand): Promise<CreateSupplierReturnResult>;
  listStockTransfers(businessId: string, branchId: string): Promise<StockTransferRecord[]>;
  createStockTransfer(command: CreateStockTransferCommand): Promise<StockTransferResult>;
  receiveStockTransfer(command: ReceiveStockTransferCommand): Promise<StockTransferReceiptResult>;
  approveStockTransfer?(command: { businessId: string; branchId: string; transferId: string; actorId: string }): Promise<StockTransferRecord>;
  submitStockTransfer?(command: { businessId: string; branchId: string; transferId: string; actorId: string }): Promise<StockTransferRecord>;
  dispatchStockTransfer?(command: { businessId: string; branchId: string; transferId: string; actorId: string }): Promise<StockTransferResult>;
  cancelStockTransfer?(command: { businessId: string; branchId: string; transferId: string; actorId: string; reason: string }): Promise<StockTransferRecord>;
  listSupplierPayableSettlements?(businessId: string, branchId: string, supplierId: string): Promise<SupplierPayableSettlement[]>;
  settleSupplierPayable?(command: SupplierPayableSettlementCommand): Promise<SupplierPayableSettlement>;
  reverseSupplierPayableSettlement?(command: { businessId: string; branchId: string; settlementId: string; actorId: string; reason: string; idempotencyKey: string }): Promise<SupplierPayableSettlement>;
  approveSupplierReturn?(command: { businessId: string; branchId: string; supplierReturnId: string; actorId: string }): Promise<SupplierReturnRecord>;
  settleSupplierReturn?(command: SupplierReturnSettlementCommand): Promise<SupplierReturnSettlement>;
  reverseSupplierReturnSettlement?(command: { businessId: string; branchId: string; settlementId: string; actorId: string; reason: string; idempotencyKey: string }): Promise<SupplierReturnSettlement>;
  listSupplierReturnSettlements?(
    businessId: string,
    branchId: string,
    supplierReturnId: string,
    options: SupplierHistoryOptions
  ): Promise<{ data: SupplierReturnSettlement[]; total: number }>;
  listSupplierPurchaseHistory?(
    businessId: string,
    branchId: string,
    supplierId: string,
    options: SupplierHistoryOptions
  ): Promise<{ data: SupplierPurchaseHistoryEntry[]; total: number }>;
  getSupplierAccountStatement?(
    businessId: string,
    branchId: string,
    supplierId: string,
    options: SupplierHistoryOptions
  ): Promise<SupplierAccountStatement>;
}

export class InventoryProductNotFoundError extends Error {
  constructor() {
    super('The selected product is not available in this business.');
    this.name = 'InventoryProductNotFoundError';
  }
}

export class InsufficientStockError extends Error {
  constructor() {
    super('The adjustment would make stock negative.');
    this.name = 'InsufficientStockError';
  }
}

export class InventoryQuantityPrecisionError extends Error {
  constructor(readonly quantityPrecision: number) {
    super(`This product supports at most ${quantityPrecision} decimal places.`);
    this.name = 'InventoryQuantityPrecisionError';
  }
}

export class InventoryUnitConversionError extends Error {
  constructor(message = 'The selected unit is not configured for this product.') {
    super(message);
    this.name = 'InventoryUnitConversionError';
  }
}

export class InventoryCountNotFoundError extends Error {
  constructor() {
    super('The inventory count is not available in this branch.');
    this.name = 'InventoryCountNotFoundError';
  }
}

export class InventoryCountStateError extends Error {
  constructor(message = 'This inventory count is not open.') {
    super(message);
    this.name = 'InventoryCountStateError';
  }
}

export class InventoryCountApprovalError extends Error {
  constructor() {
    super('Only an owner or branch manager can approve an inventory count.');
    this.name = 'InventoryCountApprovalError';
  }
}

export class InventoryReconciliationError extends Error {
  constructor() {
    super('The count variance would make the current stock balance negative; review stock movements and recount.');
    this.name = 'InventoryReconciliationError';
  }
}

export class PostgresInventoryWorkflowUnavailableError extends Error {
  constructor() {
    super('This inventory workflow is not yet implemented for PostgreSQL.');
    this.name = 'PostgresInventoryWorkflowUnavailableError';
  }
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super('This idempotency key was already used for a different request.');
    this.name = 'IdempotencyConflictError';
  }
}

export class SupplierNotFoundError extends Error {
  constructor() {
    super('The selected supplier is not available in this business.');
    this.name = 'SupplierNotFoundError';
  }
}

export class DuplicateReceivingDocumentError extends Error {
  constructor() {
    super('This supplier document number has already been received for this branch.');
    this.name = 'DuplicateReceivingDocumentError';
  }
}

export class ReceivingAmountError extends Error {
  constructor() {
    super('The receiving document total exceeds the supported monetary range.');
    this.name = 'ReceivingAmountError';
  }
}

export class PurchaseOrderNotFoundError extends Error {
  constructor() {
    super('The purchase order is not available in this branch.');
    this.name = 'PurchaseOrderNotFoundError';
  }
}

export class PurchaseOrderAmountError extends Error {
  constructor() {
    super('The purchase order total exceeds the supported monetary range.');
    this.name = 'PurchaseOrderAmountError';
  }
}

export class PurchaseOrderStateError extends Error {
  constructor(message = 'Only a draft purchase order can be approved.') {
    super(message);
    this.name = 'PurchaseOrderStateError';
  }
}

export class PurchaseOrderSupplierMismatchError extends Error {
  constructor() {
    super('The receiving supplier does not match the purchase order supplier.');
    this.name = 'PurchaseOrderSupplierMismatchError';
  }
}

export class PurchaseOrderLineMismatchError extends Error {
  constructor() {
    super('Every received product and cost must match a purchase order line.');
    this.name = 'PurchaseOrderLineMismatchError';
  }
}

export class PurchaseOrderQuantityExceededError extends Error {
  constructor() {
    super('The receiving quantities exceed the remaining purchase order quantities.');
    this.name = 'PurchaseOrderQuantityExceededError';
  }
}
