import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { LocalReceiving, LocalSupplierReturn, LocalSupplierReturnSettlement } from '../../../preload/index.js';
import { useWorkspaceDraft, WorkspaceDraftStatus } from './use-workspace-draft.js';

type Props = {
  draftKey: string;
  receivings: LocalReceiving[];
  supplierReturns: LocalSupplierReturn[];
  apiOnline: boolean;
  canReturn: boolean;
  onChanged: () => Promise<void>;
};
type SupplierReturnDraft = {
  receivingId: string;
  reason: string;
  quantities: Record<string, string>;
  pendingReturn: { fingerprint: string; key: string } | null;
  settlementReturnId: string;
  settlementAmount: string;
  settlementMethod: LocalSupplierReturnSettlement['method'];
  pendingSettlement: { fingerprint: string; key: string } | null;
  historyId: string;
  reversalId: string;
  reversalReason: string;
  pendingReversal: { fingerprint: string; key: string } | null;
};
const emptySupplierReturnDraft: SupplierReturnDraft = {
  receivingId: '',
  reason: '',
  quantities: {},
  pendingReturn: null,
  settlementReturnId: '',
  settlementAmount: '',
  settlementMethod: 'supplier_credit',
  pendingSettlement: null,
  historyId: '',
  reversalId: '',
  reversalReason: '',
  pendingReversal: null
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

export default function SupplierReturns({ draftKey, receivings, supplierReturns, apiOnline, canReturn, onChanged }: Props) {
  const [receivingId, setReceivingId] = useState('');
  const [reason, setReason] = useState('');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [pendingReturn, setPendingReturn] = useState<{ fingerprint: string; key: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [approvingId, setApprovingId] = useState('');
  const [settlingId, setSettlingId] = useState('');
  const [settlementReturnId, setSettlementReturnId] = useState('');
  const [settlementAmount, setSettlementAmount] = useState('');
  const [settlementMethod, setSettlementMethod] = useState<LocalSupplierReturnSettlement['method']>('supplier_credit');
  const [pendingSettlement, setPendingSettlement] = useState<{ fingerprint: string; key: string } | null>(null);
  const [settlementHistories, setSettlementHistories] = useState<Record<string, LocalSupplierReturnSettlement[]>>({});
  const [historyId, setHistoryId] = useState('');
  const [loadingHistoryId, setLoadingHistoryId] = useState('');
  const [reversalId, setReversalId] = useState('');
  const [reversalReason, setReversalReason] = useState('');
  const [pendingReversal, setPendingReversal] = useState<{ fingerprint: string; key: string } | null>(null);
  const [message, setMessage] = useState('');
  const draft = useWorkspaceDraft<SupplierReturnDraft>(draftKey, emptySupplierReturnDraft, apiOnline);
  const [hydratedDraft, setHydratedDraft] = useState('');
  const loadKey = `${draftKey}:${draft.loadVersion}`;

  useEffect(() => {
    if (!draft.ready || hydratedDraft === loadKey) return;
    setReceivingId(draft.value.receivingId);
    setReason(draft.value.reason);
    setQuantities(draft.value.quantities);
    setPendingReturn(draft.value.pendingReturn);
    setSettlementReturnId(draft.value.settlementReturnId);
    setSettlementAmount(draft.value.settlementAmount);
    setSettlementMethod(draft.value.settlementMethod);
    setPendingSettlement(draft.value.pendingSettlement);
    setHistoryId(draft.value.historyId);
    setReversalId(draft.value.reversalId);
    setReversalReason(draft.value.reversalReason);
    setPendingReversal(draft.value.pendingReversal);
    setHydratedDraft(loadKey);
  }, [draft.ready, draft.value, hydratedDraft, loadKey]);

  useEffect(() => {
    if (!draft.ready || hydratedDraft !== loadKey) return;
    draft.setValue(current => ({
      ...current,
      receivingId,
      reason,
      quantities,
      pendingReturn,
      settlementReturnId,
      settlementAmount,
      settlementMethod,
      pendingSettlement,
      historyId,
      reversalId,
      reversalReason,
      pendingReversal
    }));
  }, [
    draft.ready, draft.setValue, historyId, hydratedDraft, loadKey, pendingReversal,
    pendingReturn, pendingSettlement, quantities, reason, receivingId, reversalId,
    reversalReason, settlementAmount, settlementMethod, settlementReturnId
  ]);

  const returnableReceivings = useMemo(() => receivings.filter(receiving =>
    receiving.lines.some(line => line.quantity > line.returnedQuantity)
  ), [receivings]);
  const selectedReceiving = returnableReceivings.find(receiving => receiving.id === receivingId);
  const selectedLines = selectedReceiving?.lines.map(line => ({
    ...line,
    remainingQuantity: Math.max(0, line.quantity - line.returnedQuantity),
    returnQuantity: Number(quantities[line.productId] ?? '0')
  })) ?? [];
  const returnLines = selectedLines
    .filter(line => line.returnQuantity > 0)
    .map(line => ({ productId: line.productId, quantity: line.returnQuantity }));
  const estimateMinor = selectedLines.reduce((total, line) =>
    total + line.returnQuantity * line.unitCostMinor, 0
  );
  const quantitiesValid = selectedLines.every(line =>
    Number.isSafeInteger(line.returnQuantity) &&
    line.returnQuantity >= 0 &&
    line.returnQuantity <= line.remainingQuantity
  ) && Number.isSafeInteger(estimateMinor);

  async function submitReturn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedReceiving || !returnLines.length || !reason.trim()) {
      setMessage('Select an original delivery, choose at least one quantity, and provide a reason.');
      return;
    }
    if (!quantitiesValid) {
      setMessage('Enter whole-number quantities within the remaining amount from the original delivery.');
      return;
    }

    const submission = {
      receivingId: selectedReceiving.id,
      reason: reason.trim(),
      lines: returnLines
    };
    const fingerprint = JSON.stringify(submission);
    const idempotencyKey = pendingReturn?.fingerprint === fingerprint
      ? pendingReturn.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingReturn(pending);
    setSaving(true);
    setMessage('');
    try {
      const saved = await draft.flush({
        ...draft.value,
        receivingId: selectedReceiving.id,
        reason: reason.trim(),
        quantities,
        pendingReturn: pending
      });
      if (!draft.ready || !saved) {
        setMessage('The return was not submitted because its recovery record could not be saved.');
        return;
      }
      await window.biasharaOne.createSupplierReturn({ ...submission, idempotencyKey });
      setPendingReturn(null);
      setReceivingId('');
      setReason('');
      setQuantities({});
      const clearedDraft = await draft.flush({
        ...draft.value,
        receivingId: '',
        reason: '',
        quantities: {},
        pendingReturn: null
      });
      setMessage(clearedDraft
        ? 'Supplier return recorded and branch stock reduced.'
        : 'Supplier return recorded and branch stock reduced, but its saved draft could not be cleared.');
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The supplier return could not be recorded.');
    } finally {
      setSaving(false);
    }
  }

  async function approveReturn(record: LocalSupplierReturn) {
    setApprovingId(record.id);
    setMessage('');
    try {
      await window.biasharaOne.approveSupplierReturn(record.id);
      setMessage(`${record.returnNumber} approved for supplier settlement.`);
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The supplier return could not be approved.');
    } finally {
      setApprovingId('');
    }
  }

  async function loadSettlementHistory(record: LocalSupplierReturn) {
    setLoadingHistoryId(record.id);
    setMessage('');
    try {
      const result = await window.biasharaOne.listSupplierReturnSettlements(record.id);
      setSettlementHistories(current => ({ ...current, [record.id]: result.data }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Settlement history is unavailable.');
    } finally {
      setLoadingHistoryId('');
    }
  }

  async function settleReturn(event: FormEvent<HTMLFormElement>, record: LocalSupplierReturn) {
    event.preventDefault();
    const amountMinor = parseMinorUnits(settlementAmount);
    const outstanding = Math.max(0, record.totalCostMinor - (record.settledMinor ?? 0));
    if (!amountMinor || amountMinor > outstanding) {
      setMessage('Enter a payment amount greater than zero and no more than the unsettled return value.');
      return;
    }
    const fingerprint = JSON.stringify({ returnId: record.id, method: settlementMethod, amountMinor });
    const idempotencyKey = pendingSettlement?.fingerprint === fingerprint
      ? pendingSettlement.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingSettlement(pending);
    setSettlingId(record.id);
    setMessage('');
    try {
      const saved = await draft.flush({
        ...draft.value,
        settlementReturnId: record.id,
        settlementAmount,
        settlementMethod,
        pendingSettlement: pending
      });
      if (!draft.ready || !saved) {
        setMessage('Settlement was not submitted because its recovery record could not be saved.');
        return;
      }
      await window.biasharaOne.settleSupplierReturn(record.id, {
        method: settlementMethod,
        amountMinor,
        idempotencyKey
      });
      setSettlementReturnId('');
      setSettlementAmount('');
      setPendingSettlement(null);
      const clearedDraft = await draft.flush({
        ...draft.value,
        settlementReturnId: '',
        settlementAmount: '',
        pendingSettlement: null
      });
      setMessage(clearedDraft
        ? `Settlement recorded for ${record.returnNumber}.`
        : `Settlement recorded for ${record.returnNumber}, but its saved draft could not be cleared.`);
      await Promise.all([onChanged(), loadSettlementHistory(record)]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The supplier-return settlement could not be recorded.');
    } finally {
      setSettlingId('');
    }
  }

  async function reverseReturnSettlement(settlement: LocalSupplierReturnSettlement, record: LocalSupplierReturn) {
    if (reversalReason.trim().length < 3) {
      setMessage('Enter a reversal reason of at least 3 characters.');
      return;
    }
    const fingerprint = JSON.stringify({ settlementId: settlement.id, reason: reversalReason.trim() });
    const idempotencyKey = pendingReversal?.fingerprint === fingerprint
      ? pendingReversal.key
      : crypto.randomUUID();
    const pending = { fingerprint, key: idempotencyKey };
    setPendingReversal(pending);
    setReversalId(settlement.id);
    setMessage('');
    try {
      const saved = await draft.flush({
        ...draft.value,
        reversalId: settlement.id,
        reversalReason,
        pendingReversal: pending
      });
      if (!draft.ready || !saved) {
        setMessage('Reversal was not submitted because its recovery record could not be saved.');
        return;
      }
      await window.biasharaOne.reverseSupplierReturnSettlement(settlement.id, {
        reason: reversalReason.trim(),
        idempotencyKey
      });
      setReversalReason('');
      setReversalId('');
      setPendingReversal(null);
      const clearedDraft = await draft.flush({
        ...draft.value,
        reversalId: '',
        reversalReason: '',
        pendingReversal: null
      });
      setMessage(clearedDraft
        ? 'A compensating settlement reversal was recorded.'
        : 'A compensating settlement reversal was recorded, but its saved draft could not be cleared.');
      await Promise.all([onChanged(), loadSettlementHistory(record)]);
    } catch (error) {
      setReversalId('');
      setMessage(error instanceof Error ? error.message : 'The settlement could not be reversed.');
    }
  }

  return <section className="workspace-grid supplier-returns-grid">
    <WorkspaceDraftStatus
      status={draft.status}
      lastSavedAt={draft.lastSavedAt}
      error={draft.error}
      onRetry={() => void draft.retry()}
      onReload={() => void draft.reload()}
    />
    <article className="panel product-panel">
      <div className="panel-heading">
        <div><p className="panel-eyebrow">GOODS RETURNED</p><h2>Record supplier return</h2><p className="panel-description">Returns must reference the original delivery and cannot exceed its remaining quantities.</p></div>
        <span className="heading-icon"><span className="purchase-order-mark">SR</span></span>
      </div>
      {canReturn ? returnableReceivings.length > 0 ? <form onSubmit={submitReturn} className="product-form receiving-form">
        <label>Original supplier delivery
          <select value={receivingId} onChange={event => {
            setReceivingId(event.target.value);
            setQuantities({});
          }} required>
            <option value="">Select a delivery</option>
            {returnableReceivings.map(receiving => <option key={receiving.id} value={receiving.id}>
              {receiving.documentNumber} · {receiving.supplierName}
            </option>)}
          </select>
        </label>
        {selectedReceiving && <>
          <div className="supplier-return-lines">
            {selectedLines.map(line => <label className="supplier-return-line" key={line.productId}>
              <span><strong>{line.productName}</strong><small>{line.returnedQuantity} returned · {line.remainingQuantity} remaining</small></span>
              <input
                type="number"
                min="0"
                max={line.remainingQuantity}
                step="1"
                value={quantities[line.productId] ?? '0'}
                onChange={event => setQuantities(current => ({ ...current, [line.productId]: event.target.value }))}
                aria-label={`Quantity to return for ${line.productName}`}
              />
            </label>)}
          </div>
          <label className="textarea-label">Reason<textarea value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. Damaged goods or incorrect delivery" maxLength={240} rows={3} required /></label>
          <div className="supplier-return-estimate"><span>Value at original cost</span><strong>{quantitiesValid ? formatKes(estimateMinor) : 'Check quantities'}</strong></div>
          <small className="field-help">This creates an auditable stock reversal. Supplier credit or cash settlement is not recorded here.</small>
          <button className="primary-button" type="submit" disabled={!apiOnline || saving || !returnLines.length || !quantitiesValid}>
            {saving ? 'Recording return…' : 'Record supplier return'}
          </button>
        </>}
      </form> : <div className="empty-state compact-empty">
        <strong>No returnable deliveries</strong>
        <p>Receive supplier goods first. Fully returned deliveries will no longer be selectable.</p>
      </div> : <div className="empty-state permission-empty">
        <strong>Manager approval required</strong>
        <p>Only an owner or branch manager can record supplier returns.</p>
      </div>}
      <p className="form-message" role="status">{message}</p>
    </article>

    <article className="panel catalogue-panel supplier-returns-panel">
      <div className="catalogue-heading">
        <div><p className="panel-eyebrow">RETURN HISTORY</p><h2>Supplier returns <span className="item-count">{supplierReturns.length}</span></h2></div>
        <span className="purchase-list-note">Latest 100</span>
      </div>
      {supplierReturns.length ? <div className="table-wrap">
        <table className="product-table supplier-returns-table">
          <thead><tr><th>RETURN</th><th>ORIGINAL DELIVERY</th><th>SUPPLIER</th><th>VALUE / SETTLED</th><th>REASON / STATUS</th><th>ACTIONS</th></tr></thead>
          <tbody>{supplierReturns.map(record => <tr key={record.id}>
            <td><span className="product-name-wrap"><strong>{record.returnNumber}</strong><small>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium' }).format(new Date(record.createdAt))}</small></span></td>
            <td>{record.receivingDocumentNumber}</td>
            <td>{record.supplierName}</td>
            <td className="price-cell">{formatKes(record.totalCostMinor)}<small>Settled {formatKes(record.settledMinor ?? 0)}</small></td>
            <td>{record.reason}<small className="supplier-return-status">{record.approvalStatus ? `Approval: ${record.approvalStatus}` : 'Approval unavailable'} · {record.settlementStatus ? `Settlement: ${record.settlementStatus}` : 'not settled'}</small></td>
            <td><div className="purchase-order-actions">
              {canReturn && record.approvalStatus === 'pending' && <button type="button" className="party-edit-button" onClick={() => void approveReturn(record)} disabled={!apiOnline || approvingId === record.id}>{approvingId === record.id ? 'Approving…' : 'Approve return'}</button>}
              {canReturn && record.approvalStatus === 'approved' && (record.settledMinor ?? 0) < record.totalCostMinor &&
                <button type="button" className="party-edit-button" onClick={() => {
                  setSettlementReturnId(current => current === record.id ? '' : record.id);
                  setSettlementAmount(((record.totalCostMinor - (record.settledMinor ?? 0)) / 100).toFixed(2));
                }}>Settle return</button>}
              {record.approvalStatus && <button type="button" className="quiet-button" onClick={() => {
                const shouldOpen = historyId !== record.id;
                setHistoryId(shouldOpen ? record.id : '');
                if (shouldOpen) void loadSettlementHistory(record);
              }} disabled={loadingHistoryId === record.id}>{loadingHistoryId === record.id ? 'Loading…' : 'Settlement history'}</button>}
            </div>
            {settlementReturnId === record.id && <form className="product-form receiving-form" onSubmit={event => void settleReturn(event, record)}>
              <label>Amount · KES<input type="text" inputMode="decimal" value={settlementAmount} onChange={event => setSettlementAmount(event.target.value)} required /></label>
              <label>Method<select value={settlementMethod} onChange={event => setSettlementMethod(event.target.value as LocalSupplierReturnSettlement['method'])}>
                <option value="supplier_credit">Supplier credit</option><option value="cash">Cash refund</option><option value="bank">Bank refund</option><option value="mpesa">M-Pesa refund</option><option value="card">Card refund</option>
              </select></label>
              <button type="submit" className="secondary-button" disabled={!apiOnline || settlingId === record.id}>{settlingId === record.id ? 'Recording…' : 'Record settlement'}</button>
            </form>}
            {historyId === record.id && <div className="supplier-settlement-history">
              {(settlementHistories[record.id] ?? []).map(settlement => <div key={settlement.id}>
                <span>{settlement.settlementNumber} · {settlement.method} · {formatKes(settlement.amountMinor)} · {settlement.status}</span>
                {canReturn && settlement.status === 'posted' && <button type="button" className="quiet-button" onClick={() => {
                  setReversalId(settlement.id);
                  setReversalReason('');
                }}>Reverse</button>}
                {reversalId === settlement.id && <form onSubmit={event => {
                  event.preventDefault();
                  void reverseReturnSettlement(settlement, record);
                }}>
                  <input value={reversalReason} onChange={event => setReversalReason(event.target.value)} placeholder="Reason for reversal" minLength={3} maxLength={240} required />
                  <button type="submit" className="quiet-button" disabled={!apiOnline}>Confirm reversal</button>
                </form>}
              </div>)}
              {settlementHistories[record.id]?.length === 0 && <small>No settlements recorded.</small>}
            </div>}
            </td>
          </tr>)}</tbody>
        </table>
      </div> : <div className="empty-state compact-empty">
        <strong>No supplier returns recorded</strong>
        <p>Completed return documents and their stock reversal values will appear here.</p>
      </div>}
    </article>
  </section>;
}
