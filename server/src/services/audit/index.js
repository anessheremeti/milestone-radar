// Audit trail. Metadata is passed through the logger's redactor so content can never be recorded.

import { logger, redact } from '../../utils/logger.js';

export function createAuditService(store) {
  return {
    async record(actorId, action, { entityType = null, entityId = null, metadata = {} } = {}) {
      try {
        await store.addAuditEvent({
          actor_id: actorId || null,
          action,
          entity_type: entityType,
          entity_id: entityId ? String(entityId) : null,
          metadata: redact(metadata),
        });
      } catch (err) {
        // Audit failures are logged loudly but do not leak details to clients.
        logger.error('audit_write_failed', { action, error: err.message });
      }
    },
  };
}
