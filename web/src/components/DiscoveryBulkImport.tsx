import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ImportPreview, ImportResult } from '../../../shared/discovery-import';
import { discoveryRequest } from '../discovery-api';

const labels = {
  ready: 'Ready to import', already_managed: 'Already managed', ineligible: 'Not eligible',
  imported: 'Imported', failed: 'Failed — can retry',
};

export function DiscoveryBulkImport({ jobId, resourceIds, onResults, onBusy }: {
  jobId: string; resourceIds: number[]; onResults: (rows: ImportResult[]) => void; onBusy: (busy: boolean) => void;
}) {
  const [preview, setPreview] = useState<ImportPreview[]>();
  const [results, setResults] = useState<ImportResult[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `/jobs/${encodeURIComponent(jobId)}/import`;

  async function review(ids: number[]) {
    setBusy(true);
    onBusy(true);
    setError('');
    setPreview(undefined);
    try {
      const response = await discoveryRequest<{ results: ImportPreview[] }>(`${path}/preflight`, AbortSignal.timeout(10_000), { resourceIds: ids });
      setPreview(response.results);
      setResults(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not review the selected services.');
    } finally { setBusy(false); onBusy(false); }
  }

  async function confirm() {
    if (!preview?.some(item => item.outcome === 'ready')) return;
    setBusy(true);
    onBusy(true);
    setError('');
    try {
      const response = await discoveryRequest<{ results: ImportResult[] }>(path, AbortSignal.timeout(20_000), {
        resourceIds: preview.map(item => item.resourceId), confirm: true,
      });
      setResults(response.results);
      setPreview(undefined);
      onResults(response.results);
    } catch (err) {
      setPreview(undefined);
      setError(`${err instanceof Error ? err.message : 'Import request failed.'} Review the selection again to check what reached the catalog.`);
    } finally { setBusy(false); onBusy(false); }
  }

  const ready = preview?.filter(item => item.outcome === 'ready').length ?? 0;
  const failed = results?.filter(item => item.outcome === 'failed').map(item => item.resourceId) ?? [];
  return <div className="discovery-bulk-import">
    {!preview && !results && <button type="button" disabled={busy} onClick={() => void review(resourceIds)}>Review selected services</button>}
    {preview && <>
      <p><strong>Import preview:</strong> {ready} new, {preview.filter(item => item.outcome === 'already_managed').length} already managed, {preview.filter(item => item.outcome === 'ineligible').length} ineligible.</p>
      <p>Import copies display names and notes for new services, but not URLs. Existing catalog entries are unchanged.</p>
      <div className="ssh-validation-controls">
        <button type="button" disabled={busy || !ready} onClick={() => void confirm()}>{busy ? 'Importing…' : 'Confirm bulk import'}</button>
        <button type="button" disabled={busy} onClick={() => setPreview(undefined)}>Back</button>
      </div>
    </>}
    {results && <p role="status"><strong>Import results:</strong> {results.filter(item => item.outcome === 'imported').length} imported.</p>}
    {(preview || results) && <ul>{(preview ?? results)?.map(item => <li key={item.resourceId}>
      {item.name}: {labels[item.outcome]}{item.serviceId && <> · <Link to={`/services/${encodeURIComponent(item.serviceId)}`}>Open managed service</Link></>}
    </li>)}</ul>}
    {failed.length > 0 && <button type="button" disabled={busy} onClick={() => void review(failed)}>Review failed services for retry</button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
