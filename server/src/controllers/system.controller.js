export function createSystemController({ system }) {
  return {
    health: (_req, res) => res.json({ ok: true }),
    overview: async (_req, res) => res.json(await system.overview()),
    analytics: async (req, res) => res.json(await system.analytics(req.valid.query)),
    integrations: (_req, res) => res.json(system.integrations()),
  };
}
