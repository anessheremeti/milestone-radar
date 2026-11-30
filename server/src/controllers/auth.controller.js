// HTTP adapters for authentication. Business rules live in services/auth.

export function createAuthController({ auth }) {
  return {
    config: (_req, res) => res.json(auth.publicConfig()),
    login: async (req, res) => res.json(await auth.login(req.valid.body)),
    refresh: async (req, res) => res.json(await auth.refresh(String(req.body?.refresh_token || ''))),
    me: (req, res) => res.json({ user: req.user }),
  };
}
