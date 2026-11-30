// Small HTTP building blocks shared by every route module.

import { parseBody } from '../validators/requests.js';

/** Express 4 does not forward rejected promises to the error handler; this does. */
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Validates request parts with zod schemas BEFORE the controller runs.
 * The parsed (typed, defaulted, stripped) values are exposed as `req.valid.body` / `req.valid.query` / `req.valid.params`.
 * Controllers never read raw `req.body` / `req.query`.
 *
 *   router.post('/', validate({ body: SearchConfigSchema }), asyncHandler(c.create))
 */
export const validate = (schemas) => (req, _res, next) => {
  try {
    req.valid = {};
    for (const [part, schema] of Object.entries(schemas)) req.valid[part] = parseBody(schema, req[part]);
    next();
  } catch (err) {
    next(err);
  }
};
