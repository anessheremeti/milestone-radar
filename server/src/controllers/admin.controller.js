// Settings, users, privacy tools and the audit log.

export function createAdminController({ settings, users, privacy }) {
  return {
    getSettings: async (_req, res) => res.json(await settings.get()),
    updateSettings: async (req, res) => res.json(await settings.update(req.valid.body, req.user)),

    listUsers: async (_req, res) => res.json({ items: await users.list() }),
    setRole: async (req, res) => res.json(await users.setRole(req.params.id, req.valid.body.role, req.user)),

    erasure: async (req, res) => res.json(await privacy.erase(req.valid.body.reference, req.user)),
    purge: async (req, res) => res.json(await privacy.purge(req.user)),
    audit: async (_req, res) => res.json({ items: await privacy.auditLog() }),
  };
}
