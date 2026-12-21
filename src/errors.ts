export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const errors = {
  unauthorized: (m = 'Missing or invalid token') => new AppError(401, 'UNAUTHORIZED', m),
  forbidden: (m = 'Role not allowed for this action') => new AppError(403, 'FORBIDDEN', m),
  notFound: (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`),
  conflict: (code: string, m: string) => new AppError(409, code, m),
  validation: (m: string, details?: unknown) => new AppError(400, 'VALIDATION_ERROR', m, details),
};