import { useEffect, useState, type FormEvent } from 'react';
import type {
  LocalInventoryBalance,
  LocalInventoryCount,
  LocalLowStockThreshold,
  LocalProductUnitConversion
} from '../../../preload/index.js';
import { useWorkspaceDraft, WorkspaceDraftStatus } from './use-workspace-draft.js';

type Props = {
  draftKey: string;
  balances: LocalInventoryBalance[];
  apiOnline: boolean;
  canAdjust: boolean;
  canApprove: boolean;
};
type InventoryControlsDraft = {
  selectedCountId: string;
  thresholds: Record<string, string>;
  selectedProductId: string;
  unitName: string;
  unitRatio: string;
  counted: Record<string, string>;
  pendingStartCount: string | null;
};
const emptyInventoryControlsDraft: InventoryControlsDraft = {
  selectedCountId: '',
  thresholds: {},
  selectedProductId: '',
  unitName: '',
  unitRatio: '',
  counted: {},
  pendingStartCount: null
};

export default function InventoryControls({ draftKey, balances, apiOnline, canAdjust, canApprove }: Props) {
  const [counts, setCounts] = useState<LocalInventoryCount[]>([]);
  const [selectedCountId, setSelectedCountId] = useState('');
  const [lowStock, setLowStock] = useState<LocalInventoryBalance[]>([]);
  const [thresholds, setThresholds] = useState<Record<string, string>>({});
  const [selectedProductId, setSelectedProductId] = useState('');
  const [units, setUnits] = useState<LocalProductUnitConversion[]>([]);
  const [unitName, setUnitName] = useState('');
  const [unitRatio, setUnitRatio] = useState('');
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingStartCount, setPendingStartCount] = useState<string | null>(null);
  const draft = useWorkspaceDraft<InventoryControlsDraft>(draftKey, emptyInventoryControlsDraft, apiOnline);
  const [hydratedDraft, setHydratedDraft] = useState('');
  const loadKey = `${draftKey}:${draft.loadVersion}`;

  useEffect(() => {
    if (!draft.ready || hydratedDraft === loadKey) return;
    setSelectedCountId(draft.value.selectedCountId);
    setThresholds(draft.value.thresholds);
    setSelectedProductId(draft.value.selectedProductId);
    setUnitName(draft.value.unitName);
    setUnitRatio(draft.value.unitRatio);
    setCounted(draft.value.counted);
    setPendingStartCount(draft.value.pendingStartCount);
    setHydratedDraft(loadKey);
  }, [draft.ready, draft.value, hydratedDraft, loadKey]);

  useEffect(() => {
    if (!draft.ready || hydratedDraft !== loadKey) return;
    draft.setValue(current => ({
      ...current,
      selectedCountId,
      thresholds,
      selectedProductId,
      unitName,
      unitRatio,
      counted,
      pendingStartCount
    }));
  }, [
    counted, draft.ready, draft.setValue, hydratedDraft, loadKey, pendingStartCount,
    selectedCountId, selectedProductId, thresholds, unitName, unitRatio
  ]);

  async function reload() {
    if (!apiOnline) return;
    const [countResult, lowResult] = await Promise.allSettled([
      window.biasharaOne.listInventoryCounts(),
      window.biasharaOne.listLowStock()
    ]);
    if (countResult.status === 'fulfilled') {
      setCounts(countResult.value.data);
      setSelectedCountId(current => countResult.value.data.some(count => count.id === current)
        ? current
        : countResult.value.data.find(count => count.status === 'open')?.id ?? '');
    }
    if (lowResult.status === 'fulfilled') setLowStock(lowResult.value.data);
  }

  useEffect(() => {
    void reload();
  }, [apiOnline]);

  useEffect(() => {
    if (!selectedProductId) {
      setUnits([]);
      return;
    }
    window.biasharaOne.listProductUnitConversions(selectedProductId)
      .then(result => setUnits(result.data))
      .catch(error => setMessage(error instanceof Error ? error.message : 'Units could not be loaded.'));
  }, [selectedProductId]);

  const selectedCount = counts.find(count => count.id === selectedCountId);

  async function startCount() {
    const idempotencyKey = pendingStartCount ?? crypto.randomUUID();
    setPendingStartCount(idempotencyKey);
    setBusy(true);
    setMessage('');
    try {
      const saved = await draft.flush({
        ...draft.value,
        selectedCountId,
        thresholds,
        selectedProductId,
        unitName,
        unitRatio,
        counted,
        pendingStartCount: idempotencyKey
      });
      if (!draft.ready || !saved) {
        setMessage('Count was not started because its recovery record could not be saved.');
        return;
      }
      const result = await window.biasharaOne.startInventoryCount(idempotencyKey);
      setCounts(current => [result.data, ...current]);
      setSelectedCountId(result.data.id);
      setPendingStartCount(null);
      await draft.flush({
        ...draft.value,
        selectedCountId: result.data.id,
        pendingStartCount: null
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'A count could not be started.');
    } finally {
      setBusy(false);
    }
  }

  async function saveCountLine(productId: string) {
    if (!selectedCountId) return;
    if (!/^\d+$/.test(counted[productId] ?? '')) {
      setMessage('Enter a whole counted quantity.');
      return;
    }
    setBusy(true);
    try {
      const result = await window.biasharaOne.recordInventoryCountLine(
        selectedCountId,
        productId,
        Number(counted[productId])
      );
      setCounts(current => current.map(count => count.id === result.data.id ? result.data : count));
      setMessage('Counted quantity saved.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The count line could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function actOnCount(action: 'submit' | 'approve' | 'reconcile' | 'cancel' | 'reverse') {
    if (!selectedCountId) return;
    setBusy(true);
    setMessage('');
    try {
      let result;
      if (action === 'submit') result = await window.biasharaOne.submitInventoryCount(selectedCountId);
      else if (action === 'approve') result = await window.biasharaOne.approveInventoryCount(selectedCountId);
      else if (action === 'reconcile') result = await window.biasharaOne.reconcileInventoryCount(selectedCountId);
      else if (action === 'cancel') result = await window.biasharaOne.cancelInventoryCount(selectedCountId);
      else result = await window.biasharaOne.reverseInventoryCount(selectedCountId);
      setCounts(current => current.map(count => count.id === result.data.id ? result.data : count));
      setMessage(`Inventory count ${action}ed.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : `The count could not be ${action}ed.`);
    } finally {
      setBusy(false);
    }
  }

  async function saveThreshold(event: FormEvent, productId: string) {
    event.preventDefault();
    const raw = thresholds[productId];
    if (raw !== undefined && raw !== '' && (!/^\d+$/.test(raw))) {
      setMessage('Threshold must be a whole number or left blank to remove it.');
      return;
    }
    setBusy(true);
    try {
      await window.biasharaOne.setLowStockThreshold(productId, raw === '' || raw === undefined ? null : Number(raw));
      setMessage('Low-stock threshold saved.');
      await reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The threshold could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function saveUnit(event: FormEvent) {
    event.preventDefault();
    if (!selectedProductId || !unitName.trim() || !/^\d+$/.test(unitRatio) || Number(unitRatio) < 1) {
      setMessage('Select a product, enter a unit name and a positive whole conversion ratio.');
      return;
    }
    setBusy(true);
    try {
      await window.biasharaOne.setProductUnitConversion(selectedProductId, {
        unitOfMeasure: unitName.trim(),
        baseUnitsPerUnit: Number(unitRatio)
      });
      setUnitName('');
      setUnitRatio('');
      setMessage('Product unit saved.');
      const result = await window.biasharaOne.listProductUnitConversions(selectedProductId);
      setUnits(result.data);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The product unit could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="workspace-grid inventory-controls-grid">
    <WorkspaceDraftStatus
      status={draft.status}
      lastSavedAt={draft.lastSavedAt}
      error={draft.error}
      onRetry={() => void draft.retry()}
      onReload={() => void draft.reload()}
    />
    <article className="panel">
      <div className="panel-heading">
        <div><p className="panel-eyebrow">PHYSICAL COUNT</p><h2>Stock counts</h2></div>
        {canAdjust && <button type="button" className="secondary-button" disabled={!apiOnline || busy} onClick={() => void startCount()}>
          Start count
        </button>}
      </div>
      <label className="inventory-control-label">Count
        <select value={selectedCountId} onChange={event => setSelectedCountId(event.target.value)}>
          <option value="">Select a count</option>
          {counts.map(count => <option key={count.id} value={count.id}>{count.status} · {new Date(count.startedAt).toLocaleDateString('en-KE')}</option>)}
        </select>
      </label>
      {selectedCount?.status === 'open' && canAdjust && <div className="inventory-count-lines">
        {selectedCount.lines.map(line => <div className="inventory-count-line" key={line.productId}>
          <div><strong>{line.productName}</strong><small>Expected: {line.expectedOnHand}</small></div>
          <input
            type="number"
            min="0"
            step="1"
            value={counted[line.productId] ?? (line.countedOnHand === null ? '' : String(line.countedOnHand))}
            onChange={event => setCounted(current => ({ ...current, [line.productId]: event.target.value }))}
          />
          <button type="button" className="quiet-button" disabled={busy} onClick={() => void saveCountLine(line.productId)}>Save</button>
        </div>)}
        <button type="button" className="primary-button" disabled={busy} onClick={() => void actOnCount('submit')}>Submit count</button>
        <button type="button" className="quiet-button" disabled={busy} onClick={() => void actOnCount('cancel')}>Cancel count</button>
      </div>}
      {selectedCount?.status === 'submitted' && canApprove && <button type="button" className="primary-button" disabled={busy} onClick={() => void actOnCount('approve')}>Approve count</button>}
      {selectedCount?.status === 'approved' && canAdjust && <button type="button" className="primary-button" disabled={busy} onClick={() => void actOnCount('reconcile')}>Reconcile count</button>}
      {selectedCount && selectedCount.status !== 'open' && <p className="field-help">Status: {selectedCount.status}</p>}
    </article>

    <article className="panel">
      <div className="panel-heading"><div><p className="panel-eyebrow">LOW STOCK</p><h2>Thresholds</h2></div></div>
      {balances.slice(0, 20).map(balance => <form className="threshold-row" key={balance.productId} onSubmit={event => saveThreshold(event, balance.productId)}>
        <span><strong>{balance.name}</strong><small>On hand: {balance.onHand}</small></span>
        <input
          type="number"
          min="0"
          step="1"
          value={thresholds[balance.productId] ?? ''}
          onChange={event => setThresholds(current => ({ ...current, [balance.productId]: event.target.value }))}
          placeholder="No threshold"
        />
        {canAdjust && <button type="submit" className="quiet-button" disabled={busy}>Save</button>}
      </form>)}
      {lowStock.length > 0 && <p className="field-help">Low-stock now: {lowStock.map(product => product.name).join(', ')}</p>}
    </article>

    <article className="panel">
      <div className="panel-heading"><div><p className="panel-eyebrow">UNITS</p><h2>Product units</h2></div></div>
      {canAdjust && <form className="product-form" onSubmit={saveUnit}>
        <label>Product
          <select value={selectedProductId} onChange={event => setSelectedProductId(event.target.value)}>
            <option value="">Select product</option>
            {balances.map(balance => <option key={balance.productId} value={balance.productId}>{balance.name}</option>)}
          </select>
        </label>
        <label>Unit name<input value={unitName} onChange={event => setUnitName(event.target.value)} placeholder="Carton, packet, kg..." /></label>
        <label>Base units per unit<input type="number" min="1" step="1" value={unitRatio} onChange={event => setUnitRatio(event.target.value)} placeholder="12" /></label>
        <button type="submit" className="secondary-button" disabled={!apiOnline || busy}>Save unit</button>
      </form>}
      {units.length > 0 && <div className="unit-list">{units.map(unit => <span key={unit.unitOfMeasure}>{unit.unitOfMeasure}: {unit.baseUnitsPerUnit} base units</span>)}</div>}
    </article>
    <p className="form-message inventory-controls-message" role="status">{message}</p>
  </section>;
}
