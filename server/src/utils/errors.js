export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (msg, details) => new AppError(400, 'bad_request', msg, details);
export const unauthorized = (msg = 'Authentication required') => new AppError(401, 'unauthorized', msg);
export const forbidden = (msg = 'Insufficient permissions') => new AppError(403, 'forbidden', msg);
export const notFound = (msg = 'Not found') => new AppError(404, 'not_found', msg);
export const conflict = (msg, details) => new AppError(409, 'conflict', msg, details);
export const tooManyRequests = (msg, details) => new AppError(429, 'too_many_requests', msg, details);
export const badGateway = (msg, details) => new AppError(502, 'bad_gateway', msg, details);
export const serviceUnavailable = (msg, details) => new AppError(503, 'service_unavailable', msg, details);
