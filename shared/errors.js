// Error type shared by the server and the browser demo mode.
export class AppError extends Error {
  /**
   * @param {number} status HTTP status to return
   * @param {string} code   stable machine-readable code
   * @param {string} message message safe to show to the user
   * @param {object} [details]
   */
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message, details) => new AppError(400, 'BAD_REQUEST', message, details);
export const notFound = (message = 'Not found') => new AppError(404, 'NOT_FOUND', message);
export const conflict = (message) => new AppError(409, 'CONFLICT', message);
export const notImplemented = (message) => new AppError(501, 'NOT_IMPLEMENTED', message);
export const unauthorized = (message = 'Sign in to continue') => new AppError(401, 'UNAUTHORIZED', message);
