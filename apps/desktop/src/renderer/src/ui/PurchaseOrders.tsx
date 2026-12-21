import { Fragment, useEffect, useState, type FormEvent } from 'react';
import type { LocalParty, LocalProduct, LocalPurchaseOrder, LocalReceiving, LocalSupplierReturn } from '../../../preload/index.js';
import SupplierReturns from './SupplierReturns.js';
import SupplierAccounts from './SupplierAccounts.js';
import { useWorkspaceDraft, WorkspaceDraftStatus } from './use-workspace-draft.js';

type Props = {
  draftKey: string;
  supplierReturnDraftKey: string;
  supplierAccountsDraftKey: string;
  orders: LocalPurchaseOrder[];
  receivings: LocalReceiving[];
  supplierReturns: LocalSupplierReturn[];
  suppliers: LocalParty[];
  products: LocalProduct[];
  apiOnline: boolean;
  canManageOrders: boolean;
  canApproveOrders: boolean;
  canReceiveOrders: boolean;
  canManageReturns: boolean;
  onChanged: () => Promise<void>;
  onReceive: (order: LocalPurchaseOrder) => void;
};

type DraftLine = { productId: string; quantity: string; unitCost: string };
type PurchaseOrderDraft = {
  supplierId: string;
  lines: DraftLine[];
  overReceiptId: string;
  overReceiptReason: string;
  overReceiptQuantities: Record<string, string>;
  pendingOverReceipt: { fingerprint: string; key: string } | null;
  expectedDeliveryDate: string;
  discount: string;
  tax: string;
  pendingCreate: { fingerprint: string; key: string } | null;
  activeTab: 'orders' | 'returns' | 'suppliers';
};
const emptyPurchaseOrderDraft: PurchaseOrderDraft = {
  supplierId: '',
  lines: [{ productId: '', quantity: '1', unitCost: '' }],
  overReceiptId: '',
  overReceiptReason: '',
  overReceiptQuantities: {},
  pendingOverReceipt: null,
  expectedDeliveryDate: '',
  discount: '',
  tax: '',
  pendingCreate: null,
  activeTab: 'orders'
};

function parseMinorUnits(value: string): number | null {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{0,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(amount) ? amount : null;
}

function formatKes(minorUnits: number): string {
  return `KES ${(minorUnits / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function statusLabel(status: LocalPurchaseOrder['status']): string {
  return status.replace('_', ' ');
}

export default function PurchaseOrders({
  draftKey,
  supplierReturnDraftKey,
  supplierAccountsDraftKey,
  orders,
  receivings,
  supplierReturns,
  suppliers,
  products,
  apiOnline,
  canManageOrders,
  canApproveOrders,
  canReceiveOrders,
  canManageReturns,
  onChanged,
  onReceive
}: Props) {
  const activeSuppliers = suppliers.filter(supplier => supplier.kind === 'supplier' && supplier.active);
  const activeProducts = products.filter(product => product.active);
  const [supplierId, setSupplierId] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([{ productId: '', quantity: '1', unitCost: '' }]);
  const [saving, setSaving] = useState(false);
  const [approvingId, setApprovingId] = useState('');
  const [overReceiptId, setOverReceiptId] = useState('');
  const [overReceiptReason, setOverReceiptReason] = useState('');
  const [overReceiptQuantities, setOverReceiptQuantities] = useState<Record<string, string>>({});
  const [overReceiptSaving, setOverReceiptSaving] = useState(false);
  const [pendingOverReceipt, setPendingOverReceipt] = useState<{ fingerprint: string; key: string } | null>(null);
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  const [discount, setDiscount] = useState('');
  const [tax, setTax] = useState('');
  const [pendingCreate, setPendingCreate] = useState<{ fingerprint: string; key: string } | null>(null);
  const [message, setMessage] = useState('');
  const [activeTab, setActiveTab] = useState<'orders' | 'returns' | 'suppliers'>('orders');
  const draft = useWorkspaceDraft<PurchaseOrderDraft>(draftKey, emptyPurchaseOrderDraft, apiOnline);
  const [hydratedDraft, setHydratedDraft] = useState('');
  const loadKey = `${draftKey}:${draft.loadVersion}`;

  useEffect(() => {
    if (!draft.ready || hydratedDraft === loadKey) return;
    setSupplierId(draft.value.supplierId);
    setLines(draft.value.lines);
    setOverReceiptId(draft.value.overReceiptId);
    setOverReceiptReason(draft.value.overReceiptReason);
    setOverReceiptQuantities(draft.value.overReceiptQuantities);
    setPendingOverReceipt(draft.value.pendingOverReceipt);
    setExpectedDeliveryDate(draft.value.expectedDeliveryDate);
    setDiscount(draft.value.discount);
    setTax(draft.value.tax);
    setPendingCreate(draft.value.pendingCreate);
    setActiveTab(draft.value.activeTab);
    setHydratedDraft(loadKey);
  }, [draft.ready, draft.value, hydratedDraft, loadKey]);

  useEffect(() => {
    if (!draft.ready || hydratedDraft !== loadKey) return;
    draft.setValue(current => ({
      ...current,
      supplierId,
      lines,
      overReceiptId,
      overReceiptReason,
      overReceiptQuantities,
      pendingOverReceipt,
      expectedDeliveryDate,
      discount,
      tax,
      pendingCreate,
      activeTab
    }));
  }, [
    activeTab, discount, draft.ready, draft.setValue, expectedDeliveryDate, hydratedDraft,
    lines, loadKey, overReceiptId, overReceiptQuantities, overReceiptReason,
    pendingOverReceipt, pendingCreate, supplierId, tax
  ]);

  async function createOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedLines = lines.map(line => ({
      productId: line.productId || activeProducts[0]?.id || '',
      quantity: Number(line.quantity),
      unitCostMinor: parseMinorUnits(line.unitCost)
    }));
    const validLines = parsedLines.flatMap(line => line.unitCostMinor === null
      ? []
      : [{ productId: line.productId, quantity: line.quantity, unitCostMinor: line.unitCostMinor }]);
    const selectedSupplierId = supplierId || activeSuppliers[0]?.id;
    const discountMinor = discount ? parseMinorUnits(discount) : null;
    const taxMinor = tax ? parseMinorUnits(tax) : null;
    if (
      !selectedSupplierId ||
      !activeProducts.length ||
      validLines.length !== parsedLines.length ||
      (discount !== '' && (discountMinor === null || discountMinor < 0)) ||
      (tax !== '' && (taxMinor === null || taxMinor < 0)) ||
      validLines.some(line => !line.productId || !Number.isSafeInteger(line.quantity) || line.quantity < 1) ||
      new Set(validLines.map(line => line.productId)).size !== validLines.length
    ) {
      setMessage('Choose a supplier and enter unique products with valid whole quantities and costs.');
      return;
    }

    const fingerprint = JSON.stringify({
      supplierId: selectedSupplierId,
      currency: 'KES',
      expectedDeliveryDate: expectedDeliveryDate || null,
      discountMinor: discountMinor ?? 0,
      taxMinor: taxMinor ?? 0,
      lines: [...validLines].sort((a, b) => a.productId.localeCompare(b.productId))
    });
    const idempotencyKey = pendingCreate?.fingerprint === fingerprint
      ? pendingCreate.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingCreate(pending);
    setSaving(true);
    setMessage('');
    try {
      const saved = await draft.flush({
        ...draft.value,
        supplierId: selectedSupplierId,
        lines,
        expectedDeliveryDate,
        discount,
        tax,
        pendingCreate: pending
      });
      if (!draft.ready || !saved) {
        setMessage('Purchase order was not submitted because its recovery draft could not be saved.');
        return;
      }
      await window.biasharaOne.createPurchaseOrder({
        supplierId: selectedSupplierId,
        currency: 'KES',
        idempotencyKey,
        ...(expectedDeliveryDate ? { expectedDeliveryDate } : {}),
        ...(discountMinor !== null ? { discountMinor } : {}),
        ...(taxMinor !== null ? { taxMinor } : {}),
        lines: validLines
      });
      const clearedLines = [{ productId: activeProducts[0]?.id ?? '', quantity: '1', unitCost: '' }];
      setLines(clearedLines);
      setExpectedDeliveryDate('');
      setDiscount('');
      setTax('');
      setPendingCreate(null);
      const clearedDraft = await draft.flush({
        ...draft.value,
        lines: clearedLines,
        expectedDeliveryDate: '',
        discount: '',
        tax: '',
        pendingCreate: null
      });
      setMessage(clearedDraft
        ? 'Draft purchase order created.'
        : 'Draft purchase order created, but its saved form could not be cleared.');
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The purchase order could not be created.');
    } finally {
      setSaving(false);
    }
  }

  async function approveOrder(order: LocalPurchaseOrder) {
    setApprovingId(order.id);
    setMessage('');
    try {
      await window.biasharaOne.approvePurchaseOrder(order.id);
      setMessage(`${order.orderNumber} approved.`);
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The purchase order could not be approved.');
    } finally {
      setApprovingId('');
    }
  }

  async function approveOverReceipt(order: LocalPurchaseOrder) {
    const approvalLines = order.lines.flatMap(line => {
      const additionalQuantity = Number(overReceiptQuantities[`${order.id}:${line.productId}`] ?? '0');
      return Number.isFinite(additionalQuantity) && additionalQuantity > 0
        ? [{ productId: line.productId, additionalQuantity }]
        : [];
    });
    if (approvalLines.length === 0 || overReceiptReason.trim().length < 3) {
      setMessage('Enter at least one additional quantity and an approval reason.');
      return;
    }
    const fingerprint = JSON.stringify({ orderId: order.id, reason: overReceiptReason.trim(), lines: approvalLines });
    const idempotencyKey = pendingOverReceipt?.fingerprint === fingerprint
      ? pendingOverReceipt.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingOverReceipt(pending);
    setOverReceiptSaving(true);
    setMessage('');
    try {
      const saved = await draft.flush({
        ...draft.value,
        overReceiptId: order.id,
        overReceiptReason,
        overReceiptQuantities,
        pendingOverReceipt: pending
      });
      if (!draft.ready || !saved) {
        setMessage('Approval was not submitted because its recovery record could not be saved.');
        return;
      }
      await window.biasharaOne.approvePurchaseOrderOverReceipt(order.id, {
        reason: overReceiptReason.trim(),
        idempotencyKey,
        lines: approvalLines
      });
      setOverReceiptId('');
      setOverReceiptReason('');
      setOverReceiptQuantities({});
      setPendingOverReceipt(null);
      const clearedDraft = await draft.flush({
        ...draft.value,
        overReceiptId: '',
        overReceiptReason: '',
        overReceiptQuantities: {},
        pendingOverReceipt: null
      });
      setMessage(clearedDraft
        ? `Additional receiving allowance approved for ${order.orderNumber}.`
        : `Additional receiving allowance approved for ${order.orderNumber}, but its saved draft could not be cleared.`);
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The over-receipt approval could not be recorded.');
    } finally {
      setOverReceiptSaving(false);
    }
  }

  return <div className="purchasing-page" id="purchasing">
    <WorkspaceDraftStatus
      status={draft.status}
      lastSavedAt={draft.lastSavedAt}
      error={draft.error}
      onRetry={() => void draft.retry()}
      onReload={() => void draft.reload()}
    />
    <div className="purchasing-tabs" role="tablist" aria-label="Purchasing workspace">
      <button type="button" role="tab" aria-selected={activeTab === 'orders'} className={activeTab === 'orders' ? 'purchasing-tab active' : 'purchasing-tab'} onClick={() => setActiveTab('orders')}>
        Purchase orders <span>{orders.length}</span>
      </button>
      <button type="button" role="tab" aria-selected={activeTab === 'returns'} className={activeTab === 'returns' ? 'purchasing-tab active' : 'purchasing-tab'} onClick={() => setActiveTab('returns')}>
        Supplier returns <span>{supplierReturns.length}</span>
      </button>
      <button type="button" role="tab" aria-selected={activeTab === 'suppliers'} className={activeTab === 'suppliers' ? 'purchasing-tab active' : 'purchasing-tab'} onClick={() => setActiveTab('suppliers')}>
        Supplier accounts
      </button>
    </div>
    {activeTab === 'orders' ? <section className={`workspace-grid purchasing-grid${canManageOrders ? '' : ' purchasing-readonly'}`}>
    {canManageOrders && <article className="panel product-panel">
      <div className="panel-heading">
        <div><p className="panel-eyebrow">NEW SUPPLIER ORDER</p><h2>Create a purchase order</h2><p className="panel-description">Draft quantities and costs before a manager approves the order.</p></div>
        <span className="heading-icon"><span className="purchase-order-mark">PO</span></span>
      </div>
      {activeSuppliers.length > 0 && activeProducts.length > 0 ? <form onSubmit={createOrder} className="product-form receiving-form">
        <label>Supplier
          <select value={supplierId || activeSuppliers[0]?.id || ''} onChange={event => setSupplierId(event.target.value)} required>
            {activeSuppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
          </select>
        </label>
        <div className="receiving-line purchase-line">
          <label>Expected delivery <small className="optional-label">OPTIONAL</small>
            <input type="date" value={expectedDeliveryDate} onChange={event => setExpectedDeliveryDate(event.target.value)} />
          </label>
          <label>Discount <span className="currency-hint">KES</span><input type="text" inputMode="decimal" value={discount} onChange={event => setDiscount(event.target.value)} placeholder="0.00" /></label>
          <label>Tax <span className="currency-hint">KES</span><input type="text" inputMode="decimal" value={tax} onChange={event => setTax(event.target.value)} placeholder="0.00" /></label>
        </div>
        <div className="receiving-lines">
          {lines.map((line, index) => <div className="receiving-line purchase-line" key={index}>
            <label>Product
              <select value={line.productId || activeProducts[0]?.id || ''} onChange={event => setLines(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, productId: event.target.value } : item))} required>
                {activeProducts.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}
              </select>
            </label>
            <label>Quantity<input type="number" min="1" step="1" value={line.quantity} onChange={event => setLines(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, quantity: event.target.value } : item))} required /></label>
            <label>Unit cost <span className="currency-hint">KES</span><input type="text" inputMode="decimal" value={line.unitCost} onChange={event => setLines(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, unitCost: event.target.value } : item))} placeholder="0.00" required /></label>
            {lines.length > 1 && <button type="button" className="remove-line-button" onClick={() => setLines(current => current.filter((_item, itemIndex) => itemIndex !== index))} aria-label={`Remove order line ${index + 1}`}>Remove</button>}
          </div>)}
        </div>
        <button type="button" className="quiet-button add-line-button" onClick={() => {
          const used = new Set(lines.map(line => line.productId || activeProducts[0]?.id).filter(Boolean));
          const nextProduct = activeProducts.find(product => !used.has(product.id));
          if (nextProduct) setLines(current => [...current, { productId: nextProduct.id, quantity: '1', unitCost: '' }]);
        }} disabled={lines.length >= Math.min(100, activeProducts.length)}>
          Add another product
        </button>
        <small className="field-help">Costs, delivery date, discount and tax are snapshotted on the order. Excess quantities require a separate manager approval.</small>
        <button className="primary-button" type="submit" disabled={!apiOnline || saving || !activeSuppliers.length || !activeProducts.length}>
          {saving ? 'Creating draft…' : 'Create draft order'}
        </button>
      </form> : <div className="empty-state compact-empty">
        <strong>{activeSuppliers.length ? 'Add products first' : 'Add a supplier first'}</strong>
        <p>{activeSuppliers.length ? 'Purchase orders need at least one active product.' : 'Create a supplier record before drafting an order.'}</p>
      </div>}
      <p className="form-message" role="status">{message}</p>
    </article>}

    <article className="panel catalogue-panel purchase-orders-panel">
      <div className="catalogue-heading">
        <div><p className="panel-eyebrow">THIS BRANCH</p><h2>Purchase orders <span className="item-count">{orders.length}</span></h2></div>
        <span className="purchase-list-note">Latest 100</span>
      </div>
      {orders.length ? <div className="table-wrap">
        <table className="product-table purchase-orders-table">
          <thead><tr><th>ORDER</th><th>SUPPLIER</th><th>LINES</th><th>VALUE</th><th>STATUS</th><th>ACTIONS</th></tr></thead>
          <tbody>{orders.map(order => {
            const canReceive = canReceiveOrders && (order.status === 'approved' || order.status === 'partially_received') &&
              order.lines.some(line => line.receivedQuantity < line.quantity);
            return <Fragment key={order.id}>
              <tr>
                <td><span className="product-name-wrap"><strong>{order.orderNumber}</strong><small>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium' }).format(new Date(order.createdAt))}</small></span></td>
                <td>{order.supplierName}</td>
                <td>{order.lines.reduce((total, line) => total + line.quantity, 0)}</td>
                <td className="price-cell">{formatKes(order.totalCostMinor)}</td>
                <td><span className={`purchase-status ${order.status}`}>{statusLabel(order.status)}</span></td>
                <td><div className="purchase-order-actions">
                  {canApproveOrders && order.status === 'draft' && <button type="button" className="party-edit-button" onClick={() => void approveOrder(order)} disabled={approvingId === order.id}>{approvingId === order.id ? 'Approving…' : 'Approve'}</button>}
                  {canReceive && <button type="button" className="party-edit-button" onClick={() => onReceive(order)}>Receive</button>}
                  {canApproveOrders && (order.status === 'approved' || order.status === 'partially_received') &&
                    <button type="button" className="party-edit-button" onClick={() => {
                      setOverReceiptId(current => current === order.id ? '' : order.id);
                      setOverReceiptReason('');
                      setOverReceiptQuantities({});
                    }}>Approve extra</button>}
                </div></td>
              </tr>
              {overReceiptId === order.id && <tr><td colSpan={6}>
                <form className="product-form receiving-form" onSubmit={event => {
                  event.preventDefault();
                  void approveOverReceipt(order);
                }}>
                  <strong>Approved excess receiving · {order.orderNumber}</strong>
                  {order.lines.map(line => <label key={line.productId}>{line.productName} · ordered {line.quantity}
                    <input type="number" min="0" step="0.001" value={overReceiptQuantities[`${order.id}:${line.productId}`] ?? '0'}
                      onChange={event => setOverReceiptQuantities(current => ({
                        ...current,
                        [`${order.id}:${line.productId}`]: event.target.value
                      }))} />
                  </label>)}
                  <label>Approval reason<textarea value={overReceiptReason} onChange={event => setOverReceiptReason(event.target.value)} minLength={3} maxLength={240} required /></label>
                  <button className="secondary-button" type="submit" disabled={!apiOnline || overReceiptSaving}>
                    {overReceiptSaving ? 'Approving…' : 'Approve additional quantities'}
                  </button>
                </form>
              </td></tr>}
            </Fragment>;
          })}</tbody>
        </table>
      </div> : <div className="empty-state">
        <span className="empty-icon"><span className="purchase-order-mark">PO</span></span>
        <strong>No purchase orders yet</strong>
        <p>{canManageOrders ? 'Create a draft order for a supplier. Approved orders can be linked to receiving.' : 'Approved supplier orders for this branch will appear here.'}</p>
      </div>}
      {!canManageOrders && <p className="form-message purchase-readonly-note">Purchase order creation and approval are restricted to owners and branch managers.</p>}
    </article>
    </section> : activeTab === 'returns' ? <SupplierReturns
      draftKey={supplierReturnDraftKey}
      receivings={receivings}
      supplierReturns={supplierReturns}
      apiOnline={apiOnline}
      canReturn={canManageReturns}
      onChanged={onChanged}
    /> : <SupplierAccounts
      draftKey={supplierAccountsDraftKey}
      suppliers={suppliers}
      products={products}
      apiOnline={apiOnline}
      canManage={canManageOrders}
      canApprove={canApproveOrders}
    />}
  </div>;
}
