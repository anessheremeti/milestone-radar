// Discovery runs + search history + saved search configurations.
//
// Runs are ASYNCHRONOUS by default: POST returns 202 Accepted with the "running" session and a
// Location header; clients poll GET /discovery/runs/:id (counts.progress shows the phase).
// Clients that want the old blocking behaviour send `Prefer: wait` (RFC 7240) — used by scripts/tests.

export const prefersWait = (req) => /(^|[\s,;])wait\b/i.test(req.get('prefer') || '');

/** Sends a run result: 202 while running, 201 when finished, 502 when an upstream dependency failed. */
export function sendRun(res, session) {
  if (session.status === 'running') {
    res.status(202).location(`/api/discovery/runs/${session.id}`).json(session);
  } else {
    res.status(session.status === 'failed' ? 502 : 201).json(session);
  }
}

export function createDiscoveryController({ discovery, searchConfigs }) {
  return {
    run: async (req, res) => sendRun(res, await discovery.runManual(req.valid.body, req.user, { wait: prefersWait(req) })),
    listRuns: async (_req, res) => res.json({ items: await discovery.listSessions() }),
    getRun: async (req, res) => res.json(await discovery.getSession(req.params.id)),
    deleteRun: async (req, res) => {
      await discovery.deleteSession(req.params.id, req.user);
      res.status(204).end();
    },
    clearRuns: async (req, res) => res.json(await discovery.clearSessions(req.user)),

    listConfigs: async (_req, res) => res.json({ items: await searchConfigs.list() }),
    createConfig: async (req, res) => res.status(201).json(await searchConfigs.create(req.valid.body, req.user)),
    deleteConfig: async (req, res) => {
      await searchConfigs.remove(req.params.id, req.user);
      res.status(204).end();
    },
  };
}
