// Administration use cases: application settings and user roles.

import { badRequest, notFound } from '../../utils/errors.js';
import { normalizeWeights } from '../scoring/index.js';

export function createSettingsService({ store, audit }) {
  return {
    get: () => store.getSettings(),

    async update(input, user) {
      const settings = { ...input, scoring: { ...input.scoring, weights: normalizeWeights(input.scoring.weights) } };
      const saved = await store.saveSettings(settings, user.id);
      await audit.record(user.id, 'settings.updated', { entityType: 'app_settings', entityId: '1' });
      return saved;
    },
  };
}

export function createUserService({ store, audit }) {
  return {
    list: () => store.listProfiles(),

    async setRole(id, role, actor) {
      // Prevents an admin from locking themselves out (or silently escalating via another path).
      if (id === actor.id) throw badRequest('You cannot change your own role');
      const row = await store.updateProfileRole(id, role);
      if (!row) throw notFound('User not found');
      await audit.record(actor.id, 'user.role_changed', { entityType: 'profile', entityId: id, metadata: { role } });
      return row;
    },
  };
}
