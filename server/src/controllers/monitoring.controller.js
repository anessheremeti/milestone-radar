import { prefersWait, sendRun } from './discovery.controller.js';

export function createMonitoringController({ monitoring }) {
  return {
    list: async (_req, res) => res.json(await monitoring.list()),
    create: async (req, res) => res.status(201).json(await monitoring.create(req.valid.body, req.user)),
    update: async (req, res) => res.json(await monitoring.update(req.params.id, req.valid.body, req.user)),
    remove: async (req, res) => {
      await monitoring.remove(req.params.id, req.user);
      res.status(204).end();
    },
    runNow: async (req, res) => sendRun(res, await monitoring.runNow(req.params.id, req.user, { wait: prefersWait(req) })),
  };
}
