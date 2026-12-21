import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { LocalSale, LocalSaleRefund } from '../../../preload/index.js';
import { useWorkspaceDraft, WorkspaceDraftStatus } from './use-workspace-draft.js';

type Props = {
  draftKey: string;
  sales: LocalSale[];
  refunds: LocalSaleRefund[];
  apiOnline: boolean;
  registerOpen: boolean;
  canRefund: boolean;
  onChanged: () => Promise<void>;
};
type SaleReturnDraft = {
  saleId: string;
  reason: string;
  quantities: Record<string, string>;
  pendingRefund: { fingerprint: string; key: string } | null;
};
const emptySaleReturnDraft: SaleReturnDraft = {
  saleId: '',
  reason: '',
  quantities: {},
  pendingRefund: null
};

function formatKes(minorUnits: number): string {
  return `KES ${(minorUnits / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function allocatedRefund(totalMinor: number, returnedQuantity: number, soldQuantity: number): number {
  const numerator = BigInt(totalMinor) * BigInt(returnedQuantity);
  return Number((numerator + BigInt(soldQuantity) / 2n) / BigInt(soldQuantity));
}

export default function SaleReturns({ draftKey, sales, refunds, apiOnline, registerOpen, canRefund, onChanged }: Props) {
  const [saleId, setSaleId] = useState('');
  const [reason, setReason] = useState('');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [pendingRefund, setPendingRefund] = useState<{ fingerprint: string; key: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const draft = useWorkspaceDraft<SaleReturnDraft>(draftKey, emptySaleReturnDraft, apiOnline);
  const [hydratedDraft, setHydratedDraft] = useState('');
  const loadKey = `${draftKey}:${draft.loadVersion}`;

  useEffect(() => {
    if (!draft.ready || hydratedDraft === loadKey) return;
    setSaleId(draft.value.saleId);
    setReason(draft.value.reason);
    setQuantities(draft.value.quantities);
    setPendingRefund(draft.value.pendingRefund);
    setHydratedDraft(loadKey);
  }, [draft.ready, draft.value, hydratedDraft, loadKey]);

  useEffect(() => {
    if (!draft.ready || hydratedDraft !== loadKey) return;
    draft.setValue(current => ({ ...current, saleId, reason, quantities, pendingRefund }));
  }, [draft.ready, draft.setValue, hydratedDraft, loadKey, pendingRefund, quantities, reason, saleId]);

  const returnableSales = useMemo(() => sales.filter(sale =>
    sale.lines.some(line => (line.returnedQuantity ?? 0) < line.quantity)
  ), [sales]);
  const selectedSale = returnableSales.find(sale => sale.id === saleId);
  const selectedLines = selectedSale?.lines.map(line => {
    const returnedQuantity = line.returnedQuantity ?? 0;
    const returnQuantity = Number(quantities[line.productId] ?? '0');
    const remainingQuantity = Math.max(0, line.quantity - returnedQuantity);
    const allocatedAmount = Number.isSafeInteger(returnQuantity)
      ? allocatedRefund(line.totalMinor, returnedQuantity + returnQuantity, line.quantity) - (line.refundedMinor ?? 0)
      : Number.NaN;
    return { ...line, returnedQuantity, returnQuantity, remainingQuantity, allocatedAmount };
  }) ?? [];
  const quantitiesValid = selectedLines.every(line =>
    Number.isSafeInteger(line.returnQuantity) &&
    line.returnQuantity >= 0 &&
    line.returnQuantity <= line.remainingQuantity
  );
  const refundLines = selectedLines
    .filter(line => line.returnQuantity > 0)
    .map(line => ({ productId: line.productId, quantity: line.returnQuantity }));
  const estimatedRefundMinor = selectedLines.reduce((total, line) => total + line.allocatedAmount, 0);
  const refundAmountValid = Number.isSafeInteger(estimatedRefundMinor) && estimatedRefundMinor >= 0;
  const netSalesMinor = sales.reduce((total, sale) => total + sale.totalMinor - (sale.refundedMinor ?? 0), 0);

  async function submitRefund(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSale || !refundLines.length || reason.trim().length < 3) {
      setMessage('Select a sale, choose at least one quantity, and provide a reason.');
      return;
    }
    if (!quantitiesValid || !refundAmountValid) {
      setMessage('Enter whole-number quantities within the remaining amount sold.');
      return;
    }
    if (!canRefund) {
      setMessage('Only an owner or branch manager can issue a sale refund.');
      return;
    }
    if (!registerOpen) {
      setMessage('Open this branch register before issuing a cash refund.');
      return;
    }

    const submission = { reason: reason.trim(), lines: refundLines };
    const fingerprint = JSON.stringify({ saleId: selectedSale.id, ...submission });
    const idempotencyKey = pendingRefund?.fingerprint === fingerprint
      ? pendingRefund.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingRefund(pending);
    setSaving(true);
    setMessage('');
    try {
      const saved = await draft.flush({
        ...draft.value,
        saleId: selectedSale.id,
        reason: reason.trim(),
        quantities,
        pendingRefund: pending
      });
      if (!draft.ready || !saved) {
        setMessage('Refund was not submitted because its recovery record could not be saved.');
        return;
      }
      await window.biasharaOne.refundSale(selectedSale.id, { ...submission, idempotencyKey });
      setPendingRefund(null);
      setSaleId('');
      setReason('');
      setQuantities({});
      const clearedDraft = await draft.flush({
        ...draft.value,
        saleId: '',
        reason: '',
        quantities: {},
        pendingRefund: null
      });
      setMessage(clearedDraft
        ? 'Cash refund recorded and returned stock restored.'
        : 'Cash refund recorded and returned stock restored, but its saved draft could not be cleared.');
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The sale refund could not be recorded.');
    } finally {
      setSaving(false);
    }
  }

  return <section className="pos-history-panel sale-returns-layout">
    <WorkspaceDraftStatus
      status={draft.status}
      lastSavedAt={draft.lastSavedAt}
      error={draft.error}
      onRetry={() => void draft.retry()}
      onReload={() => void draft.reload()}
    />
    <article className="panel sale-history-card">
      <div className="catalogue-heading">
        <div><p className="panel-eyebrow">RECENT ACTIVITY</p><h2>Recent sales <span className="item-count">{sales.length}</span></h2></div>
        <span className="purchase-list-note">Latest 100</span>
      </div>
      <div className="sale-net-summary"><span>Net sales · latest 100 listed sales</span><strong>{formatKes(netSalesMinor)}</strong></div>
      {sales.length ? <div className="table-wrap">
        <table className="product-table pos-history-table">
          <thead><tr><th>TIME</th><th>SALE</th><th>ITEMS</th><th>STATUS</th><th>REFUNDED</th><th>NET TOTAL</th><th /></tr></thead>
          <tbody>{sales.map(sale => {
            const canSelect = sale.lines.some(line => (line.returnedQuantity ?? 0) < line.quantity);
            return <tr key={sale.id}>
              <td>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(sale.createdAt))}</td>
              <td>{sale.id.slice(0, 8).toUpperCase()}</td>
              <td>{sale.lines.reduce((sum, line) => sum + line.quantity, 0)}</td>
              <td>{sale.status === 'refunded' ? 'Refunded' : sale.status === 'partially_refunded' ? 'Partial refund' : 'Completed'}</td>
              <td>{formatKes(sale.refundedMinor ?? 0)}</td>
              <td className="price-cell">{formatKes(sale.totalMinor - (sale.refundedMinor ?? 0))}<small className="sale-gross-total">of {formatKes(sale.totalMinor)}</small></td>
              <td><button
                className="quiet-button"
                type="button"
                disabled={!canSelect || !canRefund || !registerOpen || !apiOnline || saving}
                onClick={() => {
                  setSaleId(sale.id);
                  setReason('');
                  setQuantities({});
                  setMessage('');
                }}
                title={!canRefund ? 'Owner or branch manager permission required' : !registerOpen ? 'Open the branch register first' : undefined}
              >{canSelect ? 'Refund' : 'Complete'}</button></td>
            </tr>;
          })}</tbody>
        </table>
      </div> : <div className="empty-state compact-empty"><strong>No completed sales yet</strong><p>Completed branch sales will appear here.</p></div>}

      {selectedSale && <form className="sale-refund-form" onSubmit={submitRefund}>
        <div className="sale-refund-heading">
          <span><strong>Refund sale {selectedSale.id.slice(0, 8).toUpperCase()}</strong><small>Returned items are restored to branch stock.</small></span>
          <button type="button" className="quiet-button" onClick={() => setSaleId('')}>Cancel</button>
        </div>
        <div className="sale-refund-lines">
          {selectedLines.map(line => <label className="sale-refund-line" key={line.productId}>
            <span><strong>{line.productName}</strong><small>{line.returnedQuantity} returned · {line.remainingQuantity} remaining</small></span>
            <input
              type="number"
              min="0"
              max={line.remainingQuantity}
              step="1"
              value={quantities[line.productId] ?? '0'}
              onChange={event => setQuantities(current => ({ ...current, [line.productId]: event.target.value }))}
              aria-label={`Quantity to refund for ${line.productName}`}
            />
          </label>)}
        </div>
        <div className="sale-refund-details">
          <label>Reason<input value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. Customer returned item" maxLength={240} required /></label>
          <div className="sale-refund-estimate"><span>Cash refund</span><strong>{quantitiesValid && refundAmountValid ? formatKes(estimatedRefundMinor) : 'Check quantities'}</strong></div>
        </div>
        {!registerOpen && <p className="field-help">Open the branch register before issuing this cash refund.</p>}
        {!canRefund && <p className="field-help">Only an owner or branch manager can issue refunds.</p>}
        <div className="sale-refund-submit">
          <small className="field-help">A refund is limited to the remaining quantity from the original sale. The action is recorded once.</small>
          <button className="primary-button" type="submit" disabled={
            !apiOnline || !canRefund || !registerOpen || saving || !refundLines.length || !quantitiesValid || !refundAmountValid
          }>{saving ? 'Recording refund…' : 'Issue cash refund'}</button>
        </div>
        <p className="form-message" role="status">{message}</p>
      </form>}
    </article>

    <article className="panel sale-refund-history-card">
      <div className="catalogue-heading">
        <div><p className="panel-eyebrow">CASH OUT / STOCK IN</p><h2>Refund history <span className="item-count">{refunds.length}</span></h2></div>
      </div>
      {refunds.length ? <div className="sale-refund-history">
        {refunds.slice(0, 8).map(refund => <div className="sale-refund-history-row" key={refund.id}>
          <span className="sale-refund-history-icon">RF</span>
          <span className="sale-refund-history-copy"><strong>{refund.refundNumber} · Sale {refund.saleId.slice(0, 8).toUpperCase()}</strong><small>{refund.reason} · {new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(refund.createdAt))}</small></span>
          <strong className="price-cell">{formatKes(refund.totalRefundMinor)}</strong>
        </div>)}
      </div> : <div className="empty-state compact-empty"><strong>No sale refunds recorded</strong><p>Completed cash refunds will appear here.</p></div>}
    </article>
  </section>;
}
