import { ApiError } from '../../api/client';

/** The server's own sentence when it wrote one (safe to show), else ours. */
export function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError && typeof error.detail === 'string' ? error.detail : fallback;
}
