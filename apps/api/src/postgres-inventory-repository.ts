import { createHash, randomUUID } from 'node:crypto';
import type { Pool, QueryResultRow } from 'pg';
import { assertAuthenticatedPostgresTransactionClient, withAuthenticatedPostgresBusinessTransaction, type PostgresTransactionClient } from './database/postgres.js';
import {
  DuplicateReceivingDocumentError,
  IdempotencyConflictError,
  InsufficientStockError,
  InventoryCountNotFoundError,
  InventoryCountApprovalError,
  InventoryCountStateError,
  InventoryProductNotFoundError,
  InventoryQuantityPrecisionError,
  InventoryReconciliationError,
  InventoryUnitConversionError,
  PostgresInventoryWorkflowUnavailableError,
  PurchaseOrderAmountError,
  PurchaseOrderLineMismatchError,
  PurchaseOrderNotFoundError,
  PurchaseOrderQuantityExceededError,
  PurchaseOrderStateError,
  PurchaseOrderSupplierMismatchError,
  ReceivingAmountError,
  SupplierNotFoundError,
  SupplierReturnAmountError,
  SupplierReturnInsufficientStockError,
  SupplierReturnLineMismatchError,
  SupplierReturnQuantityExceededError,
  SupplierReturnReceivingNotFoundError,
  StockTransferBranchMismatchError,
  StockTransferInsufficientStockError,
  StockTransferLineMismatchError,
  StockTransferNotFoundError,
  StockTransferQuantityExceededError,
  StockTransferStateError,
  type InventoryAdjustmentCommand,
  type InventoryAdjustmentResult,
  type InventoryBalance,
  type InventoryCountActionCommand,
  type InventoryCountRecord,
  type InventoryControlsRepository,
  type InventoryRepository,
  type LowStockThresholdRecord,
  type ProductUnitConversion,
  type PurchaseOrder,
  type ApprovePurchaseOrderOverReceiptCommand,
  type PurchaseOrderOverReceiptApproval,
  type PurchaseOrderStatus,
  type CreateSupplierReturnResult,
  type ReceiveGoodsCommand,
  type ReceiveGoodsResult,
  type ReceivingRecord,
  type SetProductUnitConversionCommand,
  type SetLowStockThresholdCommand,
  type StartInventoryCountCommand,
  type StockMovement,
  type SupplierReturnRecord,
  type StockTransferRecord,
  type StockTransferResult,
  type StockTransferReceiptResult,
  type SupplierPayableSettlement,
  type SupplierReturnSettlement,
  type UpdatePurchaseOrderCommand,
  type CancelPurchaseOrderCommand
} from './inventory.js';
import { isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from './trusted-identity.js';
import { PostgresAuthorizationService } from './postgres-authorization-service.js';

interface ProductRow extends QueryResultRow {
  id: string;
  name: string;
  sku: string | null;
  price_minor: string;
  currency: string;
  quantity_precision: number;
  unit_of_measure: string;
}

interface BalanceRow extends QueryResultRow {
  on_hand: string;
  updated_at: Date | string;
}

interface MovementRow extends QueryResultRow {
  id: string;
  product_id: string;
  branch_id: string;
  quantity_delta: string;
  reason: string;
  movement_type: StockMovement['type'];
  source_document_id: string | null;
  actor_id: string;
  idempotency_key: string;
  balance_after: string;
  unit_cost_minor: string | null;
  created_at: Date | string;
}

interface ReceivingRow extends QueryResultRow {
  id: string;
  business_id: string;
  branch_id: string;
  supplier_id: string;
  supplier_name: string;
  purchase_order_id: string | null;
  document_number: string;
  delivery_reference: string | null;
  notes: string | null;
  currency: string;
  status: 'received';
  total_cost_minor: string;
  actor_id: string;
  idempotency_key: string;
  created_at: Date | string;
  lines?: Array<{
    product_id: string;
    product_name: string;
    quantity: string;
    rejected_quantity: string;
    returned_quantity: string;
    unit_cost_minor: string;
    line_total_minor: string;
    unit_of_measure: string;
    base_units_per_unit: string;
  }>;
}

interface CountRow extends QueryResultRow {
  id: string;
  business_id: string;
  branch_id: string;
  status: InventoryCountRecord['status'];
  idempotency_key: string;
  started_by: string;
  reconciled_by: string | null;
  reversed_by?: string | null;
  reversed_at?: Date | string | null;
  cancelled_by?: string | null;
  cancelled_at?: Date | string | null;
  submitted_by?: string | null;
  submitted_at?: Date | string | null;
  approved_by?: string | null;
  approved_at?: Date | string | null;
  started_at: Date | string;
  reconciled_at: Date | string | null;
}

interface PurchaseOrderRow extends QueryResultRow {
  id: string;
  business_id: string;
  branch_id: string;
  order_number: string;
  supplier_id: string;
  supplier_name: string;
  currency: string;
  status: PurchaseOrderStatus;
  total_cost_minor: string;
  created_by: string;
  approved_by: string | null;
  approved_at: Date | string | null;
  cancelled_by?: string | null;
  cancelled_at?: Date | string | null;
  expected_delivery_date?: string | null;
  discount_minor?: string;
  tax_minor?: string;
  tax_configuration?: Record<string, unknown>;
  created_at: Date | string;
  updated_at: Date | string;
  lines?: Array<{
    product_id: string;
    product_name: string;
    quantity: string;
    received_quantity: string;
    unit_cost_minor: string;
    line_total_minor: string;
    unit_of_measure: string;
    base_units_per_unit: string;
  }>;
}

interface SupplierReturnRow extends QueryResultRow {
  id: string;
  business_id: string;
  branch_id: string;
  return_number: string;
  receiving_id: string;
  receiving_document_number: string;
  supplier_id: string;
  supplier_name: string;
  currency: string;
  status: 'returned';
  reason: string;
  total_cost_minor: string;
  actor_id: string;
  idempotency_key: string;
  created_at: Date | string;
  approval_status?: 'pending' | 'approved' | 'rejected';
  approved_by?: string | null;
  approved_at?: Date | string | null;
  settlement_status?: 'unsettled' | 'partially_settled' | 'settled';
  settled_minor?: string;
  lines?: Array<{
    product_id: string;
    product_name: string;
    quantity: string;
    unit_cost_minor: string;
    line_total_minor: string;
  }>;
}

interface StockTransferRow extends QueryResultRow {
  id: string;
  business_id: string;
  source_branch_id: string;
  destination_branch_id: string;
  status: StockTransferRecord['status'];
  created_by: string;
  idempotency_key: string;
  request_fingerprint: string;
  version: number;
  submitted_by: string | null;
  submitted_at: Date | string | null;
  approved_by: string | null;
  approved_at: Date | string | null;
  dispatched_by: string | null;
  dispatched_at: Date | string | null;
  cancelled_by: string | null;
  cancelled_at: Date | string | null;
  cancellation_reason: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  lines?: Array<{
    product_id: string;
    product_name: string;
    quantity: string;
    accepted_quantity: string;
    rejected_quantity: string;
  }>;
  receipts?: Array<{
    id: string;
    transfer_id: string;
    business_id: string;
    source_branch_id: string;
    destination_branch_id: string;
    received_by: string;
    rejection_reason: string | null;
    idempotency_key: string;
    created_at: string;
    lines: Array<{
      product_id: string;
      accepted_quantity: string;
      rejected_quantity: string;
    }>;
  }>;
}

function quoteSchemaName(schemaName: string): string {
  if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
    throw new Error('Invalid PostgreSQL schema name.');
  }
  return `"${schemaName}"`;
}

function toIsoString(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('PostgreSQL returned an invalid inventory timestamp.');
  return date.toISOString();
}

function toQuantity(value: string | number): number {
  const quantity = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(quantity) || Math.abs(quantity) > Number.MAX_SAFE_INTEGER) {
    throw new Error('PostgreSQL returned an inventory quantity outside the supported range.');
  }
  return quantity;
}

function quantityScale(value: number): number {
  const text = value.toString();
  if (text.includes('e')) throw new Error('Inventory quantities must use standard decimal notation.');
  return (text.split('.')[1] ?? '').length;
}

function quantityToMilliunits(value: number): bigint {
  const text = value.toString();
  const [whole = '0', fraction = ''] = text.split('.');
  return BigInt(whole) * 1_000n + BigInt(fraction.padEnd(3, '0') || '0');
}

function formatMilliunits(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / 1_000n;
  const fraction = (absolute % 1_000n).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function convertQuantityToBase(quantity: number, baseUnitsPerUnit: number): number {
  const product = quantityToMilliunits(quantity) * quantityToMilliunits(baseUnitsPerUnit);
  if (product % 1_000n !== 0n) {
    throw new InventoryUnitConversionError('The selected quantity converts to more than three base-unit decimal places.');
  }
  return Number(product / 1_000n) / 1_000;
}

function unitCostPerBaseUnitMinor(totalMinor: number, baseQuantity: number): string {
  const quantityMilliunits = quantityToMilliunits(baseQuantity);
  if (quantityMilliunits <= 0n) throw new ReceivingAmountError();
  const numerator = BigInt(totalMinor) * 1_000_000_000n;
  const scaled = (numerator + quantityMilliunits / 2n) / quantityMilliunits;
  const whole = scaled / 1_000_000n;
  const fraction = (scaled % 1_000_000n).toString().padStart(6, '0');
  return `${whole}.${fraction}`;
}

function calculateLineTotalMinor(quantity: number, unitCostMinor: number): number {
  const total = (quantityToMilliunits(quantity) * BigInt(unitCostMinor) + 500n) / 1_000n;
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new ReceivingAmountError();
  return Number(total);
}

function toProductBalance(
  row: ProductRow & { branch_id: string; on_hand: string | null; updated_at: Date | string | null }
): InventoryBalance {
  return {
    productId: row.id,
    branchId: row.branch_id,
    name: row.name,
    ...(row.sku === null ? {} : { sku: row.sku }),
    priceMinor: Number(row.price_minor),
    currency: row.currency,
    unitOfMeasure: row.unit_of_measure,
    onHand: row.on_hand === null ? 0 : toQuantity(row.on_hand),
    updatedAt: row.updated_at === null ? null : toIsoString(row.updated_at)
  };
}

function toMovement(row: MovementRow): StockMovement {
  return {
    id: row.id,
    productId: row.product_id,
    branchId: row.branch_id,
    quantityDelta: toQuantity(row.quantity_delta),
    reason: row.reason,
    type: row.movement_type,
    sourceDocumentId: row.source_document_id,
    actorId: row.actor_id,
    idempotencyKey: row.idempotency_key,
    balanceAfter: toQuantity(row.balance_after),
    unitCostMinor: row.unit_cost_minor === null ? null : Number(row.unit_cost_minor),
    createdAt: toIsoString(row.created_at)
  };
}

function toReceiving(row: ReceivingRow): ReceivingRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    branchId: row.branch_id,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    purchaseOrderId: row.purchase_order_id,
    documentNumber: row.document_number,
    deliveryReference: row.delivery_reference,
    notes: row.notes,
    currency: row.currency,
    status: row.status,
    lines: (row.lines ?? []).map(line => ({
      productId: line.product_id,
      productName: line.product_name,
      quantity: toQuantity(line.quantity),
      rejectedQuantity: toQuantity(line.rejected_quantity),
      unitOfMeasure: line.unit_of_measure,
      baseQuantity: toQuantity(line.quantity) * toQuantity(line.base_units_per_unit),
      returnedQuantity: toQuantity(line.returned_quantity),
      unitCostMinor: Number(line.unit_cost_minor),
      lineTotalMinor: Number(line.line_total_minor)
    })),
    totalCostMinor: Number(row.total_cost_minor),
    actorId: row.actor_id,
    idempotencyKey: row.idempotency_key,
    createdAt: toIsoString(row.created_at)
  };
}

function toPurchaseOrder(row: PurchaseOrderRow): PurchaseOrder {
  return {
    id: row.id,
    businessId: row.business_id,
    branchId: row.branch_id,
    orderNumber: row.order_number,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    currency: row.currency,
    status: row.status,
    lines: (row.lines ?? []).map(line => ({
      productId: line.product_id,
      productName: line.product_name,
      quantity: toQuantity(line.quantity),
      unitOfMeasure: line.unit_of_measure,
      baseUnitsPerUnit: toQuantity(line.base_units_per_unit),
      receivedQuantity: toQuantity(line.received_quantity),
      unitCostMinor: Number(line.unit_cost_minor),
      lineTotalMinor: Number(line.line_total_minor)
    })),
    totalCostMinor: Number(row.total_cost_minor),
    createdBy: row.created_by,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at === null ? null : toIsoString(row.approved_at),
    cancelledBy: row.cancelled_by ?? null,
    cancelledAt: row.cancelled_at ? toIsoString(row.cancelled_at) : null,
    ...(row.expected_delivery_date ? { expectedDeliveryDate: row.expected_delivery_date } : {}),
    discountMinor: Number(row.discount_minor ?? 0),
    taxMinor: Number(row.tax_minor ?? 0),
    taxConfiguration: row.tax_configuration ?? {},
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at)
  };
}

function toSupplierReturn(row: SupplierReturnRow): SupplierReturnRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    branchId: row.branch_id,
    returnNumber: row.return_number,
    receivingId: row.receiving_id,
    receivingDocumentNumber: row.receiving_document_number,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    currency: row.currency,
    status: row.status,
    reason: row.reason,
    lines: (row.lines ?? []).map(line => ({
      productId: line.product_id,
      productName: line.product_name,
      quantity: toQuantity(line.quantity),
      unitCostMinor: Number(line.unit_cost_minor),
      lineTotalMinor: Number(line.line_total_minor)
    })),
    totalCostMinor: Number(row.total_cost_minor),
    actorId: row.actor_id,
    idempotencyKey: row.idempotency_key,
    createdAt: toIsoString(row.created_at),
    ...(row.approval_status ? { approvalStatus: row.approval_status } : {}),
    ...(row.approved_by !== undefined ? { approvedBy: row.approved_by } : {}),
    ...(row.approved_at ? { approvedAt: toIsoString(row.approved_at) } : {}),
    ...(row.settlement_status ? { settlementStatus: row.settlement_status } : {}),
    ...(row.settled_minor !== undefined ? { settledMinor: Number(row.settled_minor) } : {})
  };
}

function toStockTransfer(row: StockTransferRow): StockTransferRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    sourceBranchId: row.source_branch_id,
    destinationBranchId: row.destination_branch_id,
    status: row.status,
    lines: (row.lines ?? []).map(line => ({
      productId: line.product_id,
      productName: line.product_name,
      quantity: toQuantity(line.quantity),
      acceptedQuantity: toQuantity(line.accepted_quantity),
      rejectedQuantity: toQuantity(line.rejected_quantity)
    })),
    createdBy: row.created_by,
    idempotencyKey: row.idempotency_key,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    receipts: (row.receipts ?? []).map(receipt => ({
      id: receipt.id,
      transferId: receipt.transfer_id,
      businessId: receipt.business_id,
      sourceBranchId: receipt.source_branch_id,
      destinationBranchId: receipt.destination_branch_id,
      receivedBy: receipt.received_by,
      ...(receipt.rejection_reason ? { rejectionReason: receipt.rejection_reason } : {}),
      idempotencyKey: receipt.idempotency_key,
      createdAt: toIsoString(receipt.created_at),
      lines: (receipt.lines ?? []).map(line => ({
        productId: line.product_id,
        acceptedQuantity: toQuantity(line.accepted_quantity),
        rejectedQuantity: toQuantity(line.rejected_quantity)
      }))
    }))
  };
}
function assertSafeInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`PostgreSQL returned an invalid ${field}.`);
  }
  return value;
}

function isUniqueViolation(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

export class PostgresInventoryRepository implements InventoryRepository, InventoryControlsRepository {
  private readonly schema: string;
  private readonly schemaName: string;
  private readonly authorization: PostgresAuthorizationService;

  constructor(
    private readonly pool: Pool,
    private readonly user: VerifiedAuthenticatedUser,
    private readonly branchId: string,
    schemaName = 'public',
    private readonly transactionClient?: PostgresTransactionClient
  ) {
    if (!isVerifiedAuthenticatedUser(user)) {
      throw new Error('A middleware-verified identity is required for PostgreSQL inventory access.');
    }
    if (!user.branchIds.includes(branchId)) {
      throw new Error('The authenticated user is not assigned to the selected branch.');
    }
    this.schemaName = schemaName;
    this.schema = quoteSchemaName(schemaName);
    this.authorization = new PostgresAuthorizationService(pool, schemaName);
    if (transactionClient) {
      assertAuthenticatedPostgresTransactionClient(transactionClient, user, branchId, schemaName);
    }
  }

  async ensureIndexes(): Promise<void> {
    // PostgreSQL inventory indexes and constraints are migration-managed.
  }

  async listBalances(businessId: string, branchId: string): Promise<InventoryBalance[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const result = await client.query<ProductRow & {
        branch_id: string;
        on_hand: string | null;
        updated_at: Date | string | null;
      }>(`
        SELECT p.id, p.name, p.sku, p.price_minor, p.currency, p.unit_of_measure,
               $2::text AS branch_id, b.on_hand, b.updated_at
        FROM ${this.schema}.products p
        LEFT JOIN ${this.schema}.inventory_balances b
          ON b.business_id = p.business_id AND b.branch_id = $2 AND b.product_id = p.id
        WHERE p.business_id = $1 AND p.active
        ORDER BY p.name, p.id
        LIMIT 500
      `, [businessId, branchId]);
      return result.rows.map(toProductBalance);
    });
  }

  async listMovements(businessId: string, branchId: string, productId?: string): Promise<StockMovement[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const result = await client.query<MovementRow>(`
        SELECT id, product_id, branch_id, quantity_delta, reason, movement_type,
               source_document_id, actor_id, idempotency_key, balance_after, unit_cost_minor, created_at
        FROM ${this.schema}.stock_movements
        WHERE business_id = $1 AND branch_id = $2
          AND ($3::text IS NULL OR product_id = $3)
        ORDER BY created_at DESC, id DESC
        LIMIT 500
      `, [businessId, branchId, productId ?? null]);
      return result.rows.map(toMovement);
    });
  }

  async adjust(command: InventoryAdjustmentCommand): Promise<InventoryAdjustmentResult> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    const fingerprint = this.fingerprint({
      businessId: command.businessId,
      branchId: command.branchId,
      productId: command.productId,
      quantityDelta: command.quantityDelta,
      reason: command.reason,
      actorId: command.actorId
    });

    try {
      return await this.withTransaction(async client => {
        const duplicate = await this.findMovementByIdempotency(client, command.branchId, command.idempotencyKey);
        if (duplicate) return this.replayAdjustment(duplicate, command, fingerprint);

        await this.assertProductPrecision(client, command.productId, Math.abs(command.quantityDelta));
        const balance = await this.applyBalanceDelta(client, command.productId, command.quantityDelta);
        const movement = await this.insertMovement(client, {
          productId: command.productId,
          quantityDelta: command.quantityDelta,
          reason: command.reason,
          type: 'adjustment',
          sourceDocumentId: null,
          actorId: command.actorId,
          idempotencyKey: command.idempotencyKey,
          balanceAfter: balance
        });
        await this.writeAudit(client, command.branchId, command.actorId, 'inventory.adjusted', movement.id);
        return { movement, balance };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.withTransaction(async client => {
        const duplicate = await this.findMovementByIdempotency(client, command.branchId, command.idempotencyKey);
        if (!duplicate) throw error;
        return this.replayAdjustment(duplicate, command, fingerprint);
      });
    }
  }

  async receive(command: ReceiveGoodsCommand): Promise<ReceiveGoodsResult> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);

    const documentNumberNormalized = command.documentNumber.trim().toLocaleUpperCase('en');
    const fingerprint = this.fingerprint({
      businessId: command.businessId,
      branchId: command.branchId,
      supplierId: command.supplierId,
      documentNumberNormalized,
      purchaseOrderId: command.purchaseOrderId ?? null,
      deliveryReference: command.deliveryReference ?? null,
      notes: command.notes ?? null,
      currency: command.currency,
      actorId: command.actorId,
      lines: [...command.lines].sort((a, b) => a.productId.localeCompare(b.productId))
    });
    try {
      return await this.withTransaction(async client => {
        const duplicate = await this.findReceivingByIdempotency(client, command.idempotencyKey);
        if (duplicate) return this.replayReceiving(client, duplicate, fingerprint);

        const supplier = await client.query<{ id: string; name: string }>(`
          SELECT id, name FROM ${this.schema}.parties
          WHERE business_id = $1 AND id = $2 AND kind = 'supplier' AND active
          FOR UPDATE
        `, [command.businessId, command.supplierId]);
        const supplierRow = supplier.rows[0];
        if (!supplierRow) throw new SupplierNotFoundError();

        let purchaseOrder: PurchaseOrderRow | undefined;
        const purchaseOrderLines = new Map<string, NonNullable<PurchaseOrderRow['lines']>[number]>();
        if (command.purchaseOrderId) {
          const orderResult = await client.query<PurchaseOrderRow>(`
            SELECT id, business_id, branch_id, supplier_id, status
            FROM ${this.schema}.purchase_orders
            WHERE business_id = $1 AND branch_id = $2 AND id = $3
            FOR UPDATE
          `, [command.businessId, command.branchId, command.purchaseOrderId]);
          const order = orderResult.rows[0];
          if (!order) throw new PurchaseOrderNotFoundError();
          if (!['approved', 'partially_received'].includes(order.status)) {
            throw new PurchaseOrderStateError('Only approved purchase orders with outstanding quantities can be received.');
          }
          if (order.supplier_id !== command.supplierId) throw new PurchaseOrderSupplierMismatchError();
          purchaseOrder = order;
          const orderLineResult = await client.query<NonNullable<PurchaseOrderRow['lines']>[number]>(`
            SELECT product_id, product_name, quantity, received_quantity,
                   unit_cost_minor, line_total_minor, unit_of_measure, base_units_per_unit
            FROM ${this.schema}.purchase_order_lines
            WHERE business_id = $1 AND branch_id = $2 AND purchase_order_id = $3
            FOR UPDATE
          `, [command.businessId, command.branchId, command.purchaseOrderId]);
          for (const line of orderLineResult.rows) purchaseOrderLines.set(line.product_id, line);
        }

        const preparedLines: Array<{
          product: ProductRow;
          quantity: number;
          unitOfMeasure: string;
          baseUnitsPerUnit: number;
          baseQuantity: number;
          rejectedQuantity: number;
          unitCostMinor: number;
          lineTotalMinor: number;
        }> = [];
        let totalCostMinor = 0;
        for (const line of command.lines) {
          const product = await this.assertProductPrecision(client, line.productId, 0);
          const unit = await this.resolveUnitConversion(client, product, line.unitOfMeasure);
          const baseQuantity = convertQuantityToBase(line.quantity, unit.baseUnitsPerUnit);
          await this.assertProductPrecision(client, line.productId, baseQuantity);
          const rejectedQuantity = line.rejectedQuantity ?? 0;
          if (rejectedQuantity > 0) {
            const rejectedBaseQuantity = convertQuantityToBase(rejectedQuantity, unit.baseUnitsPerUnit);
            await this.assertProductPrecision(client, line.productId, rejectedBaseQuantity);
          }
          const purchaseOrderLine = purchaseOrderLines.get(line.productId);
          if (command.purchaseOrderId) {
            if (
              !purchaseOrderLine ||
              purchaseOrderLine.unit_of_measure !== unit.unitOfMeasure ||
              toQuantity(purchaseOrderLine.base_units_per_unit) !== unit.baseUnitsPerUnit ||
              Number(purchaseOrderLine.unit_cost_minor) !== line.unitCostMinor
            ) {
              throw new PurchaseOrderLineMismatchError();
            }
            const alreadyReceived = quantityToMilliunits(toQuantity(purchaseOrderLine.received_quantity));
            const acceptedMilliunits = quantityToMilliunits(line.quantity);
            const deliveredMilliunits = acceptedMilliunits + quantityToMilliunits(rejectedQuantity);
            const approvedOverReceipt = await client.query<{ additional_quantity: string }>(`
              SELECT COALESCE(sum(additional_quantity), 0)::text AS additional_quantity
              FROM ${this.schema}.purchase_order_over_receipt_approvals
              WHERE business_id = $1 AND branch_id = $2
                AND purchase_order_id = $3 AND product_id = $4
            `, [command.businessId, command.branchId, command.purchaseOrderId, line.productId]);
            const approvedExtraMilliunits = quantityToMilliunits(
              toQuantity(approvedOverReceipt.rows[0]?.additional_quantity ?? '0')
            );
            const newReceivedQuantity = alreadyReceived + acceptedMilliunits;
            if (
              alreadyReceived + deliveredMilliunits >
              quantityToMilliunits(toQuantity(purchaseOrderLine.quantity)) + approvedExtraMilliunits
            ) {
              throw new PurchaseOrderQuantityExceededError();
            }
            purchaseOrderLine.received_quantity = formatMilliunits(newReceivedQuantity);
          }
          const lineTotalMinor = calculateLineTotalMinor(line.quantity, line.unitCostMinor);
          totalCostMinor = assertSafeInteger(totalCostMinor + lineTotalMinor, 'receiving total');
          preparedLines.push({
            product,
            quantity: line.quantity,
            unitOfMeasure: unit.unitOfMeasure,
            baseUnitsPerUnit: unit.baseUnitsPerUnit,
            baseQuantity,
            rejectedQuantity,
            unitCostMinor: line.unitCostMinor,
            lineTotalMinor
          });
        }

        const receivingId = randomUUID();
        const inserted = await client.query<ReceivingRow>(`
          INSERT INTO ${this.schema}.receivings (
            id, business_id, branch_id, supplier_id, supplier_name, purchase_order_id,
            document_number, document_number_normalized, currency, status, total_cost_minor,
            actor_id, idempotency_key, request_fingerprint, delivery_reference, notes
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'received', $10, $11, $12, $13, $14, $15)
          RETURNING id, business_id, branch_id, supplier_id, supplier_name, purchase_order_id,
                    document_number, delivery_reference, notes, currency, status,
                    total_cost_minor, actor_id, idempotency_key, created_at
        `, [
          receivingId, command.businessId, command.branchId, supplierRow.id, supplierRow.name,
          command.purchaseOrderId ?? null, command.documentNumber, documentNumberNormalized,
          command.currency, totalCostMinor, command.actorId, command.idempotencyKey, fingerprint,
          command.deliveryReference ?? null, command.notes ?? null
        ]);
        const receivingRow = inserted.rows[0];
        if (!receivingRow) throw new Error('PostgreSQL did not return the saved receiving document.');

        const movements: StockMovement[] = [];
        for (const line of preparedLines) {
          await client.query(`
            INSERT INTO ${this.schema}.receiving_lines (
              business_id, branch_id, receiving_id, product_id, product_name, quantity,
              rejected_quantity, returned_quantity, unit_cost_minor, line_total_minor,
              unit_of_measure, base_units_per_unit
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $10, $11)
          `, [
            command.businessId, command.branchId, receivingId, line.product.id, line.product.name,
            line.quantity.toString(), line.rejectedQuantity.toString(), line.unitCostMinor,
            line.lineTotalMinor, line.unitOfMeasure, line.baseUnitsPerUnit.toString()
          ]);
          const oldBalance = await client.query<{ on_hand: string }>(`
              SELECT on_hand
              FROM ${this.schema}.inventory_balances
              WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
              FOR UPDATE
          `, [command.businessId, command.branchId, line.product.id]);
          const oldOnHand = oldBalance.rows[0] ? toQuantity(oldBalance.rows[0].on_hand) : 0;
          const balance = await this.applyBalanceDelta(client, line.product.id, line.baseQuantity);
          await client.query(`
              UPDATE ${this.schema}.inventory_balances
              SET average_unit_cost_minor = CASE
                WHEN $4::numeric = 0 THEN $5::numeric
                WHEN average_unit_cost_minor IS NULL THEN NULL
                ELSE (
                  (($4::numeric * average_unit_cost_minor) + $6::numeric)
                  / $7::numeric
                )
              END
              WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
          `, [
              command.businessId,
              command.branchId,
              line.product.id,
              oldOnHand.toString(),
              unitCostPerBaseUnitMinor(line.lineTotalMinor, line.baseQuantity),
              line.lineTotalMinor.toString(),
              balance.toString()
          ]);
          movements.push(await this.insertMovement(client, {
            productId: line.product.id,
              quantityDelta: line.baseQuantity,
            reason: `Supplier receiving ${command.documentNumber}`,
            type: 'receiving',
            sourceDocumentId: receivingId,
            actorId: command.actorId,
            idempotencyKey: `${command.idempotencyKey}:${line.product.id}`,
              balanceAfter: balance,
              unitCostMinor: unitCostPerBaseUnitMinor(line.lineTotalMinor, line.baseQuantity)
          }));
        }
        if (purchaseOrder) {
          const allLines = [...purchaseOrderLines.values()];
          const fullyReceived = allLines.every(line =>
              quantityToMilliunits(toQuantity(line.received_quantity)) >=
              quantityToMilliunits(toQuantity(line.quantity))
          );
          await client.query(`
              UPDATE ${this.schema}.purchase_order_lines
              SET received_quantity = source.received_quantity
              FROM jsonb_to_recordset($4::jsonb) AS source(product_id text, received_quantity numeric)
              WHERE purchase_order_lines.business_id = $1
                AND purchase_order_lines.branch_id = $2
                AND purchase_order_lines.purchase_order_id = $3
                AND purchase_order_lines.product_id = source.product_id
          `, [
              command.businessId, command.branchId, command.purchaseOrderId,
              JSON.stringify(allLines.map(line => ({
                product_id: line.product_id,
                received_quantity: line.received_quantity
              })))
          ]);
          await client.query(`
              UPDATE ${this.schema}.purchase_orders
              SET status = $4, version = version + 1, updated_at = now()
              WHERE business_id = $1 AND branch_id = $2 AND id = $3
          `, [
              command.businessId, command.branchId, purchaseOrder.id,
              fullyReceived ? 'received' : 'partially_received'
          ]);
        }
        await this.recordSupplierPayable(
          client,
          supplierRow.id,
          receivingId,
          0,
          totalCostMinor,
          `receiving:${receivingId}`
        );
        await this.writeAudit(client, command.branchId, command.actorId, 'inventory.goods_received', receivingId);
        const receiving = toReceiving({
          ...receivingRow,
          lines: preparedLines.map(line => ({
            product_id: line.product.id,
            product_name: line.product.name,
            quantity: line.quantity.toString(),
            rejected_quantity: line.rejectedQuantity.toString(),
            returned_quantity: '0',
            unit_cost_minor: line.unitCostMinor.toString(),
              line_total_minor: line.lineTotalMinor.toString(),
              unit_of_measure: line.unitOfMeasure,
              base_units_per_unit: line.baseUnitsPerUnit.toString()
          }))
        });
        return { receiving, movements };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.withTransaction(async client => {
        const duplicate = await this.findReceivingByIdempotency(client, command.idempotencyKey);
        if (duplicate) return this.replayReceiving(client, duplicate, fingerprint);
        const docExists = await client.query(`
          SELECT 1 FROM ${this.schema}.receivings
          WHERE business_id = $1 AND branch_id = $2 AND supplier_id = $3
            AND document_number_normalized = $4
        `, [command.businessId, command.branchId, command.supplierId, documentNumberNormalized]);
        if (docExists.rowCount) throw new DuplicateReceivingDocumentError();
        throw error;
      });
    }
  }

  async listReceivings(businessId: string, branchId: string): Promise<ReceivingRecord[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const result = await client.query<ReceivingRow>(`
        SELECT r.id, r.business_id, r.branch_id, r.supplier_id, r.supplier_name,
               r.purchase_order_id, r.document_number, r.delivery_reference, r.notes,
               r.currency, r.status,
               r.total_cost_minor, r.actor_id, r.idempotency_key, r.created_at,
               COALESCE(jsonb_agg(jsonb_build_object(
                 'product_id', l.product_id,
                 'product_name', l.product_name,
                 'quantity', l.quantity,
                 'rejected_quantity', l.rejected_quantity,
                 'returned_quantity', l.returned_quantity,
                 'unit_cost_minor', l.unit_cost_minor,
                 'line_total_minor', l.line_total_minor,
                 'unit_of_measure', l.unit_of_measure,
                 'base_units_per_unit', l.base_units_per_unit
               ) ORDER BY l.product_id) FILTER (WHERE l.product_id IS NOT NULL), '[]'::jsonb) AS lines
        FROM ${this.schema}.receivings r
        LEFT JOIN ${this.schema}.receiving_lines l
          ON l.business_id = r.business_id AND l.branch_id = r.branch_id AND l.receiving_id = r.id
        WHERE r.business_id = $1 AND r.branch_id = $2
        GROUP BY r.id
        ORDER BY r.created_at DESC
        LIMIT 200
      `, [businessId, branchId]);
      return result.rows.map(toReceiving);
    });
  }

  async listLowStock(businessId: string, branchId: string): Promise<InventoryBalance[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const result = await client.query<ProductRow & {
        branch_id: string;
        on_hand: string | null;
        updated_at: Date | string | null;
      }>(`
        SELECT p.id, p.name, p.sku, p.price_minor, p.currency, p.unit_of_measure, t.branch_id,
               b.on_hand, b.updated_at
        FROM ${this.schema}.inventory_thresholds t
        JOIN ${this.schema}.products p
          ON p.business_id = t.business_id AND p.id = t.product_id AND p.active
        LEFT JOIN ${this.schema}.inventory_balances b
          ON b.business_id = t.business_id AND b.branch_id = t.branch_id AND b.product_id = t.product_id
        WHERE t.business_id = $1 AND t.branch_id = $2
          AND COALESCE(b.on_hand, 0) <= t.low_stock_threshold
        ORDER BY p.name, p.id
        LIMIT 500
      `, [businessId, branchId]);
      return result.rows.map(toProductBalance);
    });
  }

  async setLowStockThreshold(command: SetLowStockThresholdCommand): Promise<LowStockThresholdRecord | null> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      await this.assertProductPrecision(client, command.productId, command.threshold ?? 0);
      if (command.threshold === null) {
        await client.query(`
          DELETE FROM ${this.schema}.inventory_thresholds
          WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
        `, [command.businessId, command.branchId, command.productId]);
        await this.writeAudit(client, command.branchId, command.actorId, 'inventory.threshold_removed', command.productId);
        return null;
      }
      const result = await client.query<{
        product_id: string;
        branch_id: string;
        low_stock_threshold: string;
        updated_by: string;
        updated_at: Date | string;
      }>(`
        INSERT INTO ${this.schema}.inventory_thresholds (
          business_id, branch_id, product_id, low_stock_threshold, updated_by, updated_at
        ) VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (business_id, branch_id, product_id)
        DO UPDATE SET low_stock_threshold = EXCLUDED.low_stock_threshold,
                      updated_by = EXCLUDED.updated_by,
                      updated_at = EXCLUDED.updated_at
        RETURNING product_id, branch_id, low_stock_threshold, updated_by, updated_at
      `, [
        command.businessId, command.branchId, command.productId, command.threshold.toString(), command.actorId
      ]);
      const row = result.rows[0];
      if (!row) throw new Error('PostgreSQL did not return the saved low-stock threshold.');
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.threshold_updated', command.productId);
      return {
        productId: row.product_id,
        branchId: row.branch_id,
        threshold: toQuantity(row.low_stock_threshold),
        updatedBy: row.updated_by,
        updatedAt: toIsoString(row.updated_at)
      };
    });
  }

  async listProductUnitConversions(
    businessId: string,
    branchId: string,
    productId: string
  ): Promise<ProductUnitConversion[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const product = await this.assertProductPrecision(client, productId, 0);
      const conversions = await client.query<{
        unit_of_measure: string;
        base_units_per_unit: string;
      }>(`
        SELECT unit_of_measure, base_units_per_unit
        FROM ${this.schema}.product_unit_conversions
        WHERE business_id = $1 AND product_id = $2
        ORDER BY unit_of_measure
      `, [businessId, productId]);
      return [
        { productId, unitOfMeasure: product.unit_of_measure, baseUnitsPerUnit: 1 },
        ...conversions.rows.map(row => ({
          productId,
          unitOfMeasure: row.unit_of_measure,
          baseUnitsPerUnit: toQuantity(row.base_units_per_unit)
        }))
      ];
    });
  }

  async setProductUnitConversion(command: SetProductUnitConversionCommand): Promise<ProductUnitConversion> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    if (quantityScale(command.baseUnitsPerUnit) > 3) {
      throw new InventoryUnitConversionError('Unit conversion factors may use at most three decimal places.');
    }
    return this.withTransaction(async client => {
      const product = await this.assertProductPrecision(client, command.productId, 0);
      if (command.unitOfMeasure === product.unit_of_measure) {
        throw new InventoryUnitConversionError('The product base unit always converts at a factor of one.');
      }
      const result = await client.query<{
        unit_of_measure: string;
        base_units_per_unit: string;
      }>(`
        INSERT INTO ${this.schema}.product_unit_conversions (
          business_id, product_id, unit_of_measure, base_units_per_unit, updated_by, updated_at
        ) VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (business_id, product_id, unit_of_measure)
        DO UPDATE SET base_units_per_unit = EXCLUDED.base_units_per_unit,
                      updated_by = EXCLUDED.updated_by,
                      updated_at = now()
        RETURNING unit_of_measure, base_units_per_unit
      `, [
        command.businessId,
        command.productId,
        command.unitOfMeasure,
        command.baseUnitsPerUnit.toString(),
        command.actorId
      ]);
      const row = result.rows[0];
      if (!row) throw new Error('PostgreSQL did not return the saved product unit conversion.');
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.unit_conversion_updated', command.productId);
      return {
        productId: command.productId,
        unitOfMeasure: row.unit_of_measure,
        baseUnitsPerUnit: toQuantity(row.base_units_per_unit)
      };
    });
  }

  async startInventoryCount(command: StartInventoryCountCommand): Promise<InventoryCountRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    const fingerprint = this.fingerprint({
      businessId: command.businessId,
      branchId: command.branchId,
      actorId: command.actorId
    });
    return this.withTransaction(async client => {
      const id = randomUUID();
      const inserted = await client.query<CountRow>(`
        INSERT INTO ${this.schema}.inventory_counts (
          id, business_id, branch_id, status, idempotency_key, request_fingerprint, started_by
        ) VALUES ($1, $2, $3, 'open', $4, $5, $6)
        ON CONFLICT (business_id, branch_id, idempotency_key) DO NOTHING
        RETURNING id, business_id, branch_id, status, idempotency_key, started_by,
                  reconciled_by, reconciled_at, submitted_by, submitted_at,
                  approved_by, approved_at, reversed_by, reversed_at,
                  cancelled_by, cancelled_at, started_at
      `, [id, command.businessId, command.branchId, command.idempotencyKey, fingerprint, command.actorId]);
      let count = inserted.rows[0];
      if (!count) {
        const existing = await client.query<CountRow & { request_fingerprint: string }>(`
          SELECT id, business_id, branch_id, status, idempotency_key, started_by,
                 reconciled_by, reconciled_at, submitted_by, submitted_at,
                 approved_by, approved_at, reversed_by, reversed_at,
                 cancelled_by, cancelled_at, started_at, request_fingerprint
          FROM ${this.schema}.inventory_counts
          WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
        `, [command.businessId, command.branchId, command.idempotencyKey]);
        const row = existing.rows[0];
        if (!row) throw new Error('The inventory count idempotency record could not be read.');
        if (row.request_fingerprint.trim() !== fingerprint) throw new IdempotencyConflictError();
        count = row;
      } else {
        await client.query(`
          INSERT INTO ${this.schema}.inventory_count_lines (
            business_id, branch_id, count_id, product_id, expected_on_hand
          )
          SELECT p.business_id, $2, $3, p.id, COALESCE(b.on_hand, 0)
          FROM ${this.schema}.products p
          LEFT JOIN ${this.schema}.inventory_balances b
            ON b.business_id = p.business_id AND b.branch_id = $2 AND b.product_id = p.id
          WHERE p.business_id = $1 AND p.active
        `, [command.businessId, command.branchId, id]);
        await this.writeAudit(client, command.branchId, command.actorId, 'inventory.count_started', id);
      }
      return this.getCount(client, count);
    });
  }

  async listInventoryCounts(businessId: string, branchId: string): Promise<InventoryCountRecord[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const result = await client.query<CountRow>(`
        SELECT id, business_id, branch_id, status, idempotency_key, started_by,
               reconciled_by, reconciled_at, submitted_by, submitted_at,
               approved_by, approved_at, reversed_by, reversed_at,
               cancelled_by, cancelled_at, started_at
        FROM ${this.schema}.inventory_counts
        WHERE business_id = $1 AND branch_id = $2
        ORDER BY started_at DESC
        LIMIT 100
      `, [businessId, branchId]);
      const counts: InventoryCountRecord[] = [];
      for (const row of result.rows) counts.push(await this.getCount(client, row));
      return counts;
    });
  }

  async recordInventoryCountLine(command: Parameters<InventoryControlsRepository['recordInventoryCountLine']>[0]): Promise<InventoryCountRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      const count = await client.query<CountRow>(`
        SELECT id, business_id, branch_id, status, idempotency_key, started_by,
               reconciled_by, reconciled_at, submitted_by, submitted_at,
               approved_by, approved_at, reversed_by, reversed_at,
               cancelled_by, cancelled_at, started_at
        FROM ${this.schema}.inventory_counts
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.countId]);
      const row = count.rows[0];
      if (!row) throw new InventoryCountNotFoundError();
      if (row.status !== 'open') throw new InventoryCountStateError();
      await this.assertProductPrecision(client, command.productId, command.countedOnHand);
      const updated = await client.query(`
        UPDATE ${this.schema}.inventory_count_lines
        SET counted_on_hand = $4
        WHERE business_id = $1 AND branch_id = $2 AND count_id = $3 AND product_id = $5
      `, [
        command.businessId, command.branchId, command.countId,
        command.countedOnHand.toString(), command.productId
      ]);
      if (updated.rowCount !== 1) throw new InventoryProductNotFoundError();
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.count_line_recorded', command.countId);
      return this.getCount(client, row);
    });
  }

  async submitInventoryCount(command: InventoryCountActionCommand): Promise<InventoryCountRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      const result = await client.query<CountRow>(`
        SELECT id, business_id, branch_id, status, idempotency_key, started_by,
               reconciled_by, reconciled_at, submitted_by, submitted_at,
               approved_by, approved_at, reversed_by, reversed_at,
               cancelled_by, cancelled_at, started_at
        FROM ${this.schema}.inventory_counts
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.countId]);
      const count = result.rows[0];
      if (!count) throw new InventoryCountNotFoundError();
      if (count.status === 'submitted' || count.status === 'approved') return this.getCount(client, count);
      if (count.status !== 'open') throw new InventoryCountStateError();
      const incomplete = await client.query(`
        SELECT 1 FROM ${this.schema}.inventory_count_lines
        WHERE business_id = $1 AND branch_id = $2 AND count_id = $3
          AND counted_on_hand IS NULL
        LIMIT 1
      `, [command.businessId, command.branchId, command.countId]);
      if (incomplete.rowCount) {
        throw new InventoryCountStateError('Record a physical count for every product before submission.');
      }
      await client.query(`
        UPDATE ${this.schema}.inventory_counts
        SET status = 'submitted', submitted_by = $4, submitted_at = now()
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, command.countId, command.actorId]);
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.count_submitted', command.countId);
      return this.getCount(client, {
        ...count,
        status: 'submitted',
        submitted_by: command.actorId,
        submitted_at: new Date()
      });
    });
  }

  async approveInventoryCount(command: InventoryCountActionCommand): Promise<InventoryCountRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    if (!await this.authorization.hasPermission(
      this.user, command.branchId, 'inventory:approve', this.transactionClient
    )) {
      throw new InventoryCountApprovalError();
    }
    return this.withTransaction(async client => {
      const result = await client.query<CountRow>(`
        SELECT id, business_id, branch_id, status, idempotency_key, started_by,
               reconciled_by, reconciled_at, submitted_by, submitted_at,
               approved_by, approved_at, reversed_by, reversed_at,
               cancelled_by, cancelled_at, started_at
        FROM ${this.schema}.inventory_counts
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.countId]);
      const count = result.rows[0];
      if (!count) throw new InventoryCountNotFoundError();
      if (count.status === 'approved') return this.getCount(client, count);
      if (count.status !== 'submitted') {
        throw new InventoryCountStateError('Only a submitted inventory count can be approved.');
      }
      await client.query(`
        UPDATE ${this.schema}.inventory_counts
        SET status = 'approved', approved_by = $4, approved_at = now()
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, command.countId, command.actorId]);
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.count_approved', command.countId);
      return this.getCount(client, {
        ...count,
        status: 'approved',
        approved_by: command.actorId,
        approved_at: new Date()
      });
    });
  }

  async reconcileInventoryCount(command: {
    businessId: string;
    branchId: string;
    countId: string;
    actorId: string;
  }): Promise<InventoryCountRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      const countResult = await client.query<CountRow>(`
        SELECT id, business_id, branch_id, status, idempotency_key, started_by,
               reconciled_by, reconciled_at, submitted_by, submitted_at,
               approved_by, approved_at, reversed_by, reversed_at,
               cancelled_by, cancelled_at, started_at
        FROM ${this.schema}.inventory_counts
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.countId]);
      const count = countResult.rows[0];
      if (!count) throw new InventoryCountNotFoundError();
      if (count.status === 'reconciled') return this.getCount(client, count);
      if (count.status !== 'approved') {
        throw new InventoryCountStateError('An inventory count must be approved before reconciliation.');
      }

      const lines = await client.query<{
        product_id: string;
        product_name: string;
        expected_on_hand: string;
        counted_on_hand: string | null;
      }>(`
        SELECT l.product_id, p.name AS product_name, l.expected_on_hand, l.counted_on_hand
        FROM ${this.schema}.inventory_count_lines l
        JOIN ${this.schema}.products p
          ON p.business_id = l.business_id AND p.id = l.product_id
        WHERE l.business_id = $1 AND l.branch_id = $2 AND l.count_id = $3
        ORDER BY l.product_id
        FOR UPDATE OF l
      `, [command.businessId, command.branchId, command.countId]);
      if (lines.rows.some(line => line.counted_on_hand === null)) {
        throw new InventoryCountStateError('Record a physical count for every product before reconciliation.');
      }

      const movements: StockMovement[] = [];
      for (const line of lines.rows) {
        const expected = toQuantity(line.expected_on_hand);
        const counted = toQuantity(line.counted_on_hand ?? '0');
        const delta = Number((counted - expected).toFixed(3));
        if (delta !== 0) {
          let balance: number;
          try {
            balance = await this.applyBalanceDelta(client, line.product_id, delta);
          } catch (error) {
            if (error instanceof InsufficientStockError) throw new InventoryReconciliationError();
            throw error;
          }
          const movement = await this.insertMovement(client, {
            productId: line.product_id,
            quantityDelta: delta,
            reason: 'Inventory count reconciliation',
            type: 'count_reconciliation',
            sourceDocumentId: command.countId,
            actorId: command.actorId,
            idempotencyKey: `count:${command.countId}:${line.product_id}`,
            balanceAfter: balance
          });
          movements.push(movement);
        } else {
          await client.query(`
            SELECT 1 FROM ${this.schema}.inventory_balances
            WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
            FOR UPDATE
          `, [command.businessId, command.branchId, line.product_id]);
        }
        await client.query(`
          UPDATE ${this.schema}.inventory_count_lines
          SET applied_delta = $4
          WHERE business_id = $1 AND branch_id = $2 AND count_id = $3 AND product_id = $5
        `, [
          command.businessId, command.branchId, command.countId, delta.toString(), line.product_id
        ]);
      }
      await client.query(`
        UPDATE ${this.schema}.inventory_counts
        SET status = 'reconciled', reconciled_by = $4, reconciled_at = now()
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, command.countId, command.actorId]);
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.count_reconciled', command.countId);
      return this.getCount(client, { ...count, status: 'reconciled', reconciled_by: command.actorId, reconciled_at: new Date() });
    });
  }

  async cancelInventoryCount(command: InventoryCountActionCommand): Promise<InventoryCountRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      const result = await client.query<CountRow>(`
        SELECT id, business_id, branch_id, status, idempotency_key, started_by,
               reconciled_by, reconciled_at, submitted_by, submitted_at,
               approved_by, approved_at, reversed_by, reversed_at,
               cancelled_by, cancelled_at, started_at
        FROM ${this.schema}.inventory_counts
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.countId]);
      const count = result.rows[0];
      if (!count) throw new InventoryCountNotFoundError();
      if (count.status === 'cancelled') return this.getCount(client, count);
      if (!['open', 'submitted', 'approved'].includes(count.status)) {
        throw new InventoryCountStateError('A count can only be cancelled before reconciliation.');
      }
      const updated = await client.query(`
        UPDATE ${this.schema}.inventory_counts
        SET status = 'cancelled', cancelled_by = $4, cancelled_at = now()
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, command.countId, command.actorId]);
      if (updated.rowCount !== 1) throw new InventoryCountStateError();
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.count_cancelled', command.countId);
      return this.getCount(client, {
        ...count,
        status: 'cancelled',
        cancelled_by: command.actorId,
        cancelled_at: new Date()
      });
    });
  }

  async reverseInventoryCount(command: InventoryCountActionCommand): Promise<InventoryCountRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      const result = await client.query<CountRow>(`
        SELECT id, business_id, branch_id, status, idempotency_key, started_by,
               reconciled_by, reconciled_at, submitted_by, submitted_at,
               approved_by, approved_at, reversed_by, reversed_at,
               cancelled_by, cancelled_at, started_at
        FROM ${this.schema}.inventory_counts
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.countId]);
      const count = result.rows[0];
      if (!count) throw new InventoryCountNotFoundError();
      if (count.status === 'reversed') return this.getCount(client, count);
      if (count.status !== 'reconciled') {
        throw new InventoryCountStateError('Only a reconciled count can be reversed.');
      }

      const lines = await client.query<{
        product_id: string;
        applied_delta: string;
      }>(`
        SELECT product_id, applied_delta
        FROM ${this.schema}.inventory_count_lines
        WHERE business_id = $1 AND branch_id = $2 AND count_id = $3
        ORDER BY product_id
        FOR UPDATE
      `, [command.businessId, command.branchId, command.countId]);
      for (const line of lines.rows) {
        const appliedDelta = toQuantity(line.applied_delta);
        if (appliedDelta === 0) continue;
        const balance = await this.applyBalanceDelta(client, line.product_id, -appliedDelta)
          .catch(error => {
            if (error instanceof InsufficientStockError) throw new InventoryReconciliationError();
            throw error;
          });
        await this.insertMovement(client, {
          productId: line.product_id,
          quantityDelta: -appliedDelta,
          reason: 'Inventory count reversal',
          type: 'count_reconciliation',
          sourceDocumentId: command.countId,
          actorId: command.actorId,
          idempotencyKey: `count-reversal:${command.countId}:${line.product_id}`,
          balanceAfter: balance
        });
      }
      await client.query(`
        UPDATE ${this.schema}.inventory_counts
        SET status = 'reversed', reversed_by = $4, reversed_at = now()
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, command.countId, command.actorId]);
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.count_reversed', command.countId);
      return this.getCount(client, {
        ...count,
        status: 'reversed',
        reversed_by: command.actorId,
        reversed_at: new Date()
      });
    });
  }

  async listPurchaseOrders(businessId: string, branchId: string): Promise<PurchaseOrder[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const result = await client.query<PurchaseOrderRow>(`
        SELECT order_record.id, order_record.business_id, order_record.branch_id,
               order_record.order_number, order_record.supplier_id, order_record.supplier_name,
               order_record.currency, order_record.status, order_record.total_cost_minor,
               order_record.created_by, order_record.approved_by, order_record.approved_at,
               order_record.cancelled_by, order_record.cancelled_at,
               order_record.expected_delivery_date, order_record.discount_minor,
               order_record.tax_minor, order_record.tax_configuration,
               order_record.created_at, order_record.updated_at,
               COALESCE(jsonb_agg(jsonb_build_object(
                 'product_id', line.product_id,
                 'product_name', line.product_name,
                 'quantity', line.quantity,
                 'received_quantity', line.received_quantity,
                 'unit_cost_minor', line.unit_cost_minor,
                 'line_total_minor', line.line_total_minor,
                 'unit_of_measure', line.unit_of_measure,
                 'base_units_per_unit', line.base_units_per_unit
               ) ORDER BY line.product_id) FILTER (WHERE line.product_id IS NOT NULL), '[]'::jsonb) AS lines
        FROM ${this.schema}.purchase_orders order_record
        LEFT JOIN ${this.schema}.purchase_order_lines line
          ON line.business_id = order_record.business_id
         AND line.branch_id = order_record.branch_id
         AND line.purchase_order_id = order_record.id
         AND NOT line.removed
        WHERE order_record.business_id = $1 AND order_record.branch_id = $2
        GROUP BY order_record.id
        ORDER BY order_record.created_at DESC
        LIMIT 200
      `, [businessId, branchId]);
      return result.rows.map(toPurchaseOrder);
    });
  }

  async createPurchaseOrder(command: Parameters<InventoryRepository['createPurchaseOrder']>[0]): Promise<PurchaseOrder> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      const fingerprint = this.fingerprint({
        supplierId: command.supplierId,
        currency: command.currency,
        expectedDeliveryDate: command.expectedDeliveryDate ?? null,
        discountMinor: command.discountMinor ?? 0,
        taxMinor: command.taxMinor ?? 0,
        taxConfiguration: command.taxConfiguration ?? {},
        lines: [...command.lines]
          .map(line => ({
            productId: line.productId,
            quantity: line.quantity,
            unitOfMeasure: line.unitOfMeasure ?? null,
            unitCostMinor: line.unitCostMinor
          }))
          .sort((a, b) => a.productId.localeCompare(b.productId))
      });
      const existing = await client.query<{ id: string; idempotency_fingerprint: string }>(`
        SELECT id, idempotency_fingerprint
        FROM ${this.schema}.purchase_orders
        WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      if (existing.rows[0]) {
        if (existing.rows[0].idempotency_fingerprint !== fingerprint) {
          throw new IdempotencyConflictError();
        }
        return this.getPurchaseOrder(client, command.businessId, command.branchId, existing.rows[0].id);
      }

      const supplier = await client.query<{ id: string; name: string }>(`
        SELECT id, name FROM ${this.schema}.parties
        WHERE business_id = $1 AND id = $2 AND kind = 'supplier' AND active
      `, [command.businessId, command.supplierId]);
      const supplierRow = supplier.rows[0];
      if (!supplierRow) throw new SupplierNotFoundError();

      const lines: Array<{
        product: ProductRow;
        quantity: number;
        unitOfMeasure: string;
        baseUnitsPerUnit: number;
        unitCostMinor: number;
        lineTotalMinor: number;
      }> = [];
      let totalCostMinor = 0;
      for (const line of command.lines) {
        const product = await this.assertProductPrecision(client, line.productId, 0);
        const unit = await this.resolveUnitConversion(client, product, line.unitOfMeasure);
        await this.assertProductPrecision(
          client,
          line.productId,
          convertQuantityToBase(line.quantity, unit.baseUnitsPerUnit)
        );
        const lineTotalMinor = calculateLineTotalMinor(line.quantity, line.unitCostMinor);
        totalCostMinor = assertSafeInteger(totalCostMinor + lineTotalMinor, 'purchase order total');
        lines.push({
          product,
          quantity: line.quantity,
          unitOfMeasure: unit.unitOfMeasure,
          baseUnitsPerUnit: unit.baseUnitsPerUnit,
          unitCostMinor: line.unitCostMinor,
          lineTotalMinor
        });
      }

      const id = randomUUID();
      const inserted = await client.query<{ id: string }>(`
        INSERT INTO ${this.schema}.purchase_orders (
          id, business_id, branch_id, order_number, supplier_id, supplier_name,
          currency, status, total_cost_minor, created_by,
          expected_delivery_date, discount_minor, tax_minor, tax_configuration,
          idempotency_key, idempotency_fingerprint
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $9, $10, $11, $12, $13::jsonb, $14, $15)
        ON CONFLICT (business_id, branch_id, idempotency_key) DO NOTHING
        RETURNING id
      `, [
        id, command.businessId, command.branchId, `PO-${id.slice(0, 8).toUpperCase()}`,
        supplierRow.id, supplierRow.name, command.currency, totalCostMinor, command.actorId,
        command.expectedDeliveryDate ?? null,
        command.discountMinor ?? 0,
        command.taxMinor ?? 0,
        JSON.stringify(command.taxConfiguration ?? {}),
        command.idempotencyKey,
        fingerprint
      ]);
      if (!inserted.rows[0]) {
        const concurrent = await client.query<{ id: string; idempotency_fingerprint: string }>(`
          SELECT id, idempotency_fingerprint
          FROM ${this.schema}.purchase_orders
          WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
        `, [command.businessId, command.branchId, command.idempotencyKey]);
        if (!concurrent.rows[0] || concurrent.rows[0].idempotency_fingerprint !== fingerprint) {
          throw new IdempotencyConflictError();
        }
        return this.getPurchaseOrder(client, command.businessId, command.branchId, concurrent.rows[0].id);
      }
      for (const line of lines) {
        await client.query(`
          INSERT INTO ${this.schema}.purchase_order_lines (
            business_id, branch_id, purchase_order_id, product_id, product_name,
            quantity, received_quantity, unit_cost_minor, line_total_minor,
            unit_of_measure, base_units_per_unit
          ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, $9, $10)
        `, [
          command.businessId, command.branchId, id, line.product.id, line.product.name,
          line.quantity.toString(), line.unitCostMinor, line.lineTotalMinor,
          line.unitOfMeasure, line.baseUnitsPerUnit.toString()
        ]);
      }
      await this.writeAudit(client, command.branchId, command.actorId, 'purchasing.purchase_order_created', id);
      return this.getPurchaseOrder(client, command.businessId, command.branchId, id);
    });
  }

  async updatePurchaseOrder(command: UpdatePurchaseOrderCommand): Promise<PurchaseOrder> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      const orderResult = await client.query<PurchaseOrderRow>(`
        SELECT id, business_id, branch_id, supplier_id, status
        FROM ${this.schema}.purchase_orders
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.purchaseOrderId]);
      const order = orderResult.rows[0];
      if (!order) throw new PurchaseOrderNotFoundError();
      if (order.status !== 'draft') {
        throw new PurchaseOrderStateError('Only a draft purchase order can be edited.');
      }

      const supplier = await client.query<{ id: string; name: string }>(`
        SELECT id, name FROM ${this.schema}.parties
        WHERE business_id = $1 AND id = $2 AND kind = 'supplier' AND active
      `, [command.businessId, command.supplierId]);
      const supplierRow = supplier.rows[0];
      if (!supplierRow) throw new SupplierNotFoundError();

      const prepared: Array<{
        product: ProductRow;
        quantity: number;
        unitOfMeasure: string;
        baseUnitsPerUnit: number;
        unitCostMinor: number;
        lineTotalMinor: number;
      }> = [];
      let totalCostMinor = 0;
      for (const line of command.lines) {
        const product = await this.assertProductPrecision(client, line.productId, 0);
        const unit = await this.resolveUnitConversion(client, product, line.unitOfMeasure);
        await this.assertProductPrecision(
          client,
          line.productId,
          convertQuantityToBase(line.quantity, unit.baseUnitsPerUnit)
        );
        const lineTotalMinor = calculateLineTotalMinor(line.quantity, line.unitCostMinor);
        totalCostMinor = assertSafeInteger(totalCostMinor + lineTotalMinor, 'purchase order total');
        prepared.push({
          product,
          quantity: line.quantity,
          unitOfMeasure: unit.unitOfMeasure,
          baseUnitsPerUnit: unit.baseUnitsPerUnit,
          unitCostMinor: line.unitCostMinor,
          lineTotalMinor
        });
      }

      await client.query(`
        UPDATE ${this.schema}.purchase_order_lines
        SET removed = true
        WHERE business_id = $1 AND branch_id = $2 AND purchase_order_id = $3
      `, [command.businessId, command.branchId, command.purchaseOrderId]);
      for (const line of prepared) {
        await client.query(`
          INSERT INTO ${this.schema}.purchase_order_lines (
            business_id, branch_id, purchase_order_id, product_id, product_name,
            quantity, received_quantity, unit_cost_minor, line_total_minor,
            unit_of_measure, base_units_per_unit, removed
          ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, $9, $10, false)
          ON CONFLICT (business_id, purchase_order_id, product_id)
          DO UPDATE SET product_name = EXCLUDED.product_name,
                        quantity = EXCLUDED.quantity,
                        received_quantity = 0,
                        unit_cost_minor = EXCLUDED.unit_cost_minor,
                        line_total_minor = EXCLUDED.line_total_minor,
                        unit_of_measure = EXCLUDED.unit_of_measure,
                        base_units_per_unit = EXCLUDED.base_units_per_unit,
                        removed = false
        `, [
          command.businessId, command.branchId, command.purchaseOrderId,
          line.product.id, line.product.name, line.quantity.toString(),
          line.unitCostMinor, line.lineTotalMinor, line.unitOfMeasure,
          line.baseUnitsPerUnit.toString()
        ]);
      }
      await client.query(`
        UPDATE ${this.schema}.purchase_orders
        SET supplier_id = $4, supplier_name = $5, currency = $6,
            total_cost_minor = $7,
            expected_delivery_date = $8,
            discount_minor = $9,
            tax_minor = $10,
            tax_configuration = $11::jsonb,
            updated_at = now(), version = version + 1
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [
        command.businessId, command.branchId, command.purchaseOrderId,
        supplierRow.id, supplierRow.name, command.currency, totalCostMinor,
        command.expectedDeliveryDate ?? null,
        command.discountMinor ?? 0,
        command.taxMinor ?? 0,
        JSON.stringify(command.taxConfiguration ?? {})
      ]);
      await this.writeAudit(client, command.branchId, command.actorId, 'purchasing.purchase_order_updated', command.purchaseOrderId);
      return this.getPurchaseOrder(client, command.businessId, command.branchId, command.purchaseOrderId);
    });
  }

  async cancelPurchaseOrder(command: CancelPurchaseOrderCommand): Promise<PurchaseOrder> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      const result = await client.query(`
        UPDATE ${this.schema}.purchase_orders
        SET status = 'cancelled', cancelled_by = $4, cancelled_at = now(),
            updated_at = now(), version = version + 1
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
          AND status IN ('draft', 'approved')
      `, [command.businessId, command.branchId, command.purchaseOrderId, command.actorId]);
      if (result.rowCount !== 1) {
        const existing = await client.query<{ status: PurchaseOrderStatus }>(`
          SELECT status FROM ${this.schema}.purchase_orders
          WHERE business_id = $1 AND branch_id = $2 AND id = $3
        `, [command.businessId, command.branchId, command.purchaseOrderId]);
        if (!existing.rows[0]) throw new PurchaseOrderNotFoundError();
        throw new PurchaseOrderStateError('A purchase order can only be cancelled before any goods are received.');
      }
      await this.writeAudit(client, command.branchId, command.actorId, 'purchasing.purchase_order_cancelled', command.purchaseOrderId);
      return this.getPurchaseOrder(client, command.businessId, command.branchId, command.purchaseOrderId);
    });
  }

  async approvePurchaseOrder(command: Parameters<InventoryRepository['approvePurchaseOrder']>[0]): Promise<PurchaseOrder> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      const updated = await client.query(`
        UPDATE ${this.schema}.purchase_orders
        SET status = 'approved', approved_by = $4, approved_at = now(),
            updated_at = now(), version = version + 1
        WHERE business_id = $1 AND branch_id = $2 AND id = $3 AND status = 'draft'
      `, [command.businessId, command.branchId, command.purchaseOrderId, command.actorId]);
      if (updated.rowCount !== 1) {
        const existing = await client.query(`SELECT 1 FROM ${this.schema}.purchase_orders
          WHERE business_id = $1 AND branch_id = $2 AND id = $3`,
        [command.businessId, command.branchId, command.purchaseOrderId]);
        if (!existing.rowCount) throw new PurchaseOrderNotFoundError();
        throw new PurchaseOrderStateError();
      }
      await this.writeAudit(client, command.branchId, command.actorId, 'purchasing.purchase_order_approved', command.purchaseOrderId);
      return this.getPurchaseOrder(client, command.businessId, command.branchId, command.purchaseOrderId);
    });
  }

  async approvePurchaseOrderOverReceipt(
    command: ApprovePurchaseOrderOverReceiptCommand
  ): Promise<{ purchaseOrder: PurchaseOrder; approvals: PurchaseOrderOverReceiptApproval[] }> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    if (!await this.authorization.hasPermission(
      this.user, command.branchId, 'purchasing:approve', this.transactionClient
    )) {
      throw new PurchaseOrderStateError('Only an owner or branch manager can approve over-receipt quantities.');
    }
    const fingerprint = this.fingerprint({
      businessId: command.businessId,
      branchId: command.branchId,
      purchaseOrderId: command.purchaseOrderId,
      reason: command.reason,
      actorId: command.actorId,
      lines: [...command.lines].sort((a, b) => a.productId.localeCompare(b.productId))
    });
    return this.withTransaction(async client => {
      const orderResult = await client.query<{ status: PurchaseOrderStatus }>(`
        SELECT status
        FROM ${this.schema}.purchase_orders
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.purchaseOrderId]);
      const order = orderResult.rows[0];
      if (!order) throw new PurchaseOrderNotFoundError();
      if (!['approved', 'partially_received'].includes(order.status)) {
        throw new PurchaseOrderStateError('Over-receipt can only be approved for an approved purchase order.');
      }

      const existing = await client.query<{
        id: string;
        purchase_order_id: string;
        product_id: string;
        additional_quantity: string;
        reason: string;
        actor_id: string;
        idempotency_key: string;
        request_fingerprint: string;
        created_at: Date | string;
      }>(`
        SELECT id, purchase_order_id, product_id, additional_quantity::text,
               reason, actor_id, idempotency_key, request_fingerprint, created_at
        FROM ${this.schema}.purchase_order_over_receipt_approvals
        WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
        ORDER BY product_id
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      if (existing.rows.length > 0) {
        if (existing.rows.some(row => row.request_fingerprint.trim() !== fingerprint)) {
          throw new IdempotencyConflictError();
        }
        return {
          purchaseOrder: await this.getPurchaseOrder(
            client, command.businessId, command.branchId, command.purchaseOrderId
          ),
          approvals: existing.rows.map(row => ({
            id: row.id,
            purchaseOrderId: row.purchase_order_id,
            productId: row.product_id,
            additionalQuantity: toQuantity(row.additional_quantity),
            reason: row.reason,
            actorId: row.actor_id,
            idempotencyKey: row.idempotency_key,
            createdAt: toIsoString(row.created_at)
          }))
        };
      }

      const lineResult = await client.query<{
        product_id: string;
        base_units_per_unit: string;
      }>(`
        SELECT product_id, base_units_per_unit
        FROM ${this.schema}.purchase_order_lines
        WHERE business_id = $1 AND branch_id = $2 AND purchase_order_id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.purchaseOrderId]);
      const orderLines = new Map(lineResult.rows.map(line => [line.product_id, line]));
      const approvals: PurchaseOrderOverReceiptApproval[] = [];
      for (const line of command.lines) {
        const orderLine = orderLines.get(line.productId);
        if (!orderLine) throw new PurchaseOrderLineMismatchError();
        const baseQuantity = convertQuantityToBase(
          line.additionalQuantity,
          toQuantity(orderLine.base_units_per_unit)
        );
        await this.assertProductPrecision(client, line.productId, baseQuantity);
        const id = randomUUID();
        const inserted = await client.query<{ created_at: Date | string }>(`
          INSERT INTO ${this.schema}.purchase_order_over_receipt_approvals (
            id, business_id, branch_id, purchase_order_id, product_id,
            additional_quantity, reason, idempotency_key, request_fingerprint,
            actor_id, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
          RETURNING created_at
        `, [
          id, command.businessId, command.branchId, command.purchaseOrderId,
          line.productId, line.additionalQuantity.toFixed(3), command.reason,
          command.idempotencyKey, fingerprint, command.actorId
        ]);
        const saved = inserted.rows[0];
        if (!saved) throw new Error('PostgreSQL did not return the over-receipt approval.');
        approvals.push({
          id,
          purchaseOrderId: command.purchaseOrderId,
          productId: line.productId,
          additionalQuantity: line.additionalQuantity,
          reason: command.reason,
          actorId: command.actorId,
          idempotencyKey: command.idempotencyKey,
          createdAt: toIsoString(saved.created_at)
        });
      }
      await this.writeAudit(
        client,
        command.branchId,
        command.actorId,
        'purchasing.purchase_order_over_receipt_approved',
        command.purchaseOrderId
      );
      return {
        purchaseOrder: await this.getPurchaseOrder(
          client, command.businessId, command.branchId, command.purchaseOrderId
        ),
        approvals
      };
    });
  }

  async listSupplierReturns(businessId: string, branchId: string): Promise<SupplierReturnRecord[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const result = await client.query<SupplierReturnRow>(`
        SELECT r.id, r.business_id, r.branch_id, r.return_number, r.receiving_id,
               r.receiving_document_number, r.supplier_id, r.supplier_name, r.currency,
               r.status, r.reason, r.total_cost_minor, r.actor_id, r.idempotency_key, r.created_at,
               r.approval_status, r.approved_by, r.approved_at, r.settlement_status, r.settled_minor,
               COALESCE(jsonb_agg(jsonb_build_object(
                 'product_id', line.product_id,
                 'product_name', line.product_name,
                 'quantity', line.quantity,
                 'unit_cost_minor', line.unit_cost_minor,
                 'line_total_minor', line.line_total_minor
               ) ORDER BY line.product_id) FILTER (WHERE line.product_id IS NOT NULL), '[]'::jsonb) AS lines
        FROM ${this.schema}.supplier_returns r
        LEFT JOIN ${this.schema}.supplier_return_lines line
          ON line.business_id = r.business_id
         AND line.branch_id = r.branch_id
         AND line.supplier_return_id = r.id
        WHERE r.business_id = $1 AND r.branch_id = $2
        GROUP BY r.id
        ORDER BY r.created_at DESC
        LIMIT 200
      `, [businessId, branchId]);
      return result.rows.map(toSupplierReturn);
    });
  }

  async returnGoods(command: Parameters<InventoryRepository['returnGoods']>[0]): Promise<CreateSupplierReturnResult> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    const fingerprint = this.fingerprint({
      businessId: command.businessId,
      branchId: command.branchId,
      receivingId: command.receivingId,
      actorId: command.actorId,
      reason: command.reason,
      lines: [...command.lines].sort((a, b) => a.productId.localeCompare(b.productId))
    });
    try {
      return await this.withTransaction(async client => {
        const duplicate = await this.findSupplierReturnByIdempotency(client, command.idempotencyKey);
        if (duplicate) return this.replaySupplierReturn(client, duplicate, fingerprint);

        const receivingResult = await client.query<{
          id: string;
          document_number: string;
          supplier_id: string;
          supplier_name: string;
          currency: string;
        }>(`
          SELECT id, document_number, supplier_id, supplier_name, currency
          FROM ${this.schema}.receivings
          WHERE business_id = $1 AND branch_id = $2 AND id = $3
          FOR UPDATE
        `, [command.businessId, command.branchId, command.receivingId]);
        const receiving = receivingResult.rows[0];
        if (!receiving) throw new SupplierReturnReceivingNotFoundError();
        await client.query(`
          SELECT id FROM ${this.schema}.parties
          WHERE business_id = $1 AND id = $2 AND kind = 'supplier'
          FOR UPDATE
        `, [command.businessId, receiving.supplier_id]);
        const receivingLines = await client.query<{
          product_id: string;
          product_name: string;
          quantity: string;
          unit_cost_minor: string;
          unit_of_measure: string;
          base_units_per_unit: string;
        }>(`
          SELECT product_id, product_name, quantity, unit_cost_minor,
                 unit_of_measure, base_units_per_unit
          FROM ${this.schema}.receiving_lines
          WHERE business_id = $1 AND branch_id = $2 AND receiving_id = $3
          FOR UPDATE
        `, [command.businessId, command.branchId, command.receivingId]);
        const returnLines: SupplierReturnRecord['lines'] = [];
        const prepared: Array<{
          line: NonNullable<typeof receivingLines.rows>[number];
          quantity: number;
          baseQuantity: number;
          lineTotalMinor: number;
        }> = [];
        let totalCostMinor = 0;
        for (const inputLine of command.lines) {
          const receivingLine = receivingLines.rows.find(candidate => candidate.product_id === inputLine.productId);
          if (!receivingLine) throw new SupplierReturnLineMismatchError();
          const previous = await client.query<{ returned_quantity: string }>(`
            SELECT COALESCE(sum(line.quantity), 0)::text AS returned_quantity
            FROM ${this.schema}.supplier_return_lines line
            JOIN ${this.schema}.supplier_returns record
              ON record.business_id = line.business_id
             AND record.branch_id = line.branch_id
             AND record.id = line.supplier_return_id
            WHERE record.business_id = $1 AND record.branch_id = $2
              AND record.receiving_id = $3 AND line.product_id = $4
          `, [command.businessId, command.branchId, command.receivingId, inputLine.productId]);
          const alreadyReturned = toQuantity(previous.rows[0]?.returned_quantity ?? '0');
          if (
            quantityToMilliunits(alreadyReturned) + quantityToMilliunits(inputLine.quantity) >
            quantityToMilliunits(toQuantity(receivingLine.quantity))
          ) {
            throw new SupplierReturnQuantityExceededError();
          }
          const unitCostMinor = Number(receivingLine.unit_cost_minor);
          const lineTotalMinor = calculateLineTotalMinor(inputLine.quantity, unitCostMinor);
          totalCostMinor = assertSafeInteger(totalCostMinor + lineTotalMinor, 'supplier return total');
          const baseQuantity = convertQuantityToBase(
            inputLine.quantity,
            toQuantity(receivingLine.base_units_per_unit)
          );
          await this.assertProductPrecision(client, inputLine.productId, baseQuantity);
          prepared.push({ line: receivingLine, quantity: inputLine.quantity, baseQuantity, lineTotalMinor });
          returnLines.push({
            productId: receivingLine.product_id,
            productName: receivingLine.product_name,
            quantity: inputLine.quantity,
            unitCostMinor,
            lineTotalMinor
          });
        }

        const id = randomUUID();
        const returnNumber = `SR-${id.slice(0, 8).toUpperCase()}`;
        await client.query(`
          INSERT INTO ${this.schema}.supplier_returns (
            id, business_id, branch_id, return_number, receiving_id,
            receiving_document_number, supplier_id, supplier_name, currency,
            status, reason, total_cost_minor, actor_id, idempotency_key, request_fingerprint
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'returned', $10, $11, $12, $13, $14)
        `, [
          id, command.businessId, command.branchId, returnNumber, receiving.id,
          receiving.document_number, receiving.supplier_id, receiving.supplier_name,
          receiving.currency, command.reason, totalCostMinor, command.actorId,
          command.idempotencyKey, fingerprint
        ]);
        const movements: StockMovement[] = [];
        for (const [index, item] of prepared.entries()) {
          const balance = await this.applyBalanceDelta(client, item.line.product_id, -item.baseQuantity)
            .catch(error => {
              if (error instanceof InsufficientStockError) throw new SupplierReturnInsufficientStockError();
              throw error;
            });
          await client.query(`
            INSERT INTO ${this.schema}.supplier_return_lines (
              business_id, branch_id, supplier_return_id, product_id, product_name,
              quantity, unit_cost_minor, line_total_minor, unit_of_measure, base_units_per_unit
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          `, [
            command.businessId, command.branchId, id, item.line.product_id,
            item.line.product_name, item.quantity.toString(), item.line.unit_cost_minor,
            item.lineTotalMinor, item.line.unit_of_measure, item.line.base_units_per_unit
          ]);
          movements.push(await this.insertMovement(client, {
            productId: item.line.product_id,
            quantityDelta: -item.baseQuantity,
            reason: `Supplier return ${returnNumber}: ${command.reason}`,
            type: 'supplier_return',
            sourceDocumentId: id,
            actorId: command.actorId,
            idempotencyKey: `${command.idempotencyKey}:${index}`,
            balanceAfter: balance
          }));
        }
        await this.writeAudit(client, command.branchId, command.actorId, 'purchasing.supplier_return_created', id);
        const supplierReturn: SupplierReturnRecord = {
          id,
          businessId: command.businessId,
          branchId: command.branchId,
          returnNumber,
          receivingId: receiving.id,
          receivingDocumentNumber: receiving.document_number,
          supplierId: receiving.supplier_id,
          supplierName: receiving.supplier_name,
          currency: receiving.currency,
          status: 'returned',
          reason: command.reason,
          lines: returnLines,
          totalCostMinor,
          actorId: command.actorId,
          idempotencyKey: command.idempotencyKey,
          createdAt: new Date().toISOString()
        };
        return { supplierReturn, movements };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.withTransaction(async client => {
        const duplicate = await this.findSupplierReturnByIdempotency(client, command.idempotencyKey);
        if (!duplicate) throw error;
        return this.replaySupplierReturn(client, duplicate, fingerprint);
      });
    }
  }

  async listStockTransfers(businessId: string, branchId: string): Promise<StockTransferRecord[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const result = await client.query<StockTransferRow>(`
        SELECT transfer.id, transfer.business_id, transfer.source_branch_id,
               transfer.destination_branch_id, transfer.status, transfer.created_by,
               transfer.idempotency_key, transfer.request_fingerprint, transfer.version,
               transfer.submitted_by, transfer.submitted_at, transfer.approved_by,
               transfer.approved_at, transfer.dispatched_by, transfer.dispatched_at,
               transfer.cancelled_by, transfer.cancelled_at, transfer.cancellation_reason,
               transfer.created_at, transfer.updated_at,
               COALESCE(jsonb_agg(jsonb_build_object(
                 'product_id', line.product_id,
                 'product_name', line.product_name,
                 'quantity', line.quantity,
                 'accepted_quantity', line.accepted_quantity,
                 'rejected_quantity', line.rejected_quantity
               ) ORDER BY line.product_id) FILTER (WHERE line.product_id IS NOT NULL), '[]'::jsonb) AS lines,
               COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                   'id', receipt.id,
                   'transfer_id', receipt.transfer_id,
                   'business_id', receipt.business_id,
                   'source_branch_id', receipt.source_branch_id,
                   'destination_branch_id', receipt.destination_branch_id,
                   'received_by', receipt.received_by,
                   'rejection_reason', receipt.rejection_reason,
                   'idempotency_key', receipt.idempotency_key,
                   'created_at', receipt.created_at,
                   'lines', COALESCE((
                     SELECT jsonb_agg(jsonb_build_object(
                       'product_id', receipt_line.product_id,
                       'accepted_quantity', receipt_line.accepted_quantity,
                       'rejected_quantity', receipt_line.rejected_quantity
                     ) ORDER BY receipt_line.product_id)
                     FROM ${this.schema}.stock_transfer_receipt_lines receipt_line
                     WHERE receipt_line.business_id = receipt.business_id
                       AND receipt_line.receipt_id = receipt.id
                   ), '[]'::jsonb)
                 ) ORDER BY receipt.created_at, receipt.id)
                 FROM ${this.schema}.stock_transfer_receipts receipt
                 WHERE receipt.business_id = transfer.business_id AND receipt.transfer_id = transfer.id
               ), '[]'::jsonb) AS receipts
        FROM ${this.schema}.stock_transfers transfer
        LEFT JOIN ${this.schema}.stock_transfer_lines line
          ON line.business_id = transfer.business_id AND line.transfer_id = transfer.id
        WHERE transfer.business_id = $1
          AND (transfer.source_branch_id = $2 OR transfer.destination_branch_id = $2)
        GROUP BY transfer.id
        ORDER BY transfer.created_at DESC, transfer.id DESC
        LIMIT 200
      `, [businessId, branchId]);
      return result.rows.map(toStockTransfer);
    });
  }

  async createStockTransfer(command: Parameters<InventoryRepository['createStockTransfer']>[0]): Promise<StockTransferResult> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.sourceBranchId);
    this.assertActor(command.actorId);
    if (command.destinationBranchId === command.sourceBranchId) {
      throw new StockTransferBranchMismatchError();
    }
    const fingerprint = this.fingerprint({
      businessId: command.businessId,
      sourceBranchId: command.sourceBranchId,
      destinationBranchId: command.destinationBranchId,
      actorId: command.actorId,
      lines: [...command.lines].sort((a, b) => a.productId.localeCompare(b.productId))
    });
    return this.withTransaction(async client => {
      const existing = await client.query<StockTransferRow>(`
        SELECT transfer.id, transfer.business_id, transfer.source_branch_id,
               transfer.destination_branch_id, transfer.status, transfer.created_by,
               transfer.idempotency_key, transfer.request_fingerprint, transfer.version,
               transfer.submitted_by, transfer.submitted_at, transfer.approved_by,
               transfer.approved_at, transfer.dispatched_by, transfer.dispatched_at,
               transfer.cancelled_by, transfer.cancelled_at, transfer.cancellation_reason,
               transfer.created_at, transfer.updated_at
        FROM ${this.schema}.stock_transfers transfer
        WHERE transfer.business_id = $1 AND transfer.source_branch_id = $2
          AND transfer.idempotency_key = $3
        FOR UPDATE
      `, [command.businessId, command.sourceBranchId, command.idempotencyKey]);
      if (existing.rows[0]) {
        if (existing.rows[0].request_fingerprint !== fingerprint) throw new IdempotencyConflictError();
        const row = await this.getStockTransferRow(client, existing.rows[0].id);
        const movements = await this.listStockTransferMovements(client, existing.rows[0].id);
        return { transfer: toStockTransfer(row), movements };
      }

      await client.query(`
        SELECT id FROM ${this.schema}.branches
        WHERE business_id = $1 AND id = $2 AND status = 'active'
      `, [command.businessId, command.destinationBranchId]);
      const destination = await client.query<{ id: string }>(`
        SELECT id FROM ${this.schema}.branches
        WHERE business_id = $1 AND id = $2 AND status = 'active'
      `, [command.businessId, command.destinationBranchId]);
      if (!destination.rows[0]) throw new StockTransferBranchMismatchError();

      const transferId = randomUUID();
      const now = new Date().toISOString();
      await client.query(`
        INSERT INTO ${this.schema}.stock_transfers (
          id, business_id, source_branch_id, destination_branch_id, status,
          created_by, idempotency_key, request_fingerprint, version, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, 1, $8, $8)
      `, [
        transferId, command.businessId, command.sourceBranchId,
        command.destinationBranchId, command.actorId, command.idempotencyKey,
        fingerprint, now
      ]);
      const movements: StockMovement[] = [];
      for (const inputLine of command.lines) {
        const product = await client.query<ProductRow>(`
          SELECT id, name, sku, price_minor, currency, quantity_precision, unit_of_measure
          FROM ${this.schema}.products
          WHERE business_id = $1 AND id = $2 AND active = true
          FOR UPDATE
        `, [command.businessId, inputLine.productId]);
        if (!product.rows[0]) throw new InventoryProductNotFoundError();
        const conversion = await this.resolveUnitConversion(
          client,
          product.rows[0],
          undefined
        );
        const baseQuantity = convertQuantityToBase(inputLine.quantity, conversion.baseUnitsPerUnit);
        await this.assertProductPrecision(client, inputLine.productId, baseQuantity);
        await client.query(`
          INSERT INTO ${this.schema}.stock_transfer_lines (
            business_id, branch_id, transfer_id, product_id, product_name, quantity,
            accepted_quantity, rejected_quantity, unit_of_measure, base_units_per_unit
          ) VALUES ($1, $8, $2, $3, $4, $5, 0, 0, $6, $7)
        `, [
          command.businessId, transferId, inputLine.productId,
          product.rows[0].name, baseQuantity.toString(),
          conversion.unitOfMeasure, conversion.baseUnitsPerUnit,
          command.sourceBranchId
        ]);
      }
      const row = await this.getStockTransferRow(client, transferId);
      await this.writeAudit(
        client,
        command.sourceBranchId,
        command.actorId,
        'inventory.transfer_created',
        transferId
      );
      return { transfer: toStockTransfer(row), movements };
    }).catch(error => {
      if (isUniqueViolation(error)) throw new IdempotencyConflictError();
      throw error;
    });
  }

  async submitStockTransfer(command: { businessId: string; branchId: string; transferId: string; actorId: string }): Promise<StockTransferRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      await this.lockStockTransfer(client, command.businessId, command.transferId);
      const row = await this.getStockTransferRow(client, command.transferId);
      if (row.source_branch_id !== command.branchId) throw new StockTransferBranchMismatchError();
      if (row.status !== 'draft') throw new StockTransferStateError('Only draft stock transfers can be submitted.');
      await client.query(`
        UPDATE ${this.schema}.stock_transfers
        SET status = 'submitted', submitted_by = $4, submitted_at = now(), updated_at = now()
        WHERE business_id = $1 AND id = $2 AND source_branch_id = $3 AND status = 'draft'
      `, [command.businessId, command.transferId, command.branchId, command.actorId]);
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.transfer_submitted', command.transferId);
      return toStockTransfer(await this.getStockTransferRow(client, command.transferId));
    });
  }

  async approveStockTransfer(command: { businessId: string; branchId: string; transferId: string; actorId: string }): Promise<StockTransferRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    if (!await this.authorization.hasPermission(
      this.user, command.branchId, 'inventory:approve', this.transactionClient
    )) {
      throw new StockTransferStateError('Only an owner or branch manager can approve stock transfers.');
    }
    return this.withTransaction(async client => {
      await this.lockStockTransfer(client, command.businessId, command.transferId);
      const row = await this.getStockTransferRow(client, command.transferId);
      if (row.source_branch_id !== command.branchId) throw new StockTransferBranchMismatchError();
      if (row.status !== 'submitted') throw new StockTransferStateError('Only submitted stock transfers can be approved.');
      await client.query(`
        UPDATE ${this.schema}.stock_transfers
        SET status = 'approved', approved_by = $4, approved_at = now(), updated_at = now()
        WHERE business_id = $1 AND id = $2 AND source_branch_id = $3 AND status = 'submitted'
      `, [command.businessId, command.transferId, command.branchId, command.actorId]);
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.transfer_approved', command.transferId);
      return toStockTransfer(await this.getStockTransferRow(client, command.transferId));
    });
  }

  async dispatchStockTransfer(command: { businessId: string; branchId: string; transferId: string; actorId: string }): Promise<StockTransferResult> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      await this.lockStockTransfer(client, command.businessId, command.transferId);
      const row = await this.getStockTransferRow(client, command.transferId);
      if (row.source_branch_id !== command.branchId) throw new StockTransferBranchMismatchError();
      if (row.status !== 'approved') throw new StockTransferStateError('Only approved stock transfers can be dispatched.');
      const lines = await client.query<{
        product_id: string; product_name: string; quantity: string;
      }>(`
        SELECT product_id, product_name, quantity
        FROM ${this.schema}.stock_transfer_lines
        WHERE business_id = $1 AND transfer_id = $2
        ORDER BY product_id
        FOR UPDATE
      `, [command.businessId, command.transferId]);
      const movements: StockMovement[] = [];
      for (const [index, line] of lines.rows.entries()) {
        const quantity = toQuantity(line.quantity);
        const balance = await this.applyBalanceDelta(client, line.product_id, -quantity);
        await client.query(`
          INSERT INTO ${this.schema}.stock_in_transit (
            business_id, branch_id, product_id, quantity, updated_at
          ) VALUES ($1, $2, $3, $4, now())
          ON CONFLICT (business_id, branch_id, product_id)
          DO UPDATE SET quantity = stock_in_transit.quantity + EXCLUDED.quantity,
                        updated_at = now()
        `, [command.businessId, command.branchId, line.product_id, quantity.toFixed(3)]);
        movements.push(await this.insertMovement(client, {
          productId: line.product_id,
          quantityDelta: -quantity,
          reason: `Stock transfer ${row.id} dispatched to ${row.destination_branch_id}`,
          type: 'transfer_dispatch',
          sourceDocumentId: row.id,
          actorId: command.actorId,
          idempotencyKey: `transfer-dispatch:${row.id}:${index}`,
          balanceAfter: balance,
          branchId: command.branchId
        }));
      }
      await client.query(`
        UPDATE ${this.schema}.stock_transfers
        SET status = 'dispatched', dispatched_by = $4, dispatched_at = now(), updated_at = now()
        WHERE business_id = $1 AND id = $2 AND source_branch_id = $3 AND status = 'approved'
      `, [command.businessId, row.id, command.branchId, command.actorId]);
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.transfer_dispatched', row.id);
      return { transfer: toStockTransfer(await this.getStockTransferRow(client, row.id)), movements };
    });
  }

  async cancelStockTransfer(command: { businessId: string; branchId: string; transferId: string; actorId: string; reason: string }): Promise<StockTransferRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    return this.withTransaction(async client => {
      await this.lockStockTransfer(client, command.businessId, command.transferId);
      const row = await this.getStockTransferRow(client, command.transferId);
      if (row.source_branch_id !== command.branchId) throw new StockTransferBranchMismatchError();
      if (!['draft', 'submitted', 'approved'].includes(row.status)) {
        throw new StockTransferStateError('Only un-dispatched stock transfers can be cancelled.');
      }
      await client.query(`
        UPDATE ${this.schema}.stock_transfers
        SET status = 'cancelled', cancelled_by = $4, cancelled_at = now(),
            cancellation_reason = $5, updated_at = now()
        WHERE business_id = $1 AND id = $2 AND source_branch_id = $3
          AND status IN ('draft', 'submitted', 'approved')
      `, [command.businessId, row.id, command.branchId, command.actorId, command.reason]);
      await this.writeAudit(client, command.branchId, command.actorId, 'inventory.transfer_cancelled', row.id);
      return toStockTransfer(await this.getStockTransferRow(client, row.id));
    });
  }

  async receiveStockTransfer(command: Parameters<InventoryRepository['receiveStockTransfer']>[0]): Promise<StockTransferReceiptResult> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    const fingerprint = this.fingerprint({
      businessId: command.businessId,
      branchId: command.branchId,
      transferId: command.transferId,
      actorId: command.actorId,
      lines: [...command.lines].sort((a, b) => a.productId.localeCompare(b.productId)),
      rejectionReason: command.rejectionReason ?? null
    });
    if (
      command.lines.some(line => line.rejectedQuantity > 0) &&
      !command.rejectionReason?.trim()
    ) {
      throw new StockTransferStateError('A rejection reason is required for rejected quantities.');
    }
    return this.withTransaction(async client => {
      const duplicate = await client.query<{
        id: string;
        received_by: string;
        rejection_reason: string | null;
        created_at: Date | string;
      }>(`
        SELECT id, received_by, rejection_reason, created_at
        FROM ${this.schema}.stock_transfer_receipts
        WHERE business_id = $1 AND destination_branch_id = $2 AND idempotency_key = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      if (duplicate.rows[0]) {
        await this.setBranchContext(client, command.businessId, command.branchId);
        const stored = await client.query<{ request_fingerprint: string }>(`
          SELECT request_fingerprint FROM ${this.schema}.stock_transfer_receipts
          WHERE business_id = $1 AND id = $2
        `, [command.businessId, duplicate.rows[0].id]);
        if (stored.rows[0]?.request_fingerprint !== fingerprint) throw new IdempotencyConflictError();
        const receiptLines = await client.query<{
          product_id: string;
          accepted_quantity: string;
          rejected_quantity: string;
        }>(`
          SELECT product_id, accepted_quantity, rejected_quantity
          FROM ${this.schema}.stock_transfer_receipt_lines
          WHERE business_id = $1 AND receipt_id = $2
          ORDER BY product_id
        `, [command.businessId, duplicate.rows[0].id]);
        const transferRow = await this.getStockTransferRow(client, command.transferId);
        const movements = await this.listStockTransferMovements(client, command.transferId);
        return {
          transfer: toStockTransfer(transferRow),
          receipt: {
            id: duplicate.rows[0].id,
            transferId: command.transferId,
            businessId: command.businessId,
            sourceBranchId: transferRow.source_branch_id,
            destinationBranchId: transferRow.destination_branch_id,
            receivedBy: duplicate.rows[0].received_by,
            lines: receiptLines.rows.map(line => ({
              productId: line.product_id,
              acceptedQuantity: toQuantity(line.accepted_quantity),
              rejectedQuantity: toQuantity(line.rejected_quantity)
            })),
            ...(duplicate.rows[0].rejection_reason
              ? { rejectionReason: duplicate.rows[0].rejection_reason }
              : {}),
            idempotencyKey: command.idempotencyKey,
            createdAt: toIsoString(duplicate.rows[0].created_at)
          },
          movements
        };
      }
      const transfer = await client.query<StockTransferRow>(`
        SELECT transfer.id, transfer.business_id, transfer.source_branch_id,
               transfer.destination_branch_id, transfer.status, transfer.created_by,
               transfer.idempotency_key, transfer.request_fingerprint, transfer.version,
               transfer.submitted_by, transfer.submitted_at, transfer.approved_by,
               transfer.approved_at, transfer.dispatched_by, transfer.dispatched_at,
               transfer.cancelled_by, transfer.cancelled_at, transfer.cancellation_reason,
               transfer.created_at, transfer.updated_at
        FROM ${this.schema}.stock_transfers transfer
        WHERE transfer.business_id = $1 AND transfer.id = $2
        FOR UPDATE
      `, [command.businessId, command.transferId]);
      const row = transfer.rows[0];
      if (!row) throw new StockTransferNotFoundError();
      if (row.destination_branch_id !== command.branchId) throw new StockTransferBranchMismatchError();
      if (!this.user.branchIds.includes(row.source_branch_id)) {
        throw new StockTransferBranchMismatchError();
      }
      if (!['dispatched', 'in_transit', 'partially_received'].includes(row.status)) {
        throw new StockTransferStateError();
      }
      const receiptId = randomUUID();
      const createdAt = new Date().toISOString();
      await client.query(`
        INSERT INTO ${this.schema}.stock_transfer_receipts (
          id, transfer_id, business_id, source_branch_id, destination_branch_id,
          received_by, rejection_reason, idempotency_key, request_fingerprint, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `, [
        receiptId, row.id, command.businessId, row.source_branch_id,
        row.destination_branch_id, command.actorId,
        command.rejectionReason ?? null, command.idempotencyKey, fingerprint, createdAt
      ]);
      const movementList: StockMovement[] = [];
      for (const [index, inputLine] of command.lines.entries()) {
        await this.setBranchContext(client, command.businessId, row.source_branch_id);
        const line = await client.query<{
          product_id: string; product_name: string; quantity: string;
          accepted_quantity: string; rejected_quantity: string;
          unit_of_measure: string; base_units_per_unit: string;
        }>(`
          SELECT product_id, product_name, quantity, accepted_quantity, rejected_quantity,
                 unit_of_measure, base_units_per_unit
          FROM ${this.schema}.stock_transfer_lines
          WHERE business_id = $1 AND transfer_id = $2 AND product_id = $3
          FOR UPDATE
        `, [command.businessId, row.id, inputLine.productId]);
        const transferLine = line.rows[0];
        if (!transferLine) throw new StockTransferLineMismatchError();
        const quantity = quantityToMilliunits(toQuantity(transferLine.quantity));
        const accepted = quantityToMilliunits(toQuantity(transferLine.accepted_quantity));
        const rejected = quantityToMilliunits(toQuantity(transferLine.rejected_quantity));
        const acceptedInput = quantityToMilliunits(inputLine.acceptedQuantity);
        const rejectedInput = quantityToMilliunits(inputLine.rejectedQuantity);
        const accounted = acceptedInput + rejectedInput;
        if (accounted > quantity - accepted - rejected) {
          throw new StockTransferQuantityExceededError();
        }
        const nextAccepted = accepted + acceptedInput;
        const nextRejected = rejected + rejectedInput;
        await client.query(`
          UPDATE ${this.schema}.stock_transfer_lines
          SET accepted_quantity = $4, rejected_quantity = $5
          WHERE business_id = $1 AND transfer_id = $2 AND product_id = $3
        `, [command.businessId, row.id, inputLine.productId,
          formatMilliunits(nextAccepted), formatMilliunits(nextRejected)]);
        await this.setBranchContext(client, command.businessId, row.destination_branch_id);
        await client.query(`
          INSERT INTO ${this.schema}.stock_transfer_receipt_lines (
            business_id, branch_id, receipt_id, product_id, accepted_quantity,
            rejected_quantity, unit_of_measure, base_units_per_unit
          ) VALUES ($1, $8, $2, $3, $4, $5, $6, $7)
        `, [
          command.businessId, receiptId, inputLine.productId,
          inputLine.acceptedQuantity.toFixed(3), inputLine.rejectedQuantity.toFixed(3),
          transferLine.unit_of_measure, transferLine.base_units_per_unit,
          row.destination_branch_id
        ]);
        if (inputLine.acceptedQuantity > 0) {
          const balance = await this.applyBalanceDelta(
            client,
            inputLine.productId,
            inputLine.acceptedQuantity,
            row.destination_branch_id
          );
          const movement = await this.insertMovement(client, {
            productId: inputLine.productId,
            quantityDelta: inputLine.acceptedQuantity,
            reason: `Stock transfer ${row.id} received`,
            type: 'transfer_receipt',
            sourceDocumentId: row.id,
            actorId: command.actorId,
            idempotencyKey: `transfer-receipt:${receiptId}:${index}`,
            balanceAfter: balance,
            branchId: row.destination_branch_id
          });
          movementList.push(movement);
        }
        await this.setBranchContext(client, command.businessId, row.source_branch_id);
        if (inputLine.rejectedQuantity > 0) {
          const balance = await this.applyBalanceDelta(
            client,
            inputLine.productId,
            inputLine.rejectedQuantity,
            row.source_branch_id
          );
          const movement = await this.insertMovement(client, {
            productId: inputLine.productId,
            quantityDelta: inputLine.rejectedQuantity,
            reason: `Stock transfer ${row.id} rejected: ${command.rejectionReason}`,
            type: 'transfer_rejected',
            sourceDocumentId: row.id,
            actorId: command.actorId,
            idempotencyKey: `transfer-rejected:${receiptId}:${index}`,
            balanceAfter: balance,
            branchId: row.source_branch_id
          });
          movementList.push(movement);
        }
        const accountedQuantity = inputLine.acceptedQuantity + inputLine.rejectedQuantity;
        if (accountedQuantity > 0) {
          await this.decreaseStockInTransit(
            client,
            command.businessId,
            row.source_branch_id,
            inputLine.productId,
            accountedQuantity
          );
        }
      }
      const allLines = await client.query<{
        quantity: string;
        accepted_quantity: string;
        rejected_quantity: string;
      }>(`
        SELECT quantity, accepted_quantity, rejected_quantity
        FROM ${this.schema}.stock_transfer_lines
        WHERE business_id = $1 AND transfer_id = $2
        FOR UPDATE
      `, [command.businessId, row.id]);
      const allAccounted = allLines.rows.length > 0 && allLines.rows.every(line =>
        quantityToMilliunits(toQuantity(line.accepted_quantity)) +
          quantityToMilliunits(toQuantity(line.rejected_quantity)) ===
        quantityToMilliunits(toQuantity(line.quantity))
      );
      const status = allAccounted ? 'completed' : 'partially_received';
      await this.setBranchContext(client, command.businessId, row.source_branch_id);
      await client.query(`
        UPDATE ${this.schema}.stock_transfers
        SET status = $4, version = version + 1, updated_at = now()
        WHERE business_id = $1 AND id = $2 AND version = $3
      `, [command.businessId, row.id, row.version, status]);
      await this.setBranchContext(client, command.businessId, command.branchId);
      await this.writeAudit(
        client,
        command.branchId,
        command.actorId,
        'inventory.transfer_received',
        row.id
      );
      await this.setBranchContext(client, command.businessId, row.source_branch_id);
      const updatedTransfer = toStockTransfer(await this.getStockTransferRow(client, row.id));
      await this.setBranchContext(client, command.businessId, command.branchId);
      return {
        transfer: updatedTransfer,
        receipt: {
          id: receiptId,
          transferId: row.id,
          businessId: command.businessId,
          sourceBranchId: row.source_branch_id,
          destinationBranchId: row.destination_branch_id,
          receivedBy: command.actorId,
          lines: command.lines.map(line => ({
            productId: line.productId,
            acceptedQuantity: line.acceptedQuantity,
            rejectedQuantity: line.rejectedQuantity
          })),
          ...(command.rejectionReason ? { rejectionReason: command.rejectionReason } : {}),
          idempotencyKey: command.idempotencyKey,
          createdAt
        },
        movements: movementList
      };
    });
  }

  async listSupplierPayableSettlements(
    businessId: string,
    branchId: string,
    supplierId: string
  ): Promise<SupplierPayableSettlement[]> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const result = await client.query<{
        id: string;
        supplier_id: string;
        source_document_id: string | null;
        settlement_number: string;
        method: SupplierPayableSettlement['method'];
        amount_minor: string;
        status: 'posted' | 'reversed';
        reference: string | null;
        reason: string | null;
        idempotency_key: string;
        actor_id: string;
        reversed_by: string | null;
        reversed_at: Date | string | null;
        reversal_reason: string | null;
        created_at: Date | string;
      }>(`
        SELECT settlement.id, settlement.supplier_id, settlement.source_document_id,
               settlement.settlement_number, settlement.method, settlement.amount_minor,
               CASE WHEN reversal.id IS NULL THEN settlement.status ELSE 'reversed' END AS status,
               settlement.reference, settlement.reason, settlement.idempotency_key,
               settlement.actor_id, COALESCE(reversal.actor_id, settlement.reversed_by) AS reversed_by,
               COALESCE(reversal.created_at, settlement.reversed_at) AS reversed_at,
               COALESCE(reversal.reason, settlement.reversal_reason) AS reversal_reason,
               settlement.created_at
        FROM ${this.schema}.supplier_payable_settlements settlement
        LEFT JOIN ${this.schema}.supplier_payable_settlement_reversals reversal
          ON reversal.business_id = settlement.business_id
         AND reversal.branch_id = settlement.branch_id
         AND reversal.settlement_id = settlement.id
        WHERE settlement.business_id = $1 AND settlement.branch_id = $2
          AND settlement.supplier_id = $3
        ORDER BY settlement.created_at DESC, settlement.id DESC
        LIMIT 500
      `, [businessId, branchId, supplierId]);
      return result.rows.map(row => ({
        id: row.id,
        supplierId: row.supplier_id,
        sourceDocumentId: row.source_document_id,
        settlementNumber: row.settlement_number,
        method: row.method,
        amountMinor: Number(row.amount_minor),
        status: row.status,
        ...(row.reference ? { reference: row.reference } : {}),
        ...(row.reason ? { reason: row.reason } : {}),
        idempotencyKey: row.idempotency_key,
        actorId: row.actor_id,
        ...(row.reversed_by ? { reversedBy: row.reversed_by } : {}),
        ...(row.reversed_at ? { reversedAt: toIsoString(row.reversed_at) } : {}),
        ...(row.reversal_reason ? { reversalReason: row.reversal_reason } : {}),
        createdAt: toIsoString(row.created_at)
      }));
    });
  }

  async listSupplierReturnSettlements(
    businessId: string,
    branchId: string,
    supplierReturnId: string,
    options: { page: number; pageSize: number }
  ): Promise<{ data: SupplierReturnSettlement[]; total: number }> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const count = await client.query<{ total: string }>(`
        SELECT count(*)::text AS total
        FROM ${this.schema}.supplier_return_settlements
        WHERE business_id = $1 AND branch_id = $2 AND supplier_return_id = $3
      `, [businessId, branchId, supplierReturnId]);
      const result = await client.query<{
        id: string;
        supplier_return_id: string;
        supplier_id: string;
        settlement_number: string;
        method: SupplierReturnSettlement['method'];
        amount_minor: string;
        status: SupplierReturnSettlement['status'];
        reference: string | null;
        reason: string | null;
        idempotency_key: string;
        actor_id: string;
        reversed_by: string | null;
        reversed_at: Date | string | null;
        reversal_reason: string | null;
        created_at: Date | string;
      }>(`
        SELECT settlement.id, settlement.supplier_return_id, settlement.supplier_id,
               settlement.settlement_number, settlement.method, settlement.amount_minor,
               CASE WHEN reversal.id IS NULL THEN settlement.status ELSE 'reversed' END AS status,
               settlement.reference, settlement.reason, settlement.idempotency_key,
               settlement.actor_id, COALESCE(reversal.actor_id, settlement.reversed_by) AS reversed_by,
               COALESCE(reversal.created_at, settlement.reversed_at) AS reversed_at,
               COALESCE(reversal.reason, settlement.reversal_reason) AS reversal_reason,
               settlement.created_at
        FROM ${this.schema}.supplier_return_settlements settlement
        LEFT JOIN ${this.schema}.supplier_return_settlement_reversals reversal
          ON reversal.business_id = settlement.business_id
         AND reversal.branch_id = settlement.branch_id
         AND reversal.settlement_id = settlement.id
        WHERE settlement.business_id = $1 AND settlement.branch_id = $2
          AND settlement.supplier_return_id = $3
        ORDER BY settlement.created_at DESC, settlement.id DESC
        LIMIT $4 OFFSET $5
      `, [
        businessId,
        branchId,
        supplierReturnId,
        options.pageSize,
        (options.page - 1) * options.pageSize
      ]);
      return {
        data: result.rows.map(row => ({
          id: row.id,
          supplierReturnId: row.supplier_return_id,
          supplierId: row.supplier_id,
          settlementNumber: row.settlement_number,
          method: row.method,
          amountMinor: Number(row.amount_minor),
          status: row.status,
          ...(row.reference ? { reference: row.reference } : {}),
          ...(row.reason ? { reason: row.reason } : {}),
          idempotencyKey: row.idempotency_key,
          actorId: row.actor_id,
          ...(row.reversed_by ? { reversedBy: row.reversed_by } : {}),
          ...(row.reversed_at ? { reversedAt: toIsoString(row.reversed_at) } : {}),
          ...(row.reversal_reason ? { reversalReason: row.reversal_reason } : {}),
          createdAt: toIsoString(row.created_at)
        })),
        total: Number(count.rows[0]?.total ?? 0)
      };
    });
  }

  async listSupplierPurchaseHistory(
    businessId: string,
    branchId: string,
    supplierId: string,
    options: { page: number; pageSize: number }
  ): Promise<{ data: Array<{
    id: string;
    documentType: 'purchase_order' | 'receiving';
    documentNumber: string;
    status: string;
    totalCostMinor: number;
    createdAt: string;
    purchaseOrderId: string | null;
  }>; total: number }> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const documentQuery = `
        SELECT id, 'purchase_order'::text AS document_type, order_number AS document_number,
               status, total_cost_minor::text AS total_cost_minor, created_at,
               NULL::text AS purchase_order_id
        FROM ${this.schema}.purchase_orders
        WHERE business_id = $1 AND branch_id = $2 AND supplier_id = $3
        UNION ALL
        SELECT id, 'receiving'::text AS document_type, document_number,
               status, total_cost_minor::text AS total_cost_minor, created_at,
               purchase_order_id
        FROM ${this.schema}.receivings
        WHERE business_id = $1 AND branch_id = $2 AND supplier_id = $3
      `;
      const count = await client.query<{ total: string }>(`
        SELECT count(*)::text AS total FROM (${documentQuery}) documents
      `, [businessId, branchId, supplierId]);
      const documents = await client.query<{
        id: string;
        document_type: 'purchase_order' | 'receiving';
        document_number: string;
        status: string;
        total_cost_minor: string;
        created_at: Date | string;
        purchase_order_id: string | null;
      }>(`
        SELECT * FROM (${documentQuery}) documents
        ORDER BY created_at DESC, id DESC
        LIMIT $4 OFFSET $5
      `, [businessId, branchId, supplierId, options.pageSize, (options.page - 1) * options.pageSize]);
      return {
        data: documents.rows.map(row => {
          const totalCostMinor = Number(row.total_cost_minor);
          if (!Number.isSafeInteger(totalCostMinor)) {
            throw new ReceivingAmountError();
          }
          return {
            id: row.id,
            documentType: row.document_type,
            documentNumber: row.document_number,
            status: row.status,
            totalCostMinor,
            createdAt: toIsoString(row.created_at),
            purchaseOrderId: row.purchase_order_id
          };
        }),
        total: Number(count.rows[0]?.total ?? 0)
      };
    });
  }

  async getSupplierAccountStatement(
    businessId: string,
    branchId: string,
    supplierId: string,
    options: { page: number; pageSize: number }
  ): Promise<{
    balanceMinor: number;
    transactions: Array<{
      id: string;
      sourceDocumentId: string | null;
      debitMinor: number;
      creditMinor: number;
      balanceMinor: number;
      createdAt: string;
    }>;
  }> {
    this.assertBusiness(businessId);
    this.assertBranch(branchId);
    return this.withTransaction(async client => {
      const balance = await client.query<{ balance_minor: string }>(`
        SELECT COALESCE(sum(credit_minor - debit_minor), 0)::text AS balance_minor
        FROM ${this.schema}.supplier_payables
        WHERE business_id = $1 AND branch_id = $2 AND supplier_id = $3
      `, [businessId, branchId, supplierId]);
      const result = await client.query<{
        id: string;
        source_document_id: string | null;
        debit_minor: string;
        credit_minor: string;
        balance_minor: string;
        created_at: Date | string;
      }>(`
        SELECT id, source_document_id, debit_minor::text, credit_minor::text,
               balance_minor::text, created_at
        FROM ${this.schema}.supplier_payables
        WHERE business_id = $1 AND branch_id = $2 AND supplier_id = $3
        ORDER BY created_at DESC, id DESC
        LIMIT $4 OFFSET $5
      `, [businessId, branchId, supplierId, options.pageSize, (options.page - 1) * options.pageSize]);
      const safeMinor = (value: string): number => {
        const amount = Number(value);
        if (!Number.isSafeInteger(amount)) throw new ReceivingAmountError();
        return amount;
      };
      return {
        balanceMinor: safeMinor(balance.rows[0]?.balance_minor ?? '0'),
        transactions: result.rows.map(row => ({
          id: row.id,
          sourceDocumentId: row.source_document_id,
          debitMinor: safeMinor(row.debit_minor),
          creditMinor: safeMinor(row.credit_minor),
          balanceMinor: safeMinor(row.balance_minor),
          createdAt: toIsoString(row.created_at)
        }))
      };
    });
  }

  async settleSupplierPayable(command: Parameters<NonNullable<InventoryRepository['settleSupplierPayable']>>[0]): Promise<SupplierPayableSettlement> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    const fingerprint = this.fingerprint(command);
    return this.withTransaction(async client => {
      const supplier = await client.query<{ id: string }>(`
        SELECT id FROM ${this.schema}.parties
        WHERE business_id = $1 AND id = $2 AND kind = 'supplier' AND active = true
        FOR UPDATE
      `, [command.businessId, command.supplierId]);
      if (!supplier.rows[0]) throw new SupplierNotFoundError();
      const duplicate = await client.query<{ id: string; amount_minor: string }>(`
        SELECT id, amount_minor
        FROM ${this.schema}.supplier_payable_settlements
        WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      if (duplicate.rows[0]) {
        const amount = BigInt(duplicate.rows[0].amount_minor);
        if (amount !== BigInt(command.amountMinor)) throw new IdempotencyConflictError();
        const stored = await client.query<{ request_fingerprint: string }>(`
          SELECT request_fingerprint FROM ${this.schema}.supplier_payable_settlements
          WHERE business_id = $1 AND branch_id = $2 AND id = $3
        `, [command.businessId, command.branchId, duplicate.rows[0].id]);
        if (stored.rows[0]?.request_fingerprint !== fingerprint) throw new IdempotencyConflictError();
        const replay = await client.query<{
          id: string; supplier_id: string; source_document_id: string | null;
          settlement_number: string; method: SupplierPayableSettlement['method'];
          amount_minor: string; status: 'posted' | 'reversed'; reference: string | null;
          reason: string | null; idempotency_key: string; actor_id: string;
          reversed_by: string | null; reversed_at: Date | string | null;
          reversal_reason: string | null; created_at: Date | string;
        }>(`
          SELECT settlement.id, settlement.supplier_id, settlement.source_document_id,
                 settlement.settlement_number, settlement.method, settlement.amount_minor,
                 CASE WHEN reversal.id IS NULL THEN settlement.status ELSE 'reversed' END AS status,
                 settlement.reference, settlement.reason, settlement.idempotency_key,
                 settlement.actor_id, COALESCE(reversal.actor_id, settlement.reversed_by) AS reversed_by,
                 COALESCE(reversal.created_at, settlement.reversed_at) AS reversed_at,
                 COALESCE(reversal.reason, settlement.reversal_reason) AS reversal_reason,
                 settlement.created_at
          FROM ${this.schema}.supplier_payable_settlements settlement
          LEFT JOIN ${this.schema}.supplier_payable_settlement_reversals reversal
            ON reversal.business_id = settlement.business_id
           AND reversal.branch_id = settlement.branch_id
           AND reversal.settlement_id = settlement.id
          WHERE settlement.business_id = $1 AND settlement.branch_id = $2
            AND settlement.id = $3
        `, [command.businessId, command.branchId, duplicate.rows[0].id]);
        const row = replay.rows[0];
        if (!row) throw new Error('The replayed supplier settlement could not be read.');
        return {
          id: row.id,
          supplierId: row.supplier_id,
          sourceDocumentId: row.source_document_id,
          settlementNumber: row.settlement_number,
          method: row.method,
          amountMinor: Number(row.amount_minor),
          status: row.status,
          ...(row.reference ? { reference: row.reference } : {}),
          ...(row.reason ? { reason: row.reason } : {}),
          idempotencyKey: row.idempotency_key,
          actorId: row.actor_id,
          ...(row.reversed_by ? { reversedBy: row.reversed_by } : {}),
          ...(row.reversed_at ? { reversedAt: toIsoString(row.reversed_at) } : {}),
          ...(row.reversal_reason ? { reversalReason: row.reversal_reason } : {}),
          createdAt: toIsoString(row.created_at)
        };
      }
      const balance = await client.query<{ balance: string }>(`
        SELECT COALESCE(sum(credit_minor - debit_minor), 0)::text AS balance
        FROM ${this.schema}.supplier_payables
        WHERE business_id = $1 AND branch_id = $2 AND supplier_id = $3
      `, [command.businessId, command.branchId, command.supplierId]);
      const outstanding = BigInt(balance.rows[0]?.balance ?? '0');
      if (BigInt(command.amountMinor) > outstanding) {
        throw new ReceivingAmountError();
      }
      const settlementId = randomUUID();
      const settlementNumber = `PS-${settlementId.replaceAll('-', '').slice(0, 12).toUpperCase()}`;
      await client.query(`
        INSERT INTO ${this.schema}.supplier_payable_settlements (
          id, business_id, branch_id, supplier_id, source_document_id,
          settlement_number, method, amount_minor, status, reference, reason,
          idempotency_key, request_fingerprint, actor_id, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'posted',$9,$10,$11,$12,$13,now())
      `, [
        settlementId, command.businessId, command.branchId, command.supplierId,
        command.sourceDocumentId ?? null, settlementNumber, command.method,
        command.amountMinor, command.reference ?? null, command.reason ?? null,
        command.idempotencyKey, fingerprint, command.actorId
      ]);
      await this.recordSupplierPayable(
        client,
        command.supplierId,
        command.sourceDocumentId ?? settlementId,
        command.amountMinor,
        0,
        `supplier-settlement:${settlementId}`
      );
      await this.writeAudit(
        client,
        command.branchId,
        command.actorId,
        'purchasing.supplier_payable_settlement',
        settlementId
      );
      const result = await client.query<{
        id: string; supplier_id: string; source_document_id: string | null;
        settlement_number: string; method: SupplierPayableSettlement['method'];
        amount_minor: string; status: 'posted'; reference: string | null;
        reason: string | null; idempotency_key: string; actor_id: string;
        created_at: Date | string;
      }>(`
        SELECT id, supplier_id, source_document_id, settlement_number, method,
               amount_minor, status, reference, reason, idempotency_key, actor_id, created_at
        FROM ${this.schema}.supplier_payable_settlements
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, settlementId]);
      const row = result.rows[0];
      if (!row) throw new Error('PostgreSQL did not return the supplier settlement.');
      return {
        id: row.id,
        supplierId: row.supplier_id,
        sourceDocumentId: row.source_document_id,
        settlementNumber: row.settlement_number,
        method: row.method,
        amountMinor: Number(row.amount_minor),
        status: row.status,
        ...(row.reference ? { reference: row.reference } : {}),
        ...(row.reason ? { reason: row.reason } : {}),
        idempotencyKey: row.idempotency_key,
        actorId: row.actor_id,
        createdAt: toIsoString(row.created_at)
      };
    });
  }

  async reverseSupplierPayableSettlement(command: {
    businessId: string;
    branchId: string;
    settlementId: string;
    actorId: string;
    reason: string;
    idempotencyKey: string;
  }): Promise<SupplierPayableSettlement> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    if (!await this.authorization.hasPermission(
      this.user, command.branchId, 'purchasing:approve', this.transactionClient
    )) {
      throw new Error('Only an owner or branch manager can reverse supplier settlements.');
    }
    const fingerprint = this.fingerprint(command);
    return this.withTransaction(async client => {
      const supplierLookup = await client.query<{ supplier_id: string }>(`
        SELECT supplier_id
        FROM ${this.schema}.supplier_payable_settlements
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, command.settlementId]);
      if (!supplierLookup.rows[0]) throw new Error('The supplier payable settlement was not found.');
      await client.query(`
        SELECT id FROM ${this.schema}.parties
        WHERE business_id = $1 AND id = $2 AND kind = 'supplier'
        FOR UPDATE
      `, [command.businessId, supplierLookup.rows[0].supplier_id]);
      const settlementResult = await client.query<{
        id: string; supplier_id: string; source_document_id: string | null;
        settlement_number: string; method: SupplierPayableSettlement['method'];
        amount_minor: string; status: 'posted' | 'reversed'; reference: string | null;
        reason: string | null; idempotency_key: string; actor_id: string;
        reversed_by: string | null; reversed_at: Date | string | null;
        reversal_reason: string | null; created_at: Date | string;
      }>(`
        SELECT * FROM ${this.schema}.supplier_payable_settlements
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, command.settlementId]);
      const settlement = settlementResult.rows[0];
      if (!settlement) throw new Error('The supplier payable settlement was not found.');
      const byIdempotencyKey = await client.query<{
        id: string;
        settlement_id: string;
        reason: string;
        actor_id: string;
        request_fingerprint: string;
        created_at: Date | string;
      }>(`
        SELECT id, settlement_id, reason, actor_id, request_fingerprint, created_at
        FROM ${this.schema}.supplier_payable_settlement_reversals
        WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      let reversedAt: Date | string;
      let reversedBy: string;
      let reversalReason: string;
      let wasCreated = false;
      if (byIdempotencyKey.rows[0]) {
        const replay = byIdempotencyKey.rows[0];
        if (
          replay.settlement_id !== settlement.id ||
          replay.request_fingerprint.trim() !== fingerprint
        ) throw new IdempotencyConflictError();
        reversedAt = replay.created_at;
        reversedBy = replay.actor_id;
        reversalReason = replay.reason;
      } else {
        const existingReversal = await client.query<{ id: string }>(`
          SELECT id
          FROM ${this.schema}.supplier_payable_settlement_reversals
          WHERE business_id = $1 AND branch_id = $2 AND settlement_id = $3
        `, [command.businessId, command.branchId, settlement.id]);
        if (existingReversal.rows[0] || settlement.status === 'reversed') {
          throw new Error('The supplier payable settlement is already reversed.');
        }
        const reversalId = randomUUID();
        const inserted = await client.query<{ created_at: Date | string }>(`
          INSERT INTO ${this.schema}.supplier_payable_settlement_reversals (
            id, business_id, branch_id, settlement_id, amount_minor, reason,
            idempotency_key, request_fingerprint, actor_id, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
          RETURNING created_at
        `, [
          reversalId, command.businessId, command.branchId, settlement.id,
          settlement.amount_minor, command.reason, command.idempotencyKey,
          fingerprint, command.actorId
        ]);
        if (!inserted.rows[0]) throw new Error('PostgreSQL did not return the settlement reversal.');
        reversedAt = inserted.rows[0].created_at;
        reversedBy = command.actorId;
        reversalReason = command.reason;
        wasCreated = true;
      }
      if (wasCreated) {
        await this.recordSupplierPayable(
          client,
          settlement.supplier_id,
          settlement.source_document_id ?? settlement.id,
          0,
          Number(settlement.amount_minor),
          `supplier-settlement-reversal:${command.settlementId}`
        );
        await this.writeAudit(
          client,
          command.branchId,
          command.actorId,
          'purchasing.supplier_payable_settlement_reversed',
          command.settlementId
        );
      }
      return {
        id: settlement.id,
        supplierId: settlement.supplier_id,
        sourceDocumentId: settlement.source_document_id,
        settlementNumber: settlement.settlement_number,
        method: settlement.method,
        amountMinor: Number(settlement.amount_minor),
        status: 'reversed',
        ...(settlement.reference ? { reference: settlement.reference } : {}),
        ...(settlement.reason ? { reason: settlement.reason } : {}),
        idempotencyKey: settlement.idempotency_key,
        actorId: settlement.actor_id,
        reversedBy,
        reversedAt: toIsoString(reversedAt),
        reversalReason,
        createdAt: toIsoString(settlement.created_at)
      };
    });
  }

  async approveSupplierReturn(command: {
    businessId: string;
    branchId: string;
    supplierReturnId: string;
    actorId: string;
  }): Promise<SupplierReturnRecord> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    if (!await this.authorization.hasPermission(
      this.user, command.branchId, 'purchasing:approve', this.transactionClient
    )) {
      throw new Error('Only an owner or branch manager can approve supplier returns.');
    }
    return this.withTransaction(async client => {
      const updated = await client.query(`
        UPDATE ${this.schema}.supplier_returns
        SET approval_status = 'approved', approved_by = $4, approved_at = now()
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
          AND approval_status = 'pending'
      `, [command.businessId, command.branchId, command.supplierReturnId, command.actorId]);
      if (updated.rowCount !== 1) {
        const existing = await client.query<{ id: string }>(`
          SELECT id FROM ${this.schema}.supplier_returns
          WHERE business_id = $1 AND branch_id = $2 AND id = $3
        `, [command.businessId, command.branchId, command.supplierReturnId]);
        if (!existing.rows[0]) throw new Error('The supplier return was not found.');
        throw new Error('The supplier return is no longer awaiting approval.');
      }
      await this.writeAudit(
        client,
        command.branchId,
        command.actorId,
        'purchasing.supplier_return_approved',
        command.supplierReturnId
      );
      const result = await client.query<SupplierReturnRow>(`
        SELECT r.id, r.business_id, r.branch_id, r.return_number, r.receiving_id,
               r.receiving_document_number, r.supplier_id, r.supplier_name, r.currency,
               r.status, r.reason, r.total_cost_minor, r.actor_id, r.idempotency_key, r.created_at,
               r.approval_status, r.approved_by, r.approved_at, r.settlement_status, r.settled_minor,
               COALESCE(jsonb_agg(jsonb_build_object(
                 'product_id', line.product_id,
                 'product_name', line.product_name,
                 'quantity', line.quantity,
                 'unit_cost_minor', line.unit_cost_minor,
                 'line_total_minor', line.line_total_minor
               ) ORDER BY line.product_id) FILTER (WHERE line.product_id IS NOT NULL), '[]'::jsonb) AS lines
        FROM ${this.schema}.supplier_returns r
        LEFT JOIN ${this.schema}.supplier_return_lines line
          ON line.business_id = r.business_id AND line.branch_id = r.branch_id
         AND line.supplier_return_id = r.id
        WHERE r.business_id = $1 AND r.branch_id = $2 AND r.id = $3
        GROUP BY r.id
      `, [command.businessId, command.branchId, command.supplierReturnId]);
      const approved = result.rows[0];
      if (!approved) throw new Error('The approved supplier return could not be read.');
      return toSupplierReturn(approved);
    });
  }

  async settleSupplierReturn(command: Parameters<NonNullable<InventoryRepository['settleSupplierReturn']>>[0]): Promise<SupplierReturnSettlement> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    const fingerprint = this.fingerprint(command);
    return this.withTransaction(async client => {
      const supplierReturn = await client.query<{
        id: string; supplier_id: string; total_cost_minor: string;
        settled_minor: string; approval_status: string;
      }>(`
        SELECT id, supplier_id, total_cost_minor, settled_minor, approval_status
        FROM ${this.schema}.supplier_returns
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, command.supplierReturnId]);
      const row = supplierReturn.rows[0];
      if (!row) throw new Error('The supplier return was not found.');
      if (row.approval_status !== 'approved') throw new Error('The supplier return must be approved before settlement.');
      const duplicate = await client.query<{
        id: string;
        settlement_number: string;
        method: SupplierReturnSettlement['method'];
        amount_minor: string;
        status: 'posted' | 'reversed';
        reference: string | null;
        reason: string | null;
        idempotency_key: string;
        request_fingerprint: string;
        actor_id: string;
        created_at: Date | string;
      }>(`
        SELECT settlement.id, settlement.settlement_number, settlement.method,
               settlement.amount_minor,
               CASE WHEN reversal.id IS NULL THEN settlement.status ELSE 'reversed' END AS status,
               settlement.reference, settlement.reason, settlement.idempotency_key,
               settlement.request_fingerprint, settlement.actor_id, settlement.created_at
        FROM ${this.schema}.supplier_return_settlements settlement
        LEFT JOIN ${this.schema}.supplier_return_settlement_reversals reversal
          ON reversal.business_id = settlement.business_id
         AND reversal.branch_id = settlement.branch_id
         AND reversal.settlement_id = settlement.id
        WHERE settlement.business_id = $1 AND settlement.branch_id = $2
          AND settlement.idempotency_key = $3
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      if (duplicate.rows[0]) {
        const existing = duplicate.rows[0];
        if (existing.request_fingerprint.trim() !== fingerprint) throw new IdempotencyConflictError();
        const reversal = await client.query<{
          actor_id: string;
          reason: string;
          created_at: Date | string;
        }>(`
          SELECT actor_id, reason, created_at
          FROM ${this.schema}.supplier_return_settlement_reversals
          WHERE business_id = $1 AND branch_id = $2 AND settlement_id = $3
        `, [command.businessId, command.branchId, existing.id]);
        return {
          id: existing.id,
          supplierReturnId: command.supplierReturnId,
          supplierId: row.supplier_id,
          settlementNumber: existing.settlement_number,
          method: existing.method,
          amountMinor: Number(existing.amount_minor),
          status: existing.status,
          ...(existing.reference ? { reference: existing.reference } : {}),
          ...(existing.reason ? { reason: existing.reason } : {}),
          idempotencyKey: existing.idempotency_key,
          actorId: existing.actor_id,
          ...(reversal.rows[0] ? {
            reversedBy: reversal.rows[0].actor_id,
            reversedAt: toIsoString(reversal.rows[0].created_at),
            reversalReason: reversal.rows[0].reason
          } : {}),
          createdAt: toIsoString(existing.created_at)
        };
      }
      const settled = BigInt(row.settled_minor);
      const total = BigInt(row.total_cost_minor);
      if (settled + BigInt(command.amountMinor) > total) throw new ReceivingAmountError();
      const id = randomUUID();
      const settlementNumber = `SRP-${id.replaceAll('-', '').slice(0, 12).toUpperCase()}`;
      await client.query(`
        INSERT INTO ${this.schema}.supplier_return_settlements (
          id, business_id, branch_id, supplier_return_id, supplier_id,
          settlement_number, method, amount_minor, status, reference, reason,
          idempotency_key, request_fingerprint, actor_id, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'posted',$9,$10,$11,$12,$13,now())
      `, [
        id, command.businessId, command.branchId, command.supplierReturnId,
        row.supplier_id, settlementNumber, command.method, command.amountMinor,
        command.reference ?? null, command.reason ?? null,
        command.idempotencyKey, fingerprint, command.actorId
      ]);
      const nextSettled = settled + BigInt(command.amountMinor);
      await client.query(`
        UPDATE ${this.schema}.supplier_returns
        SET settled_minor = $4,
            settlement_status = CASE WHEN $4 >= total_cost_minor THEN 'settled' ELSE 'partially_settled' END
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, command.supplierReturnId, nextSettled.toString()]);
      await this.recordSupplierPayable(
        client,
        row.supplier_id,
        command.supplierReturnId,
        command.amountMinor,
        0,
        `supplier-return-settlement:${id}`
      );
      await this.writeAudit(
        client,
        command.branchId,
        command.actorId,
        'purchasing.supplier_return_settlement',
        id
      );
      return {
        id,
        supplierReturnId: command.supplierReturnId,
        supplierId: row.supplier_id,
        settlementNumber,
        method: command.method,
        amountMinor: command.amountMinor,
        status: 'posted',
        ...(command.reference ? { reference: command.reference } : {}),
        ...(command.reason ? { reason: command.reason } : {}),
        idempotencyKey: command.idempotencyKey,
        actorId: command.actorId,
        createdAt: new Date().toISOString()
      };
    });
  }

  async reverseSupplierReturnSettlement(command: {
    businessId: string;
    branchId: string;
    settlementId: string;
    actorId: string;
    reason: string;
    idempotencyKey: string;
  }): Promise<SupplierReturnSettlement> {
    this.assertBusiness(command.businessId);
    this.assertBranch(command.branchId);
    this.assertActor(command.actorId);
    if (!await this.authorization.hasPermission(
      this.user, command.branchId, 'purchasing:approve', this.transactionClient
    )) {
      throw new Error('Only an owner or branch manager can reverse supplier-return settlements.');
    }
    const fingerprint = this.fingerprint(command);
    return this.withTransaction(async client => {
      const returnIdResult = await client.query<{ supplier_return_id: string }>(`
        SELECT supplier_return_id
        FROM ${this.schema}.supplier_return_settlements
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
      `, [command.businessId, command.branchId, command.settlementId]);
      const supplierReturnId = returnIdResult.rows[0]?.supplier_return_id;
      if (!supplierReturnId) throw new Error('The supplier-return settlement was not found.');
      const returnLock = await client.query<{ id: string }>(`
        SELECT id
        FROM ${this.schema}.supplier_returns
        WHERE business_id = $1 AND branch_id = $2 AND id = $3
        FOR UPDATE
      `, [command.businessId, command.branchId, supplierReturnId]);
      if (!returnLock.rows[0]) throw new Error('The supplier-return settlement was not found.');
      const result = await client.query<{
        id: string; supplier_return_id: string; supplier_id: string;
        settlement_number: string; method: SupplierReturnSettlement['method'];
        amount_minor: string; status: 'posted' | 'reversed'; reference: string | null;
        reason: string | null; idempotency_key: string; actor_id: string;
        created_at: Date | string;
      }>(`
        SELECT settlement.id, settlement.supplier_return_id, settlement.supplier_id,
               settlement.settlement_number, settlement.method, settlement.amount_minor,
               CASE WHEN reversal.id IS NULL THEN settlement.status ELSE 'reversed' END AS status,
               settlement.reference, settlement.reason, settlement.idempotency_key,
               settlement.actor_id, settlement.created_at
        FROM ${this.schema}.supplier_return_settlements settlement
        LEFT JOIN ${this.schema}.supplier_return_settlement_reversals reversal
          ON reversal.business_id = settlement.business_id
         AND reversal.branch_id = settlement.branch_id
         AND reversal.settlement_id = settlement.id
        WHERE settlement.business_id = $1 AND settlement.branch_id = $2 AND settlement.id = $3
      `, [command.businessId, command.branchId, command.settlementId]);
      const row = result.rows[0];
      if (!row) throw new Error('The supplier-return settlement was not found.');
      const duplicate = await client.query<{
        id: string;
        settlement_id: string;
        reason: string;
        actor_id: string;
        request_fingerprint: string;
        created_at: Date | string;
      }>(`
        SELECT id, settlement_id, reason, actor_id, request_fingerprint, created_at
        FROM ${this.schema}.supplier_return_settlement_reversals
        WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
      `, [command.businessId, command.branchId, command.idempotencyKey]);
      let reversedBy: string;
      let reversedAt: Date | string;
      let reversalReason: string;
      if (duplicate.rows[0]) {
        const replay = duplicate.rows[0];
        if (replay.settlement_id !== row.id || replay.request_fingerprint.trim() !== fingerprint) {
          throw new IdempotencyConflictError();
        }
        reversedBy = replay.actor_id;
        reversedAt = replay.created_at;
        reversalReason = replay.reason;
      } else {
        const alreadyReversed = await client.query<{ id: string }>(`
          SELECT id
          FROM ${this.schema}.supplier_return_settlement_reversals
          WHERE business_id = $1 AND branch_id = $2 AND settlement_id = $3
        `, [command.businessId, command.branchId, row.id]);
        if (alreadyReversed.rows[0] || row.status === 'reversed') {
          throw new Error('The supplier-return settlement is already reversed.');
        }
        const inserted = await client.query<{ created_at: Date | string }>(`
          INSERT INTO ${this.schema}.supplier_return_settlement_reversals (
            id, business_id, branch_id, settlement_id, amount_minor, reason,
            idempotency_key, request_fingerprint, actor_id, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
          RETURNING created_at
        `, [
          randomUUID(), command.businessId, command.branchId, row.id,
          row.amount_minor, command.reason, command.idempotencyKey,
          fingerprint, command.actorId
        ]);
        if (!inserted.rows[0]) throw new Error('PostgreSQL did not return the supplier-return reversal.');
        const settledUpdate = await client.query(`
          UPDATE ${this.schema}.supplier_returns
          SET settled_minor = settled_minor - $4::bigint,
              settlement_status = CASE
                WHEN settled_minor - $4::bigint = 0 THEN 'unsettled'
                WHEN settled_minor - $4::bigint >= total_cost_minor THEN 'settled'
                ELSE 'partially_settled'
              END
          WHERE business_id = $1 AND branch_id = $2 AND id = $3
            AND settled_minor >= $4::bigint
        `, [command.businessId, command.branchId, row.supplier_return_id, row.amount_minor]);
        if (settledUpdate.rowCount !== 1) {
          throw new Error('The supplier-return settlement balance is inconsistent.');
        }
        await this.recordSupplierPayable(
          client,
          row.supplier_id,
          row.supplier_return_id,
          0,
          Number(row.amount_minor),
          `supplier-return-settlement-reversal:${row.id}`
        );
        await this.writeAudit(
          client,
          command.branchId,
          command.actorId,
          'purchasing.supplier_return_settlement_reversed',
          command.settlementId
        );
        reversedBy = command.actorId;
        reversedAt = inserted.rows[0].created_at;
        reversalReason = command.reason;
      }
      return {
        id: row.id,
        supplierReturnId: row.supplier_return_id,
        supplierId: row.supplier_id,
        settlementNumber: row.settlement_number,
        method: row.method,
        amountMinor: Number(row.amount_minor),
        status: 'reversed',
        ...(row.reference ? { reference: row.reference } : {}),
        ...(row.reason ? { reason: row.reason } : {}),
        idempotencyKey: row.idempotency_key,
        actorId: row.actor_id,
        reversedBy,
        reversedAt: toIsoString(reversedAt),
        reversalReason,
        createdAt: toIsoString(row.created_at)
      };
    });
  }

  private withTransaction<T>(operation: (client: PostgresTransactionClient) => Promise<T>): Promise<T> {
    if (this.transactionClient) return operation(this.transactionClient);
    return withAuthenticatedPostgresBusinessTransaction(
      this.pool,
      this.user,
      this.branchId,
      operation,
      { schemaName: this.schemaName }
    );
  }

  private assertBusiness(businessId: string): void {
    if (businessId !== this.user.businessId) {
      throw new Error('The requested business does not match the authenticated PostgreSQL identity.');
    }
  }

  private assertBranch(branchId: string): void {
    if (branchId !== this.branchId || !this.user.branchIds.includes(branchId)) {
      throw new Error('The authenticated user is not assigned to the selected branch.');
    }
  }

  private assertActor(actorId: string): void {
    if (actorId !== this.user.id) {
      throw new Error('The inventory actor must match the authenticated PostgreSQL identity.');
    }
  }

  private async assertProductPrecision(
    client: PostgresTransactionClient,
    productId: string,
    quantity: number
  ): Promise<ProductRow> {
    const result = await client.query<ProductRow>(`
      SELECT id, name, sku, price_minor, currency, quantity_precision, unit_of_measure
      FROM ${this.schema}.products
      WHERE business_id = $1 AND id = $2 AND active
      FOR UPDATE
    `, [this.user.businessId, productId]);
    const product = result.rows[0];
    if (!product) throw new InventoryProductNotFoundError();
    if (quantityScale(quantity) > product.quantity_precision) {
      throw new InventoryQuantityPrecisionError(product.quantity_precision);
    }
    return product;
  }

  private async applyBalanceDelta(
    client: PostgresTransactionClient,
    productId: string,
    delta: number,
    branchId = this.branchId
  ): Promise<number> {
    if (delta < 0) {
      const decreased = await client.query<BalanceRow>(`
        UPDATE ${this.schema}.inventory_balances
        SET on_hand = on_hand + $4, updated_at = now()
        WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
          AND on_hand + $4 >= 0
        RETURNING on_hand, updated_at
      `, [this.user.businessId, branchId, productId, delta.toString()]);
      const decreasedRow = decreased.rows[0];
      if (!decreasedRow) throw new InsufficientStockError();
      return toQuantity(decreasedRow.on_hand);
    }
    const result = await client.query<BalanceRow>(`
      INSERT INTO ${this.schema}.inventory_balances (
        business_id, branch_id, product_id, on_hand, updated_at
      ) VALUES ($1, $2, $3, $4, now())
      ON CONFLICT (business_id, branch_id, product_id)
      DO UPDATE SET on_hand = ${this.schema}.inventory_balances.on_hand + EXCLUDED.on_hand,
                    updated_at = now()
      WHERE ${this.schema}.inventory_balances.on_hand + EXCLUDED.on_hand >= 0
      RETURNING on_hand, updated_at
    `, [this.user.businessId, branchId, productId, delta.toString()]);
    const row = result.rows[0];
    if (!row) throw new InsufficientStockError();
    return toQuantity(row.on_hand);
  }

  private async insertMovement(
    client: PostgresTransactionClient,
    values: {
      productId: string;
      quantityDelta: number;
      reason: string;
      type: StockMovement['type'];
      sourceDocumentId: string | null;
      actorId: string;
      idempotencyKey: string;
      balanceAfter: number;
      unitCostMinor?: string | null;
      branchId?: string;
    }
  ): Promise<StockMovement> {
    let unitCostMinor = values.unitCostMinor ?? null;
    if (values.unitCostMinor === undefined) {
      const cost = await client.query<{ average_unit_cost_minor: string | null }>(`
        SELECT average_unit_cost_minor
        FROM ${this.schema}.inventory_balances
        WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
      `, [this.user.businessId, values.branchId ?? this.branchId, values.productId]);
      unitCostMinor = cost.rows[0]?.average_unit_cost_minor ?? null;
    }
    const result = await client.query<MovementRow>(`
      INSERT INTO ${this.schema}.stock_movements (
        id, business_id, branch_id, product_id, quantity_delta, reason, movement_type,
        source_document_id, actor_id, idempotency_key, balance_after, unit_cost_minor, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
      RETURNING id, product_id, branch_id, quantity_delta, reason, movement_type,
                source_document_id, actor_id, idempotency_key, balance_after, unit_cost_minor, created_at
    `, [
      randomUUID(), this.user.businessId, values.branchId ?? this.branchId, values.productId,
      values.quantityDelta.toString(), values.reason, values.type, values.sourceDocumentId,
      values.actorId, values.idempotencyKey, values.balanceAfter.toString(), unitCostMinor
    ]);
    const row = result.rows[0];
    if (!row) throw new Error('PostgreSQL did not return the inserted stock movement.');
    return toMovement(row);
  }

  private async findMovementByIdempotency(
    client: PostgresTransactionClient,
    branchId: string,
    idempotencyKey: string
  ): Promise<StockMovement | null> {
    const result = await client.query<MovementRow>(`
      SELECT id, product_id, branch_id, quantity_delta, reason, movement_type,
             source_document_id, actor_id, idempotency_key, balance_after, unit_cost_minor, created_at
      FROM ${this.schema}.stock_movements
      WHERE business_id = $1 AND branch_id = $2 AND idempotency_key = $3
    `, [this.user.businessId, branchId, idempotencyKey]);
    return result.rows[0] ? toMovement(result.rows[0]) : null;
  }

  private replayAdjustment(
    existing: StockMovement,
    command: InventoryAdjustmentCommand,
    fingerprint: string
  ): InventoryAdjustmentResult {
    const existingFingerprint = this.fingerprint({
      businessId: command.businessId,
      branchId: existing.branchId,
      productId: existing.productId,
      quantityDelta: existing.quantityDelta,
      reason: existing.reason,
      actorId: existing.actorId
    });
    if (existingFingerprint !== fingerprint || existing.type !== 'adjustment') {
      throw new IdempotencyConflictError();
    }
    return { movement: existing, balance: existing.balanceAfter };
  }

  private async findReceivingByIdempotency(
    client: PostgresTransactionClient,
    idempotencyKey: string
  ): Promise<ReceivingRecord | null> {
    const result = await client.query<ReceivingRow>(`
      SELECT r.id, r.business_id, r.branch_id, r.supplier_id, r.supplier_name,
             r.purchase_order_id, r.document_number, r.delivery_reference, r.notes,
             r.currency, r.status,
             r.total_cost_minor, r.actor_id, r.idempotency_key, r.created_at,
             COALESCE(jsonb_agg(jsonb_build_object(
               'product_id', l.product_id,
               'product_name', l.product_name,
               'quantity', l.quantity,
               'rejected_quantity', l.rejected_quantity,
               'returned_quantity', l.returned_quantity,
               'unit_cost_minor', l.unit_cost_minor,
               'line_total_minor', l.line_total_minor,
               'unit_of_measure', l.unit_of_measure,
               'base_units_per_unit', l.base_units_per_unit,
               'unit_of_measure', l.unit_of_measure,
               'base_units_per_unit', l.base_units_per_unit
             ) ORDER BY l.product_id) FILTER (WHERE l.product_id IS NOT NULL), '[]'::jsonb) AS lines
      FROM ${this.schema}.receivings r
      LEFT JOIN ${this.schema}.receiving_lines l
        ON l.business_id = r.business_id AND l.branch_id = r.branch_id AND l.receiving_id = r.id
      WHERE r.business_id = $1 AND r.branch_id = $2 AND r.idempotency_key = $3
      GROUP BY r.id
    `, [this.user.businessId, this.branchId, idempotencyKey]);
    return result.rows[0] ? toReceiving(result.rows[0]) : null;
  }

  private async replayReceiving(
    client: PostgresTransactionClient,
    existing: ReceivingRecord,
    fingerprint: string
  ): Promise<ReceiveGoodsResult> {
    const storedResult = await client.query<{ request_fingerprint: string }>(`
      SELECT request_fingerprint
      FROM ${this.schema}.receivings
      WHERE business_id = $1 AND branch_id = $2 AND id = $3
    `, [existing.businessId, existing.branchId, existing.id]);
    if (storedResult.rows[0]?.request_fingerprint.trim() !== fingerprint) {
      throw new IdempotencyConflictError();
    }
    const result = await client.query<MovementRow>(`
      SELECT id, product_id, branch_id, quantity_delta, reason, movement_type,
             source_document_id, actor_id, idempotency_key, balance_after, unit_cost_minor, created_at
      FROM ${this.schema}.stock_movements
      WHERE business_id = $1 AND branch_id = $2
        AND source_document_id = $3 AND movement_type = 'receiving'
      ORDER BY created_at, id
    `, [existing.businessId, existing.branchId, existing.id]);
    return { receiving: existing, movements: result.rows.map(toMovement) };
  }

  private async writeAudit(
    client: PostgresTransactionClient,
    branchId: string,
    actorId: string,
    action: string,
    entityId: string
  ): Promise<void> {
    await client.query(`
      INSERT INTO ${this.schema}.audit_logs (
        id, business_id, branch_id, actor_id, action, entity_type, entity_id, outcome, details
      ) VALUES ($1, $2, $3, $4, $5, 'inventory', $6, 'success', '{}'::jsonb)
    `, [randomUUID(), this.user.businessId, branchId, actorId, action, entityId]);
  }

  private async getCount(client: PostgresTransactionClient, row: CountRow): Promise<InventoryCountRecord> {
    const lines = await client.query<{
      product_id: string;
      product_name: string;
      expected_on_hand: string;
      counted_on_hand: string | null;
      applied_delta: string;
    }>(`
      SELECT l.product_id, p.name AS product_name, l.expected_on_hand,
             l.counted_on_hand, l.applied_delta
      FROM ${this.schema}.inventory_count_lines l
      JOIN ${this.schema}.products p
        ON p.business_id = l.business_id AND p.id = l.product_id
      WHERE l.business_id = $1 AND l.branch_id = $2 AND l.count_id = $3
      ORDER BY p.name, p.id
    `, [row.business_id, row.branch_id, row.id]);
    return {
      id: row.id,
      businessId: row.business_id,
      branchId: row.branch_id,
      status: row.status,
      idempotencyKey: row.idempotency_key,
      startedBy: row.started_by,
      reconciledBy: row.reconciled_by,
      cancelledBy: row.cancelled_by ?? null,
      submittedBy: row.submitted_by ?? null,
      approvedBy: row.approved_by ?? null,
      reversedBy: row.reversed_by ?? null,
      startedAt: toIsoString(row.started_at),
      reconciledAt: row.reconciled_at === null ? null : toIsoString(row.reconciled_at),
      cancelledAt: row.cancelled_at ? toIsoString(row.cancelled_at) : null,
      submittedAt: row.submitted_at ? toIsoString(row.submitted_at) : null,
      approvedAt: row.approved_at ? toIsoString(row.approved_at) : null,
      reversedAt: row.reversed_at ? toIsoString(row.reversed_at) : null,
      lines: lines.rows.map(line => ({
        productId: line.product_id,
        productName: line.product_name,
        expectedOnHand: toQuantity(line.expected_on_hand),
        countedOnHand: line.counted_on_hand === null ? null : toQuantity(line.counted_on_hand),
        appliedDelta: toQuantity(line.applied_delta)
      }))
    };
  }

  private async recordSupplierPayable(
    client: PostgresTransactionClient,
    supplierId: string,
    sourceDocumentId: string,
    debitMinor: number,
    creditMinor: number,
    idempotencyKey: string
  ): Promise<void> {
    const supplier = await client.query<{ id: string }>(`
      SELECT id
      FROM ${this.schema}.parties
      WHERE business_id = $1 AND id = $2 AND kind = 'supplier'
      FOR UPDATE
    `, [this.user.businessId, supplierId]);
    if (!supplier.rows[0]) throw new SupplierNotFoundError();
    const balanceResult = await client.query<{ balance_minor: string }>(`
      SELECT COALESCE(sum(credit_minor - debit_minor), 0)::text AS balance_minor
      FROM ${this.schema}.supplier_payables
      WHERE business_id = $1 AND branch_id = $2 AND supplier_id = $3
    `, [this.user.businessId, this.branchId, supplierId]);
    const currentBalance = BigInt(balanceResult.rows[0]?.balance_minor ?? '0');
    const nextBalance = currentBalance + BigInt(creditMinor) - BigInt(debitMinor);
    if (nextBalance < -9_000_000_000_000_000_000n || nextBalance > 9_000_000_000_000_000_000n) {
      throw new ReceivingAmountError();
    }
    await client.query(`
      INSERT INTO ${this.schema}.supplier_payables (
        id, business_id, branch_id, supplier_id, source_document_id,
        debit_minor, credit_minor, balance_minor, idempotency_key
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    `, [
      randomUUID(),
      this.user.businessId,
      this.branchId,
      supplierId,
      sourceDocumentId,
      debitMinor,
      creditMinor,
      nextBalance.toString(),
      idempotencyKey
    ]);
  }

  private async lockStockTransfer(
    client: PostgresTransactionClient,
    businessId: string,
    transferId: string
  ): Promise<void> {
    const result = await client.query(`
      SELECT id
      FROM ${this.schema}.stock_transfers
      WHERE business_id = $1 AND id = $2
      FOR UPDATE
    `, [businessId, transferId]);
    if (!result.rows[0]) throw new StockTransferNotFoundError();
  }

  private async setBranchContext(
    client: PostgresTransactionClient,
    businessId: string,
    branchId: string
  ): Promise<void> {
    if (!this.user.branchIds.includes(branchId)) {
      throw new StockTransferBranchMismatchError();
    }
    await client.query(
      `SELECT ${this.schema}.set_biasharaone_context($1, $2, $3)`,
      [businessId, branchId, this.user.id]
    );
  }

  private async decreaseStockInTransit(
    client: PostgresTransactionClient,
    businessId: string,
    branchId: string,
    productId: string,
    quantity: number
  ): Promise<void> {
    const result = await client.query(`
      UPDATE ${this.schema}.stock_in_transit
      SET quantity = quantity - $4::numeric, updated_at = now()
      WHERE business_id = $1 AND branch_id = $2 AND product_id = $3
        AND quantity >= $4::numeric
    `, [businessId, branchId, productId, quantity.toFixed(3)]);
    if (result.rowCount !== 1) {
      throw new StockTransferStateError('The in-transit balance is inconsistent with this receipt.');
    }
  }

  private async getStockTransferRow(
    client: PostgresTransactionClient,
    transferId: string
  ): Promise<StockTransferRow> {
    const header = await client.query<{ source_branch_id: string }>(`
      SELECT source_branch_id
      FROM ${this.schema}.stock_transfers
      WHERE business_id = $1 AND id = $2
    `, [this.user.businessId, transferId]);
    if (!header.rows[0]) throw new StockTransferNotFoundError();
    await this.setBranchContext(client, this.user.businessId, header.rows[0].source_branch_id);
    const result = await client.query<StockTransferRow>(`
      SELECT transfer.id, transfer.business_id, transfer.source_branch_id,
             transfer.destination_branch_id, transfer.status, transfer.created_by,
             transfer.idempotency_key, transfer.request_fingerprint, transfer.version,
             transfer.submitted_by, transfer.submitted_at, transfer.approved_by,
             transfer.approved_at, transfer.dispatched_by, transfer.dispatched_at,
             transfer.cancelled_by, transfer.cancelled_at, transfer.cancellation_reason,
             transfer.created_at, transfer.updated_at,
             COALESCE(jsonb_agg(jsonb_build_object(
               'product_id', line.product_id,
               'product_name', line.product_name,
               'quantity', line.quantity,
               'accepted_quantity', line.accepted_quantity,
               'rejected_quantity', line.rejected_quantity
             ) ORDER BY line.product_id) FILTER (WHERE line.product_id IS NOT NULL), '[]'::jsonb) AS lines,
             COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                 'id', receipt.id,
                 'transfer_id', receipt.transfer_id,
                 'business_id', receipt.business_id,
                 'source_branch_id', receipt.source_branch_id,
                 'destination_branch_id', receipt.destination_branch_id,
                 'received_by', receipt.received_by,
                 'rejection_reason', receipt.rejection_reason,
                 'idempotency_key', receipt.idempotency_key,
                 'created_at', receipt.created_at,
                 'lines', COALESCE((
                   SELECT jsonb_agg(jsonb_build_object(
                     'product_id', receipt_line.product_id,
                     'accepted_quantity', receipt_line.accepted_quantity,
                     'rejected_quantity', receipt_line.rejected_quantity
                   ) ORDER BY receipt_line.product_id)
                   FROM ${this.schema}.stock_transfer_receipt_lines receipt_line
                   WHERE receipt_line.business_id = receipt.business_id
                     AND receipt_line.receipt_id = receipt.id
                 ), '[]'::jsonb)
               ) ORDER BY receipt.created_at, receipt.id)
               FROM ${this.schema}.stock_transfer_receipts receipt
               WHERE receipt.business_id = transfer.business_id AND receipt.transfer_id = transfer.id
             ), '[]'::jsonb) AS receipts
      FROM ${this.schema}.stock_transfers transfer
      LEFT JOIN ${this.schema}.stock_transfer_lines line
        ON line.business_id = transfer.business_id AND line.transfer_id = transfer.id
      WHERE transfer.business_id = $1 AND transfer.id = $2
      GROUP BY transfer.id
    `, [this.user.businessId, transferId]);
    if (!result.rows[0]) throw new StockTransferNotFoundError();
    const transfer = result.rows[0];
    await this.setBranchContext(client, this.user.businessId, this.branchId);
    return transfer;
  }

  private async listStockTransferMovements(
    client: PostgresTransactionClient,
    transferId: string
  ): Promise<StockMovement[]> {
    const branches = await client.query<{ source_branch_id: string; destination_branch_id: string }>(`
      SELECT source_branch_id, destination_branch_id
      FROM ${this.schema}.stock_transfers
      WHERE business_id = $1 AND id = $2
    `, [this.user.businessId, transferId]);
    const transfer = branches.rows[0];
    if (!transfer) throw new StockTransferNotFoundError();
    const movements = new Map<string, MovementRow>();
    for (const branchId of [transfer.source_branch_id, transfer.destination_branch_id]) {
      await this.setBranchContext(client, this.user.businessId, branchId);
      const result = await client.query<MovementRow>(`
        SELECT id, product_id, branch_id, quantity_delta, reason, movement_type,
               source_document_id, actor_id, idempotency_key, balance_after,
               unit_cost_minor, created_at
        FROM ${this.schema}.stock_movements
        WHERE business_id = $1 AND source_document_id = $2
          AND movement_type IN ('transfer_dispatch', 'transfer_receipt', 'transfer_rejected')
        ORDER BY created_at, id
      `, [this.user.businessId, transferId]);
      for (const movement of result.rows) movements.set(movement.id, movement);
    }
    await this.setBranchContext(client, this.user.businessId, this.branchId);
    return [...movements.values()].sort((left, right) =>
      new Date(left.created_at).getTime() - new Date(right.created_at).getTime() ||
      left.id.localeCompare(right.id)
    ).map(toMovement);
  }

  private async getPurchaseOrder(
    client: PostgresTransactionClient,
    businessId: string,
    branchId: string,
    purchaseOrderId: string
  ): Promise<PurchaseOrder> {
    const result = await client.query<PurchaseOrderRow>(`
      SELECT order_record.id, order_record.business_id, order_record.branch_id,
             order_record.order_number, order_record.supplier_id, order_record.supplier_name,
             order_record.currency, order_record.status, order_record.total_cost_minor,
             order_record.created_by, order_record.approved_by, order_record.approved_at,
             order_record.cancelled_by, order_record.cancelled_at,
             order_record.expected_delivery_date, order_record.discount_minor,
             order_record.tax_minor, order_record.tax_configuration,
             order_record.created_at, order_record.updated_at,
             COALESCE(jsonb_agg(jsonb_build_object(
               'product_id', line.product_id,
               'product_name', line.product_name,
               'quantity', line.quantity,
               'received_quantity', line.received_quantity,
               'unit_cost_minor', line.unit_cost_minor,
               'line_total_minor', line.line_total_minor,
               'unit_of_measure', line.unit_of_measure,
               'base_units_per_unit', line.base_units_per_unit
             ) ORDER BY line.product_id) FILTER (WHERE line.product_id IS NOT NULL), '[]'::jsonb) AS lines
      FROM ${this.schema}.purchase_orders order_record
      LEFT JOIN ${this.schema}.purchase_order_lines line
        ON line.business_id = order_record.business_id
       AND line.branch_id = order_record.branch_id
       AND line.purchase_order_id = order_record.id
       AND NOT line.removed
      WHERE order_record.business_id = $1 AND order_record.branch_id = $2 AND order_record.id = $3
      GROUP BY order_record.id
    `, [businessId, branchId, purchaseOrderId]);
    const row = result.rows[0];
    if (!row) throw new PurchaseOrderNotFoundError();
    return toPurchaseOrder(row);
  }

  private async resolveUnitConversion(
    client: PostgresTransactionClient,
    product: ProductRow,
    requestedUnit?: string
  ): Promise<{ unitOfMeasure: string; baseUnitsPerUnit: number }> {
    const unitOfMeasure = requestedUnit ?? product.unit_of_measure;
    if (unitOfMeasure === product.unit_of_measure) {
      return { unitOfMeasure, baseUnitsPerUnit: 1 };
    }
    const result = await client.query<{ base_units_per_unit: string }>(`
      SELECT base_units_per_unit
      FROM ${this.schema}.product_unit_conversions
      WHERE business_id = $1 AND product_id = $2 AND unit_of_measure = $3
    `, [this.user.businessId, product.id, unitOfMeasure]);
    const factor = result.rows[0]?.base_units_per_unit;
    if (factor === undefined) throw new InventoryUnitConversionError();
    return { unitOfMeasure, baseUnitsPerUnit: toQuantity(factor) };
  }

  private async findSupplierReturnByIdempotency(
    client: PostgresTransactionClient,
    idempotencyKey: string
  ): Promise<SupplierReturnRow | null> {
    const result = await client.query<SupplierReturnRow>(`
      SELECT record.id, record.business_id, record.branch_id, record.return_number,
             record.receiving_id, record.receiving_document_number, record.supplier_id,
             record.supplier_name, record.currency, record.status, record.reason,
             record.total_cost_minor, record.actor_id, record.idempotency_key, record.created_at,
             COALESCE(jsonb_agg(jsonb_build_object(
               'product_id', line.product_id,
               'product_name', line.product_name,
               'quantity', line.quantity,
               'unit_cost_minor', line.unit_cost_minor,
               'line_total_minor', line.line_total_minor
             ) ORDER BY line.product_id) FILTER (WHERE line.product_id IS NOT NULL), '[]'::jsonb) AS lines
      FROM ${this.schema}.supplier_returns record
      LEFT JOIN ${this.schema}.supplier_return_lines line
        ON line.business_id = record.business_id
       AND line.branch_id = record.branch_id
       AND line.supplier_return_id = record.id
      WHERE record.business_id = $1 AND record.branch_id = $2 AND record.idempotency_key = $3
      GROUP BY record.id
    `, [this.user.businessId, this.branchId, idempotencyKey]);
    return result.rows[0] ?? null;
  }

  private async replaySupplierReturn(
    client: PostgresTransactionClient,
    existing: SupplierReturnRow,
    fingerprint: string
  ): Promise<CreateSupplierReturnResult> {
    const stored = await client.query<{ request_fingerprint: string }>(`
      SELECT request_fingerprint
      FROM ${this.schema}.supplier_returns
      WHERE business_id = $1 AND branch_id = $2 AND id = $3
    `, [existing.business_id, existing.branch_id, existing.id]);
    if (stored.rows[0]?.request_fingerprint.trim() !== fingerprint) {
      throw new IdempotencyConflictError();
    }
    const result = await client.query<MovementRow>(`
      SELECT id, product_id, branch_id, quantity_delta, reason, movement_type,
             source_document_id, actor_id, idempotency_key, balance_after, unit_cost_minor, created_at
      FROM ${this.schema}.stock_movements
      WHERE business_id = $1 AND branch_id = $2 AND source_document_id = $3
        AND movement_type = 'supplier_return'
      ORDER BY created_at, id
    `, [existing.business_id, existing.branch_id, existing.id]);
    return {
      supplierReturn: toSupplierReturn(existing),
      movements: result.rows.map(toMovement)
    };
  }

  private fingerprint(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }
}
