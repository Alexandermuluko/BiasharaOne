import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalWorkspaceDraft } from '../../../preload/index.js';

export type WorkspaceDraftStatus = 'loading' | 'saving' | 'saved' | 'failed' | 'conflict';

export function useWorkspaceDraft<T extends object>(
  key: string,
  initialValue: T,
  enabled: boolean
) {
  const [value, setValue] = useState<T>(initialValue);
  const [status, setStatus] = useState<WorkspaceDraftStatus>(enabled ? 'loading' : 'saved');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(!enabled);
  const [loadedKey, setLoadedKey] = useState<string | null>(enabled ? null : key);
  const [loadVersion, setLoadVersion] = useState(0);
  const revisionRef = useRef(0);
  const lastSavedSnapshotRef = useRef<string | null>(null);
  const valueRef = useRef(value);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  const flushRequestedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const keyRef = useRef(key);
  const initialValueRef = useRef(initialValue);

  valueRef.current = value;
  keyRef.current = key;
  initialValueRef.current = initialValue;

  const load = useCallback(async () => {
    if (!enabled) {
      setReady(false);
      setLoadedKey(null);
      return;
    }
    const generation = ++generationRef.current;
    setReady(false);
    setLoadedKey(null);
    setStatus('loading');
    setError('');
    try {
      const result = await window.biasharaOne.getWorkspaceDraft(key);
      if (generation !== generationRef.current || !mountedRef.current) return;
      const draft: LocalWorkspaceDraft | null = result.data;
      if (draft) {
        const restored = draft.payload as T;
        revisionRef.current = draft.revision;
        valueRef.current = restored;
        setValue(restored);
        lastSavedSnapshotRef.current = JSON.stringify(restored);
        setLastSavedAt(draft.updatedAt);
      } else {
        revisionRef.current = 0;
        const emptyValue = initialValueRef.current;
        valueRef.current = emptyValue;
        setValue(emptyValue);
        lastSavedSnapshotRef.current = JSON.stringify(emptyValue);
        setLastSavedAt(null);
      }
      setLoadedKey(key);
      setReady(true);
      setStatus('saved');
      setLoadVersion(current => current + 1);
    } catch (loadError) {
      if (generation !== generationRef.current || !mountedRef.current) return;
      setReady(false);
      setLoadedKey(null);
      setStatus('failed');
      lastSavedSnapshotRef.current = null;
      setError(loadError instanceof Error ? loadError.message : 'The saved draft could not be loaded.');
    }
  }, [enabled, key]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      generationRef.current += 1;
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [load]);

  const flush = useCallback(async (nextValue?: T): Promise<boolean> => {
    if (nextValue !== undefined) {
      valueRef.current = nextValue;
      setValue(nextValue);
    }
    if (!enabled || !ready || loadedKey !== key) return false;
    if (timerRef.current) clearTimeout(timerRef.current);
    if (saveInFlightRef.current) {
      flushRequestedRef.current = true;
      const activeSaveSucceeded = await saveInFlightRef.current;
      if (!activeSaveSucceeded) return false;
      return JSON.stringify(valueRef.current) === lastSavedSnapshotRef.current
        ? true
        : flush();
    }
    const snapshot = JSON.stringify(valueRef.current);
    if (snapshot === lastSavedSnapshotRef.current) return true;
    const saveGeneration = generationRef.current;
    setStatus('saving');
    setError('');
    const savePromise = (async () => {
      try {
        const saved = await window.biasharaOne.saveWorkspaceDraft(key, {
          payload: JSON.parse(snapshot) as Record<string, unknown>,
          expectedRevision: revisionRef.current
        });
        if (keyRef.current !== key || generationRef.current !== saveGeneration) return true;
        revisionRef.current = saved.data.revision;
        lastSavedSnapshotRef.current = snapshot;
        if (mountedRef.current) {
          setLastSavedAt(saved.data.updatedAt);
          setStatus('saved');
        }
        return true;
      } catch (saveError) {
        if (keyRef.current !== key || generationRef.current !== saveGeneration) return false;
        const message = saveError instanceof Error ? saveError.message : 'The draft could not be saved.';
        if (mountedRef.current) {
          setError(message);
          setStatus(message.includes('changed in another window') ? 'conflict' : 'failed');
        }
        return false;
      }
    })();
    saveInFlightRef.current = savePromise;
    const saveSucceeded = await savePromise;
    if (saveInFlightRef.current === savePromise) saveInFlightRef.current = null;
    if (keyRef.current !== key || generationRef.current !== saveGeneration) return saveSucceeded;
    const needsAnotherSave = flushRequestedRef.current ||
      JSON.stringify(valueRef.current) !== lastSavedSnapshotRef.current;
    flushRequestedRef.current = false;
    if (saveSucceeded && needsAnotherSave && mountedRef.current) {
      timerRef.current = setTimeout(() => void flush(), 0);
    }
    return saveSucceeded;
  }, [enabled, key, loadedKey, ready]);

  useEffect(() => {
    if (!enabled || !ready || loadedKey !== key) return;
    if (JSON.stringify(value) === lastSavedSnapshotRef.current) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    setStatus('saving');
    timerRef.current = setTimeout(() => void flush(), 500);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [enabled, flush, key, loadedKey, ready, value]);

  const clear = useCallback(async (replacementValue?: T) => {
    if (!enabled) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    if (saveInFlightRef.current && !(await saveInFlightRef.current)) {
      throw new Error('The active draft save failed; it was not cleared.');
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    if (revisionRef.current) {
      await window.biasharaOne.deleteWorkspaceDraft(key, revisionRef.current);
    }
    revisionRef.current = 0;
    if (replacementValue) {
      valueRef.current = replacementValue;
      setValue(replacementValue);
    }
    lastSavedSnapshotRef.current = JSON.stringify(valueRef.current);
    setLastSavedAt(null);
    setError('');
    setStatus('saved');
  }, [enabled, key, loadedKey]);
  const retry = useCallback(() => (
    status === 'failed' && !ready ? load() : flush()
  ), [flush, load, ready, status]);

  return {
    value,
    setValue,
    ready: ready && loadedKey === key,
    loadVersion,
    status,
    lastSavedAt,
    error,
    flush,
    retry,
    reload: load,
    clear
  };
}

export function WorkspaceDraftStatus({
  status,
  lastSavedAt,
  error,
  onRetry,
  onReload
}: {
  status: WorkspaceDraftStatus;
  lastSavedAt: string | null;
  error: string;
  onRetry: () => void;
  onReload: () => void;
}) {
  const savedLabel = lastSavedAt
    ? `Last saved ${new Intl.DateTimeFormat('en-KE', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Africa/Nairobi'
      }).format(new Date(lastSavedAt))}`
    : 'No draft saved yet';

  if (status === 'saving' || status === 'loading') {
    return <p className="draft-save-status" role="status">{status === 'loading' ? 'Recovering draft…' : 'Saving draft…'}</p>;
  }
  if (status === 'saved') {
    return <p className="draft-save-status" role="status">Saved automatically · {savedLabel}</p>;
  }
  return <div className={`draft-save-status ${status}`} role="alert">
    <span>{status === 'conflict' ? 'Draft changed in another window.' : error || 'Draft saving failed.'}</span>
    <button type="button" className="text-button" onClick={status === 'conflict' ? onReload : onRetry}>
      {status === 'conflict' ? 'Reload saved draft' : 'Retry save'}
    </button>
  </div>;
}
