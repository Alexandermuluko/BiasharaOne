import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  LocalParty,
  LocalProduct,
  LocalSupplierPayableSettlement,
  LocalSupplierProduct,
  LocalSupplierPurchase,
  LocalSupplierStatement
} from '../../../preload/index.js';

type Props = {
  suppliers: LocalParty[];
  products: LocalProduct[];
  apiOnline: boolean;
  canManage: boolean;
  canApprove: boolean;
};

function formatKes(minorUnits: number): string {
  return `KES ${(minorUnits / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function parseMinorUnits(value: string): number | null {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{0,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(amount) ? amount : null;
}

export default function SupplierAccounts({ suppliers, products, apiOnline, canManage, canApprove }: Props) {
  const [records, setRecords] = useState<LocalParty[]>(suppliers);
  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(suppliers.length);
  const [purchasePage, setPurchasePage] = useState(1);
  const [purchaseTotal, setPurchaseTotal] = useState(0);
  const [statementPage, setStatementPage] = useState(1);
  const [purchases, setPurchases] = useState<LocalSupplierPurchase[]>([]);
  const [statement, setStatement] = useState<LocalSupplierStatement | null>(null);
  const [settlements, setSettlements] = useState<LocalSupplierPayableSettlement[]>([]);
  const [supplierProducts, setSupplierProducts] = useState<LocalSupplierProduct[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<LocalSupplierPayableSettlement['method']>('bank');
  const [sourceDocumentId, setSourceDocumentId] = useState('');
  const [supplierSku, setSupplierSku] = useState('');
  const [linkProductId, setLinkProductId] = useState('');
  const [saving, setSaving] = useState(false);
  const [pendingPayment, setPendingPayment] = useState<{ fingerprint: string; key: string } | null>(null);
  const [reversingId, setReversingId] = useState('');
  const [reversalReason, setReversalReason] = useState('');
  const [pendingReversal, setPendingReversal] = useState<{ fingerprint: string; key: string } | null>(null);
  const detailsRequest = useRef(0);

  async function loadSuppliers(nextPage = page, filter = search) {
    setLoading(true);
    setMessage('');
    try {
      const result = await window.biasharaOne.listParties('supplier', {
        page: nextPage,
        pageSize: 25,
        search: filter
      });
      setRecords(result.data);
      setPage(result.page ?? nextPage);
      setTotal(result.total ?? result.data.length);
      setSelectedSupplierId(current => result.data.some(supplier => supplier.id === current)
        ? current
        : result.data[0]?.id ?? '');
      setPurchasePage(1);
      setStatementPage(1);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Supplier records could not be loaded.');
    } finally {
      setLoading(false);
    }
  }

  async function loadSupplierDetails(supplierId: string, nextPurchasePage = purchasePage, nextStatementPage = statementPage) {
    if (!supplierId) return;
    const requestId = ++detailsRequest.current;
    setMessage('');
    const [purchaseResult, statementResult, settlementsResult, productsResult] = await Promise.allSettled([
      window.biasharaOne.listSupplierPurchases(supplierId, nextPurchasePage),
      window.biasharaOne.getSupplierStatement(supplierId, nextStatementPage),
      window.biasharaOne.listSupplierPayableSettlements(supplierId),
      window.biasharaOne.listSupplierProducts(supplierId)
    ]);
    if (requestId !== detailsRequest.current) return;
    const failures: string[] = [];
    if (purchaseResult.status === 'fulfilled') {
      setPurchases(purchaseResult.value.data);
      setPurchaseTotal(purchaseResult.value.total);
    }
    else failures.push(purchaseResult.reason instanceof Error ? purchaseResult.reason.message : 'Purchase history unavailable');
    if (statementResult.status === 'fulfilled') setStatement(statementResult.value.data);
    else failures.push(statementResult.reason instanceof Error ? statementResult.reason.message : 'Supplier statement unavailable');
    if (settlementsResult.status === 'fulfilled') setSettlements(settlementsResult.value.data);
    else failures.push(settlementsResult.reason instanceof Error ? settlementsResult.reason.message : 'Settlement history unavailable');
    if (productsResult.status === 'fulfilled') setSupplierProducts(productsResult.value.data);
    else failures.push(productsResult.reason instanceof Error ? productsResult.reason.message : 'Supplier products unavailable');
    if (failures.length) setMessage(failures.join(' '));
  }

  useEffect(() => {
    void loadSuppliers(1, '');
  }, []);

  useEffect(() => {
    setPurchases([]);
    setStatement(null);
    setSettlements([]);
    setSupplierProducts([]);
    setPurchasePage(1);
    setStatementPage(1);
  }, [selectedSupplierId]);

  useEffect(() => {
    if (selectedSupplierId) void loadSupplierDetails(selectedSupplierId, purchasePage, statementPage);
  }, [selectedSupplierId, purchasePage, statementPage]);

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountMinor = parseMinorUnits(amount);
    if (!selectedSupplierId || !amountMinor) {
      setMessage('Select a supplier and enter a payment greater than zero.');
      return;
    }
    const fingerprint = JSON.stringify({ supplierId: selectedSupplierId, sourceDocumentId, method, amountMinor });
    const idempotencyKey = pendingPayment?.fingerprint === fingerprint
      ? pendingPayment.key
      : crypto.randomUUID();
    setPendingPayment({ fingerprint, key: idempotencyKey });
    setSaving(true);
    setMessage('');
    try {
      await window.biasharaOne.settleSupplierPayable({
        supplierId: selectedSupplierId,
        ...(sourceDocumentId ? { sourceDocumentId } : {}),
        method,
        amountMinor,
        idempotencyKey
      });
      setAmount('');
      setPendingPayment(null);
      setMessage('Supplier payment recorded.');
      await loadSupplierDetails(selectedSupplierId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Supplier payment could not be recorded.');
    } finally {
      setSaving(false);
    }
  }

  async function reversePayment(settlement: LocalSupplierPayableSettlement) {
    if (reversalReason.trim().length < 3) {
      setMessage('Enter a reversal reason of at least 3 characters.');
      return;
    }
    const fingerprint = JSON.stringify({ settlementId: settlement.id, reason: reversalReason.trim() });
    const idempotencyKey = pendingReversal?.fingerprint === fingerprint
      ? pendingReversal.key
      : crypto.randomUUID();
    setPendingReversal({ fingerprint, key: idempotencyKey });
    setReversingId(settlement.id);
    setMessage('');
    try {
      await window.biasharaOne.reverseSupplierPayableSettlement(settlement.id, {
        reason: reversalReason.trim(),
        idempotencyKey
      });
      setReversalReason('');
      setReversingId('');
      setPendingReversal(null);
      setMessage('A compensating supplier-payment reversal was recorded.');
      await loadSupplierDetails(selectedSupplierId);
    } catch (error) {
      setReversingId('');
      setMessage(error instanceof Error ? error.message : 'Supplier payment could not be reversed.');
    }
  }

  async function saveSupplierProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSupplierId || !linkProductId) {
      setMessage('Select a catalogue product to link to this supplier.');
      return;
    }
    setSaving(true);
    setMessage('');
    try {
      await window.biasharaOne.linkSupplierProduct(selectedSupplierId, linkProductId, {
        ...(supplierSku.trim() ? { supplierSku: supplierSku.trim() } : {}),
        active: true
      });
      setLinkProductId('');
      setSupplierSku('');
      setMessage('Supplier-product relationship saved.');
      await loadSupplierDetails(selectedSupplierId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Supplier product could not be linked.');
    } finally {
      setSaving(false);
    }
  }

  async function deactivateSupplierProduct(product: LocalSupplierProduct) {
    try {
      await window.biasharaOne.linkSupplierProduct(product.supplierId, product.productId, { active: false });
      setMessage(`${product.productName} was removed from the supplier catalogue.`);
      await loadSupplierDetails(selectedSupplierId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Supplier product could not be updated.');
    }
  }

  const selectedSupplier = records.find(supplier => supplier.id === selectedSupplierId);
  const activeProducts = products.filter(product => product.active &&
    !supplierProducts.some(link => link.productId === product.id && link.active));
  const outstanding = Math.max(0, statement?.balanceMinor ?? 0);

  return <section className="workspace-grid supplier-accounts-grid">
    <article className="panel product-panel">
      <div className="panel-heading">
        <div><p className="panel-eyebrow">SUPPLIER LEDGER</p><h2>Supplier accounts</h2><p className="panel-description">Search suppliers, review purchases and reconcile settlements.</p></div>
        <span className="heading-icon"><span className="purchase-order-mark">SA</span></span>
      </div>
      <form className="product-form receiving-form" onSubmit={event => {
        event.preventDefault();
        void loadSuppliers(1, search.trim());
      }}>
        <label>Search suppliers<input value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, email or phone" /></label>
        <button type="submit" className="secondary-button" disabled={!apiOnline || loading}>Search</button>
        <label>Supplier
          <select value={selectedSupplierId} onChange={event => setSelectedSupplierId(event.target.value)}>
            <option value="">Select a supplier</option>
            {records.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
          </select>
        </label>
        <div className="supplier-pagination">
          <button type="button" className="quiet-button" disabled={!apiOnline || loading || page <= 1} onClick={() => void loadSuppliers(page - 1)}>Previous</button>
          <small>Page {page} · {total} suppliers</small>
          <button type="button" className="quiet-button" disabled={!apiOnline || loading || page * 25 >= total} onClick={() => void loadSuppliers(page + 1)}>Next</button>
        </div>
      </form>
      {selectedSupplier && <form className="product-form receiving-form supplier-payment-form" onSubmit={recordPayment}>
        <h3>Record supplier payment</h3>
        <p>Outstanding payable: <strong>{formatKes(outstanding)}</strong></p>
        <label>Amount · KES<input type="text" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" required /></label>
        <label>Payment method<select value={method} onChange={event => setMethod(event.target.value as LocalSupplierPayableSettlement['method'])}>
          <option value="cash">Cash</option><option value="bank">Bank</option><option value="mpesa">M-Pesa</option><option value="card">Card</option><option value="supplier_credit">Supplier credit</option>
        </select></label>
        <label>Link purchase document <small className="optional-label">OPTIONAL</small>
          <select value={sourceDocumentId} onChange={event => setSourceDocumentId(event.target.value)}>
            <option value="">Unlinked payment</option>
            {purchases.map(purchase => <option key={purchase.id} value={purchase.id}>{purchase.documentNumber}</option>)}
          </select>
        </label>
        <button type="submit" className="primary-button" disabled={!apiOnline || saving || !canManage}>{saving ? 'Recording…' : 'Record payment'}</button>
        {!canManage && <small className="field-help">Your role can view supplier accounts but cannot record payments.</small>}
      </form>}
      <p className="form-message" role="status">{message}</p>
    </article>

    <article className="panel catalogue-panel supplier-account-details">
      <div className="catalogue-heading">
        <div><p className="panel-eyebrow">ACCOUNT DETAILS</p><h2>{selectedSupplier?.name ?? 'Select a supplier'}</h2></div>
        {statement && <strong className="price-cell">Balance {formatKes(statement.balanceMinor)}</strong>}
      </div>
      {selectedSupplier && <>
        <h3>Purchase history · {purchases.length}</h3>
        {purchases.length ? <div className="table-wrap">
          <table className="product-table">
            <thead><tr><th>DOCUMENT</th><th>TYPE</th><th>STATUS</th><th>TOTAL</th></tr></thead>
            <tbody>{purchases.map(purchase => <tr key={purchase.id}>
              <td><span className="product-name-wrap"><strong>{purchase.documentNumber}</strong><small>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium' }).format(new Date(purchase.createdAt))}</small></span></td>
              <td>{purchase.documentType.replace('_', ' ')}</td><td>{purchase.status.replace('_', ' ')}</td><td className="price-cell">{formatKes(purchase.totalCostMinor)}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p className="field-help">No supplier purchase documents are available for this branch.</p>}
        <div className="supplier-pagination">
          <button type="button" className="quiet-button" disabled={!apiOnline || purchasePage <= 1} onClick={() => setPurchasePage(current => Math.max(1, current - 1))}>Previous</button>
          <small>Page {purchasePage} · {purchaseTotal} purchase documents</small>
          <button type="button" className="quiet-button" disabled={!apiOnline || purchasePage * 25 >= purchaseTotal} onClick={() => setPurchasePage(current => current + 1)}>Next</button>
        </div>

        <h3>Account transactions</h3>
        {statement?.transactions.length ? <div className="table-wrap">
          <table className="product-table">
            <thead><tr><th>DATE</th><th>DOCUMENT</th><th>DEBIT</th><th>CREDIT</th><th>BALANCE</th></tr></thead>
            <tbody>{statement.transactions.map(transaction => <tr key={transaction.id}>
              <td>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium' }).format(new Date(transaction.createdAt))}</td>
              <td>{transaction.sourceDocumentId ?? '—'}</td><td>{formatKes(transaction.debitMinor)}</td><td>{formatKes(transaction.creditMinor)}</td><td>{formatKes(transaction.balanceMinor)}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p className="field-help">No account transactions recorded.</p>}
        <div className="supplier-pagination">
          <button type="button" className="quiet-button" disabled={!apiOnline || statementPage <= 1} onClick={() => setStatementPage(current => Math.max(1, current - 1))}>Previous</button>
          <small>Statement page {statementPage}</small>
          <button type="button" className="quiet-button" disabled={!apiOnline || (statement?.transactions.length ?? 0) < 25} onClick={() => setStatementPage(current => current + 1)}>Next</button>
        </div>

        <h3>Payment history · {settlements.length}</h3>
        {settlements.length ? <div className="supplier-settlement-history">
          {settlements.map(settlement => <div key={settlement.id}>
            <span>{settlement.settlementNumber} · {settlement.method} · {formatKes(settlement.amountMinor)} · {settlement.status}{settlement.reference ? ` · ${settlement.reference}` : ''}</span>
            {canApprove && settlement.status === 'posted' && <button type="button" className="quiet-button" onClick={() => {
              setReversingId(settlement.id);
              setReversalReason('');
            }}>Reverse</button>}
            {reversingId === settlement.id && <form onSubmit={event => {
              event.preventDefault();
              void reversePayment(settlement);
            }}>
              <input value={reversalReason} onChange={event => setReversalReason(event.target.value)} placeholder="Reason for reversal" minLength={3} maxLength={240} required />
              <button type="submit" className="quiet-button" disabled={!apiOnline}>Confirm reversal</button>
            </form>}
          </div>)}
        </div> : <p className="field-help">No supplier payments recorded.</p>}

        <h3>Supplier products · {supplierProducts.filter(product => product.active).length}</h3>
        {supplierProducts.filter(product => product.active).map(product => <div className="supplier-product-link" key={product.productId}>
          <span>{product.productName}{product.supplierSku ? ` · Supplier SKU ${product.supplierSku}` : ''}</span>
          {canManage && <button type="button" className="quiet-button" onClick={() => void deactivateSupplierProduct(product)}>Remove</button>}
        </div>)}
        {canManage && <form className="product-form receiving-form" onSubmit={saveSupplierProduct}>
          <label>Catalogue product<select value={linkProductId} onChange={event => setLinkProductId(event.target.value)}>
            <option value="">Select product</option>{activeProducts.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}
          </select></label>
          <label>Supplier SKU <small className="optional-label">OPTIONAL</small><input value={supplierSku} onChange={event => setSupplierSku(event.target.value)} maxLength={80} /></label>
          <button type="submit" className="secondary-button" disabled={!apiOnline || saving || !activeProducts.length}>Link product</button>
        </form>}
      </>}
    </article>
  </section>;
}
