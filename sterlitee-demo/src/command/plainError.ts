// The server's own sentence when it sent one; never a code word such as "internal".
export function plainError(failure: unknown, fallback: string): string {
  const { message, code } = failure as { message?: string; code?: string }
  return message && code !== 'functions/internal' && code !== 'functions/unavailable' ? message : fallback
}
