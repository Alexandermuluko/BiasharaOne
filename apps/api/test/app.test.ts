import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import type { AuthenticatedUser, AuthService, LoginInput, RegistrationAccepted, SetupOwnerInput } from '../src/auth.js';
import { ResourceConflictError, type ProductImageInput, type ProductImageRecord, type ProductRecord, type ProductRepository } from '../src/products.js';
import type { PartyRecord, PartyRepository } from '../src/parties.js';
import { IdempotencyConflictError, PurchaseOrderStateError, type CreateStockTransferCommand, type CreateSupplierReturnCommand, type InventoryAdjustmentCommand, type InventoryAdjustmentResult, type InventoryRepository, type PurchaseOrder, type ReceiveGoodsCommand, type ReceiveGoodsResult, type ReceiveStockTransferCommand, type StockMovement, type StockTransferRecord, type StockTransferReceipt, type SupplierReturnRecord } from '../src/inventory.js';
import { HeldSaleConflictError, HeldSaleNotFoundError, HeldSaleOwnershipError, InsufficientTenderError, RegisterAlreadyOpenError, RegisterShiftClosedError, RegisterShiftRequiredError, type CancelHeldSaleCommand, type CheckoutCommand, type CheckoutResult, type CloseShiftCommand, type HoldSaleCommand, type HeldSaleRecord, type OpenShiftCommand, type RefundSaleCommand, type RefundSaleResult, type RegisterShift, type SaleRefundRecord, type SaleRecord, type SalesRepository, type TaxPolicy, type TaxPolicyInput } from '../src/sales.js';
import type { IdentityWorkflowService } from '../src/identity-workflows.js';

function makeRepository(): ProductRepository {
  const records: ProductRecord[] = [];
  const images = new Map<string, ProductImageRecord>();
  return {
    async assignLegacyBusinessId() {},
    async list(businessId) { return records.filter(record => record.businessId === businessId); },
    async getById(businessId, productId) {
      return records.find(record => record.businessId === businessId && record.id === productId) ?? null;
    },
    async create(businessId, input) {
      const now = new Date().toISOString();
      const record: ProductRecord = { ...input, id: `test-${records.length + 1}`, businessId, active: true, createdAt: now, updatedAt: now };
      records.push(record);
      return record;
    },
    async update(businessId, productId, input) {
      const record = records.find(candidate => candidate.businessId === businessId && candidate.id === productId);
      if (!record) return null;
      const { sku, ...fields } = input;
      Object.assign(record, fields, { updatedAt: new Date().toISOString() });
      if (sku === null) delete record.sku;
      else if (sku !== undefined) record.sku = sku;
      return record;
    },
    async getImage(businessId, productId) {
      return images.get(`${businessId}:${productId}`) ?? null;
    },
    async setImage(businessId, productId, input: ProductImageInput) {
      if (!records.some(record => record.businessId === businessId && record.id === productId)) return null;
      const image = { ...input, businessId, productId, updatedAt: new Date().toISOString() };
      images.set(`${businessId}:${productId}`, image);
      return image;
    },
    async removeImage(businessId, productId) {
      return images.delete(`${businessId}:${productId}`);
    }
  };
}

function makeAuthService(
  setupRequired = false,
  authenticatedUser?: AuthenticatedUser,
  registrationResult?: RegistrationAccepted,
  setupResult?: RegistrationAccepted
): AuthService {
  const user: AuthenticatedUser = authenticatedUser ?? {
    id: 'user-1',
    businessId: 'business-1',
    fullName: 'Local Owner',
    email: 'owner@example.test',
    role: 'owner',
    branchIds: ['branch-1']
  };
  const session = { token: 'test-session', user };
  const registeredUser: AuthenticatedUser = {
    ...user,
    id: 'user-2',
    businessId: 'business-2',
    email: 'another-owner@example.test'
  };
  const sessions = new Map([
    [session.token, session.user],
    ['registered-session', registeredUser]
  ]);
  return {
    async isSetupRequired() { return setupRequired; },
    async setupOwner(_input: SetupOwnerInput) { return setupResult ?? session; },
    async registerBusiness(_input: SetupOwnerInput) {
      return registrationResult ?? { token: 'registered-session', user: registeredUser };
    },
    async login(_input: LoginInput) { return session; },
    async authenticate(token) { return sessions.get(token) ?? null; },
    async logout() {}
  };
}

function makePartyRepository(): PartyRepository {
  const records: PartyRecord[] = [];
  return {
    async assignLegacyBusinessId() {},
    async list(businessId, kind) {
      return records.filter(record => record.businessId === businessId && (!kind || record.kind === kind));
    },
    async getById(businessId, id) {
      return records.find(record => record.businessId === businessId && record.id === id) ?? null;
    },
    async create(businessId, input) {
      const now = new Date().toISOString();
      const record: PartyRecord = { ...input, id: `party-${records.length + 1}`, businessId, active: true, createdAt: now, updatedAt: now };
      records.push(record);
      return record;
    },
    async update(businessId, id, input) {
      const record = records.find(candidate => candidate.businessId === businessId && candidate.id === id);
      if (!record) return null;
      Object.assign(record, input, { updatedAt: new Date().toISOString() });
      return record;
    }
  };
}

function makeInventoryRepository(): InventoryRepository {
  const purchaseOrders: PurchaseOrder[] = [];
  const purchaseOrderOperations = new Map<string, { fingerprint: string; orderId: string }>();
  const supplierReturns: SupplierReturnRecord[] = [];
  const stockTransfers: StockTransferRecord[] = [];
  return {
    async ensureIndexes() {},
    async listBalances(_businessId, branchId) {
      return [{ productId: 'product-1', branchId, name: 'Tea', sku: 'TEA-001', priceMinor: 12500, currency: 'KES', onHand: 5, updatedAt: null }];
    },
    async listMovements() { return []; },
    async listReceivings() { return []; },
    async listPurchaseOrders(businessId, branchId) {
      return purchaseOrders.filter(order => order.businessId === businessId && order.branchId === branchId);
    },
    async listSupplierReturns(businessId, branchId) {
      return supplierReturns.filter(record => record.businessId === businessId && record.branchId === branchId);
    },
    async listStockTransfers(businessId, branchId) {
      return stockTransfers.filter(record =>
        record.businessId === businessId &&
        (record.sourceBranchId === branchId || record.destinationBranchId === branchId)
      );
    },
    async createStockTransfer(command: CreateStockTransferCommand) {
      const now = new Date().toISOString();
      const transfer: StockTransferRecord = {
        id: `stock-transfer-${stockTransfers.length + 1}`,
        businessId: command.businessId,
        sourceBranchId: command.sourceBranchId,
        destinationBranchId: command.destinationBranchId,
        status: 'in_transit',
        lines: command.lines.map(line => ({
          productId: line.productId,
          productName: 'Tea',
          quantity: line.quantity,
          acceptedQuantity: 0,
          rejectedQuantity: 0
        })),
        createdBy: command.actorId,
        idempotencyKey: command.idempotencyKey,
        createdAt: now,
        updatedAt: now,
        receipts: []
      };
      stockTransfers.push(transfer);
      return {
        transfer,
        movements: transfer.lines.map((line, index) => ({
          id: `transfer-dispatch-${index}`,
          productId: line.productId,
          branchId: command.sourceBranchId,
          quantityDelta: -line.quantity,
          reason: `Transfer ${transfer.id} dispatched`,
          type: 'transfer_dispatch' as const,
          sourceDocumentId: transfer.id,
          actorId: command.actorId,
          idempotencyKey: `transfer-dispatch-${transfer.id}-${index}`,
          balanceAfter: 5 - line.quantity,
          createdAt: now
        }))
      };
    },
    async receiveStockTransfer(command: ReceiveStockTransferCommand) {
      const transfer = stockTransfers.find(record =>
        record.businessId === command.businessId && record.id === command.transferId
      );
      if (!transfer) throw new Error('transfer missing');
      const now = new Date().toISOString();
      const receipt: StockTransferReceipt = {
        id: `stock-transfer-receipt-${transfer.receipts.length + 1}`,
        transferId: transfer.id,
        businessId: command.businessId,
        sourceBranchId: transfer.sourceBranchId,
        destinationBranchId: transfer.destinationBranchId,
        receivedBy: command.actorId,
        lines: command.lines,
        ...(command.rejectionReason ? { rejectionReason: command.rejectionReason } : {}),
        idempotencyKey: command.idempotencyKey,
        createdAt: now
      };
      for (const receivedLine of command.lines) {
        const line = transfer.lines.find(candidate => candidate.productId === receivedLine.productId);
        if (line) {
          line.acceptedQuantity += receivedLine.acceptedQuantity;
          line.rejectedQuantity += receivedLine.rejectedQuantity;
        }
      }
      transfer.status = transfer.lines.every(line => line.acceptedQuantity + line.rejectedQuantity === line.quantity)
        ? 'completed'
        : 'partially_received';
      transfer.updatedAt = now;
      transfer.receipts.push(receipt);
      return {
        transfer,
        receipt,
        movements: command.lines.map((line, index) => ({
          id: `transfer-receipt-movement-${index}`,
          productId: line.productId,
          branchId: command.branchId,
          quantityDelta: line.acceptedQuantity,
          reason: 'Stock transfer received',
          type: 'transfer_receipt' as const,
          sourceDocumentId: transfer.id,
          actorId: command.actorId,
          idempotencyKey: `${command.idempotencyKey}-${index}`,
          balanceAfter: line.acceptedQuantity,
          createdAt: now
        }))
      };
    },
    async returnGoods(command: CreateSupplierReturnCommand) {
      const now = new Date().toISOString();
      const record: SupplierReturnRecord = {
        id: 'supplier-return-1',
        businessId: command.businessId,
        branchId: command.branchId,
        returnNumber: 'SR-00000001',
        receivingId: command.receivingId,
        receivingDocumentNumber: 'INV-2026-001',
        supplierId: 'supplier-1',
        supplierName: 'Fresh Foods Ltd',
        currency: 'KES',
        status: 'returned',
        reason: command.reason,
        lines: command.lines.map(line => ({
          productId: line.productId,
          productName: 'Tea',
          quantity: line.quantity,
          unitCostMinor: 12500,
          lineTotalMinor: line.quantity * 12500
        })),
        totalCostMinor: command.lines.reduce((total, line) => total + line.quantity * 12500, 0),
        actorId: command.actorId,
        idempotencyKey: command.idempotencyKey,
        createdAt: now
      };
      supplierReturns.push(record);
      return {
        supplierReturn: record,
        movements: record.lines.map((line, index) => ({
          id: `return-movement-${index}`,
          productId: line.productId,
          branchId: command.branchId,
          quantityDelta: -line.quantity,
          reason: `Supplier return ${record.returnNumber}: ${record.reason}`,
          type: 'supplier_return' as const,
          sourceDocumentId: record.id,
          actorId: command.actorId,
          idempotencyKey: `return-${record.id}-${index}`,
          balanceAfter: 5 - line.quantity,
          createdAt: now
        }))
      };
    },
    async createPurchaseOrder(command) {
      const fingerprint = JSON.stringify({
        supplierId: command.supplierId,
        currency: command.currency,
        expectedDeliveryDate: command.expectedDeliveryDate ?? null,
        discountMinor: command.discountMinor ?? 0,
        taxMinor: command.taxMinor ?? 0,
        taxConfiguration: command.taxConfiguration ?? {},
        lines: [...command.lines].sort((a, b) => a.productId.localeCompare(b.productId))
      });
      const operationKey = `${command.businessId}:${command.branchId}:${command.idempotencyKey}`;
      const existingOperation = purchaseOrderOperations.get(operationKey);
      if (existingOperation) {
        if (existingOperation.fingerprint !== fingerprint) throw new IdempotencyConflictError();
        return purchaseOrders.find(order => order.id === existingOperation.orderId)!;
      }
      const now = new Date().toISOString();
      const order: PurchaseOrder = {
        id: 'purchase-order-1',
        businessId: command.businessId,
        branchId: command.branchId,
        orderNumber: 'PO-00000001',
        supplierId: command.supplierId,
        supplierName: 'Fresh Foods Ltd',
        currency: command.currency,
        status: 'draft',
        lines: command.lines.map(line => ({
          productId: line.productId,
          productName: 'Tea',
          quantity: line.quantity,
          receivedQuantity: 0,
          unitCostMinor: line.unitCostMinor,
          lineTotalMinor: line.quantity * line.unitCostMinor
        })),
        totalCostMinor: command.lines.reduce((total, line) => total + line.quantity * line.unitCostMinor, 0),
        createdBy: command.actorId,
        approvedBy: null,
        approvedAt: null,
        createdAt: now,
        updatedAt: now
      };
      purchaseOrders.push(order);
      purchaseOrderOperations.set(operationKey, { fingerprint, orderId: order.id });
      return order;
    },
    async approvePurchaseOrder(command) {
      const index = purchaseOrders.findIndex(order =>
        order.id === command.purchaseOrderId &&
        order.businessId === command.businessId &&
        order.branchId === command.branchId
      );
      if (index < 0) throw new Error('missing');
      const current = purchaseOrders[index];
      if (!current) throw new Error('missing');
      if (current.status !== 'draft') throw new PurchaseOrderStateError();
      const approved = {
        ...current,
        status: 'approved' as const,
        approvedBy: command.actorId,
        approvedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      purchaseOrders[index] = approved;
      return approved;
    },
    async adjust(command: InventoryAdjustmentCommand): Promise<InventoryAdjustmentResult> {
      const movement: StockMovement = {
        id: 'movement-1',
        productId: command.productId,
        branchId: command.branchId,
        quantityDelta: command.quantityDelta,
        reason: command.reason,
        type: 'adjustment',
        sourceDocumentId: null,
        actorId: command.actorId,
        idempotencyKey: command.idempotencyKey,
        balanceAfter: 5 + command.quantityDelta,
        createdAt: new Date().toISOString()
      };
      return { movement, balance: movement.balanceAfter };
    },
    async receive(command: ReceiveGoodsCommand): Promise<ReceiveGoodsResult> {
      const receiving = {
        id: 'receiving-1',
        businessId: command.businessId,
        branchId: command.branchId,
        supplierId: command.supplierId,
        supplierName: 'Fresh Foods Ltd',
        purchaseOrderId: command.purchaseOrderId ?? null,
        documentNumber: command.documentNumber,
        currency: command.currency,
        status: 'received' as const,
        lines: command.lines.map(line => ({
          ...line,
          productName: 'Tea',
          returnedQuantity: 0,
          lineTotalMinor: line.quantity * line.unitCostMinor
        })),
        totalCostMinor: command.lines.reduce((total, line) => total + line.quantity * line.unitCostMinor, 0),
        actorId: command.actorId,
        idempotencyKey: command.idempotencyKey,
        createdAt: new Date().toISOString()
      };
      return {
        receiving,
        movements: command.lines.map((line, index) => ({
          id: `receiving-movement-${index}`,
          productId: line.productId,
          branchId: command.branchId,
          quantityDelta: line.quantity,
          reason: `Supplier delivery ${command.documentNumber}`,
          type: 'receiving' as const,
          sourceDocumentId: receiving.id,
          actorId: command.actorId,
          idempotencyKey: `${command.idempotencyKey}-${index}`,
          balanceAfter: line.quantity,
          createdAt: receiving.createdAt
        }))
      };
    }
  };
}

function makeSalesRepository(): SalesRepository {
  let taxPolicy: TaxPolicy | null = null;
  let currentShift: RegisterShift | null = null;
  const heldSales: HeldSaleRecord[] = [];
  return {
    async ensureIndexes() {},
    async getTaxPolicy() { return taxPolicy; },
    async setTaxPolicy(businessId: string, actorId: string, input: TaxPolicyInput) {
      taxPolicy = {
        ...input,
        id: 'tax-policy-1',
        businessId,
        currency: 'KES',
        updatedBy: actorId,
        updatedAt: new Date().toISOString()
      };
      return taxPolicy;
    },
    async clearTaxPolicy() { taxPolicy = null; },
    async getCurrentShift() { return currentShift; },
    async listHeldSales(businessId, branchId) {
      return heldSales.filter(held => held.businessId === businessId && held.branchId === branchId && held.status === 'held');
    },
    async holdSale(command: HoldSaleCommand) {
      const now = new Date().toISOString();
      const heldSale: HeldSaleRecord = {
        id: `held-${heldSales.length + 1}`,
        businessId: command.businessId,
        branchId: command.branchId,
        heldBy: command.actorId,
        ...(command.label ? { label: command.label } : {}),
        ...(command.customerId ? { customerId: command.customerId, customerName: 'Test customer' } : {}),
        lines: command.lines.map(line => ({
          productId: line.productId,
          productName: 'Tea',
          quantity: line.quantity
        })),
        status: 'held',
        idempotencyKey: command.idempotencyKey,
        createdAt: now,
        updatedAt: now
      };
      heldSales.push(heldSale);
      return heldSale;
    },
    async cancelHeldSale(command: CancelHeldSaleCommand) {
      const heldSale = heldSales.find(record =>
        record.businessId === command.businessId &&
        record.branchId === command.branchId &&
        record.id === command.heldSaleId
      );
      if (!heldSale) throw new HeldSaleNotFoundError();
      if (!command.canCancelOthers && heldSale.heldBy !== command.actorId) throw new HeldSaleOwnershipError();
      if (heldSale.status === 'completed') throw new HeldSaleConflictError();
      heldSale.status = 'cancelled';
      heldSale.updatedAt = new Date().toISOString();
      return heldSale;
    },
    async openShift(command: OpenShiftCommand) {
      if (currentShift?.status === 'open') throw new RegisterAlreadyOpenError();
      currentShift = {
        id: 'shift-1',
        businessId: command.businessId,
        branchId: command.branchId,
        openedBy: command.actorId,
        openedAt: new Date().toISOString(),
        openingFloatMinor: command.openingFloatMinor,
        cashSalesMinor: 0,
        status: 'open'
      };
      return currentShift;
    },
    async closeShift(command: CloseShiftCommand) {
      if (!currentShift || currentShift.status !== 'open') throw new RegisterShiftClosedError();
      currentShift = {
        ...currentShift,
        status: 'closed',
        closedBy: command.actorId,
        closedAt: new Date().toISOString(),
        countedCashMinor: command.countedCashMinor,
        expectedCashMinor: currentShift.openingFloatMinor + currentShift.cashSalesMinor,
        varianceMinor: command.countedCashMinor - currentShift.openingFloatMinor - currentShift.cashSalesMinor
      };
      return currentShift;
    },
    async listSales() { return []; },
    async listSaleRefunds() { return []; },
    async refundSale(command: RefundSaleCommand): Promise<RefundSaleResult> {
      const now = new Date().toISOString();
      const refund: SaleRefundRecord = {
        id: 'refund-1',
        businessId: command.businessId,
        branchId: command.branchId,
        refundNumber: 'RF-00000001',
        saleId: command.saleId,
        registerShiftId: 'shift-1',
        currency: 'KES',
        reason: command.reason,
        lines: command.lines.map(line => ({
          productId: line.productId,
          productName: 'Tea',
          quantity: line.quantity,
          amountMinor: 12500 * line.quantity
        })),
        totalRefundMinor: command.lines.reduce((sum, line) => sum + 12500 * line.quantity, 0),
        actorId: command.actorId,
        idempotencyKey: command.idempotencyKey,
        createdAt: now
      };
      const sale: SaleRecord = {
        id: command.saleId,
        businessId: command.businessId,
        branchId: command.branchId,
        registerShiftId: 'shift-1',
        cashierId: 'cashier-1',
        submissionKey: 'sale-submit-0001',
        status: 'partially_refunded',
        currency: 'KES',
        taxPolicy: null,
        lines: [{
          productId: 'product-1',
          productName: 'Tea',
          quantity: 2,
          unitPriceMinor: 12500,
          subtotalMinor: 25000,
          taxMinor: 0,
          totalMinor: 25000,
          returnedQuantity: command.lines[0]?.quantity ?? 0
        }],
        subtotalMinor: 25000,
        taxMinor: 0,
        totalMinor: 25000,
        refundedMinor: refund.totalRefundMinor,
        createdAt: now
      };
      return {
        refund,
        sale,
        movements: [{
          id: 'sale-return-movement-1',
          productId: 'product-1',
          branchId: command.branchId,
          quantityDelta: command.lines[0]?.quantity ?? 0,
          reason: `Sale refund ${refund.refundNumber}: ${command.reason}`,
          type: 'sale_return',
          sourceDocumentId: refund.id,
          actorId: command.actorId,
          idempotencyKey: 'refund-movement-1',
          balanceAfter: 6,
          createdAt: now
        }]
      };
    },
    async checkout(command: CheckoutCommand): Promise<CheckoutResult> {
      const heldSale = command.holdId
        ? heldSales.find(record => record.id === command.holdId && record.status === 'held')
        : undefined;
      if (command.holdId && !heldSale) throw new HeldSaleNotFoundError();
      if (!currentShift || currentShift.status !== 'open') throw new RegisterShiftRequiredError();
      const rateBps = taxPolicy?.rateBps ?? 0;
      const taxMinor = rateBps === 1600 ? 4000 : 0;
      const subtotalMinor = 25000;
      const totalMinor = subtotalMinor + taxMinor;
      if (command.cashTenderedMinor < totalMinor) throw new InsufficientTenderError();
      const now = new Date().toISOString();
      const sale = {
        id: 'sale-1',
        businessId: command.businessId,
        branchId: command.branchId,
        registerShiftId: 'shift-1',
        cashierId: command.actorId,
        submissionKey: command.submissionKey,
        ...(heldSale ? { heldSaleId: heldSale.id } : {}),
        status: 'completed' as const,
        currency: 'KES' as const,
        taxPolicy: taxPolicy ? { name: taxPolicy.name, rateBps, priceIncludesTax: taxPolicy.priceIncludesTax } : null,
        lines: [{
          productId: 'product-1',
          productName: 'Tea',
          quantity: 2,
          unitPriceMinor: 12500,
          subtotalMinor: 25000,
          taxMinor,
          totalMinor
        }],
        subtotalMinor,
        taxMinor,
        totalMinor,
        createdAt: now
      };
      if (heldSale) {
        heldSale.status = 'completed';
        heldSale.completedSaleId = sale.id;
        heldSale.updatedAt = now;
      }
      const payment = {
        id: 'payment-1',
        businessId: command.businessId,
        branchId: command.branchId,
        saleId: sale.id,
        tender: 'cash' as const,
        amountMinor: sale.totalMinor,
        cashTenderedMinor: command.cashTenderedMinor,
        changeMinor: command.cashTenderedMinor - sale.totalMinor,
        status: 'completed' as const,
        createdAt: now
      };
      return {
        sale,
        payment,
        movements: [{
          id: 'sale-movement-1',
          productId: 'product-1',
          branchId: command.branchId,
          quantityDelta: -2,
          reason: `Sale ${sale.id}`,
          type: 'sale',
          sourceDocumentId: sale.id,
          actorId: command.actorId,
          idempotencyKey: 'sale-movement-1',
          balanceAfter: 3,
          createdAt: now
        }]
      };
    }
  };
}

const app = createApp({
  auth: makeAuthService(),
  products: makeRepository(),
  parties: makePartyRepository(),
  inventory: makeInventoryRepository(),
  sales: makeSalesRepository(),
  databaseStatus: () => 'connected'
});

describe('BiasharaOne API foundation', () => {
  it('returns the same generic response for recovery requests regardless of account lookup', async () => {
    const requestedEmails: string[] = [];
    const recoveryConfirmations: string[] = [];
    const identityWorkflows: IdentityWorkflowService = {
      async listAssignableRoles() { return []; },
      async listAssignableBranches() { return []; },
      async createInvitation() { throw new Error('Not used by this test.'); },
      async listInvitations() { return []; },
      async revokeInvitation() {},
      async resendInvitation() { throw new Error('Not used by this test.'); },
      async acceptInvitation() { throw new Error('Not used by this test.'); },
      async requestPasswordRecovery(email) { requestedEmails.push(email); },
      async confirmPasswordRecovery(token) {
        recoveryConfirmations.push(token);
        return 'captured';
      }
    };
    const recoveryApp = createApp({
      auth: makeAuthService(),
      identityWorkflows,
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    const unknownAccount = await request(recoveryApp)
      .post('/api/v1/auth/password-recovery/request')
      .send({ email: 'unknown@example.test' })
      .expect(202);
    const existingAccount = await request(recoveryApp)
      .post('/api/v1/auth/password-recovery/request')
      .send({ email: 'owner@example.test' })
      .expect(202);

    expect(unknownAccount.body).toEqual(existingAccount.body);
    expect(unknownAccount.body).toEqual({
      message: 'If an account matches that email address, recovery instructions will be sent.'
    });
    expect(requestedEmails).toEqual(['unknown@example.test', 'owner@example.test']);

    await request(recoveryApp)
      .post('/api/v1/auth/password-recovery/confirm')
      .send({
        token: 'A'.repeat(43),
        password: 'a-valid-recovery-password',
        userId: 'owner-account'
      })
      .expect(400);
    expect(recoveryConfirmations).toEqual([]);
  });

  it('reports service health', async () => {
    const response = await request(app).get('/health').expect(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.database).toBe('connected');
  });

  it('requires a valid session before accessing products', async () => {
    const response = await request(app).get('/api/v1/products').expect(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
    await request(app).get('/api/v1/products').set('Authorization', 'Bearer invalid').expect(401);
  });

  it('supports first-run owner setup without returning password data', async () => {
    const setupApp = createApp({
      auth: makeAuthService(true),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    await request(setupApp).get('/api/v1/setup').expect(200, { setupRequired: true });
    const response = await request(setupApp).post('/api/v1/setup').send({
      businessName: 'Local Shop',
      fullName: 'Local Owner',
      email: 'OWNER@example.test',
      password: 'a-long-local-password'
    }).expect(201);
    expect(response.body.token).toBe('test-session');
    expect(response.body.user.email).toBe('owner@example.test');
    expect(response.body.user.passwordHash).toBeUndefined();
  });

  it('registers additional local businesses with isolated catalogue and contact data', async () => {
    const isolatedApp = createApp({
      auth: makeAuthService(),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    await request(isolatedApp).post('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Tea', sku: 'TEA-001', priceMinor: 12500 })
      .expect(201);
    await request(isolatedApp).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'customer', name: 'First Business Customer' })
      .expect(201);

    const registered = await request(isolatedApp).post('/api/v1/auth/register')
      .send({
        businessName: 'Second Shop',
        fullName: 'Second Owner',
        email: 'another-owner@example.test',
        password: 'a-long-local-password'
      })
      .expect(201);
    expect(registered.body.user.businessId).toBe('business-2');
    expect(registered.body.user.passwordHash).toBeUndefined();

    await request(isolatedApp).post('/api/v1/products')
      .set('Authorization', 'Bearer registered-session')
      .send({ name: 'Coffee', sku: 'TEA-001', priceMinor: 15200 })
      .expect(201);
    await request(isolatedApp).post('/api/v1/parties')
      .set('Authorization', 'Bearer registered-session')
      .send({ kind: 'customer', name: 'Second Business Customer' })
      .expect(201);

    const firstBusinessProducts = await request(isolatedApp).get('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    const secondBusinessProducts = await request(isolatedApp).get('/api/v1/products')
      .set('Authorization', 'Bearer registered-session')
      .expect(200);
    expect(firstBusinessProducts.body.data.map((product: ProductRecord) => product.name)).toEqual(['Tea']);
    expect(secondBusinessProducts.body.data.map((product: ProductRecord) => product.name)).toEqual(['Coffee']);
    const firstBusinessParties = await request(isolatedApp).get('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    const secondBusinessParties = await request(isolatedApp).get('/api/v1/parties')
      .set('Authorization', 'Bearer registered-session')
      .expect(200);
    expect(firstBusinessParties.body.data.map((party: PartyRecord) => party.name)).toEqual(['First Business Customer']);
    expect(secondBusinessParties.body.data.map((party: PartyRecord) => party.name)).toEqual(['Second Business Customer']);
  });

  it('returns a generic accepted response for PostgreSQL setup and registration without exposing a session', async () => {
    const registrationResult: RegistrationAccepted = {
      status: 'accepted',
      message: 'Registration request received. You can now try signing in.'
    };
    const registrationApp = createApp({
      auth: makeAuthService(false, undefined, registrationResult, registrationResult),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    const ownerInput = {
      businessName: 'Another Shop',
      fullName: 'Another Owner',
      email: 'another-owner@example.test',
      password: 'a-long-local-password'
    };
    await request(registrationApp).post('/api/v1/setup')
      .send(ownerInput)
      .expect(202, registrationResult);
    await request(registrationApp).post('/api/v1/auth/register')
      .send(ownerInput)
      .expect(202, registrationResult);
  });

  it('validates local business registration fields', async () => {
    const response = await request(app).post('/api/v1/auth/register')
      .send({ businessName: 'X', fullName: 'Owner', email: 'not-an-email', password: 'short' })
      .expect(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.field_errors.length).toBeGreaterThan(0);
  });

  it('creates and lists a valid product', async () => {
    const created = await request(app).post('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Tea', sku: 'TEA-001', priceMinor: 12500, currency: 'KES' })
      .expect(201);
    expect(created.body.data.name).toBe('Tea');
    expect(created.body.data.priceMinor).toBe(12500);
    const listed = await request(app).get('/api/v1/products').set('Authorization', 'Bearer test-session').expect(200);
    expect(listed.body.data).toHaveLength(1);
  });

  it('updates products only within the authenticated business', async () => {
    const created = await request(app).post('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Tea', sku: 'TEA-001', priceMinor: 12500 })
      .expect(201);
    const updated = await request(app).put(`/api/v1/products/${created.body.data.id}`)
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Green tea', sku: null, priceMinor: 13000, active: false })
      .expect(200);
    expect(updated.body.data).toMatchObject({
      id: created.body.data.id,
      name: 'Green tea',
      priceMinor: 13000,
      active: false
    });
    expect(updated.body.data).not.toHaveProperty('sku');
    await request(app).put(`/api/v1/products/${created.body.data.id}`)
      .set('Authorization', 'Bearer registered-session')
      .send({ name: 'Other business update' })
      .expect(404);
    await request(app).put(`/api/v1/products/${created.body.data.id}`)
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Spoofed update', businessId: 'business-2' })
      .expect(400);
  });

  it('stores product images only for products in the authenticated business', async () => {
    const imageApp = createApp({
      auth: makeAuthService(),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    const product = await request(imageApp).post('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Tea', priceMinor: 12500 })
      .expect(201);
    const image = { contentType: 'image/jpeg', dataBase64: Buffer.from([0xff, 0xd8, 0xff]).toString('base64') };
    await request(imageApp).put(`/api/v1/products/${product.body.data.id}/image`)
      .set('Authorization', 'Bearer test-session')
      .send(image)
      .expect(200);
    const loaded = await request(imageApp).get(`/api/v1/products/${product.body.data.id}/image`)
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    expect(loaded.body.data).toEqual(image);
    const otherBusiness = await request(imageApp).get(`/api/v1/products/${product.body.data.id}/image`)
      .set('Authorization', 'Bearer registered-session')
      .expect(200);
    expect(otherBusiness.body.data).toBeNull();
    await request(imageApp).put(`/api/v1/products/${product.body.data.id}/image`)
      .set('Authorization', 'Bearer registered-session')
      .send(image)
      .expect(404);
  });

  it('allows the owner to remove an optional tax policy', async () => {
    const taxApp = createApp({
      auth: makeAuthService(),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    const headers = { Authorization: 'Bearer test-session' };
    await request(taxApp).put('/api/v1/tax/policy').set(headers)
      .send({ name: 'Standard rate', rateBps: 1600, priceIncludesTax: true })
      .expect(200);
    await request(taxApp).delete('/api/v1/tax/policy').set(headers).expect(204);
    const policy = await request(taxApp).get('/api/v1/tax/policy').set(headers).expect(200);
    expect(policy.body.data).toBeNull();
  });

  it('allows cash checkout without configured tax but still requires an open register', async () => {
    const checkoutApp = createApp({
      auth: makeAuthService(),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    const headers = { Authorization: 'Bearer test-session' };

    await request(checkoutApp).post('/api/v1/sales')
      .set(headers)
      .send({
        submissionKey: 'sale-submit-0001',
        lines: [{ productId: 'product-1', quantity: 2 }],
        cashTenderedMinor: 30000
      })
      .expect(409);

    await request(checkoutApp).post('/api/v1/registers/open')
      .set(headers)
      .send({ openingFloatMinor: 50000 })
      .expect(201);
    const sale = await request(checkoutApp).post('/api/v1/sales')
      .set(headers)
      .send({
        submissionKey: 'sale-submit-0001',
        lines: [{ productId: 'product-1', quantity: 2 }],
        cashTenderedMinor: 25000
      })
      .expect(201);
    expect(sale.body.data.sale).toMatchObject({
      subtotalMinor: 25000,
      taxMinor: 0,
      totalMinor: 25000,
      taxPolicy: null,
      registerShiftId: 'shift-1'
    });
    expect(sale.body.data.payment).toMatchObject({
      tender: 'cash',
      amountMinor: 25000,
      cashTenderedMinor: 25000,
      changeMinor: 0
    });
  });

  it('records manager-authorized sale refunds and rejects cashier attempts', async () => {
    const refundApp = createApp({
      auth: makeAuthService(),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    const headers = { Authorization: 'Bearer test-session' };
    const response = await request(refundApp).post('/api/v1/sales/sale-1/refunds')
      .set(headers)
      .send({
        reason: 'Item returned',
        idempotencyKey: 'refund-request-001',
        lines: [{ productId: 'product-1', quantity: 1 }]
      })
      .expect(201);
    expect(response.body.data.refund).toMatchObject({
      saleId: 'sale-1',
      refundNumber: 'RF-00000001',
      totalRefundMinor: 12500
    });
    await request(refundApp).get('/api/v1/sale-refunds').set(headers).expect(200);
    await request(refundApp).post('/api/v1/sales/sale-1/refunds')
      .set(headers)
      .send({
        reason: 'Invalid partial amount',
        idempotencyKey: 'refund-request-002',
        lines: [{ productId: 'product-1', quantity: 1.5 }]
      })
      .expect(400);

    const cashier: AuthenticatedUser = {
      id: 'cashier-1',
      businessId: 'business-1',
      fullName: 'Local Cashier',
      email: 'cashier@example.test',
      role: 'cashier',
      branchIds: ['branch-1']
    };
    const cashierApp = createApp({
      auth: makeAuthService(false, cashier),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    await request(cashierApp).post('/api/v1/sales/sale-1/refunds')
      .set({ Authorization: 'Bearer test-session' })
      .send({
        reason: 'Item returned',
        idempotencyKey: 'refund-request-003',
        lines: [{ productId: 'product-1', quantity: 1 }]
      })
      .expect(403);
  });

  it('creates, lists and cancels a held sale without requiring an open register', async () => {
    const cashier: AuthenticatedUser = {
      id: 'cashier-1',
      businessId: 'business-1',
      fullName: 'Local Cashier',
      email: 'cashier@example.test',
      role: 'cashier',
      branchIds: ['branch-1']
    };
    const holdApp = createApp({
      auth: makeAuthService(false, cashier),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    const headers = { Authorization: 'Bearer test-session' };
    const held = await request(holdApp).post('/api/v1/sales/holds')
      .set(headers)
      .send({
        idempotencyKey: 'hold-request-0001',
        label: 'Customer at counter',
        lines: [{ productId: 'product-1', quantity: 2 }]
      })
      .expect(201);
    expect(held.body.data).toMatchObject({
      label: 'Customer at counter',
      status: 'held',
      lines: [{ productId: 'product-1', quantity: 2 }]
    });
    await request(holdApp).get('/api/v1/sales/holds').set(headers).expect(200);
    const cancelled = await request(holdApp).post(`/api/v1/sales/holds/${held.body.data.id}/cancel`)
      .set(headers)
      .expect(200);
    expect(cancelled.body.data.status).toBe('cancelled');
  });

  it('scopes stock balances and adjustments to the assigned branch', async () => {
    const manager: AuthenticatedUser = {
      id: 'manager-1',
      businessId: 'business-1',
      fullName: 'Branch Manager',
      email: 'manager@example.test',
      role: 'branch_manager',
      branchIds: ['branch-1', 'branch-2']
    };
    const branchApp = createApp({
      auth: makeAuthService(false, manager),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    const inventory = await request(branchApp).get('/api/v1/inventory')
      .set('Authorization', 'Bearer test-session')
      .set('X-Branch-Id', 'branch-2')
      .expect(200);
    expect(inventory.headers['x-biasharaone-branch-id']).toBe('branch-2');
    expect(inventory.body.data[0]).toMatchObject({ productId: 'product-1', branchId: 'branch-2', onHand: 5 });

    const adjustment = await request(branchApp).post('/api/v1/inventory/adjustments')
      .set('Authorization', 'Bearer test-session')
      .set('X-Branch-Id', 'branch-2')
      .send({ productId: 'product-1', quantityDelta: 4, reason: 'Opening count', idempotencyKey: 'adjustment-0001' })
      .expect(201);
    expect(adjustment.body.data.movement).toMatchObject({
      productId: 'product-1',
      branchId: 'branch-2',
      quantityDelta: 4,
      actorId: 'manager-1'
    });

    const invalidAdjustment = await request(branchApp).post('/api/v1/inventory/adjustments')
      .set('Authorization', 'Bearer test-session')
      .send({ productId: 'product-1', quantityDelta: 0, reason: 'No change', idempotencyKey: 'adjustment-0002' })
      .expect(400);
    expect(invalidAdjustment.body.error.code).toBe('VALIDATION_ERROR');
    await request(branchApp).get('/api/v1/inventory')
      .set('Authorization', 'Bearer test-session')
      .set('X-Branch-Id', 'branch-outside-membership')
      .expect(403);
  });

  it('dispatches and receives branch stock transfers only within the assigned business branches', async () => {
    const manager: AuthenticatedUser = {
      id: 'manager-1',
      businessId: 'business-1',
      fullName: 'Branch Manager',
      email: 'manager@example.test',
      role: 'branch_manager',
      branchIds: ['branch-1', 'branch-2']
    };
    const inventory = makeInventoryRepository();
    const transferApp = createApp({
      auth: makeAuthService(false, manager),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory,
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    const dispatched = await request(transferApp).post('/api/v1/inventory/transfers')
      .set('Authorization', 'Bearer test-session')
      .send({
        destinationBranchId: 'branch-2',
        idempotencyKey: 'transfer-request-001',
        lines: [{ productId: 'product-1', quantity: 3 }]
      })
      .expect(201);
    expect(dispatched.body.data.transfer).toMatchObject({
      sourceBranchId: 'branch-1',
      destinationBranchId: 'branch-2',
      status: 'in_transit',
      lines: [{ quantity: 3 }]
    });

    await request(transferApp).get('/api/v1/inventory/transfers')
      .set('Authorization', 'Bearer test-session')
      .set('X-Branch-Id', 'branch-2')
      .expect(200)
      .expect(response => expect(response.body.data).toHaveLength(1));

    const receipt = await request(transferApp)
      .post(`/api/v1/inventory/transfers/${dispatched.body.data.transfer.id}/receive`)
      .set('Authorization', 'Bearer test-session')
      .set('X-Branch-Id', 'branch-2')
      .send({
        idempotencyKey: 'transfer-receipt-001',
        rejectionReason: 'One item arrived damaged',
        lines: [{ productId: 'product-1', acceptedQuantity: 2, rejectedQuantity: 1 }]
      })
      .expect(200);
    expect(receipt.body.data.transfer.lines[0]).toMatchObject({ acceptedQuantity: 2, rejectedQuantity: 1 });
    expect(receipt.body.data.receipt.receivedBy).toBe('manager-1');

    await request(transferApp)
      .post(`/api/v1/inventory/transfers/${dispatched.body.data.transfer.id}/receive`)
      .set('Authorization', 'Bearer test-session')
      .set('X-Branch-Id', 'branch-2')
      .send({
        idempotencyKey: 'transfer-receipt-no-reason',
        lines: [{ productId: 'product-1', acceptedQuantity: 0, rejectedQuantity: 1 }]
      })
      .expect(400);

    await request(transferApp).post('/api/v1/inventory/transfers')
      .set('Authorization', 'Bearer test-session')
      .send({
        destinationBranchId: 'branch-outside-membership',
        idempotencyKey: 'transfer-request-002',
        lines: [{ productId: 'product-1', quantity: 1 }]
      })
      .expect(403);

    const inventoryOfficer: AuthenticatedUser = {
      id: 'inventory-1',
      businessId: 'business-1',
      fullName: 'Inventory Officer',
      email: 'inventory@example.test',
      role: 'inventory_officer',
      branchIds: ['branch-1', 'branch-2']
    };
    const restrictedApp = createApp({
      auth: makeAuthService(false, inventoryOfficer),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory,
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    await request(restrictedApp).post('/api/v1/inventory/transfers')
      .set('Authorization', 'Bearer test-session')
      .send({
        destinationBranchId: 'branch-2',
        idempotencyKey: 'transfer-officer-001',
        lines: [{ productId: 'product-1', quantity: 1 }]
      })
      .expect(403);
  });

  it('allows inventory officers to receive supplier goods and rejects malformed receiving lines', async () => {
    const inventoryOfficer: AuthenticatedUser = {
      id: 'inventory-1',
      businessId: 'business-1',
      fullName: 'Inventory Officer',
      email: 'inventory@example.test',
      role: 'inventory_officer',
      branchIds: ['branch-1']
    };
    const receivingApp = createApp({
      auth: makeAuthService(false, inventoryOfficer),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    const response = await request(receivingApp).post('/api/v1/inventory/receivings')
      .set('Authorization', 'Bearer test-session')
      .send({
        supplierId: 'supplier-1',
        documentNumber: 'INV-2026-001',
        idempotencyKey: 'receiving-request-001',
        lines: [{ productId: 'product-1', quantity: 12, unitCostMinor: 24000 }]
      })
      .expect(201);
    expect(response.body.data.receiving).toMatchObject({
      supplierId: 'supplier-1',
      branchId: 'branch-1',
      actorId: 'inventory-1',
      totalCostMinor: 288000
    });
    expect(response.body.data.movements[0]).toMatchObject({
      type: 'receiving',
      quantityDelta: 12,
      sourceDocumentId: 'receiving-1'
    });

    const invalid = await request(receivingApp).post('/api/v1/inventory/receivings')
      .set('Authorization', 'Bearer test-session')
      .send({
        supplierId: 'supplier-1',
        documentNumber: 'INV-2026-002',
        idempotencyKey: 'receiving-request-002',
        lines: [
          { productId: 'product-1', quantity: 1, unitCostMinor: 100 },
          { productId: 'product-1', quantity: 2, unitCostMinor: 200 }
        ]
      })
      .expect(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    await request(receivingApp).post('/api/v1/inventory/receivings')
      .set('Authorization', 'Bearer test-session')
      .set('X-Branch-Id', 'branch-outside-membership')
      .send({
        supplierId: 'supplier-1',
        documentNumber: 'INV-2026-004',
        idempotencyKey: 'receiving-request-004',
        lines: [{ productId: 'product-1', quantity: 1, unitCostMinor: 100 }]
      })
      .expect(403);
  });

  it('creates and approves branch purchase orders while restricting purchasing writes by role', async () => {
    const inventory = makeInventoryRepository();
    const ownerApp = createApp({
      auth: makeAuthService(false),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory,
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    const created = await request(ownerApp).post('/api/v1/purchase-orders')
      .set('Authorization', 'Bearer test-session')
      .send({
        supplierId: 'supplier-1',
        idempotencyKey: 'purchase-order-create-001',
        lines: [{ productId: 'product-1', quantity: 3, unitCostMinor: 12500 }]
      })
      .expect(201);
    expect(created.body.data).toMatchObject({
      id: 'purchase-order-1',
      branchId: 'branch-1',
      supplierId: 'supplier-1',
      status: 'draft',
      totalCostMinor: 37500,
      lines: [{ quantity: 3, receivedQuantity: 0, unitCostMinor: 12500 }]
    });
    const retried = await request(ownerApp).post('/api/v1/purchase-orders')
      .set('Authorization', 'Bearer test-session')
      .send({
        supplierId: 'supplier-1',
        idempotencyKey: 'purchase-order-create-001',
        lines: [{ productId: 'product-1', quantity: 3, unitCostMinor: 12500 }]
      })
      .expect(201);
    expect(retried.body.data.id).toBe(created.body.data.id);
    await request(ownerApp).post('/api/v1/purchase-orders')
      .set('Authorization', 'Bearer test-session')
      .send({
        supplierId: 'supplier-1',
        idempotencyKey: 'purchase-order-create-001',
        lines: [{ productId: 'product-1', quantity: 4, unitCostMinor: 12500 }]
      })
      .expect(409);

    const approved = await request(ownerApp).post(`/api/v1/purchase-orders/${created.body.data.id}/approve`)
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    expect(approved.body.data).toMatchObject({ status: 'approved', approvedBy: 'user-1' });
    await request(ownerApp).get('/api/v1/purchase-orders')
      .set('Authorization', 'Bearer test-session')
      .expect(200)
      .expect(response => expect(response.body.data[0].status).toBe('approved'));

    const linkedReceiving = await request(ownerApp).post('/api/v1/inventory/receivings')
      .set('Authorization', 'Bearer test-session')
      .send({
        supplierId: 'supplier-1',
        purchaseOrderId: created.body.data.id,
        documentNumber: 'PO-INV-001',
        idempotencyKey: 'po-receiving-001',
        lines: [{ productId: 'product-1', quantity: 1, unitCostMinor: 12500 }]
      })
      .expect(201);
    expect(linkedReceiving.body.data.receiving.purchaseOrderId).toBe(created.body.data.id);

    await request(ownerApp).post(`/api/v1/purchase-orders/${created.body.data.id}/approve`)
      .set('Authorization', 'Bearer test-session')
      .expect(409);

    const cashier: AuthenticatedUser = {
      id: 'cashier-1',
      businessId: 'business-1',
      fullName: 'Local Cashier',
      email: 'cashier@example.test',
      role: 'cashier',
      branchIds: ['branch-1']
    };
    const cashierApp = createApp({
      auth: makeAuthService(false, cashier),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory,
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    await request(cashierApp).get('/api/v1/purchase-orders')
      .set('Authorization', 'Bearer test-session')
      .expect(403);
    await request(cashierApp).post('/api/v1/purchase-orders')
      .set('Authorization', 'Bearer test-session')
      .send({ supplierId: 'supplier-1', lines: [{ productId: 'product-1', quantity: 1, unitCostMinor: 100 }] })
      .expect(403);
  });

  it('records authorized supplier returns and rejects malformed return lines', async () => {
    const inventory = makeInventoryRepository();
    const ownerApp = createApp({
      auth: makeAuthService(false),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory,
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    const response = await request(ownerApp).post('/api/v1/supplier-returns')
      .set('Authorization', 'Bearer test-session')
      .send({
        receivingId: 'receiving-1',
        reason: 'Damaged packaging',
        idempotencyKey: 'supplier-return-001',
        lines: [{ productId: 'product-1', quantity: 2 }]
      })
      .expect(201);
    expect(response.body.data.supplierReturn).toMatchObject({
      returnNumber: 'SR-00000001',
      receivingId: 'receiving-1',
      reason: 'Damaged packaging',
      totalCostMinor: 25000
    });
    expect(response.body.data.movements[0]).toMatchObject({
      type: 'supplier_return',
      quantityDelta: -2,
      sourceDocumentId: 'supplier-return-1'
    });
    await request(ownerApp).get('/api/v1/supplier-returns')
      .set('Authorization', 'Bearer test-session')
      .expect(200)
      .expect(result => expect(result.body.data).toHaveLength(1));

    const malformed = await request(ownerApp).post('/api/v1/supplier-returns')
      .set('Authorization', 'Bearer test-session')
      .send({
        receivingId: 'receiving-1',
        reason: 'Damaged packaging',
        idempotencyKey: 'supplier-return-002',
        lines: [
          { productId: 'product-1', quantity: 1 },
          { productId: 'product-1', quantity: 1 }
        ]
      })
      .expect(400);
    expect(malformed.body.error.code).toBe('VALIDATION_ERROR');

    const cashier: AuthenticatedUser = {
      id: 'cashier-1',
      businessId: 'business-1',
      fullName: 'Local Cashier',
      email: 'cashier@example.test',
      role: 'cashier',
      branchIds: ['branch-1']
    };
    const cashierApp = createApp({
      auth: makeAuthService(false, cashier),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory,
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    await request(cashierApp).post('/api/v1/supplier-returns')
      .set('Authorization', 'Bearer test-session')
      .send({
        receivingId: 'receiving-1',
        reason: 'Damaged packaging',
        idempotencyKey: 'supplier-return-003',
        lines: [{ productId: 'product-1', quantity: 1 }]
      })
      .expect(403);
  });

  it('enforces role permissions for catalogue and customer/supplier records', async () => {
    const cashier: AuthenticatedUser = {
      id: 'cashier-1',
      businessId: 'business-1',
      fullName: 'Local Cashier',
      email: 'cashier@example.test',
      role: 'cashier',
      branchIds: ['branch-1']
    };
    const partyRepository = makePartyRepository();
    const cashierApp = createApp({
      auth: makeAuthService(false, cashier),
      products: makeRepository(),
      parties: partyRepository,
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    await request(cashierApp).get('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    const productWrite = await request(cashierApp).post('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Tea', priceMinor: 12500 })
      .expect(403);
    expect(productWrite.body.error.code).toBe('FORBIDDEN');

    const customer = await request(cashierApp).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'customer', name: 'Amina Traders' })
      .expect(201);
    await request(cashierApp).put(`/api/v1/parties/${customer.body.data.id}`)
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Amina Traders Limited' })
      .expect(200);
    const supplier = await partyRepository.create('business-1', { kind: 'supplier', name: 'Owner Supplier' });
    await request(cashierApp).put(`/api/v1/parties/${supplier.id}`)
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Changed Supplier' })
      .expect(403);
    const supplierWrite = await request(cashierApp).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'supplier', name: 'Fresh Foods Ltd' })
      .expect(403);
    expect(supplierWrite.body.error.code).toBe('FORBIDDEN');
    await request(cashierApp).post('/api/v1/inventory/receivings')
      .set('Authorization', 'Bearer test-session')
      .send({
        supplierId: 'supplier-1',
        documentNumber: 'INV-2026-003',
        idempotencyKey: 'receiving-request-003',
        lines: [{ productId: 'product-1', quantity: 3, unitCostMinor: 100 }]
      })
      .expect(403);
    await request(cashierApp).put('/api/v1/tax/policy')
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Tax', rateBps: 1600, priceIncludesTax: false })
      .expect(403);
    await request(cashierApp).delete('/api/v1/tax/policy')
      .set('Authorization', 'Bearer test-session')
      .expect(403);
    await request(cashierApp).post('/api/v1/sales')
      .set('Authorization', 'Bearer test-session')
      .send({
        submissionKey: 'sale-submit-0002',
        lines: [{ productId: 'product-1', quantity: 1 }],
        cashTenderedMinor: 15000
      })
      .expect(409);

    const directory = await request(cashierApp).get('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    expect(directory.body.data.map((party: PartyRecord) => party.kind)).toEqual(['customer']);
    await request(cashierApp).get('/api/v1/parties?kind=supplier')
      .set('Authorization', 'Bearer test-session')
      .expect(403);
  });

  it('grants inventory officers catalogue and supplier access without customer access', async () => {
    const inventoryOfficer: AuthenticatedUser = {
      id: 'inventory-1',
      businessId: 'business-1',
      fullName: 'Inventory Officer',
      email: 'inventory@example.test',
      role: 'inventory_officer',
      branchIds: ['branch-1']
    };
    const inventoryApp = createApp({
      auth: makeAuthService(false, inventoryOfficer),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    await request(inventoryApp).post('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Tea', priceMinor: 12500 })
      .expect(201);
    await request(inventoryApp).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'supplier', name: 'Fresh Foods Ltd' })
      .expect(201);
    await request(inventoryApp).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'customer', name: 'Amina Traders' })
      .expect(403);
    await request(inventoryApp).get('/api/v1/inventory')
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    await request(inventoryApp).post('/api/v1/inventory/adjustments')
      .set('Authorization', 'Bearer test-session')
      .send({ productId: 'product-1', quantityDelta: 3, reason: 'Counted stock', idempotencyKey: 'adjustment-0003' })
      .expect(403);
    const receiving = await request(inventoryApp).post('/api/v1/inventory/receivings')
      .set('Authorization', 'Bearer test-session')
      .send({
        supplierId: 'supplier-1',
        documentNumber: 'INV-2026-003',
        idempotencyKey: 'receiving-request-003',
        lines: [{ productId: 'product-1', quantity: 3, unitCostMinor: 100 }]
      })
      .expect(201);
    expect(receiving.body.data.receiving.actorId).toBe('inventory-1');
  });

  it('requires an assigned branch and rejects branch IDs outside the signed-in user scope', async () => {
    const multiBranchUser: AuthenticatedUser = {
      id: 'manager-1',
      businessId: 'business-1',
      fullName: 'Branch Manager',
      email: 'manager@example.test',
      role: 'branch_manager',
      branchIds: ['branch-1', 'branch-2']
    };
    const branchApp = createApp({
      auth: makeAuthService(false, multiBranchUser),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });

    const defaultBranch = await request(branchApp).get('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    expect(defaultBranch.headers['x-biasharaone-branch-id']).toBe('branch-1');

    const assignedBranch = await request(branchApp).get('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .set('X-Branch-Id', 'branch-2')
      .expect(200);
    expect(assignedBranch.headers['x-biasharaone-branch-id']).toBe('branch-2');

    const deniedBranch = await request(branchApp).get('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .set('X-Branch-Id', 'branch-outside-membership')
      .expect(403);
    expect(deniedBranch.body.error.code).toBe('BRANCH_FORBIDDEN');

    const unassignedUser: AuthenticatedUser = { ...multiBranchUser, branchIds: [] };
    const unassignedApp = createApp({
      auth: makeAuthService(false, unassignedUser),
      products: makeRepository(),
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    await request(unassignedApp).get('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .expect(403);
  });

  it('rejects invalid product data', async () => {
    const response = await request(app).post('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .send({ name: '', priceMinor: -1, extra: 'not allowed' })
      .expect(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.request_id).toEqual(expect.any(String));
    expect(response.body.error.field_errors).toEqual(expect.any(Array));
  });

  it('creates and lists customer and supplier records separately', async () => {
    await request(app).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'customer', name: 'Amina Traders', phone: '+254700000000', creditLimitMinor: 50000 })
      .expect(201);
    await request(app).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'supplier', name: 'Fresh Foods Ltd', email: 'sales@example.test' })
      .expect(201);

    const customers = await request(app).get('/api/v1/parties?kind=customer')
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    expect(customers.body.data).toHaveLength(1);
    expect(customers.body.data[0]).toMatchObject({ kind: 'customer', creditLimitMinor: 50000 });

    const suppliers = await request(app).get('/api/v1/parties?kind=supplier')
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    expect(suppliers.body.data).toHaveLength(1);
    expect(suppliers.body.data[0].kind).toBe('supplier');
  });

  it('updates and archives parties without allowing cross-business access', async () => {
    const created = await request(app).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'customer', name: 'Party to update', phone: '+254700000000' })
      .expect(201);

    const updated = await request(app).put(`/api/v1/parties/${created.body.data.id}`)
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Updated party', phone: '', email: '', active: false, creditLimitMinor: 75000 })
      .expect(200);
    expect(updated.body.data).toMatchObject({
      id: created.body.data.id,
      kind: 'customer',
      name: 'Updated party',
      phone: '',
      email: '',
      active: false,
      creditLimitMinor: 75000
    });

    await request(app).put(`/api/v1/parties/${created.body.data.id}`)
      .set('Authorization', 'Bearer registered-session')
      .send({ name: 'Other business update' })
      .expect(404);
    await request(app).put(`/api/v1/parties/${created.body.data.id}`)
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Invalid update', businessId: 'business-2' })
      .expect(400);
  });

  it('rejects invalid party data and kinds', async () => {
    await request(app).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'employee', name: 'A' })
      .expect(400);
    await request(app).post('/api/v1/parties')
      .set('Authorization', 'Bearer test-session')
      .send({ kind: 'supplier', name: 'Invalid supplier credit', creditLimitMinor: 10000 })
      .expect(400);
    await request(app).get('/api/v1/parties?kind=employee')
      .set('Authorization', 'Bearer test-session')
      .expect(400);
  });

  it('returns a documented conflict when a product SKU already exists', async () => {
    const conflictingApp = createApp({
      auth: makeAuthService(),
      products: {
        async assignLegacyBusinessId() {},
        async list() { return []; },
        async create() { throw new ResourceConflictError('A product with this SKU already exists.'); },
        async update() { return null; }
      },
      parties: makePartyRepository(),
      inventory: makeInventoryRepository(),
      sales: makeSalesRepository(),
      databaseStatus: () => 'connected'
    });
    const response = await request(conflictingApp)
      .post('/api/v1/products')
      .set('Authorization', 'Bearer test-session')
      .send({ name: 'Tea', sku: 'TEA-001', priceMinor: 12500 })
      .expect(409);
    expect(response.body.error).toMatchObject({
      code: 'RESOURCE_CONFLICT',
      message: 'A product with this SKU already exists.',
      request_id: expect.any(String),
      field_errors: []
    });
  });

  it('returns a structured not-found response', async () => {
    const response = await request(app).get('/does-not-exist').expect(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });
});
