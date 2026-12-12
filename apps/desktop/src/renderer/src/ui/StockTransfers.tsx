import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { LocalInventoryBalance, LocalStockTransfer, LocalWorkspaceUser } from '../../../preload/index.js';

type TransferLineInput = { productId: string; quantity: string };
type ReceiptLineInput = { accepted: string; rejected: string };

export default function StockTransfers({
  user,
  balances,
  apiOnline,
  onChanged
}: {
  user: LocalWorkspaceUser;
  balances: LocalInventoryBalance[];
  apiOnline: boolean;
  onChanged: () => Promise<void>;
}) {
  const [transfers, setTransfers] = useState<LocalStockTransfer[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isDispatching, setIsDispatching] = useState(false);
  const [isReceiving, setIsReceiving] = useState(false);
  const [actingOnTransfer, setActingOnTransfer] = useState('');
  const [cancelTransferId, setCancelTransferId] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [destinationBranchId, setDestinationBranchId] = useState('');
  const [transferLines, setTransferLines] = useState<TransferLineInput[]>([{ productId: '', quantity: '1' }]);
  const [receiptInputs, setReceiptInputs] = useState<Record<string, Record<string, ReceiptLineInput>>>({});
  const [rejectionReasons, setRejectionReasons] = useState<Record<string, string>>({});
  const [pendingDispatch, setPendingDispatch] = useState<{ fingerprint: string; key: string } | null>(null);
  const [pendingReceipt, setPendingReceipt] = useState<{ fingerprint: string; key: string } | null>(null);
  const [message, setMessage] = useState('');
  const canTransfer = user.role === 'owner' || user.role === 'branch_manager';
  const sourceBranchId = user.branchIds[0] ?? '';
  const otherBranches = useMemo(
    () => user.branchIds.filter(branchId => branchId !== sourceBranchId),
    [sourceBranchId, user.branchIds]
  );

  const loadTransfers = useCallback(async () => {
    setIsLoading(true);
    try {
      const result = await window.biasharaOne.listStockTransfers();
      setTransfers(result.data);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Stock transfers could not be loaded.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTransfers();
  }, [loadTransfers]);

  useEffect(() => {
    if (!destinationBranchId && otherBranches[0]) setDestinationBranchId(otherBranches[0]);
    if (destinationBranchId && !otherBranches.includes(destinationBranchId)) {
      setDestinationBranchId(otherBranches[0] ?? '');
    }
  }, [destinationBranchId, otherBranches]);

  useEffect(() => {
    if (!transferLines[0]?.productId && balances[0]) {
      setTransferLines(current => current.map((line, index) =>
        index === 0 ? { ...line, productId: balances[0]?.productId ?? '' } : line
      ));
    }
  }, [balances, transferLines]);

  async function dispatchTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lines = transferLines.map(line => ({
      productId: line.productId,
      quantity: Number(line.quantity)
    }));
    if (
      !destinationBranchId ||
      !lines.length ||
      lines.some(line => !line.productId || !Number.isSafeInteger(line.quantity) || line.quantity < 1) ||
      new Set(lines.map(line => line.productId)).size !== lines.length
    ) {
      setMessage('Choose another branch and enter unique products with positive whole-unit quantities.');
      return;
    }
    const insufficientLine = lines.find(line =>
      line.quantity > (balances.find(balance => balance.productId === line.productId)?.onHand ?? 0)
    );
    if (insufficientLine) {
      const productName = balances.find(balance => balance.productId === insufficientLine.productId)?.name ?? 'This product';
      setMessage(`${productName} does not have enough stock in the source branch.`);
      return;
    }

    const fingerprint = JSON.stringify({ destinationBranchId, lines });
    const idempotencyKey = pendingDispatch?.fingerprint === fingerprint
      ? pendingDispatch.key
      : crypto.randomUUID();
    setPendingDispatch({ fingerprint, key: idempotencyKey });
    setIsDispatching(true);
    setMessage('');
    try {
      const result = await window.biasharaOne.createStockTransfer({
        destinationBranchId,
        idempotencyKey,
        lines
      });
      setTransferLines([{ productId: balances[0]?.productId ?? '', quantity: '1' }]);
      setPendingDispatch(null);
      await Promise.all([
        loadTransfers(),
        ...(result.data.transfer.status === 'draft' ? [] : [onChanged()])
      ]);
      setMessage(result.data.transfer.status === 'draft'
        ? `Transfer ${result.data.transfer.id.slice(0, 8).toUpperCase()} saved as a draft. Submit it for approval before dispatch.`
        : `Transfer ${result.data.transfer.id.slice(0, 8).toUpperCase()} dispatched. Source stock was deducted.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The stock transfer could not be dispatched.');
    } finally {
      setIsDispatching(false);
    }
  }

  function getReceiptInput(transfer: LocalStockTransfer, productId: string, remaining: number): ReceiptLineInput {
    return receiptInputs[transfer.id]?.[productId] ?? { accepted: String(remaining), rejected: '0' };
  }

  function setReceiptInput(transferId: string, productId: string, key: keyof ReceiptLineInput, value: string) {
    setReceiptInputs(current => ({
      ...current,
      [transferId]: {
        ...current[transferId],
        [productId]: {
          accepted: current[transferId]?.[productId]?.accepted ?? '0',
          rejected: current[transferId]?.[productId]?.rejected ?? '0',
          [key]: value
        }
      }
    }));
  }

  async function receiveTransfer(event: FormEvent<HTMLFormElement>, transfer: LocalStockTransfer) {
    event.preventDefault();
    const lines = transfer.lines.map(line => {
      const remaining = line.quantity - line.acceptedQuantity - line.rejectedQuantity;
      const input = getReceiptInput(transfer, line.productId, remaining);
      return {
        productId: line.productId,
        acceptedQuantity: Number(input.accepted),
        rejectedQuantity: Number(input.rejected)
      };
    }).filter(line => line.acceptedQuantity > 0 || line.rejectedQuantity > 0);
    const invalid = lines.length === 0 || lines.some(line => {
      const sent = transfer.lines.find(candidate => candidate.productId === line.productId);
      const remaining = sent ? sent.quantity - sent.acceptedQuantity - sent.rejectedQuantity : 0;
      return !Number.isSafeInteger(line.acceptedQuantity) ||
        !Number.isSafeInteger(line.rejectedQuantity) ||
        line.acceptedQuantity < 0 ||
        line.rejectedQuantity < 0 ||
        line.acceptedQuantity + line.rejectedQuantity > remaining;
    });
    const rejectionReason = rejectionReasons[transfer.id]?.trim() ?? '';
    if (invalid) {
      setMessage('Enter at least one valid quantity; accepted and rejected amounts cannot exceed the remaining transfer.');
      return;
    }
    if (lines.some(line => line.rejectedQuantity > 0) && rejectionReason.length < 3) {
      setMessage('Add a reason before returning rejected quantities to the source branch.');
      return;
    }

    const submission = {
      ...(rejectionReason ? { rejectionReason } : {}),
      lines
    };
    const fingerprint = JSON.stringify([transfer.id, submission]);
    const idempotencyKey = pendingReceipt?.fingerprint === fingerprint
      ? pendingReceipt.key
      : crypto.randomUUID();
    setPendingReceipt({ fingerprint, key: idempotencyKey });
    setIsReceiving(true);
    setMessage('');
    try {
      await window.biasharaOne.receiveStockTransfer(transfer.id, { ...submission, idempotencyKey });
      setPendingReceipt(null);
      setReceiptInputs(current => {
        const next = { ...current };
        delete next[transfer.id];
        return next;
      });
      setRejectionReasons(current => {
        const next = { ...current };
        delete next[transfer.id];
        return next;
      });
      await Promise.all([loadTransfers(), onChanged()]);
      setMessage('Transfer receipt recorded. Accepted stock was added here; rejected stock was returned to the source balance.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'This transfer receipt could not be recorded.');
    } finally {
      setIsReceiving(false);
    }
  }

  async function actOnTransfer(transfer: LocalStockTransfer, action: 'submit' | 'approve' | 'dispatch' | 'cancel', reason?: string) {
    if (action === 'cancel' && (reason?.trim().length ?? 0) < 3) {
      setCancelTransferId(transfer.id);
      setCancelReason('');
      return;
    }
    setActingOnTransfer(transfer.id);
    setMessage('');
    try {
      await window.biasharaOne.actOnStockTransfer(transfer.id, action, reason);
      await Promise.all([
        loadTransfers(),
        ...(action === 'dispatch' ? [onChanged()] : [])
      ]);
      if (action === 'cancel') setCancelTransferId('');
      setMessage(`Transfer ${action} recorded.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : `Unable to ${action} this transfer.`);
    } finally {
      setActingOnTransfer('');
    }
  }

  function addTransferLine() {
    const used = new Set(transferLines.map(line => line.productId));
    const next = balances.find(balance => !used.has(balance.productId));
    if (next) setTransferLines(current => [...current, { productId: next.productId, quantity: '1' }]);
  }

  return <section className="workspace-grid inventory-grid stock-transfers-grid">
    <article className="panel product-panel">
      <div className="panel-heading">
        <div><p className="panel-eyebrow">BRANCH OPERATIONS</p><h2>Send stock</h2><p className="panel-description">New transfers follow the approval controls available for this database.</p></div>
        <span className="heading-icon">TX</span>
      </div>
      {canTransfer ? otherBranches.length > 0 ? balances.length > 0 ? <form onSubmit={dispatchTransfer} className="product-form receiving-form">
        <label>Destination branch
          <select value={destinationBranchId} onChange={event => setDestinationBranchId(event.target.value)} required>
            {otherBranches.map((branchId, index) => <option key={branchId} value={branchId}>Branch {index + 2} · {branchId}</option>)}
          </select>
        </label>
        <div className="receiving-lines">
          {transferLines.map((line, index) => <div className="receiving-line transfer-line" key={index}>
            <label>Product
              <select value={line.productId} onChange={event => setTransferLines(current => current.map((item, itemIndex) =>
                itemIndex === index ? { ...item, productId: event.target.value } : item
              ))} required>
                {balances.filter(balance => balance.onHand > 0 || balance.productId === line.productId).map(balance =>
                  <option key={balance.productId} value={balance.productId}>{balance.name} · {balance.onHand} available</option>
                )}
              </select>
            </label>
            <label>Quantity<input type="number" min="1" max={balances.find(balance => balance.productId === line.productId)?.onHand ?? 1} step="1" value={line.quantity} onChange={event => setTransferLines(current => current.map((item, itemIndex) =>
              itemIndex === index ? { ...item, quantity: event.target.value } : item
            ))} required /></label>
            {transferLines.length > 1 && <button type="button" className="remove-line-button" onClick={() =>
              setTransferLines(current => current.filter((_item, itemIndex) => itemIndex !== index))
            }>Remove</button>}
          </div>)}
        </div>
        <button type="button" className="quiet-button add-line-button" onClick={addTransferLine}
          disabled={transferLines.length >= Math.min(100, balances.filter(balance => balance.onHand > 0).length)}>
          + Add product
        </button>
        <small className="field-help">Rejected quantities are returned to this branch when the destination confirms the rejection.</small>
        <button className="primary-button" type="submit" disabled={!apiOnline || isDispatching || !balances.length}>
          {isDispatching ? 'Creating…' : 'Create transfer'}
        </button>
      </form> : <div className="empty-state compact-empty"><strong>No stock to transfer</strong><p>Receive or adjust stock before creating a transfer.</p></div>
        : <div className="empty-state compact-empty"><strong>No destination branch assigned</strong><p>Ask an owner to assign your account to the destination branch before dispatching stock.</p></div>
        : <div className="empty-state permission-empty"><strong>Transfers are restricted</strong><p>Only owners and branch managers can dispatch or receive branch transfers.</p></div>}
      <p className="form-message" role="status">{message}</p>
    </article>

    <article className="panel catalogue-panel stock-transfers-panel">
      <div className="catalogue-heading">
        <div><p className="panel-eyebrow">CURRENT BRANCH · {sourceBranchId || '—'}</p><h2>Stock transfers <span className="item-count">{transfers.length}</span></h2></div>
        <button type="button" className="quiet-button" onClick={() => void loadTransfers()} disabled={isLoading}>Refresh</button>
      </div>
      {isLoading ? <p className="field-help">Loading transfers…</p>
        : transfers.length ? <div className="stock-transfer-list">
          {transfers.map(transfer => {
            const isIncoming = transfer.destinationBranchId === sourceBranchId;
            const canReceive = canTransfer && isIncoming &&
              ['dispatched', 'in_transit', 'partially_received'].includes(transfer.status);
            const isOutgoing = transfer.sourceBranchId === sourceBranchId;
            const canSubmit = canTransfer && isOutgoing && transfer.status === 'draft';
            const canApprove = canTransfer && isOutgoing && transfer.status === 'submitted';
            const canDispatch = canTransfer && isOutgoing && transfer.status === 'approved';
            const canCancel = canTransfer && isOutgoing && ['draft', 'submitted', 'approved'].includes(transfer.status);
            return <article className="stock-transfer-card" key={transfer.id}>
              <div className="stock-transfer-title">
                <span><strong>{isIncoming ? 'Incoming' : 'Outgoing'}</strong><small>{transfer.id.slice(0, 8).toUpperCase()} · {new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(transfer.updatedAt))}</small></span>
                <span className={`stock-transfer-status ${transfer.status}`}>{transfer.status.replace('_', ' ')}</span>
              </div>
              <p className="stock-transfer-route">{transfer.sourceBranchId} <span>to</span> {transfer.destinationBranchId}</p>
              {(canSubmit || canApprove || canDispatch || canCancel) && <div className="purchase-order-actions">
                {canSubmit && <button type="button" className="party-edit-button" onClick={() => void actOnTransfer(transfer, 'submit')} disabled={!apiOnline || actingOnTransfer === transfer.id}>Submit for approval</button>}
                {canApprove && <button type="button" className="party-edit-button" onClick={() => void actOnTransfer(transfer, 'approve')} disabled={!apiOnline || actingOnTransfer === transfer.id}>Approve</button>}
                {canDispatch && <button type="button" className="primary-button" onClick={() => void actOnTransfer(transfer, 'dispatch')} disabled={!apiOnline || actingOnTransfer === transfer.id}>Dispatch</button>}
                {canCancel && <button type="button" className="quiet-button" onClick={() => {
                  setCancelTransferId(current => current === transfer.id ? '' : transfer.id);
                  setCancelReason('');
                }} disabled={!apiOnline || actingOnTransfer === transfer.id}>Cancel</button>}
              </div>}
              {cancelTransferId === transfer.id && <form className="stock-transfer-receipt" onSubmit={event => {
                event.preventDefault();
                void actOnTransfer(transfer, 'cancel', cancelReason);
              }}>
                <label>Cancellation reason<input value={cancelReason} onChange={event => setCancelReason(event.target.value)} minLength={3} maxLength={240} required /></label>
                <button className="secondary-button" type="submit" disabled={!apiOnline || actingOnTransfer === transfer.id}>Confirm cancellation</button>
              </form>}
              {transfer.lines.map(line => {
                const remaining = line.quantity - line.acceptedQuantity - line.rejectedQuantity;
                const input = getReceiptInput(transfer, line.productId, remaining);
                return <div className="stock-transfer-line" key={line.productId}>
                  <span><strong>{line.productName}</strong><small>Sent {line.quantity} · accepted {line.acceptedQuantity} · rejected {line.rejectedQuantity}</small></span>
                  {canReceive && remaining > 0 && <div className="stock-transfer-quantities">
                    <label>Accept<input type="number" min="0" max={remaining} step="1" value={input.accepted}
                      onChange={event => setReceiptInput(transfer.id, line.productId, 'accepted', event.target.value)} /></label>
                    <label>Reject<input type="number" min="0" max={remaining} step="1" value={input.rejected}
                      onChange={event => setReceiptInput(transfer.id, line.productId, 'rejected', event.target.value)} /></label>
                  </div>}
                </div>;
              })}
              {canReceive && <form className="stock-transfer-receipt" onSubmit={event => void receiveTransfer(event, transfer)}>
                {transfer.lines.some(line => Number(getReceiptInput(
                  transfer,
                  line.productId,
                  line.quantity - line.acceptedQuantity - line.rejectedQuantity
                ).rejected) > 0) && <label>Rejection reason
                  <input value={rejectionReasons[transfer.id] ?? ''} onChange={event =>
                    setRejectionReasons(current => ({ ...current, [transfer.id]: event.target.value }))
                  } placeholder="Explain why goods are being returned" maxLength={240} required />
                </label>}
                <button className="secondary-button" type="submit" disabled={!apiOnline || isReceiving}>
                  {isReceiving ? 'Recording…' : 'Record receipt'}
                </button>
              </form>}
              {transfer.receipts.some(receipt => receipt.rejectionReason) &&
                <small className="stock-transfer-rejection">Latest rejection: {transfer.receipts.filter(receipt => receipt.rejectionReason).slice(-1)[0]?.rejectionReason}</small>}
            </article>;
          })}
        </div> : <div className="empty-state compact-empty"><strong>No transfers for this branch</strong><p>Dispatched stock and incoming receipts will be listed here.</p></div>}
    </article>
  </section>;
}
