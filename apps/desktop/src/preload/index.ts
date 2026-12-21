import { contextBridge, ipcRenderer } from 'electron';

export type LocalWorkspaceUser = {
  id: string;
  businessId: string;
  fullName: string;
  email: string;
  role: 'owner' | 'branch_manager' | 'cashier' | 'inventory_officer' | 'accountant' | 'auditor' | 'member';
  branchIds: string[];
};

export type LocalInvitationRole = {
  id: string;
  name: string;
  description: string;
  permissions: string[];
};

export type LocalInvitationBranch = { id: string; name: string };

export type LocalAdminBranch = {
  id: string;
  name: string;
  code: string;
  timezone: string;
  status: 'active' | 'inactive';
  createdAt: string;
};

export type LocalAdminMember = {
  id: string;
  fullName: string;
  email: string;
  role: 'owner' | 'branch_manager' | 'cashier' | 'inventory_officer' | 'accountant' | 'auditor' | 'member';
  active: boolean;
  branchIds: string[];
  createdAt: string;
};

export type LocalInvitation = {
  id: string;
  email: string;
  fullName: string;
  roleId: string;
  roleName: string;
  branchIds: string[];
  status: 'pending' | 'accepted' | 'revoked' | 'expired' | 'delivery_pending' | 'delivery_failed';
  deliveryStatus: 'pending' | 'captured' | 'sent' | 'failed';
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
};

export type LocalProduct = {
  id: string;
  name: string;
  sku?: string;
  categoryName?: string;
  priceMinor: number;
  currency: string;
  active: boolean;
};

export type LocalProductUpdate = {
  name?: string;
  sku?: string | null;
  categoryName?: string | null;
  priceMinor?: number;
  currency?: string;
  quantityPrecision?: number;
  active?: boolean;
};

export type LocalAuthStatus = {
  authenticated: boolean;
  setupRequired: boolean;
  user?: LocalWorkspaceUser;
};

export type LocalParty = {
  id: string;
  kind: 'customer' | 'supplier';
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  notes?: string;
  active: boolean;
  customerBalanceMinor?: number;
  creditLimitMinor?: number;
  createdAt: string;
  updatedAt: string;
};

export type LocalInventoryBalance = {
  productId: string;
  branchId: string;
  name: string;
  sku?: string;
  priceMinor: number;
  currency: string;
  onHand: number;
  updatedAt: string | null;
};

export type LocalInventoryCount = {
  id: string;
  businessId: string;
  branchId: string;
  status: 'open' | 'submitted' | 'approved' | 'reconciled' | 'cancelled' | 'reversed';
  idempotencyKey: string;
  startedBy: string;
  reconciledBy: string | null;
  submittedBy?: string | null;
  approvedBy?: string | null;
  reversedBy?: string | null;
  startedAt: string;
  reconciledAt: string | null;
  submittedAt?: string | null;
  approvedAt?: string | null;
  reversedAt?: string | null;
  lines: Array<{
    productId: string;
    productName: string;
    expectedOnHand: number;
    countedOnHand: number | null;
    appliedDelta: number;
  }>;
};

export type LocalLowStockThreshold = {
  productId: string;
  branchId: string;
  threshold: number;
  updatedBy: string;
  updatedAt: string;
};

export type LocalProductUnitConversion = {
  productId: string;
  unitOfMeasure: string;
  baseUnitsPerUnit: number;
};

export type LocalStockMovement = {
  id: string;
  productId: string;
  branchId: string;
  quantityDelta: number;
  reason: string;
  type: 'adjustment' | 'receiving' | 'supplier_return' | 'sale' | 'sale_return' | 'transfer_dispatch' | 'transfer_receipt' | 'transfer_rejected';
  sourceDocumentId: string | null;
  actorId: string;
  idempotencyKey: string;
  balanceAfter: number;
  createdAt: string;
};

export type LocalStockTransfer = {
  id: string;
  businessId: string;
  sourceBranchId: string;
  destinationBranchId: string;
  status: 'draft' | 'submitted' | 'approved' | 'dispatched' | 'in_transit' | 'partially_received' | 'completed' | 'cancelled';
  lines: Array<{
    productId: string;
    productName: string;
    quantity: number;
    acceptedQuantity: number;
    rejectedQuantity: number;
  }>;
  createdBy: string;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
  receipts: Array<{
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
  }>;
};

export type LocalTaxPolicy = {
  id: string;
  businessId: string;
  name: string;
  rateBps: number;
  priceIncludesTax: boolean;
  currency: 'KES';
  updatedBy: string;
  updatedAt: string;
};

export type LocalRegisterShift = {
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
};

export type LocalSale = {
  id: string;
  businessId: string;
  branchId: string;
  registerShiftId: string;
  cashierId: string;
  customerId?: string;
  customerName?: string;
  submissionKey: string;
  heldSaleId?: string;
  status: 'completed' | 'partially_refunded' | 'refunded';
  paymentStatus?: 'completed' | 'partial' | 'pending' | 'credit';
  paidMinor?: number;
  creditMinor?: number;
  outstandingMinor?: number;
  currency: 'KES';
  taxPolicy: { name: string; rateBps: number; priceIncludesTax: boolean } | null;
  lines: Array<{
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
  }>;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  refundedMinor?: number;
  createdAt: string;
  receiptSnapshot?: {
    saleNumber: string;
    business: { id: string; name: string };
    branch: { id: string; name: string; code: string };
  };
};

export type LocalHeldSale = {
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
};

export type LocalSaleRefund = {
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
};

export type LocalSalePayment = {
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
  createdAt: string;
};

export type LocalCheckoutResult = {
  sale: LocalSale;
  payment: LocalSalePayment;
  movements: LocalStockMovement[];
};

export type LocalFinancialSummary = {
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
};

export type LocalSalesAnalytics = {
  businessId: string;
  branchId: string;
  branchName: string;
  dateFrom: string;
  dateTo: string;
  granularity: 'day' | 'week' | 'month' | 'year';
  comparison: {
    currentNetSalesMinor: number;
    previousNetSalesMinor: number;
    growthPercent: number | null;
    currentTransactions: number;
    previousTransactions: number;
  };
  branchPerformance: Array<{
    branchId: string;
    branchName: string;
    netSalesMinor: number;
    transactionCount: number;
    cashCollectedMinor: number;
    mpesaCollectedMinor: number;
  }>;
  products: Array<{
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
  }>;
  categories: Array<{
    categoryName: string;
    productCount: number;
    quantitySold: number;
    quantityReturned: number;
    discountsMinor: number;
    netSalesMinor: number;
  }>;
  trends: Array<{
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
  }>;
};

export type LocalAuditLog = {
  id: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  outcome: string;
  createdAt: string;
};

export type LocalReceiving = {
  id: string;
  businessId: string;
  branchId: string;
  supplierId: string;
  supplierName: string;
  purchaseOrderId: string | null;
  documentNumber: string;
  currency: string;
  status: 'received';
  lines: Array<{
    productId: string;
    productName: string;
    quantity: number;
    returnedQuantity: number;
    unitCostMinor: number;
    lineTotalMinor: number;
  }>;
  totalCostMinor: number;
  actorId: string;
  idempotencyKey: string;
  createdAt: string;
};

export type LocalPurchaseOrder = {
  id: string;
  businessId: string;
  branchId: string;
  orderNumber: string;
  supplierId: string;
  supplierName: string;
  currency: string;
  status: 'draft' | 'approved' | 'partially_received' | 'received';
  expectedDeliveryDate?: string | null;
  discountMinor?: number;
  taxMinor?: number;
  lines: Array<{
    productId: string;
    productName: string;
    quantity: number;
    receivedQuantity: number;
    unitCostMinor: number;
    lineTotalMinor: number;
  }>;
  totalCostMinor: number;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LocalSupplierReturn = {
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
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  approvedBy?: string | null;
  approvedAt?: string | null;
  settlementStatus?: 'unsettled' | 'partially_settled' | 'settled';
  settledMinor?: number;
  reason: string;
  lines: Array<{
    productId: string;
    productName: string;
    quantity: number;
    unitCostMinor: number;
    lineTotalMinor: number;
  }>;
  totalCostMinor: number;
  actorId: string;
  idempotencyKey: string;
  createdAt: string;
};

export type LocalSupplierPayableSettlement = {
  id: string;
  supplierId: string;
  sourceDocumentId: string | null;
  settlementNumber: string;
  method: 'cash' | 'bank' | 'mpesa' | 'card' | 'supplier_credit';
  amountMinor: number;
  status: 'posted' | 'reversed';
  reference?: string;
  reason?: string;
  actorId: string;
  reversedBy?: string;
  reversedAt?: string;
  reversalReason?: string;
  createdAt: string;
};

export type LocalSupplierReturnSettlement = {
  id: string;
  supplierReturnId: string;
  supplierId: string;
  settlementNumber: string;
  method: 'supplier_credit' | 'cash' | 'bank' | 'mpesa' | 'card';
  amountMinor: number;
  status: 'posted' | 'reversed';
  reference?: string;
  reason?: string;
  actorId: string;
  reversedBy?: string;
  reversedAt?: string;
  reversalReason?: string;
  createdAt: string;
};

export type LocalSupplierPurchase = {
  id: string;
  documentType: 'purchase_order' | 'receiving';
  documentNumber: string;
  status: string;
  totalCostMinor: number;
  createdAt: string;
  purchaseOrderId: string | null;
};

export type LocalSupplierStatement = {
  balanceMinor: number;
  transactions: Array<{
    id: string;
    sourceDocumentId: string | null;
    debitMinor: number;
    creditMinor: number;
    balanceMinor: number;
    createdAt: string;
  }>;
};

export type LocalSupplierProduct = {
  supplierId: string;
  productId: string;
  productName: string;
  productSku?: string;
  supplierSku?: string;
  active: boolean;
};

export type LocalWorkspaceDraft = {
  key: string;
  payload: Record<string, unknown>;
  revision: number;
  updatedAt: string;
};

const biasharaOne = {
  getApiStatus: (): Promise<{ reachable: boolean; status: { database?: string } | null }> => ipcRenderer.invoke('system:api-status'),
  getAuthStatus: (): Promise<LocalAuthStatus> => ipcRenderer.invoke('auth:status'),
  setupOwner: (input: { businessName: string; fullName: string; email: string; password: string }): Promise<{ user: LocalWorkspaceUser }> => ipcRenderer.invoke('auth:setup', input),
  registerBusiness: (input: { businessName: string; fullName: string; email: string; password: string }): Promise<{ user: LocalWorkspaceUser }> => ipcRenderer.invoke('auth:register', input),
  login: (input: { email: string; password: string }): Promise<{ user: LocalWorkspaceUser }> => ipcRenderer.invoke('auth:login', input),
  listInvitationRoles: (): Promise<{ data: LocalInvitationRole[] }> => ipcRenderer.invoke('identity:invitation-roles:list'),
  listInvitationBranches: (): Promise<{ data: LocalInvitationBranch[] }> => ipcRenderer.invoke('identity:invitation-branches:list'),
  listAdminBranches: (): Promise<{ data: LocalAdminBranch[] }> => ipcRenderer.invoke('admin:branches:list'),
  createAdminBranch: (input: { name: string; code: string; timezone?: string }): Promise<{ data: LocalAdminBranch }> =>
    ipcRenderer.invoke('admin:branches:create', input),
  updateAdminBranch: (branchId: string, input: { name: string; code: string; timezone: string; status: 'active' | 'inactive' }): Promise<{ data: LocalAdminBranch }> =>
    ipcRenderer.invoke('admin:branches:update', branchId, input),
  listAdminMembers: (): Promise<{ data: LocalAdminMember[] }> => ipcRenderer.invoke('admin:members:list'),
  listInvitations: (): Promise<{ data: LocalInvitation[] }> => ipcRenderer.invoke('identity:invitations:list'),
  createInvitation: (input: { email: string; fullName?: string; roleId: string; branchIds?: string[] }): Promise<{
    data: { invitation: LocalInvitation; previewToken?: string };
  }> => ipcRenderer.invoke('identity:invitations:create', input),
  revokeInvitation: (invitationId: string): Promise<void> => ipcRenderer.invoke('identity:invitations:revoke', invitationId),
  resendInvitation: (invitationId: string): Promise<{ data: { invitation: LocalInvitation; previewToken?: string } }> =>
    ipcRenderer.invoke('identity:invitations:resend', invitationId),
  acceptInvitation: (input: { token: string; password?: string }): Promise<{ user: LocalWorkspaceUser }> =>
    ipcRenderer.invoke('identity:invitations:accept', input),
  requestPasswordRecovery: (input: { email: string }): Promise<{ message: string }> =>
    ipcRenderer.invoke('identity:recovery:request', input),
  confirmPasswordRecovery: (input: { token: string; password: string }): Promise<{
    message: string;
    notificationStatus: 'sent' | 'captured' | 'failed';
  }> => ipcRenderer.invoke('identity:recovery:confirm', input),
  logout: (): Promise<void> => ipcRenderer.invoke('auth:logout'),
  getRememberedCredentials: (): Promise<{ email: string; password: string } | null> => ipcRenderer.invoke('auth:remembered'),
  rememberCredentials: (input: { email: string; password: string }): Promise<void> => ipcRenderer.invoke('auth:remember', input),
  clearRememberedCredentials: (): Promise<void> => ipcRenderer.invoke('auth:forget'),
  listProducts: (): Promise<{ data: LocalProduct[] }> => ipcRenderer.invoke('products:list'),
  createProduct: (input: { name: string; sku?: string; categoryName?: string; priceMinor: number; currency?: string }): Promise<{ data: LocalProduct }> => ipcRenderer.invoke('products:create', input),
  updateProduct: (productId: string, input: LocalProductUpdate): Promise<{ data: LocalProduct }> =>
    ipcRenderer.invoke('products:update', productId, input),
  getProductImage: (productId: string): Promise<{ data: { contentType: string; dataBase64: string } | null }> =>
    ipcRenderer.invoke('products:image:get', productId),
  setProductImage: (productId: string, input: { contentType: 'image/jpeg' | 'image/png' | 'image/webp'; dataBase64: string }): Promise<void> =>
    ipcRenderer.invoke('products:image:set', productId, input),
  removeProductImage: (productId: string): Promise<void> => ipcRenderer.invoke('products:image:remove', productId),
  recognizeItemImage: (input: { contentType: string; dataBase64: string }): Promise<{ text: string }> =>
    ipcRenderer.invoke('catalogue:recognize-image', input),
  listParties: (kind?: 'customer' | 'supplier', options?: { page: number; pageSize: number; search?: string; active?: boolean }): Promise<{
    data: LocalParty[];
    page?: number;
    pageSize?: number;
    total?: number;
  }> => ipcRenderer.invoke('parties:list', kind, options),
  createParty: (input: {
    kind: 'customer' | 'supplier';
    name: string;
    phone?: string;
    email?: string;
    address?: string;
    notes?: string;
    creditLimitMinor?: number;
  }): Promise<unknown> => ipcRenderer.invoke('parties:create', input),
  updateParty: (id: string, input: {
    name?: string;
    phone?: string;
    email?: string;
    address?: string;
    notes?: string;
    active?: boolean;
    creditLimitMinor?: number;
  }): Promise<{ data: LocalParty }> => ipcRenderer.invoke('parties:update', id, input),
  repayCustomerAccount: (input: {
    customerId: string;
    amountMinor: number;
    tender: 'cash' | 'bank';
    reference?: string;
    idempotencyKey: string;
  }): Promise<{ data: { customerId: string; balanceAfterMinor: number } }> =>
    ipcRenderer.invoke('customers:repay', input),
  promptCustomerPayment: (input: {
    customerName: string;
    amountMinor: number;
    phone?: string;
    email?: string;
  }): Promise<{ channel: 'whatsapp' | 'email' }> =>
    ipcRenderer.invoke('customers:payment-prompt', input),
  listInventory: (): Promise<{ data: LocalInventoryBalance[] }> => ipcRenderer.invoke('inventory:list'),
  listStockMovements: (productId?: string): Promise<{ data: LocalStockMovement[] }> =>
    ipcRenderer.invoke('inventory:movements', productId),
  listReceivings: (): Promise<{ data: LocalReceiving[] }> => ipcRenderer.invoke('inventory:receivings'),
  listPurchaseOrders: (): Promise<{ data: LocalPurchaseOrder[] }> => ipcRenderer.invoke('purchasing:list'),
  createPurchaseOrder: (input: {
    supplierId: string;
    currency: string;
    idempotencyKey: string;
    expectedDeliveryDate?: string;
    discountMinor?: number;
    taxMinor?: number;
    lines: Array<{ productId: string; quantity: number; unitCostMinor: number }>;
  }): Promise<{ data: LocalPurchaseOrder }> => ipcRenderer.invoke('purchasing:create', input),
  approvePurchaseOrder: (purchaseOrderId: string): Promise<{ data: LocalPurchaseOrder }> =>
    ipcRenderer.invoke('purchasing:approve', purchaseOrderId),
  approvePurchaseOrderOverReceipt: (purchaseOrderId: string, input: {
    reason: string;
    idempotencyKey: string;
    lines: Array<{ productId: string; additionalQuantity: number }>;
  }): Promise<unknown> => ipcRenderer.invoke('purchasing:over-receipt:approve', purchaseOrderId, input),
  listSupplierReturns: (): Promise<{ data: LocalSupplierReturn[] }> => ipcRenderer.invoke('supplier-returns:list'),
  createSupplierReturn: (input: {
    receivingId: string;
    reason: string;
    idempotencyKey: string;
    lines: Array<{ productId: string; quantity: number }>;
  }): Promise<{ data: { supplierReturn: LocalSupplierReturn; movements: LocalStockMovement[] } }> =>
    ipcRenderer.invoke('supplier-returns:create', input),
  approveSupplierReturn: (supplierReturnId: string): Promise<{ data: LocalSupplierReturn }> =>
    ipcRenderer.invoke('supplier-returns:approve', supplierReturnId),
  listSupplierReturnSettlements: (supplierReturnId: string): Promise<{ data: LocalSupplierReturnSettlement[] }> =>
    ipcRenderer.invoke('supplier-returns:settlements:list', supplierReturnId),
  settleSupplierReturn: (supplierReturnId: string, input: {
    method: LocalSupplierReturnSettlement['method'];
    amountMinor: number;
    reference?: string;
    reason?: string;
    idempotencyKey: string;
  }): Promise<{ data: LocalSupplierReturnSettlement }> =>
    ipcRenderer.invoke('supplier-returns:settlements:create', supplierReturnId, input),
  reverseSupplierReturnSettlement: (settlementId: string, input: {
    reason: string;
    idempotencyKey: string;
  }): Promise<unknown> => ipcRenderer.invoke('supplier-returns:settlements:reverse', settlementId, input),
  listSupplierPurchases: (supplierId: string, page = 1, pageSize = 25): Promise<{
    data: LocalSupplierPurchase[];
    page: number;
    pageSize: number;
    total: number;
  }> => ipcRenderer.invoke('suppliers:purchases', supplierId, page, pageSize),
  getSupplierStatement: (supplierId: string, page = 1, pageSize = 25): Promise<{ data: LocalSupplierStatement }> =>
    ipcRenderer.invoke('suppliers:statement', supplierId, page, pageSize),
  listSupplierPayableSettlements: (supplierId: string): Promise<{ data: LocalSupplierPayableSettlement[] }> =>
    ipcRenderer.invoke('suppliers:payable-settlements:list', supplierId),
  settleSupplierPayable: (input: {
    supplierId: string;
    sourceDocumentId?: string;
    method: LocalSupplierPayableSettlement['method'];
    amountMinor: number;
    reference?: string;
    reason?: string;
    idempotencyKey: string;
  }): Promise<{ data: LocalSupplierPayableSettlement }> =>
    ipcRenderer.invoke('suppliers:payable-settlements:create', input),
  reverseSupplierPayableSettlement: (settlementId: string, input: {
    reason: string;
    idempotencyKey: string;
  }): Promise<unknown> => ipcRenderer.invoke('suppliers:payable-settlements:reverse', settlementId, input),
  listSupplierProducts: (supplierId: string): Promise<{ data: LocalSupplierProduct[] }> =>
    ipcRenderer.invoke('suppliers:products:list', supplierId),
  linkSupplierProduct: (supplierId: string, productId: string, input: {
    supplierSku?: string;
    active?: boolean;
  }): Promise<{ data: LocalSupplierProduct }> =>
    ipcRenderer.invoke('suppliers:products:link', supplierId, productId, input),
  adjustInventory: (input: {
    productId: string;
    quantityDelta: number;
    reason: string;
    idempotencyKey: string;
  }): Promise<{ data: { movement: LocalStockMovement; balance: number } }> => ipcRenderer.invoke('inventory:adjust', input),
  listLowStock: (): Promise<{ data: LocalInventoryBalance[] }> => ipcRenderer.invoke('inventory:low-stock:list'),
  setLowStockThreshold: (productId: string, threshold: number | null): Promise<{ data: LocalLowStockThreshold | null }> =>
    ipcRenderer.invoke('inventory:low-stock:set', productId, { threshold }),
  listInventoryCounts: (): Promise<{ data: LocalInventoryCount[] }> => ipcRenderer.invoke('inventory:counts:list'),
  startInventoryCount: (idempotencyKey: string): Promise<{ data: LocalInventoryCount }> =>
    ipcRenderer.invoke('inventory:counts:start', { idempotencyKey }),
  recordInventoryCountLine: (countId: string, productId: string, countedOnHand: number): Promise<{ data: LocalInventoryCount }> =>
    ipcRenderer.invoke('inventory:counts:line', countId, productId, { countedOnHand }),
  submitInventoryCount: (countId: string): Promise<{ data: LocalInventoryCount }> =>
    ipcRenderer.invoke('inventory:counts:submit', countId),
  approveInventoryCount: (countId: string): Promise<{ data: LocalInventoryCount }> =>
    ipcRenderer.invoke('inventory:counts:approve', countId),
  reconcileInventoryCount: (countId: string): Promise<{ data: LocalInventoryCount }> =>
    ipcRenderer.invoke('inventory:counts:reconcile', countId),
  cancelInventoryCount: (countId: string): Promise<{ data: LocalInventoryCount }> =>
    ipcRenderer.invoke('inventory:counts:cancel', countId),
  reverseInventoryCount: (countId: string): Promise<{ data: LocalInventoryCount }> =>
    ipcRenderer.invoke('inventory:counts:reverse', countId),
  listProductUnitConversions: (productId: string): Promise<{ data: LocalProductUnitConversion[] }> =>
    ipcRenderer.invoke('inventory:units:list', productId),
  setProductUnitConversion: (productId: string, input: {
    unitOfMeasure: string;
    baseUnitsPerUnit: number;
  }): Promise<{ data: LocalProductUnitConversion }> =>
    ipcRenderer.invoke('inventory:units:set', productId, input),
  listStockTransfers: (): Promise<{ data: LocalStockTransfer[] }> => ipcRenderer.invoke('inventory:transfers:list'),
  createStockTransfer: (input: {
    destinationBranchId: string;
    idempotencyKey: string;
    lines: Array<{ productId: string; quantity: number }>;
  }): Promise<{ data: { transfer: LocalStockTransfer; movements: LocalStockMovement[] } }> =>
    ipcRenderer.invoke('inventory:transfers:create', input),
  receiveStockTransfer: (transferId: string, input: {
    idempotencyKey: string;
    rejectionReason?: string;
    lines: Array<{ productId: string; acceptedQuantity: number; rejectedQuantity: number }>;
  }): Promise<{ data: { transfer: LocalStockTransfer; receipt: LocalStockTransfer['receipts'][number]; movements: LocalStockMovement[] } }> =>
    ipcRenderer.invoke('inventory:transfers:receive', transferId, input),
  actOnStockTransfer: (transferId: string, action: 'submit' | 'approve' | 'dispatch' | 'cancel', reason?: string): Promise<{ data: LocalStockTransfer }> =>
    ipcRenderer.invoke('inventory:transfers:action', transferId, action, reason),
  receiveGoods: (input: {
    supplierId: string;
    purchaseOrderId?: string;
    documentNumber: string;
    currency: string;
    idempotencyKey: string;
    lines: Array<{ productId: string; quantity: number; unitCostMinor: number }>;
  }): Promise<{ data: { receiving: LocalReceiving; movements: LocalStockMovement[] } }> =>
    ipcRenderer.invoke('inventory:receive', input),
  getTaxPolicy: (): Promise<{ data: LocalTaxPolicy | null }> => ipcRenderer.invoke('tax:policy'),
  setTaxPolicy: (input: { name: string; rateBps: number; priceIncludesTax: boolean }): Promise<{ data: LocalTaxPolicy }> =>
    ipcRenderer.invoke('tax:configure', input),
  clearTaxPolicy: (): Promise<void> => ipcRenderer.invoke('tax:clear'),
  getCurrentRegisterShift: (): Promise<{ data: LocalRegisterShift | null }> => ipcRenderer.invoke('registers:current'),
  openRegisterShift: (input: { openingFloatMinor: number }): Promise<{ data: LocalRegisterShift }> =>
    ipcRenderer.invoke('registers:open', input),
  closeRegisterShift: (input: { countedCashMinor: number }): Promise<{ data: LocalRegisterShift }> =>
    ipcRenderer.invoke('registers:close', input),
  listSales: (): Promise<{ data: LocalSale[] }> => ipcRenderer.invoke('sales:list'),
  listHeldSales: (): Promise<{ data: LocalHeldSale[] }> => ipcRenderer.invoke('sales:holds:list'),
  holdSale: (input: {
    idempotencyKey: string;
    label?: string;
    customerId?: string;
    lines: Array<{ productId: string; quantity: number }>;
  }): Promise<{ data: LocalHeldSale }> => ipcRenderer.invoke('sales:hold', input),
  cancelHeldSale: (heldSaleId: string): Promise<{ data: LocalHeldSale }> =>
    ipcRenderer.invoke('sales:hold:cancel', heldSaleId),
  listSaleRefunds: (): Promise<{ data: LocalSaleRefund[] }> => ipcRenderer.invoke('sales:refunds:list'),
  getFinancialSummary: (from: string, to: string, branchId?: string): Promise<{ data: LocalFinancialSummary }> =>
    ipcRenderer.invoke('reports:financial-summary', { from, to, branchId }),
  getSalesAnalytics: (filters: {
    from: string;
    to: string;
    granularity: 'day' | 'week' | 'month' | 'year';
    search?: string;
    categoryName?: string;
    branchId?: string;
  }): Promise<{ data: LocalSalesAnalytics }> => ipcRenderer.invoke('reports:analytics', filters),
  listAuditLogs: (from: string, to: string, limit = 100, branchId?: string): Promise<{ data: LocalAuditLog[] }> =>
    ipcRenderer.invoke('reports:audit-logs', { from, to, limit, branchId }),
  getWorkspaceDraft: (key: string): Promise<{ data: LocalWorkspaceDraft | null }> =>
    ipcRenderer.invoke('workspace-drafts:get', key),
  saveWorkspaceDraft: (key: string, input: {
    payload: Record<string, unknown>;
    expectedRevision: number;
  }): Promise<{ data: LocalWorkspaceDraft }> => ipcRenderer.invoke('workspace-drafts:save', key, input),
  deleteWorkspaceDraft: (key: string, expectedRevision: number): Promise<void> =>
    ipcRenderer.invoke('workspace-drafts:delete', key, { expectedRevision }),
  checkoutSale: (input: {
    submissionKey: string;
    holdId?: string;
    lines: Array<{ productId: string; quantity: number }>;
    customerId?: string;
    cashTenderedMinor?: number;
    payments?: Array<{
      tender: 'cash' | 'mpesa' | 'card' | 'bank' | 'credit';
      amountMinor: number;
      cashTenderedMinor?: number;
      provider?: string;
      providerReference?: string;
      idempotencyKey?: string;
    }>;
  }): Promise<{ data: LocalCheckoutResult }> => ipcRenderer.invoke('sales:checkout', input),
  refundSale: (saleId: string, input: {
    reason: string;
    idempotencyKey: string;
    lines: Array<{ productId: string; quantity: number }>;
  }): Promise<{ data: { refund: LocalSaleRefund; sale: LocalSale; movements: LocalStockMovement[] } }> =>
    ipcRenderer.invoke('sales:refund', saleId, input)
};

contextBridge.exposeInMainWorld('biasharaOne', biasharaOne);

export type BiasharaOneBridge = typeof biasharaOne;
