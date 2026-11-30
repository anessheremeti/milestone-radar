// Saved search configurations.

import { conflict, notFound } from '../../utils/errors.js';

export function createSearchConfigService({ store, audit }) {
  return {
    list: () => store.listSearchConfigs(),

    async create(input, user) {
      const row = await store.createSearchConfig({ ...input, since: input.since || null, until: input.until || null, created_by: user.id });
      await audit.record(user.id, 'search_config.created', { entityType: 'search_config', entityId: row.id });
      return row;
    },

    /** A configuration that drives a monitoring schedule cannot be deleted (schedules would break silently). */
    async remove(id, user) {
      const used = await store.countSchedulesForConfig(id);
      if (used > 0) {
        throw conflict(`This configuration is used by ${used} monitoring schedule${used > 1 ? 's' : ''}. Delete or change ${used > 1 ? 'them' : 'it'} first.`);
      }
      if (!(await store.deleteSearchConfig(id))) throw notFound('Saved configuration not found');
      await audit.record(user.id, 'search_config.deleted', { entityType: 'search_config', entityId: id });
    },
  };
}
