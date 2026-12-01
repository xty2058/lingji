import type { ServerResponse } from 'node:http';
import type { Kind, VersionRegistry } from './registry.ts';

export function trackDownload(metrics: VersionRegistry, res: ServerResponse, visitorId: string, kind: Kind, taskId: string, detail: string, index?: number) {
  const version = metrics.lookup({ visitorId, kind, taskId, index });
  if (!version) return;
  res.once('finish', () => {
    if (res.statusCode === 200) {
      metrics.record({ at: new Date().toISOString(), visitorId, versionId: version.versionId, event: 'export', detail });
    }
  });
}
