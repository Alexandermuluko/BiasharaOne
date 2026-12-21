import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import readXlsxFile from 'read-excel-file/browser';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type {
  LocalCheckoutResult,
  LocalInventoryBalance,
  LocalHeldSale,
  LocalParty,
  LocalPurchaseOrder,
  LocalProduct,
  LocalReceiving,
  LocalRegisterShift,
  LocalSale,
  LocalSaleRefund,
  LocalStockMovement,
  LocalSupplierReturn,
  LocalTaxPolicy,
  LocalWorkspaceUser
} from '../../../preload/index.js';
import {
  suggestionsFromDelimitedText,
  suggestionsFromRecognizedText,
  suggestionsFromRows,
  type CatalogueImportSuggestion
} from './catalogue-import.js';
import PurchaseOrders from './PurchaseOrders.js';
import SaleReturns from './SaleReturns.js';
import StockTransfers from './StockTransfers.js';
import IdentityManagement from './IdentityManagement.js';
import Reports from './Reports.js';
import InventoryControls from './InventoryControls.js';
import { useWorkspaceDraft, WorkspaceDraftStatus } from './use-workspace-draft.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type CatalogueImportRow = CatalogueImportSuggestion & {
  id: string;
  status: 'ready' | 'created' | 'error';
  error: string | undefined;
};

type AppWorkspaceDraft = {
  product: {
    editingProduct: Product | null;
    name: string;
    sku: string;
    categoryName: string;
    price: string;
    removeCurrentProductImage: boolean;
  };
  importRows: CatalogueImportRow[];
  stockAdjustment: {
    productId: string;
    quantity: string;
    reason: string;
    pending: { fingerprint: string; key: string } | null;
  };
  pos: {
    cart: Array<{ productId: string; quantity: number }>;
    search: string;
    selectedCustomerId: string;
    paymentMode: 'cash' | 'credit' | 'split';
    cashTendered: string;
    splitCashMinorInput: string;
    splitMpesaMinorInput: string;
    splitMpesaReference: string;
    activeHoldId: string;
    holdLabel: string;
    pendingCheckout: { fingerprint: string; key: string } | null;
    pendingHold: { fingerprint: string; key: string } | null;
  };
  receiving: {
    supplierId: string;
    purchaseOrderId: string;
    documentNumber: string;
    lines: Array<{ productId: string; quantity: string; unitCost: string }>;
    pending: { fingerprint: string; key: string } | null;
  };
  party: {
    kind: 'customer' | 'supplier';
    name: string;
    phone: string;
    email: string;
    address: string;
    creditLimit: string;
    active: boolean;
    editingParty: LocalParty | null;
  };
  repayment: {
    customer: LocalParty | null;
    amount: string;
    tender: 'cash' | 'bank';
    reference: string;
    pending: { fingerprint: string; key: string } | null;
  };
  tax: {
    name: string;
    rate: string;
    priceIncludesTax: boolean;
  };
};

const EMPTY_APP_WORKSPACE_DRAFT: AppWorkspaceDraft = {
  product: {
    editingProduct: null,
    name: '',
    sku: '',
    categoryName: '',
    price: '',
    removeCurrentProductImage: false
  },
  importRows: [],
  stockAdjustment: { productId: '', quantity: '', reason: '', pending: null },
  pos: {
    cart: [],
    search: '',
    selectedCustomerId: '',
    paymentMode: 'cash',
    cashTendered: '',
    splitCashMinorInput: '',
    splitMpesaMinorInput: '',
    splitMpesaReference: '',
    activeHoldId: '',
    holdLabel: '',
    pendingCheckout: null,
    pendingHold: null
  },
  receiving: {
    supplierId: '',
    purchaseOrderId: '',
    documentNumber: '',
    lines: [{ productId: '', quantity: '1', unitCost: '' }],
    pending: null
  },
  party: {
    kind: 'customer',
    name: '',
    phone: '',
    email: '',
    address: '',
    creditLimit: '0.00',
    active: true,
    editingParty: null
  },
  repayment: {
    customer: null,
    amount: '',
    tender: 'cash',
    reference: '',
    pending: null
  },
  tax: {
    name: 'Standard rate',
    rate: '',
    priceIncludesTax: false
  }
};

type Product = LocalProduct;
type LocalUser = LocalWorkspaceUser;
type IconName = 'grid' | 'box' | 'plus' | 'refresh' | 'search' | 'arrow' | 'database' | 'store' | 'people' | 'cash' | 'receipt' | 'settings' | 'minus' | 'trash';

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const shared = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, strokeWidth: 1.8 };

  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" {...shared}>
    {name === 'grid' && <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></>}
    {name === 'box' && <><path d="m12 3 8.5 4.5v9L12 21l-8.5-4.5v-9L12 3Z" /><path d="m3.8 7.7 8.2 4.5 8.2-4.5M12 12.2V21M8 5.2l8.4 4.6" /></>}
    {name === 'plus' && <><path d="M12 5v14M5 12h14" /></>}
    {name === 'refresh' && <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.7 9a7 7 0 0 1 11.6-2L20 12M4 12l2.7 5a7 7 0 0 0 11.6-2" /></>}
    {name === 'search' && <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></>}
    {name === 'arrow' && <><path d="M5 12h13M13 6l6 6-6 6" /></>}
    {name === 'database' && <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12v7c0 1.7 3.6 3 8 3 1.6 0 3.1-.2 4.4-.6" /><path d="M20 16v5m-2.5-2.5h5" /></>}
    {name === 'store' && <><path d="M4 10v10h16V10M3 4h18l-1.5 6H4.5L3 4Z" /><path d="M9 20v-6h6v6M4 10a2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0" /></>}
    {name === 'people' && <><circle cx="9" cy="8" r="3" /><path d="M3.5 19v-2a5.5 5.5 0 0 1 11 0v2M16 5.5a3 3 0 0 1 0 5.8M17 14a4.5 4.5 0 0 1 3.5 4v1" /></>}
    {name === 'cash' && <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="12" cy="12" r="3" /><path d="M7 9h.01M17 15h.01" /></>}
    {name === 'receipt' && <><path d="M6 3.5 8 5l2-1.5L12 5l2-1.5L16 5l2-1.5v17l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5-2 1.5v-17Z" /><path d="M9 10h6M9 14h6" /></>}
    {name === 'settings' && <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1a1.7 1.7 0 1 1-2.4 2.4l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a1.7 1.7 0 1 1-3.4 0v-.2a1.7 1.7 0 0 0-2.9-1.2l-.1.1a1.7 1.7 0 1 1-2.4-2.4l.1-.1a1.7 1.7 0 0 0-1.2-2.9H4a1.7 1.7 0 1 1 0-3.4h.2a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a1.7 1.7 0 1 1 2.4-2.4l.1.1a1.7 1.7 0 0 0 2.9-1.2V2a1.7 1.7 0 1 1 3.4 0v.2a1.7 1.7 0 0 0 2.9 1.2l.1-.1a1.7 1.7 0 1 1 2.4 2.4l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.2a1.7 1.7 0 1 1 0 3.4h-.2a1.7 1.7 0 0 0-1.2 2.9Z" /></>}
    {name === 'minus' && <path d="M5 12h14" />}
    {name === 'trash' && <><path d="M4 7h16M10 11v6M14 11v6M6 7l1 14h10l1-14M9 7V4h6v3" /></>}
  </svg>;
}

function parseKesToMinorUnits(value: string): number | null {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{0,2})?$/.test(normalized)) return null;

  const [whole, fraction = ''] = normalized.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(amount) ? amount : null;
}

function formatKes(minorUnits: number): string {
  return `KES ${(minorUnits / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function parsePercentToBasisPoints(value: string): number | null {
  const normalized = value.trim();
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(normalized)) return null;
  const rate = Number(normalized);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return null;
  return Math.round(rate * 100);
}

function calculateTaxMinor(amountMinor: number, rateBps: number, priceIncludesTax: boolean): number {
  if (amountMinor === 0 || rateBps === 0) return 0;
  const numerator = BigInt(amountMinor) * BigInt(rateBps);
  const denominator = BigInt(priceIncludesTax ? 10_000 + rateBps : 10_000);
  return Number((numerator + denominator / 2n) / denominator);
}

function ProductPhoto({ productId, className }: { productId: string; className: string }) {
  const [source, setSource] = useState('');
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let active = true;
    setSource('');
    setLoadError(false);
    window.biasharaOne.getProductImage(productId)
      .then(result => {
        if (active && result.data) setSource(`data:${result.data.contentType};base64,${result.data.dataBase64}`);
      })
      .catch(() => {
        if (active) setLoadError(true);
      });
    return () => { active = false; };
  }, [productId]);
  return source
    ? <img className={className} src={source} alt="" />
    : <span className={className} title={loadError ? 'Product image could not be loaded.' : 'No product image'}><Icon name="box" size={17} /></span>;
}

function bytesToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

async function prepareProductImage(file: File): Promise<{ contentType: 'image/jpeg'; dataBase64: string }> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 12_000_000) {
    throw new Error('Choose a JPEG, PNG or WebP image smaller than 12 MB.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > 40_000_000) {
      throw new Error('This image has too many pixels. Choose a smaller image.');
    }
    const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This image could not be prepared on this device.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.86, 0.72, 0.58, 0.44]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob) throw new Error('This image could not be encoded.');
      if (blob.size <= 1_500_000) {
        return { contentType: 'image/jpeg', dataBase64: bytesToBase64(await blob.arrayBuffer()) };
      }
    }
    throw new Error('This image is too large to upload after compression. Choose a smaller image.');
  } finally {
    bitmap.close();
  }
}

export default function App() {
  const [currentUser, setCurrentUser] = useState<LocalUser | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const [signUpMode, setSignUpMode] = useState(false);
  const [identityMode, setIdentityMode] = useState<'signin' | 'request-recovery' | 'reset' | 'accept-invitation'>('signin');
  const [identityToken, setIdentityToken] = useState('');
  const [identityPassword, setIdentityPassword] = useState('');
  const [identityPasswordConfirm, setIdentityPasswordConfirm] = useState('');
  const [authNotice, setAuthNotice] = useState('');
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rememberPassword, setRememberPassword] = useState(false);
  const [apiOnline, setApiOnline] = useState(false);
  const [database, setDatabase] = useState('unknown');
  const [products, setProducts] = useState<Product[]>([]);
  const [parties, setParties] = useState<LocalParty[]>([]);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [price, setPrice] = useState('');
  const [productImageFile, setProductImageFile] = useState<File | null>(null);
  const [productImagePreview, setProductImagePreview] = useState('');
  const [removeCurrentProductImage, setRemoveCurrentProductImage] = useState(false);
  const [importRows, setImportRows] = useState<CatalogueImportRow[]>([]);
  const [isReadingImport, setIsReadingImport] = useState(false);
  const [isConfirmingImport, setIsConfirmingImport] = useState(false);
  const [completedReceipt, setCompletedReceipt] = useState<LocalCheckoutResult | null>(null);
  const [search, setSearch] = useState('');
  const [message, setMessage] = useState('Checking local services…');
  const [isRefreshing, setIsRefreshing] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [activeSection, setActiveSection] = useState<'overview' | 'pos' | 'inventory' | 'purchasing' | 'products' | 'parties' | 'reports' | 'settings'>('overview');
  const [inventoryBalances, setInventoryBalances] = useState<LocalInventoryBalance[]>([]);
  const [stockMovements, setStockMovements] = useState<LocalStockMovement[]>([]);
  const [receivingRecords, setReceivingRecords] = useState<LocalReceiving[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<LocalPurchaseOrder[]>([]);
  const [supplierReturns, setSupplierReturns] = useState<LocalSupplierReturn[]>([]);
  const [adjustmentProductId, setAdjustmentProductId] = useState('');
  const [adjustmentQuantity, setAdjustmentQuantity] = useState('');
  const [adjustmentReason, setAdjustmentReason] = useState('');
  const [pendingAdjustment, setPendingAdjustment] = useState<{ fingerprint: string; key: string } | null>(null);
  const [isAdjustingStock, setIsAdjustingStock] = useState(false);
  const [taxPolicy, setTaxPolicy] = useState<LocalTaxPolicy | null>(null);
  const [registerShift, setRegisterShift] = useState<LocalRegisterShift | null>(null);
  const [sales, setSales] = useState<LocalSale[]>([]);
  const [saleRefunds, setSaleRefunds] = useState<LocalSaleRefund[]>([]);
  const [heldSales, setHeldSales] = useState<LocalHeldSale[]>([]);
  const [activeHoldId, setActiveHoldId] = useState('');
  const [holdLabel, setHoldLabel] = useState('');
  const [cart, setCart] = useState<Array<{ productId: string; quantity: number }>>([]);
  const [posSearch, setPosSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [salePaymentMode, setSalePaymentMode] = useState<'cash' | 'credit' | 'split'>('cash');
  const [cashTendered, setCashTendered] = useState('');
  const [splitCashMinorInput, setSplitCashMinorInput] = useState('');
  const [splitMpesaMinorInput, setSplitMpesaMinorInput] = useState('');
  const [splitMpesaReference, setSplitMpesaReference] = useState('');
  const [openingFloat, setOpeningFloat] = useState('');
  const [countedCash, setCountedCash] = useState('');
  const [pendingCheckout, setPendingCheckout] = useState<{ fingerprint: string; key: string } | null>(null);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [pendingHold, setPendingHold] = useState<{ fingerprint: string; key: string } | null>(null);
  const [isHoldingSale, setIsHoldingSale] = useState(false);
  const [isManagingHeldSale, setIsManagingHeldSale] = useState(false);
  const [isManagingRegister, setIsManagingRegister] = useState(false);
  const [taxName, setTaxName] = useState('Standard rate');
  const [taxRate, setTaxRate] = useState('');
  const [priceIncludesTax, setPriceIncludesTax] = useState(false);
  const [isSavingTaxPolicy, setIsSavingTaxPolicy] = useState(false);
  const [isClearingTaxPolicy, setIsClearingTaxPolicy] = useState(false);
  const [receivingSupplierId, setReceivingSupplierId] = useState('');
  const [receivingPurchaseOrderId, setReceivingPurchaseOrderId] = useState('');
  const [receivingDocumentNumber, setReceivingDocumentNumber] = useState('');
  const [receivingLines, setReceivingLines] = useState<Array<{ productId: string; quantity: string; unitCost: string }>>([
    { productId: '', quantity: '1', unitCost: '' }
  ]);
  const [pendingReceiving, setPendingReceiving] = useState<{ fingerprint: string; key: string } | null>(null);
  const [isReceiving, setIsReceiving] = useState(false);
  const [partyKind, setPartyKind] = useState<'customer' | 'supplier'>('customer');
  const [partyName, setPartyName] = useState('');
  const [partyPhone, setPartyPhone] = useState('');
  const [partyEmail, setPartyEmail] = useState('');
  const [partyAddress, setPartyAddress] = useState('');
  const [partyCreditLimit, setPartyCreditLimit] = useState('0.00');
  const [partyActive, setPartyActive] = useState(true);
  const [partySearch, setPartySearch] = useState('');
  const [editingParty, setEditingParty] = useState<LocalParty | null>(null);
  const [isSavingParty, setIsSavingParty] = useState(false);
  const [repaymentCustomer, setRepaymentCustomer] = useState<LocalParty | null>(null);
  const [repaymentAmount, setRepaymentAmount] = useState('');
  const [repaymentTender, setRepaymentTender] = useState<'cash' | 'bank'>('cash');
  const [repaymentReference, setRepaymentReference] = useState('');
  const [pendingRepayment, setPendingRepayment] = useState<{ fingerprint: string; key: string } | null>(null);
  const [isSavingRepayment, setIsSavingRepayment] = useState(false);
  const [isPreparingPaymentPrompt, setIsPreparingPaymentPrompt] = useState(false);
  const workspaceDraftKey = currentUser
    ? `workspace:${currentUser.businessId}:${currentUser.id}:${currentUser.branchIds[0] ?? 'unassigned'}`
    : 'workspace:anonymous';
  const workflowDraftIdentity = currentUser
    ? `${currentUser.businessId}:${currentUser.id}:${currentUser.branchIds[0] ?? 'unassigned'}`
    : 'anonymous';
  const workspaceDraft = useWorkspaceDraft<AppWorkspaceDraft>(
    workspaceDraftKey,
    EMPTY_APP_WORKSPACE_DRAFT,
    Boolean(currentUser)
  );
  const [hydratedDraftKey, setHydratedDraftKey] = useState<string | null>(null);
  const draftLoadKey = `${workspaceDraftKey}:${workspaceDraft.loadVersion}`;
  useEffect(() => {
    if (!currentUser || !workspaceDraft.ready || hydratedDraftKey === draftLoadKey) return;
    const restored = workspaceDraft.value;
    setEditingProduct(restored.product.editingProduct);
    setName(restored.product.name);
    setSku(restored.product.sku);
    setCategoryName(restored.product.categoryName);
    setPrice(restored.product.price);
    setRemoveCurrentProductImage(restored.product.removeCurrentProductImage);
    setImportRows(restored.importRows);
    setAdjustmentProductId(restored.stockAdjustment.productId);
    setAdjustmentQuantity(restored.stockAdjustment.quantity);
    setAdjustmentReason(restored.stockAdjustment.reason);
    setPendingAdjustment(restored.stockAdjustment.pending);
    setCart(restored.pos.cart);
    setPosSearch(restored.pos.search);
    setSelectedCustomerId(restored.pos.selectedCustomerId);
    setSalePaymentMode(restored.pos.paymentMode);
    setCashTendered(restored.pos.cashTendered);
    setSplitCashMinorInput(restored.pos.splitCashMinorInput);
    setSplitMpesaMinorInput(restored.pos.splitMpesaMinorInput);
    setSplitMpesaReference(restored.pos.splitMpesaReference);
    setActiveHoldId(restored.pos.activeHoldId);
    setHoldLabel(restored.pos.holdLabel);
    setPendingCheckout(restored.pos.pendingCheckout);
    setPendingHold(restored.pos.pendingHold);
    setReceivingSupplierId(restored.receiving.supplierId);
    setReceivingPurchaseOrderId(restored.receiving.purchaseOrderId);
    setReceivingDocumentNumber(restored.receiving.documentNumber);
    setReceivingLines(restored.receiving.lines);
    setPendingReceiving(restored.receiving.pending);
    setPartyKind(restored.party.kind);
    setPartyName(restored.party.name);
    setPartyPhone(restored.party.phone);
    setPartyEmail(restored.party.email);
    setPartyAddress(restored.party.address);
    setPartyCreditLimit(restored.party.creditLimit);
    setPartyActive(restored.party.active);
    setEditingParty(restored.party.editingParty);
    setRepaymentCustomer(restored.repayment.customer);
    setRepaymentAmount(restored.repayment.amount);
    setRepaymentTender(restored.repayment.tender);
    setRepaymentReference(restored.repayment.reference);
    setPendingRepayment(restored.repayment.pending);
    setTaxName(restored.tax.name);
    setTaxRate(restored.tax.rate);
    setPriceIncludesTax(restored.tax.priceIncludesTax);
    setHydratedDraftKey(draftLoadKey);
  }, [currentUser, draftLoadKey, hydratedDraftKey, workspaceDraft.ready, workspaceDraft.value]);
  useEffect(() => {
    if (!currentUser || !workspaceDraft.ready || hydratedDraftKey !== draftLoadKey) return;
    workspaceDraft.setValue(current => ({
      ...current,
      product: { editingProduct, name, sku, categoryName, price, removeCurrentProductImage },
      importRows,
      stockAdjustment: {
        productId: adjustmentProductId,
        quantity: adjustmentQuantity,
        reason: adjustmentReason,
        pending: pendingAdjustment
      },
      pos: {
        cart,
        search: posSearch,
        selectedCustomerId,
        paymentMode: salePaymentMode,
        cashTendered,
        splitCashMinorInput,
        splitMpesaMinorInput,
        splitMpesaReference,
        activeHoldId,
        holdLabel,
        pendingCheckout,
        pendingHold
      },
      receiving: {
        supplierId: receivingSupplierId,
        purchaseOrderId: receivingPurchaseOrderId,
        documentNumber: receivingDocumentNumber,
        lines: receivingLines,
        pending: pendingReceiving
      },
      party: {
        kind: partyKind,
        name: partyName,
        phone: partyPhone,
        email: partyEmail,
        address: partyAddress,
        creditLimit: partyCreditLimit,
        active: partyActive,
        editingParty
      },
      repayment: {
        customer: repaymentCustomer,
        amount: repaymentAmount,
        tender: repaymentTender,
        reference: repaymentReference,
        pending: pendingRepayment
      },
      tax: { name: taxName, rate: taxRate, priceIncludesTax }
    }));
  }, [
    activeHoldId, adjustmentProductId, adjustmentQuantity, adjustmentReason, cart, cashTendered,
    categoryName, currentUser, draftLoadKey, editingParty,
    editingProduct, hydratedDraftKey, importRows, name, partyActive, partyAddress, partyCreditLimit,
    partyEmail, partyKind, partyName, partyPhone, pendingCheckout, pendingHold, pendingReceiving,
    pendingRepayment, pendingAdjustment, posSearch, price, priceIncludesTax, receivingDocumentNumber,
    receivingLines, receivingPurchaseOrderId, receivingSupplierId, removeCurrentProductImage,
    repaymentAmount, repaymentCustomer, repaymentReference, repaymentTender, salePaymentMode,
    selectedCustomerId, sku, splitCashMinorInput, splitMpesaMinorInput, splitMpesaReference,
    taxName, taxRate, workspaceDraft.ready, workspaceDraft.setValue
  ]);
  useEffect(() => {
    if (!productImageFile) {
      setProductImagePreview('');
      return;
    }
    const previewUrl = URL.createObjectURL(productImageFile);
    setProductImagePreview(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [productImageFile]);
  useEffect(() => {
    if (activeSection === 'products' && editingProduct) {
      document.getElementById('new-product')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [activeSection, editingProduct]);
  const canManageCatalogue = currentUser?.role === 'owner' ||
    currentUser?.role === 'branch_manager' ||
    currentUser?.role === 'inventory_officer';
  const canReadSales = currentUser?.role !== 'inventory_officer';
  const canRefundSales = currentUser?.role === 'owner' || currentUser?.role === 'branch_manager';
  const canManageRegister = currentUser?.role === 'owner' || currentUser?.role === 'branch_manager' || currentUser?.role === 'cashier';
  const canCompleteSales = canManageRegister;
  const canConfigureTax = currentUser?.role === 'owner';
  const canAdjustInventory = currentUser?.role === 'owner' || currentUser?.role === 'branch_manager';
  const canApproveInventory = currentUser?.role === 'owner' || currentUser?.role === 'branch_manager';
  const canReceiveInventory = canAdjustInventory || currentUser?.role === 'inventory_officer';
  const canReadPurchasing = currentUser?.role !== 'cashier';
  const canManagePurchasing = currentUser?.role === 'owner' || currentUser?.role === 'branch_manager';
  const editablePartyKinds: Array<'customer' | 'supplier'> = [];
  if (currentUser?.role === 'owner' || currentUser?.role === 'branch_manager' || currentUser?.role === 'cashier') {
    editablePartyKinds.push('customer');
  }
  if (currentUser?.role === 'owner' || currentUser?.role === 'branch_manager' || currentUser?.role === 'inventory_officer') {
    editablePartyKinds.push('supplier');
  }
  const selectedPartyKind = editablePartyKinds.includes(partyKind) ? partyKind : editablePartyKinds[0] ?? 'customer';
  const selectedAdjustmentProductId = adjustmentProductId || inventoryBalances[0]?.productId || '';
  const selectedAdjustmentBalance = inventoryBalances.find(balance => balance.productId === selectedAdjustmentProductId);
  const activeSuppliers = parties.filter(party => party.kind === 'supplier' && party.active);
  const activeCustomers = parties.filter(party => party.kind === 'customer' && party.active);
  const selectedCustomer = activeCustomers.find(customer => customer.id === selectedCustomerId);
  const availableCustomerCreditMinor = selectedCustomer
    ? Math.max(0, (selectedCustomer.creditLimitMinor ?? 0) - (selectedCustomer.customerBalanceMinor ?? 0))
    : 0;
  const completedReceiptCustomer = completedReceipt?.sale.customerId
    ? parties.find(party => party.id === completedReceipt.sale.customerId && party.kind === 'customer')
    : undefined;
  const selectedReceivingSupplierId = receivingSupplierId || activeSuppliers[0]?.id || '';
  const selectedReceivingPurchaseOrder = purchaseOrders.find(order =>
    order.id === receivingPurchaseOrderId &&
    order.supplierId === selectedReceivingSupplierId &&
    (order.status === 'approved' || order.status === 'partially_received')
  );
  const filteredParties = useMemo(() => {
    const query = partySearch.trim().toLocaleLowerCase();
    return parties.filter(party => !query ||
      party.name.toLocaleLowerCase().includes(query) ||
      (party.phone ?? '').toLocaleLowerCase().includes(query) ||
      (party.email ?? '').toLocaleLowerCase().includes(query)
    );
  }, [parties, partySearch]);

  const refresh = useCallback(async (requestedRole?: LocalUser['role']) => {
    const role = requestedRole;
    setIsRefreshing(true);
    try {
      const bridge = window.biasharaOne;
      if (!bridge) {
        setApiOnline(false);
        setDatabase('unavailable');
        setProducts([]);
        setParties([]);
        setInventoryBalances([]);
        setStockMovements([]);
        setReceivingRecords([]);
        setPurchaseOrders([]);
        setSupplierReturns([]);
        setTaxPolicy(null);
        setRegisterShift(null);
        setSales([]);
        setSaleRefunds([]);
        setHeldSales([]);
        setMessage('Open the BiasharaOne desktop app to connect to local services.');
        return;
      }

      const health = await bridge.getApiStatus();
      const status = health.status as { database?: string } | null;
      setApiOnline(health.reachable);
      setDatabase(status?.database ?? 'unavailable');

      if (!health.reachable) {
        setProducts([]);
        setParties([]);
        setInventoryBalances([]);
        setStockMovements([]);
        setReceivingRecords([]);
        setPurchaseOrders([]);
        setSupplierReturns([]);
        setTaxPolicy(null);
        setRegisterShift(null);
        setSales([]);
        setSaleRefunds([]);
        setHeldSales([]);
        setMessage('Start the PostgreSQL-backed BiasharaOne API to connect your local workspace.');
        return;
      }

      try {
        const [result, partyResult, inventoryResult, movementResult, receivingResult, purchaseOrderResult, supplierReturnResult, taxResult, shiftResult, salesResult, saleRefundResult, heldSalesResult] = await Promise.all([
          bridge.listProducts(),
          bridge.listParties(),
          bridge.listInventory(),
          bridge.listStockMovements(),
          bridge.listReceivings(),
          role === 'cashier' ? Promise.resolve({ data: [] as LocalPurchaseOrder[] }) : bridge.listPurchaseOrders(),
          role === 'cashier' ? Promise.resolve({ data: [] as LocalSupplierReturn[] }) : bridge.listSupplierReturns(),
          bridge.getTaxPolicy(),
          role === 'inventory_officer' ? Promise.resolve({ data: null }) : bridge.getCurrentRegisterShift(),
          role === 'inventory_officer' ? Promise.resolve({ data: [] as LocalSale[] }) : bridge.listSales(),
          role === 'inventory_officer' ? Promise.resolve({ data: [] as LocalSaleRefund[] }) : bridge.listSaleRefunds(),
          role === 'owner' || role === 'branch_manager' || role === 'cashier'
            ? bridge.listHeldSales()
            : Promise.resolve({ data: [] as LocalHeldSale[] })
        ]);
        setProducts(result.data);
        setParties(partyResult.data);
        setInventoryBalances(inventoryResult.data);
        setStockMovements(movementResult.data);
        setReceivingRecords(receivingResult.data);
        setPurchaseOrders(purchaseOrderResult.data);
        setSupplierReturns(supplierReturnResult.data);
        setTaxPolicy(taxResult.data);
        setRegisterShift(shiftResult.data);
        setSales(salesResult.data);
        setSaleRefunds(saleRefundResult.data);
        setHeldSales(heldSalesResult.data);
        if (taxResult.data) {
          setTaxName(taxResult.data.name);
          setTaxRate((taxResult.data.rateBps / 100).toFixed(2).replace(/\.?0+$/, ''));
          setPriceIncludesTax(taxResult.data.priceIncludesTax);
        } else {
          setTaxName('Standard rate');
          setTaxRate('');
          setPriceIncludesTax(false);
        }
        setMessage('Your local catalogue is up to date.');
      } catch (error) {
        setProducts([]);
        setParties([]);
        setInventoryBalances([]);
        setStockMovements([]);
        setReceivingRecords([]);
        setPurchaseOrders([]);
        setSupplierReturns([]);
        setTaxPolicy(null);
        setRegisterShift(null);
        setSales([]);
        setSaleRefunds([]);
        setHeldSales([]);
        setMessage(error instanceof Error ? error.message : 'Products could not be loaded from the local API.');
      }
    } catch (error) {
      setApiOnline(false);
      setDatabase('unavailable');
      setProducts([]);
      setParties([]);
      setInventoryBalances([]);
      setStockMovements([]);
      setReceivingRecords([]);
      setPurchaseOrders([]);
      setSupplierReturns([]);
      setTaxPolicy(null);
      setRegisterShift(null);
      setSales([]);
      setSaleRefunds([]);
      setHeldSales([]);
      setMessage(error instanceof Error ? error.message : 'Unable to check local services.');
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function checkSession() {
      try {
        const status = await window.biasharaOne.getAuthStatus();
        if (cancelled) return;
        setSetupRequired(status.setupRequired);
        if (status.authenticated && status.user) {
          setCurrentUser(status.user);
          await refresh(status.user.role);
        } else if (!status.setupRequired) {
          const remembered = await window.biasharaOne.getRememberedCredentials();
          if (!cancelled && remembered) {
            setEmail(remembered.email);
            setPassword(remembered.password);
            setRememberPassword(true);
          }
        }
      } catch (error) {
        if (!cancelled) setAuthError(error instanceof Error ? error.message : 'Unable to connect to the local workspace.');
      } finally {
        if (!cancelled) setAuthReady(true);
      }
    }
    void checkSession();
    return () => { cancelled = true; };
  }, [refresh]);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((setupRequired || signUpMode) && password !== confirmPassword) {
      setAuthError('The passwords do not match.');
      return;
    }
    setAuthBusy(true);
    setAuthError('');
    try {
      const result = setupRequired
        ? await window.biasharaOne.setupOwner({ businessName: businessName.trim(), fullName: fullName.trim(), email: email.trim(), password })
        : signUpMode
          ? await window.biasharaOne.registerBusiness({ businessName: businessName.trim(), fullName: fullName.trim(), email: email.trim(), password })
          : await window.biasharaOne.login({ email: email.trim(), password });
      setCurrentUser(result.user);
      setSetupRequired(false);
      setSignUpMode(false);
      setIdentityMode('signin');
      setAuthNotice('');
      if (rememberPassword) {
        await window.biasharaOne.rememberCredentials({ email: email.trim(), password });
      } else {
        await window.biasharaOne.clearRememberedCredentials();
      }
      setPassword('');
      setConfirmPassword('');
      await refresh(result.user.role);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Unable to sign in to the local workspace.');
    } finally {
      setAuthBusy(false);
    }
  }

  async function submitPasswordRecoveryRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError('');
    setAuthNotice('');
    try {
      const result = await window.biasharaOne.requestPasswordRecovery({ email: email.trim() });
      setAuthNotice(result.message);
      setIdentityMode('reset');
      setIdentityToken('');
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Unable to request password recovery.');
    } finally {
      setAuthBusy(false);
    }
  }

  async function submitPasswordRecoveryConfirmation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (identityPassword !== identityPasswordConfirm) {
      setAuthError('The passwords do not match.');
      return;
    }
    setAuthBusy(true);
    setAuthError('');
    setAuthNotice('');
    try {
      const result = await window.biasharaOne.confirmPasswordRecovery({
        token: identityToken.trim(),
        password: identityPassword
      });
      setIdentityMode('signin');
      setIdentityToken('');
      setIdentityPassword('');
      setIdentityPasswordConfirm('');
      setAuthNotice(result.notificationStatus === 'sent'
        ? 'Password reset. The configured provider accepted a password-change notice.'
        : result.notificationStatus === 'captured'
          ? 'Password reset. The development adapter captured the notice; no email was sent.'
          : 'Password reset, but the password-change notice could not be sent.');
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Unable to reset the password.');
    } finally {
      setAuthBusy(false);
    }
  }

  async function submitInvitationAcceptance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (identityPassword !== identityPasswordConfirm) {
      setAuthError('The passwords do not match.');
      return;
    }
    setAuthBusy(true);
    setAuthError('');
    setAuthNotice('');
    try {
      const result = await window.biasharaOne.acceptInvitation({
        token: identityToken.trim(),
        password: identityPassword
      });
      setCurrentUser(result.user);
      setSetupRequired(false);
      setSignUpMode(false);
      setIdentityMode('signin');
      setIdentityToken('');
      setIdentityPassword('');
      setIdentityPasswordConfirm('');
      setAuthNotice('');
      await refresh(result.user.role);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Unable to accept the invitation.');
    } finally {
      setAuthBusy(false);
    }
  }

  async function signOut() {
    try {
      await window.biasharaOne.logout();
      setCurrentUser(null);
      setProducts([]);
      setParties([]);
      setInventoryBalances([]);
      setStockMovements([]);
      setReceivingRecords([]);
      setPurchaseOrders([]);
      setSupplierReturns([]);
      setTaxPolicy(null);
      setRegisterShift(null);
      setSales([]);
      setSaleRefunds([]);
      setHeldSales([]);
      setActiveHoldId('');
      setHoldLabel('');
      setCart([]);
      setSelectedCustomerId('');
      setCashTendered('');
      setSplitCashMinorInput('');
      setSplitMpesaMinorInput('');
      setSplitMpesaReference('');
      setPendingHold(null);
      setPendingCheckout(null);
      setTaxName('Standard rate');
      setTaxRate('');
      setPriceIncludesTax(false);
      setPassword('');
      setAuthError('');
      setMessage('Sign in to load your local catalogue.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to sign out.');
    }

  }

  function changeSignUpMode(enabled: boolean) {
    setSignUpMode(enabled);
    setIdentityMode('signin');
    setAuthError('');
    setAuthNotice('');
    setPassword('');
    setConfirmPassword('');
    setAuthError('');
  }

  const filteredProducts = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return products;
    return products.filter(product =>
      product.name.toLocaleLowerCase().includes(query) || (product.sku ?? '').toLocaleLowerCase().includes(query)
    );
  }, [products, search]);

  async function loadCatalogueImport(file: File) {
    setIsReadingImport(true);
    setImportRows([]);
    try {
      if (file.size > 15_000_000) throw new Error('Choose a product list smaller than 15 MB.');
      const fileName = file.name.toLocaleLowerCase();
      let suggestions: CatalogueImportSuggestion[];
      if (file.type.startsWith('image/')) {
        if (file.size > 9_000_000) throw new Error('Choose an image smaller than 9 MB for local text recognition.');
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
          throw new Error('Image imports support JPEG, PNG or WebP files.');
        }
        const result = await window.biasharaOne.recognizeItemImage({
          contentType: file.type,
          dataBase64: bytesToBase64(await file.arrayBuffer())
        });
        suggestions = suggestionsFromRecognizedText(result.text);
      } else if (fileName.endsWith('.csv') || fileName.endsWith('.txt')) {
        const text = await file.text();
        suggestions = fileName.endsWith('.txt') && !text.includes(',') && !text.includes('\t')
          ? suggestionsFromRecognizedText(text)
          : suggestionsFromDelimitedText(text);
      } else if (fileName.endsWith('.xlsx')) {
        const workbook = await readXlsxFile(file);
        suggestions = suggestionsFromRows(workbook[0]?.data ?? []);
      } else if (fileName.endsWith('.pdf')) {
        if (file.size > 15_000_000) throw new Error('Choose a PDF smaller than 15 MB.');
        const pdf = await pdfjsLib.getDocument({
          data: await file.arrayBuffer(),
          isEvalSupported: false,
          useWorkerFetch: false
        }).promise;
        try {
          const textPages: string[] = [];
          for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            const content = await page.getTextContent();
            textPages.push(content.items
              .map(item => 'str' in item ? `${item.str}${'hasEOL' in item && item.hasEOL ? '\n' : ' '}` : '')
              .join(''));
          }
          suggestions = suggestionsFromRecognizedText(textPages.join('\n'));
        } finally {
          await pdf.destroy();
        }
      } else {
        throw new Error('Choose a CSV, XLSX, TXT, PDF, JPEG, PNG or WebP file.');
      }
      if (suggestions.length === 0) {
        throw new Error('No product rows were recognized. Use columns for product name, SKU and price, then try again.');
      }
      setImportRows(suggestions.map(row => ({ ...row, id: crypto.randomUUID(), status: 'ready', error: undefined })));
      setMessage(`${suggestions.length} suggestions loaded for review. No products or stock have been changed yet.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The selected product list could not be read.');
    } finally {
      setIsReadingImport(false);
    }
  }

  async function confirmCatalogueImport() {
    const readyRows = importRows.filter(row => row.status === 'ready');
    if (!readyRows.length) {
      setMessage('There are no ready product rows to import.');
      return;
    }
    setIsConfirmingImport(true);
    let createdCount = 0;
    let failedCount = 0;
    for (const row of readyRows) {
      const priceMinor = parseKesToMinorUnits(row.price);
      if (!row.name.trim() || priceMinor === null) {
        failedCount += 1;
        setImportRows(current => current.map(item => item.id === row.id
          ? { ...item, status: 'error', error: !item.name.trim() ? 'Enter a product name.' : 'Enter a valid KES price (up to two decimals).' }
          : item));
        continue;
      }
      try {
        await window.biasharaOne.createProduct({
          name: row.name.trim(),
          ...(row.sku.trim() ? { sku: row.sku.trim() } : {}),
          priceMinor,
          currency: 'KES'
        });
        createdCount += 1;
        setImportRows(current => current.map(item => item.id === row.id ? { ...item, status: 'created', error: undefined } : item));
      } catch (error) {
        failedCount += 1;
        setImportRows(current => current.map(item => item.id === row.id
          ? { ...item, status: 'error', error: error instanceof Error ? error.message : 'This row could not be saved.' }
          : item));
      }
    }
    await refresh(currentUser?.role);
    setMessage(`${createdCount} product${createdCount === 1 ? '' : 's'} added; ${failedCount} row${failedCount === 1 ? '' : 's'} need attention. No inventory was added.`);
    setIsConfirmingImport(false);
  }

  function startEditingProduct(product: Product) {
    if (!canManageCatalogue) return;
    setActiveSection('products');
    setEditingProduct(product);
    setName(product.name);
    setSku(product.sku ?? '');
    setCategoryName(product.categoryName ?? '');
    setPrice((product.priceMinor / 100).toFixed(2));
    setProductImageFile(null);
    setRemoveCurrentProductImage(false);
    setMessage('');
  }

  function cancelProductEdit() {
    setEditingProduct(null);
    setName('');
    setSku('');
    setCategoryName('');
    setPrice('');
    setProductImageFile(null);
    setRemoveCurrentProductImage(false);
  }

  async function addProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const priceMinor = parseKesToMinorUnits(price);
    if (!name.trim() || priceMinor === null) {
      setMessage('Enter a product name and a valid price in KES (up to two decimal places).');
      return;
    }

    setIsSaving(true);
    try {
      const input = {
        name: name.trim(),
        ...(categoryName.trim() ? { categoryName: categoryName.trim() } : {}),
        priceMinor,
        currency: 'KES'
      };
      const result = editingProduct
        ? await window.biasharaOne.updateProduct(editingProduct.id, {
            ...input,
            categoryName: categoryName.trim() || null,
            sku: sku.trim() || null
          })
        : await window.biasharaOne.createProduct({
            ...input,
            ...(sku.trim() ? { sku: sku.trim() } : {})
          });
      let imageError = '';
      if (productImageFile) {
        try {
          await window.biasharaOne.setProductImage(result.data.id, await prepareProductImage(productImageFile));
        } catch (error) {
          imageError = error instanceof Error ? error.message : 'The product image could not be uploaded.';
        }
      } else if (editingProduct && removeCurrentProductImage) {
        try {
          await window.biasharaOne.removeProductImage(editingProduct.id);
        } catch (error) {
          imageError = error instanceof Error ? error.message : 'The product image could not be removed.';
        }
      }
      const wasEditing = Boolean(editingProduct);
      cancelProductEdit();
      await refresh(currentUser?.role);
      setMessage(imageError
        ? `Product ${wasEditing ? 'updated' : 'saved'}, but its image could not be changed: ${imageError}`
        : wasEditing ? 'Product changes saved.' : 'Product added to your local catalogue.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Product could not be saved.');
    } finally {
      setIsSaving(false);
    }
  }

  async function addParty(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const targetKind = editingParty?.kind ?? selectedPartyKind;
    if (!editablePartyKinds.includes(targetKind)) {
      setMessage(`Your account does not have permission to update this ${targetKind} record.`);
      return;
    }
    if (!partyName.trim()) {
      setMessage('Enter a customer or supplier name.');
      return;
    }
    const parsedCreditLimitMinor = targetKind === 'customer'
      ? parseKesToMinorUnits(partyCreditLimit)
      : null;
    if (targetKind === 'customer' && (
      parsedCreditLimitMinor === null ||
      parsedCreditLimitMinor > 2_000_000_000
    )) {
      setMessage('Enter a valid customer credit limit from KES 0.00 to KES 20,000,000.00.');
      return;
    }
    const creditLimitMinor = parsedCreditLimitMinor ?? 0;
    setIsSavingParty(true);
    try {
      if (editingParty) {
        await window.biasharaOne.updateParty(editingParty.id, {
          name: partyName.trim(),
          phone: partyPhone.trim(),
          email: partyEmail.trim(),
          address: partyAddress.trim(),
          active: partyActive,
          ...(targetKind === 'customer' ? { creditLimitMinor } : {})
        });
      } else {
        await window.biasharaOne.createParty({
          kind: selectedPartyKind,
          name: partyName.trim(),
          ...(partyPhone.trim() ? { phone: partyPhone.trim() } : {}),
          ...(partyEmail.trim() ? { email: partyEmail.trim() } : {}),
          ...(partyAddress.trim() ? { address: partyAddress.trim() } : {}),
          ...(targetKind === 'customer' ? { creditLimitMinor } : {})
        });
      }
      const savedKind = targetKind;
      const wasEditing = Boolean(editingParty);
      setEditingParty(null);
      setPartyName('');
      setPartyPhone('');
      setPartyEmail('');
      setPartyAddress('');
      setPartyCreditLimit('0.00');
      setPartyActive(true);
      await refresh(currentUser?.role);
      setMessage(`${savedKind === 'customer' ? 'Customer' : 'Supplier'} record ${wasEditing ? 'updated' : 'added'}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The contact could not be created.');
    } finally {
      setIsSavingParty(false);
    }
  }

  function beginPartyEdit(party: LocalParty) {
    if (!editablePartyKinds.includes(party.kind)) {
      setMessage(`Your account cannot edit this ${party.kind} record.`);
      return;
    }
    setEditingParty(party);
    setPartyKind(party.kind);
    setPartyName(party.name);
    setPartyPhone(party.phone ?? '');
    setPartyEmail(party.email ?? '');
    setPartyAddress(party.address ?? '');
    setPartyCreditLimit(((party.creditLimitMinor ?? 0) / 100).toFixed(2));
    setPartyActive(party.active);
    setMessage(`Editing ${party.kind} record.`);
  }

  function cancelPartyEdit() {
    setEditingParty(null);
    setPartyName('');
    setPartyPhone('');
    setPartyEmail('');
    setPartyAddress('');
    setPartyCreditLimit('0.00');
    setPartyActive(true);
    setMessage('');
  }

  function beginCustomerRepayment(customer: LocalParty) {
    setRepaymentCustomer(customer);
    setRepaymentAmount(((customer.customerBalanceMinor ?? 0) / 100).toFixed(2));
    setRepaymentTender('cash');
    setRepaymentReference('');
    setPendingRepayment(null);
  }

  async function submitCustomerRepayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountMinor = parseKesToMinorUnits(repaymentAmount);
    const customer = repaymentCustomer;
    if (!customer || amountMinor === null || amountMinor < 1) {
      setMessage('Select a customer and enter a repayment amount greater than zero.');
      return;
    }
    if (amountMinor > (customer.customerBalanceMinor ?? 0)) {
      setMessage('The repayment cannot be greater than the customer’s outstanding balance.');
      return;
    }
    const reference = repaymentReference.trim();
    const fingerprint = JSON.stringify([customer.id, amountMinor, repaymentTender, reference]);
    const idempotencyKey = pendingRepayment?.fingerprint === fingerprint
      ? pendingRepayment.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingRepayment(pending);
    setIsSavingRepayment(true);
    try {
      const saved = await workspaceDraft.flush({
        ...workspaceDraft.value,
        repayment: {
          customer,
          amount: repaymentAmount,
          tender: repaymentTender,
          reference: repaymentReference,
          pending
        }
      });
      if (!workspaceDraft.ready || !saved) {
        setMessage('Repayment was not sent because its recovery record could not be saved. Retry saving before recording payment.');
        return;
      }
      const result = await window.biasharaOne.repayCustomerAccount({
        customerId: customer.id,
        amountMinor,
        tender: repaymentTender,
        ...(reference ? { reference } : {}),
        idempotencyKey
      });
      setRepaymentCustomer(null);
      setRepaymentAmount('');
      setRepaymentReference('');
      setPendingRepayment(null);
      const clearedDraft = await workspaceDraft.flush({
        ...workspaceDraft.value,
        repayment: { ...workspaceDraft.value.repayment, customer: null, amount: '', reference: '', pending: null }
      });
      await refresh(currentUser?.role);
      setMessage(clearedDraft
        ? `Repayment recorded. Customer balance is now ${formatKes(result.data.balanceAfterMinor)}.`
        : `Repayment recorded. Customer balance is now ${formatKes(result.data.balanceAfterMinor)}, but its saved draft could not be cleared.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The customer repayment could not be recorded.');
    } finally {
      setIsSavingRepayment(false);
    }
  }

  async function prepareCustomerPaymentPrompt(customer: LocalParty, amountMinor = customer.customerBalanceMinor ?? 0) {
    if (amountMinor < 1) {
      setMessage('This customer has no outstanding balance to remind them about.');
      return;
    }
    setIsPreparingPaymentPrompt(true);
    try {
      const result = await window.biasharaOne.promptCustomerPayment({
        customerName: customer.name,
        amountMinor,
        ...(customer.phone ? { phone: customer.phone } : {}),
        ...(customer.email ? { email: customer.email } : {})
      });
      const channelName = result.channel === 'whatsapp' ? 'WhatsApp' : 'email';
      setMessage(`A ${channelName} reminder draft is open for ${customer.name}. Review and send it there.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The payment reminder could not be prepared.');
    } finally {
      setIsPreparingPaymentPrompt(false);
    }
  }

  async function submitInventoryAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const newQuantity = Number(adjustmentQuantity);
    if (!adjustmentQuantity.trim() || !selectedAdjustmentProductId || !selectedAdjustmentBalance || !Number.isSafeInteger(newQuantity) || newQuantity < 0 || !adjustmentReason.trim()) {
      setMessage('Select a product, enter a whole-number quantity of zero or more, and provide a reason.');
      return;
    }
    if (!canAdjustInventory) {
      setMessage('Your role can view stock but cannot adjust it.');
      return;
    }
    const quantityDelta = newQuantity - selectedAdjustmentBalance.onHand;
    if (quantityDelta === 0) {
      setMessage('The new quantity matches the current stock. Enter a different quantity to record an adjustment.');
      return;
    }

    const fingerprint = JSON.stringify([selectedAdjustmentProductId, quantityDelta, adjustmentReason.trim()]);
    const idempotencyKey = pendingAdjustment?.fingerprint === fingerprint
      ? pendingAdjustment.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingAdjustment(pending);
    setIsAdjustingStock(true);
    try {
      const saved = await workspaceDraft.flush({
        ...workspaceDraft.value,
        stockAdjustment: {
          productId: selectedAdjustmentProductId,
          quantity: adjustmentQuantity,
          reason: adjustmentReason,
          pending
        }
      });
      if (!workspaceDraft.ready || !saved) {
        setMessage('Stock adjustment was not sent because its recovery record could not be saved.');
        return;
      }
      await window.biasharaOne.adjustInventory({
        productId: selectedAdjustmentProductId,
        quantityDelta,
        reason: adjustmentReason.trim(),
        idempotencyKey
      });
      setAdjustmentQuantity('');
      setAdjustmentReason('');
      setPendingAdjustment(null);
      const clearedDraft = await workspaceDraft.flush({
        ...workspaceDraft.value,
        stockAdjustment: {
          productId: selectedAdjustmentProductId,
          quantity: '',
          reason: '',
          pending: null
        }
      });
      await refresh(currentUser?.role);
      setMessage(clearedDraft
        ? 'Stock adjustment recorded in the branch movement ledger.'
        : 'Stock adjustment recorded, but its saved draft could not be cleared.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The stock adjustment could not be saved.');
    } finally {
      setIsAdjustingStock(false);
    }
  }

  function selectInventoryProductForAdjustment(productId: string) {
    if (!canAdjustInventory) return;
    const balance = inventoryBalances.find(item => item.productId === productId);
    if (!balance) {
      setMessage('This product is not available in the current inventory. Refresh and try again.');
      return;
    }
    setAdjustmentProductId(productId);
    setAdjustmentQuantity(String(balance.onHand));
    setMessage('');
  }

  async function submitReceiving(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedLines = receivingLines.map(line => ({
      productId: line.productId || inventoryBalances[0]?.productId || '',
      quantity: Number(line.quantity),
      unitCostMinor: parseKesToMinorUnits(line.unitCost)
    }));
    const validLines = parsedLines.flatMap(line => line.unitCostMinor === null
      ? []
      : [{ productId: line.productId, quantity: line.quantity, unitCostMinor: line.unitCostMinor }]);
    if (
      !selectedReceivingSupplierId ||
      !receivingDocumentNumber.trim() ||
      validLines.length !== parsedLines.length ||
      validLines.some(line => !line.productId || !Number.isSafeInteger(line.quantity) || line.quantity < 1) ||
      new Set(validLines.map(line => line.productId)).size !== validLines.length
    ) {
      setMessage('Choose a supplier, enter a delivery reference, and provide unique products with valid quantities and costs.');
      return;
    }
    if (!canReceiveInventory) {
      setMessage('Your role cannot receive supplier goods.');
      return;
    }

    const submission = {
      supplierId: selectedReceivingSupplierId,
      ...(selectedReceivingPurchaseOrder ? { purchaseOrderId: selectedReceivingPurchaseOrder.id } : {}),
      documentNumber: receivingDocumentNumber.trim(),
      currency: 'KES',
      lines: validLines
    };
    const fingerprint = JSON.stringify(submission);
    const idempotencyKey = pendingReceiving?.fingerprint === fingerprint
      ? pendingReceiving.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingReceiving(pending);
    setIsReceiving(true);
    try {
      const saved = await workspaceDraft.flush({
        ...workspaceDraft.value,
        receiving: {
          supplierId: selectedReceivingSupplierId,
          purchaseOrderId: receivingPurchaseOrderId,
          documentNumber: receivingDocumentNumber,
          lines: receivingLines,
          pending
        }
      });
      if (!workspaceDraft.ready || !saved) {
        setMessage('Receiving was not submitted because its recovery record could not be saved. Retry saving before receiving goods.');
        return;
      }
      await window.biasharaOne.receiveGoods({ ...submission, idempotencyKey });
      setReceivingDocumentNumber('');
      setReceivingPurchaseOrderId('');
      setReceivingLines([{ productId: inventoryBalances[0]?.productId ?? '', quantity: '1', unitCost: '' }]);
      setPendingReceiving(null);
      const clearedDraft = await workspaceDraft.flush({
        ...workspaceDraft.value,
        receiving: {
          supplierId: receivingSupplierId,
          purchaseOrderId: '',
          documentNumber: '',
          lines: [{ productId: inventoryBalances[0]?.productId ?? '', quantity: '1', unitCost: '' }],
          pending: null
        }
      });
      await refresh(currentUser?.role);
      setMessage(clearedDraft
        ? 'Supplier delivery recorded and branch stock updated.'
        : 'Supplier delivery recorded and branch stock updated, but its saved draft could not be cleared.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The supplier delivery could not be recorded.');
    } finally {
      setIsReceiving(false);
    }
  }

  function beginPurchaseOrderReceiving(order: LocalPurchaseOrder) {
    setReceivingSupplierId(order.supplierId);
    setReceivingPurchaseOrderId(order.id);
    setReceivingDocumentNumber('');
    setReceivingLines(order.lines
      .filter(line => line.quantity > line.receivedQuantity)
      .map(line => ({
        productId: line.productId,
        quantity: String(line.quantity - line.receivedQuantity),
        unitCost: (line.unitCostMinor / 100).toFixed(2)
      })));
    setActiveSection('inventory');
    setMessage(`Receiving against ${order.orderNumber}. Enter the supplier's delivery document number.`);
  }

  async function saveTaxPolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const rateBps = parsePercentToBasisPoints(taxRate);
    if (!canConfigureTax) {
      setMessage('Only the business owner can configure the tax policy.');
      return;
    }
    if (!taxName.trim() || rateBps === null) {
      setMessage('Enter a policy name and a valid tax rate between 0% and 100%.');
      return;
    }
    setIsSavingTaxPolicy(true);
    try {
      await window.biasharaOne.setTaxPolicy({
        name: taxName.trim(),
        rateBps,
        priceIncludesTax
      });
      await refresh(currentUser?.role);
      setMessage('Business tax policy saved. New checkouts will use this policy.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The business tax policy could not be saved.');
    } finally {
      setIsSavingTaxPolicy(false);
    }
  }

  async function clearTaxPolicy() {
    if (!canConfigureTax) {
      setMessage('Only the business owner can remove the tax policy.');
      return;
    }
    if (!window.confirm('Remove the business tax policy? New sales will treat catalogue prices as final. Existing sales remain unchanged.')) return;
    setIsClearingTaxPolicy(true);
    try {
      await window.biasharaOne.clearTaxPolicy();
      await refresh(currentUser?.role);
      setMessage('Tax policy removed. Product prices will be treated as final at checkout.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The business tax policy could not be removed.');
    } finally {
      setIsClearingTaxPolicy(false);
    }
  }

  async function openRegister(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const openingFloatMinor = parseKesToMinorUnits(openingFloat);
    if (!canManageRegister) {
      setMessage('Your role cannot open a register shift.');
      return;
    }
    if (openingFloatMinor === null) {
      setMessage('Enter a valid opening cash amount in KES.');
      return;
    }
    setIsManagingRegister(true);
    try {
      await window.biasharaOne.openRegisterShift({ openingFloatMinor });
      setOpeningFloat('');
      await refresh(currentUser?.role);
      setMessage('Register shift opened for this branch.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The branch register could not be opened.');
    } finally {
      setIsManagingRegister(false);
    }
  }

  async function closeRegister(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const countedCashMinor = parseKesToMinorUnits(countedCash);
    if (!canManageRegister) {
      setMessage('Your role cannot close a register shift.');
      return;
    }
    if (!registerShift || countedCashMinor === null) {
      setMessage('Enter the counted cash amount in KES before closing the shift.');
      return;
    }
    setIsManagingRegister(true);
    try {
      const result = await window.biasharaOne.closeRegisterShift({ countedCashMinor });
      setCountedCash('');
      await refresh(currentUser?.role);
      const variance = result.data.varianceMinor ?? 0;
      setMessage(`Register closed. Cash variance: ${formatKes(variance)}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The branch register could not be closed.');
    } finally {
      setIsManagingRegister(false);
    }
  }

  function addProductToCart(product: Product) {
    const onHand = inventoryBalances.find(balance => balance.productId === product.id)?.onHand ?? 0;
    const alreadyInCart = cart.find(line => line.productId === product.id)?.quantity ?? 0;
    if (onHand <= alreadyInCart) {
      setMessage(onHand === 0 ? `${product.name} is out of stock at this branch.` : `Only ${onHand} units of ${product.name} are available.`);
      return;
    }
    setCart(current => {
      const existing = current.find(line => line.productId === product.id);
      return existing
        ? current.map(line => line.productId === product.id ? { ...line, quantity: line.quantity + 1 } : line)
        : [...current, { productId: product.id, quantity: 1 }];
    });
    setMessage('');
  }

  function changeCartQuantity(productId: string, delta: number) {
    const balance = inventoryBalances.find(item => item.productId === productId);
    const currentQuantity = cart.find(line => line.productId === productId)?.quantity ?? 0;
    const nextQuantity = currentQuantity + delta;
    if (nextQuantity > (balance?.onHand ?? 0)) {
      setMessage(`Only ${balance?.onHand ?? 0} units are available in this branch.`);
      return;
    }
    setCart(current => nextQuantity <= 0
      ? current.filter(line => line.productId !== productId)
      : current.map(line => line.productId === productId ? { ...line, quantity: nextQuantity } : line));
    setMessage('');
  }

  async function holdCurrentSale() {
    if (!canCompleteSales || !cart.length || activeHoldId) {
      setMessage(activeHoldId
        ? 'Complete or cancel the recalled bill before holding another sale.'
        : 'Add products to the sale before holding it.');
      return;
    }
    const submission = {
      ...(holdLabel.trim() ? { label: holdLabel.trim() } : {}),
      ...(selectedCustomerId ? { customerId: selectedCustomerId } : {}),
      lines: cart
    };
    const fingerprint = JSON.stringify(submission);
    const idempotencyKey = pendingHold?.fingerprint === fingerprint
      ? pendingHold.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingHold(pending);
    setIsHoldingSale(true);
    setMessage('');
    try {
      const saved = await workspaceDraft.flush({
        ...workspaceDraft.value,
        pos: {
          ...workspaceDraft.value.pos,
          cart,
          selectedCustomerId,
          holdLabel,
          pendingHold: pending
        }
      });
      if (!workspaceDraft.ready || !saved) {
        setMessage('The bill was not held because its recovery record could not be saved. Retry saving before holding the sale.');
        return;
      }
      await window.biasharaOne.holdSale({ ...submission, idempotencyKey });
      setCart([]);
      setSelectedCustomerId('');
      setHoldLabel('');
      setPendingHold(null);
      const clearedDraft = await workspaceDraft.flush({
        ...workspaceDraft.value,
        pos: {
          ...workspaceDraft.value.pos,
          cart: [],
          selectedCustomerId: '',
          holdLabel: '',
          pendingHold: null
        }
      });
      await refresh(currentUser?.role);
      setMessage(clearedDraft
        ? 'Sale held. No stock or cash has been changed.'
        : 'Sale held. No stock or cash has been changed, but its saved draft could not be cleared.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The sale could not be held.');
    } finally {
      setIsHoldingSale(false);
    }
  }

  function recallHeldSale(heldSale: LocalHeldSale) {
    if (activeHoldId && activeHoldId !== heldSale.id) {
      setMessage('Complete or cancel the currently recalled bill before recalling another.');
      return;
    }
    const unavailableLine = heldSale.lines.find(line =>
      !products.some(product => product.id === line.productId && product.active)
    );
    if (unavailableLine) {
      setMessage(`${unavailableLine.productName} is no longer active. Cancel this held bill or restore the product before checkout.`);
      return;
    }
    if (cart.length > 0 && !window.confirm('Replace the current cart with this held bill?')) return;
    setCart(heldSale.lines.map(line => ({ productId: line.productId, quantity: line.quantity })));
    setSelectedCustomerId(heldSale.customerId && activeCustomers.some(customer => customer.id === heldSale.customerId)
      ? heldSale.customerId
      : '');
    setActiveHoldId(heldSale.id);
    setHoldLabel(heldSale.label ?? '');
    setMessage(`Held sale ${heldSale.label || heldSale.id.slice(0, 8)} recalled. Complete checkout or cancel the hold.`);
  }

  async function cancelHeldSale(heldSale: LocalHeldSale) {
    if (activeHoldId === heldSale.id && cart.length > 0 &&
      !window.confirm('Cancel this held bill and discard its current cart?')) return;
    setIsManagingHeldSale(true);
    setMessage('');
    try {
      await window.biasharaOne.cancelHeldSale(heldSale.id);
      if (activeHoldId === heldSale.id) {
        setActiveHoldId('');
        setCart([]);
        setSelectedCustomerId('');
        setHoldLabel('');
      }
      await refresh(currentUser?.role);
      setMessage('Held sale cancelled. No stock or cash was changed.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The held sale could not be cancelled.');
    } finally {
      setIsManagingHeldSale(false);
    }
  }

  async function submitCheckout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cashTenderedMinor = parseKesToMinorUnits(cashTendered);
    const onAccount = salePaymentMode === 'credit';
    if (!canCompleteSales) {
      setMessage('Your role cannot complete sales.');
      return;
    }
    if (!registerShift) {
      setMessage('Open this branch register before checkout.');
      return;
    }
    if (!cart.length || !salePreview) {
      setMessage('Add available products to the sale before checkout.');
      return;
    }
    if (onAccount && !selectedCustomer) {
      setMessage('Select an active customer before charging a sale to their account.');
      return;
    }
    if (onAccount && salePreview.totalMinor > availableCustomerCreditMinor) {
      setMessage(`This sale exceeds the customer’s available credit of ${formatKes(availableCustomerCreditMinor)}.`);
      return;
    }
    let checkoutPayment:
      | { payments: Array<{ tender: 'cash' | 'mpesa' | 'card' | 'bank' | 'credit'; amountMinor: number; cashTenderedMinor?: number; provider?: string; providerReference?: string; idempotencyKey?: string }> }
      | { cashTenderedMinor: number };
    if (onAccount) {
      checkoutPayment = { payments: [{ tender: 'credit', amountMinor: salePreview.totalMinor }] };
    } else if (salePaymentMode === 'split') {
      const splitCash = parseKesToMinorUnits(splitCashMinorInput);
      const splitMpesa = parseKesToMinorUnits(splitMpesaMinorInput);
      if (splitCash === null || splitMpesa === null) {
        setMessage('Enter valid cash and M-Pesa allocation amounts.');
        return;
      }
      if (splitCash < 0 || splitMpesa < 0) {
        setMessage('Payment allocations cannot be negative.');
        return;
      }
      if (splitCash + splitMpesa !== salePreview.totalMinor) {
        setMessage('Cash and M-Pesa allocations must equal the sale total.');
        return;
      }
      if (splitMpesa > 0 && !splitMpesaReference.trim()) {
        setMessage('Enter the M-Pesa receipt or pending transaction reference.');
        return;
      }
      checkoutPayment = {
        payments: [
          ...(splitCash > 0 ? [{
            tender: 'cash' as const,
            amountMinor: splitCash,
            cashTenderedMinor: splitCash
          }] : []),
          ...(splitMpesa > 0 ? [{
            tender: 'mpesa' as const,
            amountMinor: splitMpesa,
            provider: 'mpesa',
            providerReference: splitMpesaReference.trim()
          }] : [])
        ]
      };
    } else {
      if (cashTenderedMinor === null) {
        setMessage('Enter a valid cash tender amount.');
        return;
      }
      if (cashTenderedMinor < salePreview.totalMinor) {
        setMessage('Cash tendered must cover the sale total.');
        return;
      }
      checkoutPayment = { cashTenderedMinor };
    }

    const submissionBase = {
      lines: cart,
      ...(activeHoldId ? { holdId: activeHoldId } : {}),
      ...(selectedCustomerId ? { customerId: selectedCustomerId } : {}),
      ...checkoutPayment
    };
    const fingerprint = JSON.stringify(submissionBase);
    const submissionKey = pendingCheckout?.fingerprint === fingerprint
      ? pendingCheckout.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: submissionKey };
    const submission = 'payments' in submissionBase
      ? {
          ...submissionBase,
          payments: submissionBase.payments.map(payment => ({
            ...payment,
            idempotencyKey: `${payment.tender}:${submissionKey}`
          }))
        }
      : submissionBase;
    const checkoutDraft: AppWorkspaceDraft = {
      ...workspaceDraft.value,
      pos: {
        ...workspaceDraft.value.pos,
        cart,
        search: posSearch,
        selectedCustomerId,
        paymentMode: salePaymentMode,
        cashTendered,
        splitCashMinorInput,
        splitMpesaMinorInput,
        splitMpesaReference,
        activeHoldId,
        holdLabel,
        pendingCheckout: pending,
        pendingHold
      }
    };
    setPendingCheckout(pending);
    setIsCheckingOut(true);
    try {
      if (!workspaceDraft.ready || !(await workspaceDraft.flush(checkoutDraft))) {
        setMessage('Checkout was not sent because its recovery record could not be saved. Retry saving before checkout.');
        return;
      }
      const result = await window.biasharaOne.checkoutSale({ ...submission, submissionKey });
      setCompletedReceipt(result.data);
      setCart([]);
      setSelectedCustomerId('');
      setCashTendered('');
      setSalePaymentMode('cash');
      setSplitCashMinorInput('');
      setSplitMpesaMinorInput('');
      setSplitMpesaReference('');
      setPendingCheckout(null);
      setPendingHold(null);
      setActiveHoldId('');
      setHoldLabel('');
      await refresh(currentUser?.role);
      const completedDraft: AppWorkspaceDraft = {
        ...workspaceDraft.value,
        pos: {
          ...workspaceDraft.value.pos,
          cart: [],
          selectedCustomerId: '',
          paymentMode: 'cash',
          cashTendered: '',
          splitCashMinorInput: '',
          splitMpesaMinorInput: '',
          splitMpesaReference: '',
          activeHoldId: '',
          holdLabel: '',
          pendingCheckout: null,
          pendingHold: null
        }
      };
      const draftCleared = await workspaceDraft.flush(completedDraft);
      const completionMessage = onAccount
        ? `On-account sale recorded for ${selectedCustomer?.name ?? 'the customer'}. Receipt is ready to print.`
        : salePaymentMode === 'split'
          ? 'Split-tender sale recorded. M-Pesa allocation remains pending until a verified callback confirms payment.'
          : `Sale completed. Receipt is ready to print. Change due: ${formatKes(result.data.payment.changeMinor ?? 0)}.`;
      setMessage(draftCleared
        ? completionMessage
        : `${completionMessage} The sale is confirmed, but its saved draft could not be cleared; retry saving before reusing this cart.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The sale could not be completed.');
    } finally {
      setIsCheckingOut(false);
    }
  }

  const filteredPosProducts = useMemo(() => {
    const query = posSearch.trim().toLocaleLowerCase();
    return products.filter(product => product.active && (
      !query ||
      product.name.toLocaleLowerCase().includes(query) ||
      (product.sku ?? '').toLocaleLowerCase().includes(query)
    ));
  }, [products, posSearch]);

  const salePreview = useMemo(() => {
    if (cart.length === 0) return null;
    let subtotalMinor = 0;
    let taxMinor = 0;
    let totalMinor = 0;
    for (const line of cart) {
      const product = products.find(item => item.id === line.productId);
      if (!product) return null;
      const grossMinor = product.priceMinor * line.quantity;
      if (!Number.isSafeInteger(grossMinor)) return null;
      const lineTaxMinor = taxPolicy
        ? calculateTaxMinor(grossMinor, taxPolicy.rateBps, taxPolicy.priceIncludesTax)
        : 0;
      const lineSubtotalMinor = taxPolicy?.priceIncludesTax ? grossMinor - lineTaxMinor : grossMinor;
      const lineTotalMinor = taxPolicy && !taxPolicy.priceIncludesTax ? grossMinor + lineTaxMinor : grossMinor;
      subtotalMinor += lineSubtotalMinor;
      taxMinor += lineTaxMinor;
      totalMinor += lineTotalMinor;
      if (![subtotalMinor, taxMinor, totalMinor].every(Number.isSafeInteger)) return null;
    }
    return { subtotalMinor, taxMinor, totalMinor };
  }, [cart, products, taxPolicy]);

  const apiLabel = isRefreshing ? 'Checking' : apiOnline ? 'Connected' : 'Offline';
  const databaseLabel = isRefreshing ? 'Checking' : database === 'connected' ? 'Connected' : 'Not connected';
  const today = new Intl.DateTimeFormat('en-KE', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Africa/Nairobi'
  }).format(new Date());
  const sectionDetails = {
    overview: { label: 'OVERVIEW', eyebrow: 'YOUR LOCAL BUSINESS', title: 'A clearer start to your day.', copy: 'A calm home for your business essentials. Your catalogue and local services, all in one place.' },
    pos: { label: 'POINT OF SALE', eyebrow: 'BRANCH CHECKOUT', title: 'Point of sale', copy: 'Build a cash sale, confirm stock and tender, then print a receipt for the active register shift.' },
    inventory: { label: 'INVENTORY', eyebrow: 'BRANCH OPERATIONS', title: 'Inventory', copy: 'Review branch stock and keep every change supported by a reason and a movement record.' },
    products: { label: 'PRODUCTS', eyebrow: 'PRODUCT CATALOGUE', title: 'Products', copy: 'Manage the items and prices used across your business.' },
    parties: { label: 'CUSTOMERS & SUPPLIERS', eyebrow: 'BUSINESS DIRECTORY', title: 'Customers & suppliers', copy: 'Keep customer and supplier records together in one focused workspace.' },
    reports: { label: 'REPORTS', eyebrow: 'BUSINESS INSIGHTS', title: 'Reports', copy: 'Review sales, payments, refunds and customer balances for an approved date range.' },
    settings: { label: 'TAX SETTINGS', eyebrow: 'BUSINESS POLICY', title: 'Tax settings', copy: 'Optionally configure how tax is calculated on future sales.' },
    purchasing: { label: 'PURCHASING', eyebrow: 'SUPPLIER ORDERS', title: 'Purchase orders', copy: 'Prepare and approve branch orders, then track supplier deliveries against the quantities requested.' }
  }[activeSection];

  if (!authReady) return <AuthScreen loading />;
  if (!currentUser) {
    return <AuthScreen
      setupRequired={setupRequired}
      signUpMode={signUpMode}
      businessName={businessName}
      fullName={fullName}
      email={email}
      password={password}
      rememberPassword={rememberPassword}
      identityMode={identityMode}
      identityToken={identityToken}
      identityPassword={identityPassword}
      identityPasswordConfirm={identityPasswordConfirm}
      notice={authNotice}
      busy={authBusy}
      error={authError}
      onBusinessNameChange={setBusinessName}
      onFullNameChange={setFullName}
      onEmailChange={setEmail}
      onPasswordChange={setPassword}
      confirmPassword={confirmPassword}
      onConfirmPasswordChange={setConfirmPassword}
      onRememberPasswordChange={setRememberPassword}
      onSignUpModeChange={changeSignUpMode}
      onSubmit={submitAuth}
      onIdentityModeChange={mode => {
        setIdentityMode(mode);
        setAuthError('');
        setAuthNotice('');
      }}
      onIdentityTokenChange={setIdentityToken}
      onIdentityPasswordChange={setIdentityPassword}
      onIdentityPasswordConfirmChange={setIdentityPasswordConfirm}
      onRecoveryRequest={submitPasswordRecoveryRequest}
      onRecoveryConfirm={submitPasswordRecoveryConfirmation}
      onInvitationAccept={submitInvitationAcceptance}
    />;
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <button className="brand-lockup" type="button" onClick={() => setActiveSection('overview')} aria-label="BiasharaOne home">
        <span className="brand-symbol"><Icon name="store" size={21} /></span>
        <span className="brand-copy"><strong>BiasharaOne</strong><small>LOCAL WORKSPACE</small></span>
      </button>

      <div className="sidebar-section-label">WORKSPACE</div>
      <nav className="primary-nav" aria-label="Main navigation">
        <button type="button" aria-current={activeSection === 'overview' ? 'page' : undefined} className={activeSection === 'overview' ? 'nav-link active' : 'nav-link'} onClick={() => setActiveSection('overview')}>
          <Icon name="grid" /><span>Overview</span>
        </button>
        {canReadSales && <button type="button" aria-current={activeSection === 'pos' ? 'page' : undefined} className={activeSection === 'pos' ? 'nav-link active' : 'nav-link'} onClick={() => setActiveSection('pos')}>
          <Icon name="cash" /><span>Point of sale</span>
        </button>}
        <button type="button" aria-current={activeSection === 'inventory' ? 'page' : undefined} className={activeSection === 'inventory' ? 'nav-link active' : 'nav-link'} onClick={() => setActiveSection('inventory')}>
          <Icon name="box" /><span>Inventory</span><span className="nav-count">{inventoryBalances.length}</span>
        </button>
        {canReadPurchasing && <button type="button" aria-current={activeSection === 'purchasing' ? 'page' : undefined} className={activeSection === 'purchasing' ? 'nav-link active' : 'nav-link'} onClick={() => setActiveSection('purchasing')}>
          <Icon name="receipt" /><span>Purchasing</span><span className="nav-count">{purchaseOrders.length}</span>
        </button>}
        <button type="button" aria-current={activeSection === 'products' ? 'page' : undefined} className={activeSection === 'products' ? 'nav-link active' : 'nav-link'} onClick={() => setActiveSection('products')}>
          <Icon name="box" /><span>Products</span><span className="nav-count">{products.length}</span>
        </button>
        <button type="button" aria-current={activeSection === 'parties' ? 'page' : undefined} className={activeSection === 'parties' ? 'nav-link active' : 'nav-link'} onClick={() => setActiveSection('parties')}>
          <Icon name="people" /><span>Customers & suppliers</span><span className="nav-count">{parties.length}</span>
        </button>
        {canReadSales && <button type="button" aria-current={activeSection === 'reports' ? 'page' : undefined} className={activeSection === 'reports' ? 'nav-link active' : 'nav-link'} onClick={() => setActiveSection('reports')}>
          <Icon name="receipt" /><span>Reports</span>
        </button>}
        <button type="button" aria-current={activeSection === 'settings' ? 'page' : undefined} className={activeSection === 'settings' ? 'nav-link active' : 'nav-link'} onClick={() => setActiveSection('settings')}>
          <Icon name="settings" /><span>Tax settings</span>
        </button>
      </nav>

      <div className="sidebar-bottom">
        <div className="local-card">
          <div className="local-card-heading"><span className="local-indicator" /><span>Local mode</span></div>
          <p>Your workspace runs on this device.</p>
        </div>
        <div className="sidebar-footnote"><span className="sidebar-monogram">B</span><span><strong>BiasharaOne</strong><small>Independent starter build</small></span></div>
      </div>
    </aside>

    <main className="main-area">
      <header className="topbar">
        <div className="breadcrumb"><span>WORKSPACE</span><span className="breadcrumb-slash">/</span><strong>{sectionDetails.label}</strong></div>
        <div className="topbar-actions"><span className="today-label">{today}</span><span className="topbar-divider" /><span className="profile-chip" aria-label={currentUser.fullName}>{currentUser.fullName.charAt(0).toUpperCase()}</span><button type="button" className="signout-button" onClick={() => void signOut()}>Sign out</button></div>
      </header>

      <div className="page-content">
        <WorkspaceDraftStatus
          status={workspaceDraft.status}
          lastSavedAt={workspaceDraft.lastSavedAt}
          error={workspaceDraft.error}
          onRetry={() => void workspaceDraft.retry()}
          onReload={() => void workspaceDraft.reload()}
        />
        {activeSection === 'overview' ? <>
        <section className="page-intro" id="overview">
          <div>
            <p className="eyebrow">{sectionDetails.eyebrow}</p>
            <h1>{sectionDetails.title}</h1>
            <p className="intro-copy">{sectionDetails.copy}</p>
          </div>
          <button className="icon-button refresh-button" type="button" onClick={() => void refresh(currentUser.role)} disabled={isRefreshing} aria-label="Refresh local service status">
            <Icon name="refresh" size={17} /><span>{isRefreshing ? 'Checking…' : 'Refresh'}</span>
          </button>
        </section>

        <section className="welcome-card" aria-label="Welcome to your local workspace">
          <div className="welcome-copy">
            <span className="welcome-kicker"><span className="welcome-kicker-dot" /> LOCAL DEVELOPMENT</span>
            <h2>Good business<br />starts with a clear view.</h2>
            <p>Begin with your product catalogue. Your data stays in your configured local database.</p>
            <button type="button" className="welcome-action" onClick={() => setActiveSection('products')}>
              {canManageCatalogue ? 'Add your first product' : 'View product catalogue'} <Icon name="arrow" size={17} />
            </button>
          </div>
          <div className="welcome-art" aria-hidden="true">
            <span className="art-ring ring-one" /><span className="art-ring ring-two" /><span className="art-ring ring-three" />
            <span className="art-orbit orbit-one" /><span className="art-orbit orbit-two" />
            <span className="art-center"><Icon name="store" size={31} /></span>
            <span className="art-spark spark-one" /><span className="art-spark spark-two" />
          </div>
        </section>

        <section className="summary-grid" aria-label="Workspace status">
          <article className="summary-card">
            <div className="summary-icon products-icon"><Icon name="box" size={19} /></div>
            <div className="summary-info"><span className="summary-label">Catalogue items</span><strong>{products.length}</strong><small>Saved products</small></div>
            <span className="summary-accent accent-green" />
          </article>
          <article className="summary-card">
            <div className="summary-icon api-icon"><Icon name="store" size={19} /></div>
            <div className="summary-info"><span className="summary-label">Business API</span><strong className={apiOnline ? 'status-connected' : 'status-offline'}>{apiLabel}</strong><small>Local service</small></div>
            <span className={apiOnline ? 'health-dot is-connected' : 'health-dot is-offline'} />
          </article>
          <article className="summary-card">
            <div className="summary-icon database-icon"><Icon name="database" size={19} /></div>
            <div className="summary-info"><span className="summary-label">Database</span><strong className={database === 'connected' ? 'status-connected' : 'status-offline'}>{databaseLabel}</strong><small>Configured on this device</small></div>
            <span className={database === 'connected' ? 'health-dot is-connected' : 'health-dot is-offline'} />
          </article>
        </section>

        {!apiOnline && !isRefreshing && <div className="connection-notice" role="status">
          <span className="notice-icon"><Icon name="database" size={18} /></span>
          <span className="notice-copy"><strong>Your local services are offline</strong><small>Start the PostgreSQL-backed BiasharaOne API, then refresh to load or save products.</small></span>
          <button type="button" className="notice-action" onClick={() => void refresh(currentUser.role)} disabled={isRefreshing}>Try again</button>
        </div>}
        </> : <section className="page-intro" id={activeSection}>
          <div>
            <p className="eyebrow">{sectionDetails.eyebrow}</p>
            <h1>{sectionDetails.title}</h1>
            <p className="intro-copy">{sectionDetails.copy}</p>
          </div>
          <button className="icon-button refresh-button" type="button" onClick={() => void refresh(currentUser.role)} disabled={isRefreshing} aria-label={`Refresh ${sectionDetails.label.toLocaleLowerCase()}`}>
            <Icon name="refresh" size={17} /><span>{isRefreshing ? 'Checking…' : 'Refresh'}</span>
          </button>
        </section>}

        {activeSection === 'pos' && canReadSales && <section className="pos-layout" id="pos">
          {completedReceipt && <article className="panel receipt-panel receipt-print-area">
            <div className="receipt-actions no-print">
              <div><p className="panel-eyebrow">SALE COMPLETED</p><h2>Receipt ready</h2></div>
              {completedReceiptCustomer && (completedReceiptCustomer.customerBalanceMinor ?? 0) > 0 && <button
                className="secondary-button"
                type="button"
                onClick={() => void prepareCustomerPaymentPrompt(completedReceiptCustomer)}
                disabled={isPreparingPaymentPrompt}
              >{isPreparingPaymentPrompt ? 'Preparing reminder…' : 'Prompt customer to pay'}</button>}
              <button className="icon-button" type="button" onClick={() => window.print()}><Icon name="receipt" size={16} />Print receipt</button>
            </div>
            <div className="receipt-paper">
              <header className="receipt-header">
                <strong>{completedReceipt.sale.receiptSnapshot?.business.name ?? 'Business'}</strong>
                {completedReceipt.sale.receiptSnapshot?.branch.name && <span>{completedReceipt.sale.receiptSnapshot.branch.name}</span>}
                <span>LOCAL SALE RECEIPT</span>
                <small>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' }).format(new Date(completedReceipt.sale.createdAt))}</small>
                <small>Receipt {completedReceipt.sale.receiptSnapshot?.saleNumber ?? completedReceipt.sale.id}</small>
                <small>Cashier: {currentUser.fullName}</small>
                <small>Customer: {completedReceipt.sale.customerName || 'Walk-in customer'}</small>
              </header>
              <div className="receipt-items">
                {completedReceipt.sale.lines.map((line, index) => <div className="receipt-item" key={`${line.productId}-${index}`}>
                  <span>{line.productName}<small>{line.quantity} × {formatKes(line.unitPriceMinor)}</small></span>
                  <strong>{formatKes(line.totalMinor)}</strong>
                </div>)}
              </div>
              <div className="receipt-totals">
                <div><span>Subtotal</span><strong>{formatKes(completedReceipt.sale.subtotalMinor)}</strong></div>
                <div><span>{completedReceipt.sale.taxPolicy ? 'Tax' : 'Tax (not configured)'}</span><strong>{formatKes(completedReceipt.sale.taxMinor)}</strong></div>
                <div className="receipt-grand-total"><span>Total</span><strong>{formatKes(completedReceipt.sale.totalMinor)}</strong></div>
                {completedReceipt.payment.tender === 'credit'
                  ? <div><span>Charged to customer account</span><strong>{formatKes(completedReceipt.payment.amountMinor)}</strong></div>
                  : <>
                    <div><span>Cash received</span><strong>{formatKes(completedReceipt.payment.cashTenderedMinor ?? 0)}</strong></div>
                    <div><span>Change</span><strong>{formatKes(completedReceipt.payment.changeMinor ?? 0)}</strong></div>
                  </>}
                {completedReceiptCustomer && <div><span>Customer account balance</span><strong>{formatKes(completedReceiptCustomer.customerBalanceMinor ?? 0)}</strong></div>}
              </div>
              {!completedReceipt.sale.taxPolicy && <p className="receipt-tax-note">No tax policy configured; catalogue prices are treated as final.</p>}
              <footer className="receipt-footer">Thank you for shopping with us.</footer>
            </div>
          </article>}
          <div className="pos-catalogue-column">
            <article className="panel pos-catalogue-panel">
              <div className="catalogue-heading">
                <div><p className="panel-eyebrow">AVAILABLE AT THIS BRANCH</p><h2>Choose products <span className="item-count">{filteredPosProducts.length}</span></h2></div>
              </div>
              <div className="search-field pos-search"><Icon name="search" size={17} /><input value={posSearch} onChange={event => setPosSearch(event.target.value)} placeholder="Search name or SKU" aria-label="Search POS products" /></div>
              {filteredPosProducts.length > 0 ? <div className="pos-product-grid">
                {filteredPosProducts.map(product => {
                  const balance = inventoryBalances.find(item => item.productId === product.id);
                  const inCart = cart.find(line => line.productId === product.id)?.quantity ?? 0;
                  const remaining = Math.max(0, (balance?.onHand ?? 0) - inCart);
                  return <button
                    className="pos-product-card"
                    key={product.id}
                    type="button"
                    onClick={() => addProductToCart(product)}
                    disabled={!apiOnline || !canCompleteSales || remaining === 0}
                    title={!canCompleteSales ? 'Your role is read-only for checkout' : remaining === 0 ? 'No more stock available' : `Add ${product.name}`}
                  >
                    <ProductPhoto productId={product.id} className="pos-product-icon" />
                    <strong>{product.name}</strong>
                    <small>{product.sku || 'No SKU'} · {remaining} in stock</small>
                    <span className="pos-product-price">{formatKes(product.priceMinor)}</span>
                  </button>;
                })}
              </div> : <div className="empty-state compact-empty">
                <span className="empty-icon"><Icon name="box" size={22} /></span>
                <strong>{posSearch ? 'No matching products' : 'No active products'}</strong>
                <p>{posSearch ? 'Try another product name or SKU.' : 'Add active products to your catalogue before making a sale.'}</p>
                {!posSearch && canManageCatalogue && <button className="empty-action" type="button" onClick={() => setActiveSection('products')}>Open products <Icon name="arrow" size={15} /></button>}
              </div>}
            </article>
          </div>

          <div className="pos-checkout-column">
            <article className="panel register-panel">
              <div className="catalogue-heading">
                <div><p className="panel-eyebrow">CURRENT BRANCH</p><h2>Register shift</h2></div>
                <span className={registerShift ? 'product-status active' : 'product-status inactive'}><span />{registerShift ? 'Open' : 'Closed'}</span>
              </div>
              {registerShift ? <>
                <div className="register-metrics">
                  <div><small>Opening float</small><strong>{formatKes(registerShift.openingFloatMinor)}</strong></div>
                  <div><small>Cash sales</small><strong>{formatKes(registerShift.cashSalesMinor)}</strong></div>
                  <div><small>Expected cash</small><strong>{formatKes(registerShift.openingFloatMinor + registerShift.cashSalesMinor - (registerShift.cashRefundsMinor ?? 0))}</strong></div>
                </div>
                {(registerShift.cashRefundsMinor ?? 0) > 0 && <p className="register-refund-note">Cash refunds: {formatKes(registerShift.cashRefundsMinor ?? 0)}</p>}
                {canManageRegister ? <form className="register-close-form" onSubmit={closeRegister}>
                  <label>Counted cash <span className="currency-hint">KES</span>
                    <input type="text" inputMode="decimal" value={countedCash} onChange={event => setCountedCash(event.target.value)} placeholder="0.00" required />
                  </label>
                  <button className="secondary-button" type="submit" disabled={!apiOnline || isManagingRegister}>{isManagingRegister ? 'Closing…' : 'Close shift'}</button>
                </form> : <p className="field-help">Your role can view but cannot close the register.</p>}
              </> : canManageRegister ? <form className="register-open-form" onSubmit={openRegister}>
                <label>Opening float <span className="currency-hint">KES</span>
                  <input type="text" inputMode="decimal" value={openingFloat} onChange={event => setOpeningFloat(event.target.value)} placeholder="e.g. 2,000.00" required />
                </label>
                <button className="primary-button" type="submit" disabled={!apiOnline || isManagingRegister}>{isManagingRegister ? 'Opening…' : 'Open register'}</button>
              </form> : <p className="field-help">A register shift must be opened by an authorized cashier or manager.</p>}
            </article>

            <article className="panel checkout-panel">
              <div className="panel-heading">
                <div><p className="panel-eyebrow">CURRENT SALE</p><h2>Checkout <span className="item-count">{cart.reduce((sum, line) => sum + line.quantity, 0)}</span></h2></div>
                <span className="heading-icon"><Icon name="receipt" size={18} /></span>
              </div>
              {!taxPolicy && <div className="pos-tax-note no-tax-note" role="status">
                <span>No tax policy configured</span>
                <small>Product prices are treated as final.</small>
              </div>}
              {taxPolicy && <div className="pos-tax-note">
                <span>{taxPolicy.name} · {(taxPolicy.rateBps / 100).toLocaleString('en-KE')}%</span>
                <small>{taxPolicy.priceIncludesTax ? 'Prices include tax' : 'Tax added to prices'}</small>
              </div>}
              {cart.length > 0 ? <form onSubmit={submitCheckout}>
                <div className="cart-lines">
                  {cart.map(line => {
                    const product = products.find(item => item.id === line.productId);
                    if (!product) return null;
                    return <div className="cart-line" key={line.productId}>
                      <div className="cart-product-copy"><strong>{product.name}</strong><small>{formatKes(product.priceMinor)} each</small></div>
                      <div className="cart-quantity">
                        <button type="button" aria-label={`Decrease ${product.name} quantity`} onClick={() => changeCartQuantity(product.id, -1)}><Icon name="minus" size={14} /></button>
                        <span>{line.quantity}</span>
                        <button type="button" aria-label={`Increase ${product.name} quantity`} onClick={() => changeCartQuantity(product.id, 1)}><Icon name="plus" size={14} /></button>
                      </div>
                      <button className="cart-remove" type="button" aria-label={`Remove ${product.name}`} onClick={() => setCart(current => current.filter(item => item.productId !== product.id))}><Icon name="trash" size={15} /></button>
                    </div>;
                  })}
                </div>
                {activeCustomers.length > 0 && <label className="pos-customer-select">Customer <span className="optional-label">OPTIONAL</span>
                  <select value={selectedCustomerId} onChange={event => setSelectedCustomerId(event.target.value)}>
                    <option value="">Walk-in customer</option>
                    {activeCustomers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
                  </select>
                </label>}
                {selectedCustomer && <>
                  <p className="field-help">Outstanding: {formatKes(selectedCustomer.customerBalanceMinor ?? 0)} · Available credit: {formatKes(availableCustomerCreditMinor)}</p>
                  {(selectedCustomer.customerBalanceMinor ?? 0) > 0 && <button
                    className="quiet-button"
                    type="button"
                    onClick={() => void prepareCustomerPaymentPrompt(selectedCustomer)}
                    disabled={isPreparingPaymentPrompt}
                  >{isPreparingPaymentPrompt ? 'Preparing reminder…' : 'Prompt customer to pay'}</button>}
                </>}
                <label className="pos-customer-select">Payment method
                  <select value={salePaymentMode} onChange={event => setSalePaymentMode(event.target.value as 'cash' | 'credit' | 'split')}>
                    <option value="cash">Cash</option>
                    <option value="split">Split cash + M-Pesa</option>
                    {activeCustomers.length > 0 && <option value="credit" disabled={!selectedCustomerId}>Charge to customer account</option>}
                  </select>
                </label>
                {activeHoldId
                  ? <div className="held-checkout-context"><span>Recalled held bill</span><strong>{holdLabel || activeHoldId.slice(0, 8).toUpperCase()}</strong></div>
                  : <label className="hold-label-field">Hold label <span className="optional-label">OPTIONAL</span>
                    <input value={holdLabel} onChange={event => setHoldLabel(event.target.value)} placeholder="e.g. Counter 2" maxLength={120} />
                  </label>}
                <div className="sale-totals">
                  <div><span>Subtotal</span><strong>{formatKes(salePreview?.subtotalMinor ?? 0)}</strong></div>
                  <div><span>Tax</span><strong>{formatKes(salePreview?.taxMinor ?? 0)}</strong></div>
                  <div className="sale-grand-total"><span>Total due</span><strong>{formatKes(salePreview?.totalMinor ?? 0)}</strong></div>
                </div>
                {salePaymentMode === 'cash' ? <>
                  <label className="tender-field">Cash received <span className="currency-hint">KES</span>
                    <input type="text" inputMode="decimal" value={cashTendered} onChange={event => setCashTendered(event.target.value)} placeholder="0.00" required />
                  </label>
                  <div className="change-row"><span>Change due</span><strong>{formatKes(Math.max(0, (parseKesToMinorUnits(cashTendered) ?? 0) - (salePreview?.totalMinor ?? 0)))}</strong></div>
                </> : salePaymentMode === 'split' ? <>
                  <label className="tender-field">Cash allocation <span className="currency-hint">KES</span>
                    <input type="text" inputMode="decimal" value={splitCashMinorInput} onChange={event => setSplitCashMinorInput(event.target.value)} placeholder="0.00" required />
                  </label>
                  <label className="tender-field">M-Pesa allocation <span className="currency-hint">KES</span>
                    <input type="text" inputMode="decimal" value={splitMpesaMinorInput} onChange={event => setSplitMpesaMinorInput(event.target.value)} placeholder="0.00" required />
                  </label>
                  <label className="tender-field">M-Pesa receipt/reference
                    <input value={splitMpesaReference} onChange={event => setSplitMpesaReference(event.target.value)} placeholder="Required for M-Pesa allocation" maxLength={160} />
                  </label>
                  <div className="change-row"><span>Remaining allocation</span><strong>{formatKes(Math.max(0, (salePreview?.totalMinor ?? 0) -
                    ((parseKesToMinorUnits(splitCashMinorInput) ?? 0) + (parseKesToMinorUnits(splitMpesaMinorInput) ?? 0))))}</strong></div>
                  <small className="field-help">M-Pesa remains pending until a verified callback confirms collection.</small>
                </> : <div className="pos-tax-note">
                  <span>Charge to customer account</span>
                  <small>{selectedCustomer
                    ? `This sale will add ${formatKes(salePreview?.totalMinor ?? 0)} to ${selectedCustomer.name}’s balance.`
                    : 'Select a customer to charge this sale to their account.'}</small>
                </div>}
                <button className="checkout-button" type="submit" disabled={
                  !apiOnline || !canCompleteSales || !registerShift || !salePreview ||
                  (salePaymentMode === 'cash' && (
                    parseKesToMinorUnits(cashTendered) === null ||
                    (parseKesToMinorUnits(cashTendered) ?? 0) < (salePreview?.totalMinor ?? 0)
                  )) ||
                  (salePaymentMode === 'credit' && (
                    !selectedCustomer || (salePreview?.totalMinor ?? 0) > availableCustomerCreditMinor
                  )) ||
                  (salePaymentMode === 'split' && (
                    parseKesToMinorUnits(splitCashMinorInput) === null ||
                    parseKesToMinorUnits(splitMpesaMinorInput) === null ||
                    ((parseKesToMinorUnits(splitCashMinorInput) ?? 0) + (parseKesToMinorUnits(splitMpesaMinorInput) ?? 0)) !== (salePreview?.totalMinor ?? 0)
                  )) ||
                  isCheckingOut
                }>
                  <Icon name={salePaymentMode === 'split' ? 'cash' : salePaymentMode === 'cash' ? 'cash' : 'receipt'} size={17} />{isCheckingOut
                    ? 'Completing sale…'
                    : salePaymentMode === 'credit'
                      ? 'Complete on-account sale'
                      : salePaymentMode === 'split'
                        ? 'Complete split-tender sale'
                      : activeHoldId ? 'Complete held sale' : 'Complete cash sale'}
                </button>
                <button className="secondary-button hold-sale-button" type="button" onClick={() => void holdCurrentSale()} disabled={
                  !apiOnline || !canCompleteSales || !cart.length || !!activeHoldId || isHoldingSale || isCheckingOut
                }>{isHoldingSale ? 'Holding sale…' : 'Hold sale'}</button>
              </form> : <div className="empty-state compact-empty cart-empty">
                <span className="empty-icon"><Icon name="receipt" size={21} /></span>
                <strong>Your sale is empty</strong>
                <p>Choose an in-stock product to start checkout.</p>
              </div>}
              {!canCompleteSales && <p className="field-help">Your role can review sales but cannot complete checkout.</p>}
              <p className="form-message" role="status">{message}</p>
            </article>
            <article className="panel held-sales-panel">
              <div className="catalogue-heading">
                <div><p className="panel-eyebrow">WAITING TO CHECK OUT</p><h2>Held bills <span className="item-count">{heldSales.length}</span></h2></div>
              </div>
              <p className="held-sales-note">Holding a bill does not reserve stock or change cash totals.</p>
              {heldSales.length ? <div className="held-sales-list">
                {heldSales.map(heldSale => {
                  const canCancel = heldSale.heldBy === currentUser?.id || currentUser?.role === 'owner' || currentUser?.role === 'branch_manager';
                  const isActive = activeHoldId === heldSale.id;
                  return <div className={isActive ? 'held-sale-row is-active' : 'held-sale-row'} key={heldSale.id}>
                    <span className="held-sale-mark">H</span>
                    <span className="held-sale-copy"><strong>{heldSale.label || heldSale.customerName || `Bill ${heldSale.id.slice(0, 8).toUpperCase()}`}</strong><small>{heldSale.lines.reduce((sum, line) => sum + line.quantity, 0)} items · {heldSale.customerName || 'Walk-in'} · {new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(heldSale.updatedAt))}</small></span>
                    <div className="held-sale-actions">
                      <button className="quiet-button" type="button" disabled={!apiOnline || isManagingHeldSale || (!!activeHoldId && !isActive)} onClick={() => recallHeldSale(heldSale)}>{isActive ? 'Resume' : 'Recall'}</button>
                      <button className="quiet-button held-sale-cancel" type="button" disabled={!apiOnline || isManagingHeldSale || !canCancel} onClick={() => void cancelHeldSale(heldSale)}>Cancel</button>
                    </div>
                  </div>;
                })}
              </div> : <div className="empty-state compact-empty"><strong>No held bills</strong><p>Hold a checkout cart to return to it later.</p></div>}
            </article>
          </div>

          {canReadSales && <SaleReturns
            draftKey={`rf:${workflowDraftIdentity}`}
            sales={sales}
            refunds={saleRefunds}
            apiOnline={apiOnline}
            registerOpen={registerShift?.status === 'open'}
            canRefund={canRefundSales}
            onChanged={() => refresh(currentUser?.role)}
          />}
        </section>}

        {activeSection === 'settings' && <section className="settings-layout" id="settings">
          <article className="panel tax-settings-panel">
            <div className="panel-heading">
              <div><p className="panel-eyebrow">CHECKOUT POLICY</p><h2>Business tax policy</h2><p className="panel-description">Optional. Without a policy, catalogue prices are final. Configured rules are snapshotted on each sale.</p></div>
              <span className="heading-icon"><Icon name="settings" size={18} /></span>
            </div>
            {taxPolicy ? <div className="saved-tax-policy">
              <span className="saved-tax-icon"><Icon name="receipt" size={19} /></span>
              <span><strong>{taxPolicy.name}</strong><small>{(taxPolicy.rateBps / 100).toLocaleString('en-KE')}% · {taxPolicy.priceIncludesTax ? 'Tax-inclusive prices' : 'Tax added at checkout'} · updated {new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium' }).format(new Date(taxPolicy.updatedAt))}</small></span>
              <span className="product-status active"><span />Configured</span>
            </div> : <div className="pos-tax-note no-tax-note settings-gate">
              <span>No tax policy configured</span>
              <small>Checkout remains available; product prices are treated as final.</small>
            </div>}
            {canConfigureTax ? <form className="product-form tax-policy-form" onSubmit={saveTaxPolicy}>
              <label>Policy name<input value={taxName} onChange={event => setTaxName(event.target.value)} placeholder="e.g. Standard rate" maxLength={80} required /></label>
              <label>Tax rate <span className="currency-hint">PERCENT</span><input type="number" min="0" max="100" step="0.01" value={taxRate} onChange={event => setTaxRate(event.target.value)} placeholder="Enter an explicit rate" required /></label>
              <label className="tax-inclusive-choice"><input type="checkbox" checked={priceIncludesTax} onChange={event => setPriceIncludesTax(event.target.checked)} /><span><strong>Product prices include tax</strong><small>When selected, the tax portion is extracted from the product price.</small></span></label>
              <p className="field-help">A configured rule applies to future sales only. This initial business-wide KES rule is not an eTIMS or tax-compliance determination.</p>
              <button className="primary-button" type="submit" disabled={!apiOnline || isSavingTaxPolicy}>
                <Icon name="settings" size={16} />{isSavingTaxPolicy ? 'Saving policy…' : taxPolicy ? 'Update tax policy' : 'Save tax policy'}
              </button>
              {taxPolicy && <button className="secondary-button cancel-party-edit" type="button" onClick={() => void clearTaxPolicy()} disabled={!apiOnline || isClearingTaxPolicy}>{isClearingTaxPolicy ? 'Removing policy…' : 'Remove tax policy'}</button>}
            </form> : <div className="empty-state permission-empty"><span className="empty-icon"><Icon name="settings" size={22} /></span><strong>Owner access required</strong><p>You can view the saved tax policy, but only the owner can change it.</p></div>}
            <p className="form-message" role="status">{message}</p>
          </article>
          <IdentityManagement
            apiOnline={apiOnline}
            onAccepted={user => {
              setCurrentUser(user);
              void refresh(user.role);
            }}
          />
        </section>}

        {activeSection === 'purchasing' && canReadPurchasing && <PurchaseOrders
          draftKey={`po:${workflowDraftIdentity}`}
          supplierReturnDraftKey={`sr:${workflowDraftIdentity}`}
          supplierAccountsDraftKey={`sa:${workflowDraftIdentity}`}
          orders={purchaseOrders}
          receivings={receivingRecords}
          supplierReturns={supplierReturns}
          suppliers={parties}
          products={products}
          apiOnline={apiOnline}
          canManageOrders={canManagePurchasing}
          canApproveOrders={canManagePurchasing}
          canReceiveOrders={canReceiveInventory}
          canManageReturns={canManagePurchasing}
          onChanged={() => refresh(currentUser.role)}
          onReceive={beginPurchaseOrderReceiving}
        />}

        {activeSection === 'products' && <>
          <section className="workspace-grid" id="products">
          <article className="panel product-panel" id="new-product">
            <div className="panel-heading">
              <div><p className="panel-eyebrow">CATALOGUE</p><h2>{editingProduct ? 'Edit product' : 'Add a product'}</h2><p className="panel-description">{editingProduct ? 'Update the product name, price or image.' : 'Add an item to your local catalogue.'}</p></div>
              <span className="heading-icon"><Icon name={editingProduct ? 'settings' : 'plus'} size={19} /></span>
            </div>
            {canManageCatalogue ? <form onSubmit={addProduct} className="product-form">
              <label>Product name<input value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Maize flour 2kg" maxLength={160} required /></label>
              <label>SKU <span className="optional-label">OPTIONAL</span><input value={sku} onChange={event => setSku(event.target.value)} placeholder="e.g. FLOUR-002" maxLength={80} /></label>
              <label>Category <span className="optional-label">OPTIONAL</span><input value={categoryName} onChange={event => setCategoryName(event.target.value)} placeholder="e.g. Groceries" maxLength={100} /></label>
              <label>Price <span className="currency-hint">KES</span><input value={price} onChange={event => setPrice(event.target.value)} placeholder="0.00" inputMode="decimal" aria-describedby="price-help" required /></label>
              <small id="price-help" className="field-help">Enter the price in shillings. For example, 250.00.</small>
              <label className="image-upload-label">Product image <span className="optional-label">OPTIONAL</span>
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {
                  setProductImageFile(event.target.files?.[0] ?? null);
                  setRemoveCurrentProductImage(false);
                }} />
              </label>
              <small className="field-help">JPEG, PNG or WebP. Images are resized and compressed before upload.</small>
              {productImagePreview && <img className="product-image-preview" src={productImagePreview} alt="Selected product preview" />}
              {editingProduct && <div className="current-product-image">
                <span>Current image</span><ProductPhoto productId={editingProduct.id} className="product-image-preview" />
                <label className="tax-inclusive-choice"><input type="checkbox" checked={removeCurrentProductImage} disabled={Boolean(productImageFile)} onChange={event => setRemoveCurrentProductImage(event.target.checked)} /><span><strong>Remove current image</strong><small>Applied when you save these product changes.</small></span></label>
              </div>}
              <button className="primary-button" type="submit" disabled={!apiOnline || isSaving}>
                <Icon name={editingProduct ? 'settings' : 'plus'} size={17} />{isSaving ? 'Saving product…' : editingProduct ? 'Save changes' : 'Save product'}
              </button>
              {editingProduct && <button className="secondary-button cancel-party-edit" type="button" onClick={cancelProductEdit} disabled={isSaving}>Cancel editing</button>}
            </form> : <div className="empty-state permission-empty"><span className="empty-icon"><Icon name="box" size={22} /></span><strong>Catalogue access is read-only</strong><p>Your role can view products but cannot add or change them.</p></div>}
            <p className="form-message" role="status">{message}</p>
          </article>

          <article className="panel catalogue-panel">
            <div className="catalogue-heading">
              <div><p className="panel-eyebrow">YOUR CATALOGUE</p><h2>Product catalogue <span className="item-count">{products.length}</span></h2></div>
              {canManageCatalogue && <a className="text-link" href="#new-product" onClick={() => setActiveSection('products')}>Add item <Icon name="arrow" size={15} /></a>}
            </div>
            <div className="catalogue-toolbar">
              <div className="search-field"><Icon name="search" size={17} /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search products or SKU" aria-label="Search products or SKU" /></div>
              <span className="catalogue-count">{products.length} {products.length === 1 ? 'item' : 'items'}</span>
            </div>
            {filteredProducts.length > 0 ? <div className="table-wrap">
              <table className="product-table">
                <thead><tr><th>PRODUCT</th><th>PRICE</th><th>STATUS</th>{canManageCatalogue && <th>ACTION</th>}</tr></thead>
                <tbody>{filteredProducts.map(product => <tr key={product.id}>
                  <td><div className="product-cell"><ProductPhoto productId={product.id} className="product-avatar" /><span className="product-name-wrap"><strong>{product.name}</strong><small>{product.sku || 'No SKU assigned'}</small></span></div></td>
                  <td className="price-cell">{product.currency} {(product.priceMinor / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                  <td><span className={product.active ? 'product-status active' : 'product-status inactive'}><span />{product.active ? 'Active' : 'Inactive'}</span></td>
                  {canManageCatalogue && <td><button className="quiet-button" type="button" onClick={() => startEditingProduct(product)} aria-label={`Edit ${product.name}`}>Edit</button></td>}
                </tr>)}</tbody>
              </table>
            </div> : <div className="empty-state">
              <span className="empty-icon"><Icon name={search ? 'search' : 'box'} size={22} /></span>
              <strong>{search ? 'No matching products' : apiOnline ? 'Your catalogue is ready' : 'Catalogue unavailable'}</strong>
              <p>{search ? 'Try another product name or SKU.' : apiOnline ? 'Add your first product to see it listed here.' : 'Connect your local services to load your saved products.'}</p>
              {!search && apiOnline && canManageCatalogue && <a className="empty-action" href="#new-product" onClick={() => setActiveSection('products')}>Add a product <Icon name="arrow" size={15} /></a>}
            </div>}
            <div className="catalogue-footer"><span><span className="local-indicator" />Stored in your configured local database</span><button type="button" className="quiet-button" onClick={() => void refresh(currentUser.role)} disabled={isRefreshing}><Icon name="refresh" size={15} />Refresh list</button></div>
          </article>
          </section>
          <article className="panel catalogue-import-panel">
            <div className="panel-heading">
              <div><p className="panel-eyebrow">BULK CATALOGUE</p><h2>Import a product list</h2><p className="panel-description">Read a spreadsheet, document or image, then review every suggestion before saving.</p></div>
              <span className="heading-icon"><Icon name="database" size={18} /></span>
            </div>
            {canManageCatalogue ? <>
              <label className="import-file-label">Choose CSV, XLSX, TXT, PDF or image
                <input type="file" accept=".csv,.xlsx,.txt,.pdf,image/jpeg,image/png,image/webp" disabled={!apiOnline || isReadingImport || isConfirmingImport} onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) void loadCatalogueImport(file);
                }} />
              </label>
              <small className="field-help">Image text recognition runs locally. Review and import every recognized row; imports create catalogue items only and never add stock.</small>
              {isReadingImport && <p className="form-message" role="status">Reading file locally…</p>}
              {importRows.length > 0 && <div className="import-review">
                <div className="import-review-heading"><strong>Review suggestions</strong><span>{importRows.filter(row => row.status === 'ready').length} ready · {importRows.filter(row => row.status === 'created').length} imported · {importRows.filter(row => row.status === 'error').length} need attention</span></div>
                <div className="import-review-list">
                  {importRows.map((row, index) => <div className={`import-review-row ${row.status}`} key={row.id}>
                    <span className="import-row-number">{index + 1}</span>
                    <input aria-label={`Imported product ${index + 1} name`} value={row.name} disabled={row.status === 'created' || isConfirmingImport} placeholder="Product name" onChange={event => setImportRows(current => current.map(item => item.id === row.id ? { ...item, name: event.target.value, status: 'ready', error: undefined } : item))} />
                    <input aria-label={`Imported product ${index + 1} SKU`} value={row.sku} disabled={row.status === 'created' || isConfirmingImport} placeholder="SKU (optional)" onChange={event => setImportRows(current => current.map(item => item.id === row.id ? { ...item, sku: event.target.value, status: 'ready', error: undefined } : item))} />
                    <input aria-label={`Imported product ${index + 1} price`} value={row.price} disabled={row.status === 'created' || isConfirmingImport} placeholder="Price (KES)" onChange={event => setImportRows(current => current.map(item => item.id === row.id ? { ...item, price: event.target.value, status: 'ready', error: undefined } : item))} />
                    {row.status !== 'created' && <button className="remove-line-button" type="button" disabled={isConfirmingImport} onClick={() => setImportRows(current => current.filter(item => item.id !== row.id))} aria-label={`Remove product suggestion ${index + 1}`}>Remove</button>}
                    {row.status === 'created' && <span className="import-row-status">Added</span>}
                    {row.error && <small className="import-row-error">{row.error}</small>}
                  </div>)}
                </div>
                <button className="primary-button" type="button" onClick={() => void confirmCatalogueImport()} disabled={!apiOnline || isConfirmingImport || importRows.every(row => row.status !== 'ready')}>
                  <Icon name="plus" size={16} />{isConfirmingImport ? 'Adding products…' : 'Confirm and add ready products'}
                </button>
              </div>}
            </> : <div className="empty-state permission-empty"><span className="empty-icon"><Icon name="database" size={22} /></span><strong>Catalogue access is read-only</strong><p>Your role can review products but cannot import them.</p></div>}
            <p className="form-message" role="status">{message}</p>
          </article>
        </>}

        {activeSection === 'parties' && <section className="workspace-grid" id="parties">
          <article className="panel product-panel">
            <div className="panel-heading">
              <div><p className="panel-eyebrow">BUSINESS CONTACTS</p><h2>{editingParty ? 'Edit a record' : 'Add a record'}</h2><p className="panel-description">Maintain customers and suppliers.</p></div>
              <span className="heading-icon"><Icon name="people" size={19} /></span>
            </div>
            {editablePartyKinds.length > 0 ? <form onSubmit={addParty} className="product-form">
              <label>Record type
                <select value={editingParty?.kind ?? selectedPartyKind} onChange={event => setPartyKind(event.target.value as 'customer' | 'supplier')} disabled={Boolean(editingParty)}>
                  {editablePartyKinds.includes('customer') && <option value="customer">Customer</option>}
                  {editablePartyKinds.includes('supplier') && <option value="supplier">Supplier</option>}
                </select>
              </label>
              <label>Name<input value={partyName} onChange={event => setPartyName(event.target.value)} placeholder={selectedPartyKind === 'customer' ? 'e.g. Amina Traders' : 'e.g. Fresh Foods Ltd'} maxLength={160} required /></label>
              <label>Phone <span className="optional-label">OPTIONAL</span><input value={partyPhone} onChange={event => setPartyPhone(event.target.value)} placeholder="e.g. +254 700 000 000" maxLength={32} /></label>
              <label>Email <span className="optional-label">OPTIONAL</span><input type="email" value={partyEmail} onChange={event => setPartyEmail(event.target.value)} placeholder="name@example.com" maxLength={254} /></label>
              <label>Address <span className="optional-label">OPTIONAL</span><input value={partyAddress} onChange={event => setPartyAddress(event.target.value)} placeholder="Business address" maxLength={240} /></label>
              {(editingParty?.kind ?? selectedPartyKind) === 'customer' && <>
                <label>Customer credit limit <span className="currency-hint">KES</span>
                  <input type="text" inputMode="decimal" value={partyCreditLimit} onChange={event => setPartyCreditLimit(event.target.value)} placeholder="0.00" required />
                </label>
                <small className="field-help">Set to 0.00 to disable account sales. Existing debt can still be repaid.</small>
              </>}
              {editingParty && <label className="tax-inclusive-choice party-active-choice"><input type="checkbox" checked={partyActive} onChange={event => setPartyActive(event.target.checked)} /><span><strong>Active record</strong><small>Inactive contacts are preserved but cannot be selected for new sales or receiving.</small></span></label>}
              <button className="primary-button" type="submit" disabled={!apiOnline || isSavingParty}>
                <Icon name={editingParty ? 'settings' : 'plus'} size={17} />{isSavingParty ? 'Saving record…' : editingParty ? 'Save changes' : `Save ${selectedPartyKind}`}
              </button>
              {editingParty && <button className="secondary-button cancel-party-edit" type="button" onClick={cancelPartyEdit} disabled={isSavingParty}>Cancel editing</button>}
            </form> : <div className="empty-state permission-empty"><span className="empty-icon"><Icon name="people" size={22} /></span><strong>Contact access is read-only</strong><p>Your role can view permitted customer and supplier records.</p></div>}
            <p className="form-message" role="status">{message}</p>
          </article>

          <article className="panel catalogue-panel">
            <div className="catalogue-heading">
              <div><p className="panel-eyebrow">CONTACT DIRECTORY</p><h2>Customers & suppliers <span className="item-count">{parties.length}</span></h2></div>
            </div>
            {parties.length > 0 && <div className="catalogue-toolbar">
              <div className="search-field"><Icon name="search" size={17} /><input value={partySearch} onChange={event => setPartySearch(event.target.value)} placeholder="Search name, phone or email" aria-label="Search customers and suppliers" /></div>
              <span className="catalogue-count">{filteredParties.length} of {parties.length} records</span>
            </div>}
            {filteredParties.length > 0 ? <div className="table-wrap">
              <table className="product-table party-table">
                <thead><tr><th>NAME</th><th>TYPE</th><th>CONTACT</th><th>ACCOUNT</th><th>STATUS</th><th>ACTION</th></tr></thead>
                <tbody>{filteredParties.map(party => <tr key={party.id}>
                  <td><strong>{party.name}</strong>{party.address && <small className="party-address">{party.address}</small>}</td>
                  <td><span className="product-status active"><span />{party.kind === 'customer' ? 'Customer' : 'Supplier'}</span></td>
                  <td className="price-cell">{party.phone || party.email || 'No contact details'}</td>
                  <td>{party.kind === 'customer' ? <>
                    <strong>{formatKes(party.customerBalanceMinor ?? 0)} owed</strong>
                    <small className="party-address">Credit limit {formatKes(party.creditLimitMinor ?? 0)}</small>
                  </> : '—'}</td>
                  <td><span className={party.active ? 'product-status active' : 'product-status inactive'}><span />{party.active ? 'Active' : 'Archived'}</span></td>
                  <td><div className="party-actions">
                    {editablePartyKinds.includes(party.kind) && <button className="party-edit-button" type="button" onClick={() => beginPartyEdit(party)}>Edit</button>}
                    {party.kind === 'customer' && (party.customerBalanceMinor ?? 0) > 0 && <>
                      {editablePartyKinds.includes('customer') && <button className="party-edit-button" type="button" onClick={() => beginCustomerRepayment(party)}>Record repayment</button>}
                      <button className="party-edit-button" type="button" disabled={isPreparingPaymentPrompt} onClick={() => void prepareCustomerPaymentPrompt(party)}>{isPreparingPaymentPrompt ? 'Preparing…' : 'Prompt to pay'}</button>
                    </>}
                    {!editablePartyKinds.includes(party.kind) && (party.kind !== 'customer' || (party.customerBalanceMinor ?? 0) === 0) && <span className="party-readonly-label">Read-only</span>}
                  </div></td>
                </tr>)}</tbody>
              </table>
            </div> : parties.length > 0 ? <div className="empty-state compact-empty">
              <span className="empty-icon"><Icon name="search" size={22} /></span>
              <strong>No matching contacts</strong>
              <p>Try another name, phone number or email address.</p>
            </div> : <div className="empty-state">
              <span className="empty-icon"><Icon name="people" size={22} /></span>
              <strong>No business contacts yet</strong>
              <p>Add your first customer or supplier to build the directory.</p>
            </div>}
            {repaymentCustomer && <form className="product-form" onSubmit={submitCustomerRepayment}>
              <div className="panel-heading">
                <div><p className="panel-eyebrow">CUSTOMER ACCOUNT</p><h2>Record repayment</h2><p className="panel-description">{repaymentCustomer.name} owes {formatKes(repaymentCustomer.customerBalanceMinor ?? 0)}.</p></div>
              </div>
              <label>Amount received <span className="currency-hint">KES</span>
                <input type="text" inputMode="decimal" value={repaymentAmount} onChange={event => setRepaymentAmount(event.target.value)} placeholder="0.00" required />
              </label>
              <label>Received by
                <select value={repaymentTender} onChange={event => setRepaymentTender(event.target.value as 'cash' | 'bank')}>
                  <option value="cash">Cash</option>
                  <option value="bank">Bank transfer</option>
                </select>
              </label>
              <label>Reference <span className="optional-label">OPTIONAL</span>
                <input value={repaymentReference} onChange={event => setRepaymentReference(event.target.value)} placeholder="Receipt or bank reference" maxLength={160} />
              </label>
              <button className="primary-button" type="submit" disabled={!apiOnline || isSavingRepayment}>
                <Icon name="cash" size={17} />{isSavingRepayment ? 'Saving repayment…' : 'Save repayment'}
              </button>
              <button className="secondary-button cancel-party-edit" type="button" onClick={() => setRepaymentCustomer(null)} disabled={isSavingRepayment}>Cancel</button>
            </form>}
          </article>
        </section>}

        {activeSection === 'reports' && canReadSales && <Reports apiOnline={apiOnline} canRead={canReadSales} branchIds={currentUser?.branchIds ?? []} />}

        {activeSection === 'inventory' && <>
          <section className="workspace-grid inventory-grid">
            <article className="panel product-panel">
              <div className="panel-heading">
                <div><p className="panel-eyebrow">STOCK CONTROL</p><h2>Adjust stock</h2><p className="panel-description">Every adjustment is saved with a reason and a movement record.</p></div>
                <span className="heading-icon"><Icon name="box" size={19} /></span>
              </div>
              {canAdjustInventory ? <form onSubmit={submitInventoryAdjustment} className="product-form">
                <label>Product
                  <select value={selectedAdjustmentProductId} onChange={event => selectInventoryProductForAdjustment(event.target.value)} required>
                    {inventoryBalances.length === 0 && <option value="">No active products available</option>}
                    {inventoryBalances.map(balance => <option key={balance.productId} value={balance.productId}>{balance.name}{balance.sku ? ` · ${balance.sku}` : ''}</option>)}
                  </select>
                </label>
                <label>New quantity<small className="optional-label">WHOLE UNITS</small>
                  <input id="inventory-adjustment-quantity" type="number" min="0" step="1" value={adjustmentQuantity} onChange={event => setAdjustmentQuantity(event.target.value)} placeholder="Enter the counted quantity" required />
                </label>
                <small className="field-help">{selectedAdjustmentBalance ? `Current on hand: ${selectedAdjustmentBalance.onHand.toLocaleString('en-KE')}. The difference will be recorded as a stock adjustment.` : 'Enter the corrected total quantity on hand.'}</small>
                <label>Reason suggestions<small className="optional-label">OPTIONAL</small>
                  <select value="" onChange={event => {
                    if (event.target.value) setAdjustmentReason(event.target.value);
                  }}>
                    <option value="">Choose a suggestion or type below</option>
                    <option value="Physical stock count correction">Physical stock count correction</option>
                    <option value="Damaged or expired stock">Damaged or expired stock</option>
                    <option value="Stock lost or stolen">Stock lost or stolen</option>
                    <option value="Opening stock entry">Opening stock entry</option>
                    <option value="Inventory data entry correction">Inventory data entry correction</option>
                  </select>
                </label>
                <label className="textarea-label">Reason<textarea value={adjustmentReason} onChange={event => setAdjustmentReason(event.target.value)} placeholder="Choose a suggestion above or type your own reason" maxLength={240} rows={3} required /></label>
                <button className="primary-button" type="submit" disabled={!apiOnline || isAdjustingStock || inventoryBalances.length === 0}>
                  <Icon name="plus" size={17} />{isAdjustingStock ? 'Recording adjustment…' : 'Record adjustment'}
                </button>
              </form> : <div className="empty-state permission-empty"><span className="empty-icon"><Icon name="box" size={22} /></span><strong>Stock adjustments are restricted</strong><p>Your role can review branch stock but only an owner or branch manager can change balances.</p></div>}
              <p className="form-message" role="status">{message}</p>
            </article>

            <article className="panel catalogue-panel">
              <div className="catalogue-heading">
                <div><p className="panel-eyebrow">CURRENT BRANCH</p><h2>Stock balances <span className="item-count">{inventoryBalances.length}</span></h2>{canAdjustInventory && <p className="panel-description">Select a product to edit its on-hand quantity.</p>}</div>
                <button type="button" className="quiet-button" onClick={() => void refresh(currentUser.role)} disabled={isRefreshing}><Icon name="refresh" size={15} />Refresh</button>
              </div>
              {inventoryBalances.length > 0 ? <div className="table-wrap">
                <table className="product-table inventory-table">
                  <thead><tr><th>PRODUCT</th><th>SKU</th><th>ON HAND</th></tr></thead>
                  <tbody>{inventoryBalances.map(balance => <tr key={balance.productId} className={adjustmentProductId === balance.productId ? 'inventory-product-selected' : undefined}>
                    <td>{canAdjustInventory ? <button type="button" className="inventory-stock-select" onClick={() => {
                      selectInventoryProductForAdjustment(balance.productId);
                      document.getElementById('inventory-adjustment-quantity')?.focus();
                    }} aria-label={`Edit stock quantity for ${balance.name}`}>
                      <span className="product-cell"><span className="product-avatar"><Icon name="box" size={17} /></span><span className="product-name-wrap"><strong>{balance.name}</strong><small>{balance.currency} {(balance.priceMinor / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</small></span></span>
                    </button> : <div className="product-cell"><span className="product-avatar"><Icon name="box" size={17} /></span><span className="product-name-wrap"><strong>{balance.name}</strong><small>{balance.currency} {(balance.priceMinor / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</small></span></div>}</td>
                    <td>{balance.sku || '—'}</td>
                    <td className="stock-quantity"><span className={balance.onHand > 0 ? 'product-status active' : 'product-status inactive'}><span />{balance.onHand.toLocaleString('en-KE')}</span></td>
                  </tr>)}</tbody>
                </table>
              </div> : <div className="empty-state">
                <span className="empty-icon"><Icon name="box" size={22} /></span>
                <strong>{apiOnline ? 'No products to stock yet' : 'Inventory unavailable'}</strong>
                <p>{apiOnline ? 'Create a product first. Its branch balance will appear here as soon as stock is received.' : 'Connect your local services to load branch balances.'}</p>
                {apiOnline && canManageCatalogue && <button type="button" className="empty-action" onClick={() => setActiveSection('products')}>Open products <Icon name="arrow" size={15} /></button>}
              </div>}
            </article>
          </section>

          <InventoryControls
            draftKey={`ic:${workflowDraftIdentity}`}
            balances={inventoryBalances}
            apiOnline={apiOnline}
            canAdjust={canAdjustInventory}
            canApprove={canApproveInventory}
          />

          <section className="workspace-grid inventory-grid">
            <article className="panel product-panel">
              <div className="panel-heading">
                <div><p className="panel-eyebrow">GOODS IN</p><h2>Receive supplier delivery</h2><p className="panel-description">Add delivered quantities and purchase costs to this branch.</p></div>
                <span className="heading-icon"><Icon name="plus" size={19} /></span>
              </div>
              {canReceiveInventory ? activeSuppliers.length > 0 && inventoryBalances.length > 0 ? <form onSubmit={submitReceiving} className="product-form receiving-form">
                <label>Supplier
                  <select value={selectedReceivingSupplierId} onChange={event => {
                    setReceivingSupplierId(event.target.value);
                    setReceivingPurchaseOrderId('');
                  }} required>
                    {activeSuppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
                  </select>
                </label>
                <label>Purchase order <small className="optional-label">OPTIONAL</small>
                  <select value={receivingPurchaseOrderId} onChange={event => {
                    const order = purchaseOrders.find(candidate => candidate.id === event.target.value);
                    setReceivingPurchaseOrderId(order?.id ?? '');
                    if (order) {
                      setReceivingSupplierId(order.supplierId);
                      setReceivingLines(order.lines
                        .filter(line => line.quantity > line.receivedQuantity)
                        .map(line => ({
                          productId: line.productId,
                          quantity: String(line.quantity - line.receivedQuantity),
                          unitCost: (line.unitCostMinor / 100).toFixed(2)
                        })));
                    }
                  }}>
                    <option value="">Direct receiving (no purchase order)</option>
                    {purchaseOrders.filter(order =>
                      order.supplierId === selectedReceivingSupplierId &&
                      (order.status === 'approved' || order.status === 'partially_received')
                    ).map(order => <option key={order.id} value={order.id}>{order.orderNumber} · {order.status.replace('_', ' ')}</option>)}
                  </select>
                </label>
                <label>Supplier document number<input value={receivingDocumentNumber} onChange={event => setReceivingDocumentNumber(event.target.value)} placeholder="e.g. INV-2026-014" maxLength={80} required /></label>
                <div className="receiving-lines">
                  {receivingLines.map((line, index) => <div className="receiving-line" key={index}>
                    <label>Product
                      <select value={line.productId || inventoryBalances[0]?.productId || ''} onChange={event => setReceivingLines(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, productId: event.target.value } : item))} disabled={Boolean(selectedReceivingPurchaseOrder)} required>
                        {inventoryBalances.map(balance => <option key={balance.productId} value={balance.productId}>{balance.name}</option>)}
                      </select>
                    </label>
                    <label>Quantity<input type="number" min="1" step="1" value={line.quantity} onChange={event => setReceivingLines(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, quantity: event.target.value } : item))} required /></label>
                    <label>Unit cost <span className="currency-hint">KES</span><input type="text" inputMode="decimal" value={line.unitCost} onChange={event => setReceivingLines(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, unitCost: event.target.value } : item))} placeholder="0.00" disabled={Boolean(selectedReceivingPurchaseOrder)} required /></label>
                    {receivingLines.length > 1 && <button type="button" className="remove-line-button" onClick={() => setReceivingLines(current => current.filter((_item, itemIndex) => itemIndex !== index))} aria-label={`Remove product line ${index + 1}`}>Remove</button>}
                  </div>)}
                </div>
                <button type="button" className="quiet-button add-line-button" onClick={() => {
                  const selectedProductIds = new Set(receivingLines.map(line => line.productId || inventoryBalances[0]?.productId).filter(Boolean));
                  const nextProduct = inventoryBalances.find(balance => !selectedProductIds.has(balance.productId));
                  if (nextProduct) setReceivingLines(current => [...current, { productId: nextProduct.productId, quantity: '1', unitCost: '' }]);
                }} disabled={Boolean(selectedReceivingPurchaseOrder) || receivingLines.length >= Math.min(100, inventoryBalances.length)}>
                  <Icon name="plus" size={15} />Add another product
                </button>
                <small className="field-help">{selectedReceivingPurchaseOrder
                  ? `Receiving is limited to ${selectedReceivingPurchaseOrder.orderNumber}'s remaining quantities and approved unit costs.`
                  : 'The supplier document number can only be received once per supplier and branch. Costs are entered in KES.'}</small>
                <button className="primary-button" type="submit" disabled={!apiOnline || isReceiving || inventoryBalances.length === 0 || activeSuppliers.length === 0}>
                  <Icon name="plus" size={17} />{isReceiving ? 'Recording delivery…' : 'Receive goods'}
                </button>
              </form> : <div className="empty-state permission-empty">
                <span className="empty-icon"><Icon name="box" size={22} /></span>
                <strong>{activeSuppliers.length === 0 ? 'Add a supplier first' : 'Add products before receiving'}</strong>
                <p>{activeSuppliers.length === 0 ? 'Create a supplier record to link their delivery document.' : 'The receiving document needs at least one active catalogue product.'}</p>
                <button type="button" className="empty-action" onClick={() => setActiveSection(activeSuppliers.length === 0 ? 'parties' : 'products')}>{activeSuppliers.length === 0 ? 'Open contacts' : 'Open products'} <Icon name="arrow" size={15} /></button>
              </div> : <div className="empty-state permission-empty"><span className="empty-icon"><Icon name="box" size={22} /></span><strong>Receiving is restricted</strong><p>Your role can review inventory but cannot record supplier deliveries.</p></div>}
              <p className="form-message" role="status">{message}</p>
            </article>

            <article className="panel catalogue-panel">
              <div className="catalogue-heading">
                <div><p className="panel-eyebrow">RECEIVING HISTORY</p><h2>Supplier deliveries <span className="item-count">{receivingRecords.length}</span></h2></div>
              </div>
              {receivingRecords.length > 0 ? <div className="table-wrap">
                <table className="product-table receiving-table">
                  <thead><tr><th>DOCUMENT</th><th>SUPPLIER</th><th>LINES</th><th>TOTAL</th></tr></thead>
                  <tbody>{receivingRecords.map(receiving => <tr key={receiving.id}>
                    <td><span className="product-name-wrap"><strong>{receiving.documentNumber}</strong><small>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium' }).format(new Date(receiving.createdAt))}</small></span></td>
                    <td>{receiving.supplierName}</td>
                    <td>{receiving.lines.reduce((total, line) => total + line.quantity, 0)}</td>
                    <td className="price-cell">{receiving.currency} {(receiving.totalCostMinor / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                  </tr>)}</tbody>
                </table>
              </div> : <div className="empty-state compact-empty">
                <span className="empty-icon"><Icon name="box" size={22} /></span>
                <strong>No supplier deliveries yet</strong>
                <p>Committed receiving documents will appear here with their costs and line counts.</p>
              </div>}
            </article>
          </section>

          <StockTransfers
            user={currentUser}
            balances={inventoryBalances}
            apiOnline={apiOnline}
            onChanged={async () => { await refresh(currentUser.role); }}
          />

          <article className="panel inventory-history-panel">
            <div className="catalogue-heading">
              <div><p className="panel-eyebrow">AUDIT TRAIL</p><h2>Recent stock movements <span className="item-count">{stockMovements.length}</span></h2></div>
            </div>
            {stockMovements.length > 0 ? <div className="table-wrap">
              <table className="product-table movement-table">
                <thead><tr><th>WHEN</th><th>PRODUCT</th><th>CHANGE</th><th>REASON</th><th>BALANCE</th></tr></thead>
                <tbody>{stockMovements.map(movement => {
                  const product = inventoryBalances.find(balance => balance.productId === movement.productId);
                  return <tr key={movement.id}>
                    <td>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(movement.createdAt))}</td>
                    <td>{product?.name ?? 'Archived product'}</td>
                    <td className={movement.quantityDelta > 0 ? 'movement-increase' : 'movement-decrease'}>{movement.quantityDelta > 0 ? '+' : ''}{movement.quantityDelta}</td>
                    <td>{movement.reason}</td>
                    <td className="stock-quantity">{movement.balanceAfter}</td>
                  </tr>;
                })}</tbody>
              </table>
            </div> : <div className="empty-state compact-empty">
              <span className="empty-icon"><Icon name="box" size={22} /></span>
              <strong>No stock changes recorded</strong>
              <p>Adjustments and supplier deliveries are recorded in this branch history.</p>
            </div>}
          </article>
        </>}

        <footer className="app-footer"><span>BiasharaOne Local</span><span className="footer-separator">·</span><span>Independent starter build</span><span className="footer-spacer" /><span>Built for everyday business</span></footer>
      </div>
    </main>
  </div>;
}

type AuthScreenProps = {
  loading?: boolean;
  setupRequired?: boolean;
  signUpMode?: boolean;
  identityMode?: 'signin' | 'request-recovery' | 'reset' | 'accept-invitation';
  businessName?: string;
  fullName?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
  identityToken?: string;
  identityPassword?: string;
  identityPasswordConfirm?: string;
  rememberPassword?: boolean;
  busy?: boolean;
  error?: string;
  notice?: string;
  onBusinessNameChange?: (value: string) => void;
  onFullNameChange?: (value: string) => void;
  onEmailChange?: (value: string) => void;
  onPasswordChange?: (value: string) => void;
  onConfirmPasswordChange?: (value: string) => void;
  onRememberPasswordChange?: (value: boolean) => void;
  onSignUpModeChange?: (value: boolean) => void;
  onIdentityModeChange?: (value: 'signin' | 'request-recovery' | 'reset' | 'accept-invitation') => void;
  onIdentityTokenChange?: (value: string) => void;
  onIdentityPasswordChange?: (value: string) => void;
  onIdentityPasswordConfirmChange?: (value: string) => void;
  onRecoveryRequest?: (event: FormEvent<HTMLFormElement>) => void;
  onRecoveryConfirm?: (event: FormEvent<HTMLFormElement>) => void;
  onInvitationAccept?: (event: FormEvent<HTMLFormElement>) => void;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
};

function AuthScreen({
  loading = false,
  setupRequired = false,
  signUpMode = false,
  identityMode = 'signin',
  businessName = '',
  fullName = '',
  email = '',
  password = '',
  confirmPassword = '',
  identityToken = '',
  identityPassword = '',
  identityPasswordConfirm = '',
  rememberPassword = false,
  busy = false,
  error = '',
  notice = '',
  onBusinessNameChange,
  onFullNameChange,
  onEmailChange,
  onPasswordChange,
  onConfirmPasswordChange,
  onRememberPasswordChange,
  onSignUpModeChange,
  onIdentityModeChange,
  onIdentityTokenChange,
  onIdentityPasswordChange,
  onIdentityPasswordConfirmChange,
  onRecoveryRequest,
  onRecoveryConfirm,
  onInvitationAccept,
  onSubmit
}: AuthScreenProps) {
  const [showPassword, setShowPassword] = useState(false);
  const creatingBusiness = setupRequired || signUpMode;
  const identityFlow = !creatingBusiness && identityMode !== 'signin';
  const flowTitle = identityMode === 'request-recovery'
    ? 'Recover your password'
    : identityMode === 'reset'
      ? 'Choose a new password'
      : 'Accept your invitation';
  const flowDescription = identityMode === 'request-recovery'
    ? 'Enter your account email. If it matches an account, recovery instructions will be sent.'
    : identityMode === 'reset'
      ? 'Use the one-time token from your recovery message to set a new password.'
      : 'Enter your one-time invitation token and create a password for your account.';
  const flowSubmit = identityMode === 'request-recovery' ? onRecoveryRequest
    : identityMode === 'reset' ? onRecoveryConfirm : onInvitationAccept;
  const flowBusyLabel = identityMode === 'request-recovery' ? 'Requesting…'
    : identityMode === 'reset' ? 'Resetting password…' : 'Accepting invitation…';

  if (loading) {
    return <main className="auth-loading"><span className="brand-symbol"><Icon name="store" size={22} /></span><strong>Opening your local workspace…</strong></main>;
  }

  return <main className="auth-layout">
    <section className="auth-story">
      <a className="auth-brand" href="#home" aria-label="BiasharaOne">
        <span className="brand-symbol"><Icon name="store" size={21} /></span>
        <span><strong>BiasharaOne</strong><small>LOCAL WORKSPACE</small></span>
      </a>
      <div className="auth-story-copy">
        <span className="auth-kicker"><span className="welcome-kicker-dot" /> MADE FOR YOUR BUSINESS</span>
        <h1>Your work.<br />Your business.<br /><span>Right here.</span></h1>
        <p>A private, local-first workspace for the everyday work of running your business.</p>
      </div>
      <div className="auth-story-art" aria-hidden="true"><span /><span /><span /><Icon name="store" size={36} /></div>
      <div className="auth-story-footer"><span className="local-indicator" />Your data stays on this device</div>
    </section>

    <section className="auth-panel">
      <div className="auth-form-wrap">
        <p className="auth-eyebrow">{identityFlow ? 'ACCOUNT ACCESS' : setupRequired ? 'FIRST-TIME SETUP' : signUpMode ? 'NEW LOCAL BUSINESS' : 'WELCOME BACK'}</p>
        <h2>{identityFlow ? flowTitle : setupRequired ? 'Set up your workspace' : signUpMode ? 'Create your business account' : 'Sign in to your business'}</h2>
        <p className="auth-intro">{identityFlow ? flowDescription : setupRequired ? 'Create your local business and owner account to get started.' : signUpMode ? 'Set up another independent business workspace on this device.' : 'Use your account to continue to your local workspace.'}</p>
        {identityFlow ? <form className="auth-form" onSubmit={event => flowSubmit?.(event)}>
          {identityMode === 'request-recovery'
            ? <label>Email address<input type="email" value={email} onChange={event => onEmailChange?.(event.target.value)} placeholder="you@example.com" autoComplete="email" maxLength={254} required /></label>
            : <>
              <label>One-time token<input value={identityToken} onChange={event => onIdentityTokenChange?.(event.target.value)} placeholder={identityMode === 'reset' ? 'Paste your recovery token' : 'Paste your invitation token'} autoComplete="one-time-code" pattern="[A-Za-z0-9_-]{43}" maxLength={43} required /></label>
              <label className="password-field">New password
                <span className="password-input-wrap">
                  <input type={showPassword ? 'text' : 'password'} value={identityPassword} onChange={event => onIdentityPasswordChange?.(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required />
                  <button type="button" className="password-toggle" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>{showPassword ? 'Hide' : 'Show'}</button>
                </span>
              </label>
              <label>Confirm new password<input type="password" value={identityPasswordConfirm} onChange={event => onIdentityPasswordConfirmChange?.(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required /></label>
              <p className="auth-password-hint">Use at least 12 characters. Your password is stored as a secure hash.</p>
            </>}
          {notice && <p className="auth-notice" role="status">{notice}</p>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button type="submit" className="auth-submit" disabled={busy}>
            {busy ? flowBusyLabel : identityMode === 'request-recovery' ? 'Send recovery instructions' : identityMode === 'reset' ? 'Reset password' : 'Accept invitation'}
            {!busy && <Icon name="arrow" size={17} />}
          </button>
        </form> : <form className="auth-form" onSubmit={event => onSubmit?.(event)}>
          {creatingBusiness && <>
            <label>Business name<input value={businessName} onChange={event => onBusinessNameChange?.(event.target.value)} placeholder="e.g. Green Market" autoComplete="organization" maxLength={120} required /></label>
            <label>Your full name<input value={fullName} onChange={event => onFullNameChange?.(event.target.value)} placeholder="e.g. Amina Wanjiku" autoComplete="name" maxLength={120} required /></label>
          </>}
          <label>Email address<input type="email" value={email} onChange={event => onEmailChange?.(event.target.value)} placeholder="you@example.com" autoComplete="username" maxLength={254} required /></label>
          <label className="password-field">
            Password
            <span className="password-input-wrap">
              <input type={showPassword ? 'text' : 'password'} value={password} onChange={event => onPasswordChange?.(event.target.value)} placeholder={creatingBusiness ? 'Create a strong password' : 'Enter your password'} autoComplete={creatingBusiness ? 'new-password' : 'current-password'} minLength={creatingBusiness ? 12 : 1} maxLength={128} required />
              <button type="button" className="password-toggle" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>{showPassword ? 'Hide' : 'Show'}</button>
            </span>
          </label>
          {creatingBusiness && <label>Confirm password<input type="password" value={confirmPassword} onChange={event => onConfirmPasswordChange?.(event.target.value)} placeholder="Enter your password again" autoComplete="new-password" minLength={12} maxLength={128} required /></label>}
          {creatingBusiness && <p className="auth-password-hint">Use at least 12 characters. Your password is stored as a secure hash.</p>}
          {notice && <p className="auth-notice" role="status">{notice}</p>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          {!creatingBusiness && <label className="remember-password"><input type="checkbox" checked={rememberPassword} onChange={event => onRememberPasswordChange?.(event.target.checked)} /><span>Remember me on this device</span></label>}
          <button type="submit" className="auth-submit" disabled={busy}>
            {busy ? 'Please wait…' : setupRequired ? 'Create local workspace' : signUpMode ? 'Create business account' : 'Sign in'}
            {!busy && <Icon name="arrow" size={17} />}
          </button>
        </form>}
        {!setupRequired && <div className="auth-switch-prompt">
          {identityFlow
            ? <button type="button" className="auth-switch" onClick={() => onIdentityModeChange?.('signin')}>Back to sign in</button>
            : <>
              {!signUpMode && <button type="button" className="auth-switch" onClick={() => onIdentityModeChange?.('request-recovery')}>Forgot password?</button>}
              <span>{signUpMode ? 'Already have a local account?' : 'New to BiasharaOne?'}</span>
              <button type="button" className="auth-switch" onClick={() => onSignUpModeChange?.(!signUpMode)}>{signUpMode ? 'Sign in' : 'Create a business account'}</button>
              {!signUpMode && <button type="button" className="auth-switch" onClick={() => onIdentityModeChange?.('accept-invitation')}>Accept an invitation</button>}
            </>}
        </div>}
        <div className="auth-security-note"><Icon name="database" size={16} /><span>Your account and business data are stored by the PostgreSQL-backed API configured on this device.</span></div>
      </div>
      <footer className="auth-footer"><span>BiasharaOne Local</span><span className="footer-separator">·</span><span>Independent starter build</span></footer>
    </section>
  </main>;
}
