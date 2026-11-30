// Read-only system views: overview statistics and integration status (no secrets).

import { publicConfigView } from '../../config/index.js';
import { serverTimeZone } from '../../utils/time.js';
import { loadAnalytics } from '../analytics/index.js';

export function createSystemService({ config, store, provider, classifier }) {
  return {
    async overview() {
      return { stats: await store.getOverviewStats(), dataMode: config.dataMode, source: provider.id, isSynthetic: provider.isSynthetic };
    },
    /** Trends over time and per-phrase statistics (see services/analytics). */
    analytics({ interval, days, tz }) {
      return loadAnalytics(store, { interval, days, tz: tz || serverTimeZone() });
    },
    integrations() {
      return {
        ...publicConfigView(config),
        sourceProvider: { id: provider.id, label: provider.label, isSynthetic: provider.isSynthetic },
        classifier: classifier.id,
      };
    },
  };
}
