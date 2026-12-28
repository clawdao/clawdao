/**
 * Deterministic stagger for cron jobs (U2).
 *
 * Given a max stagger window (ms) and a job ID, produces a deterministic
 * offset in [0, staggerMs) so that jobs starting at the same wall-clock
 * time are spread out, reducing thundering-herd effects.
 *
 * Uses the DJB2 string hash (Bernstein hash) for its speed and decent
 * distribution.
 */

/**
 * Return a deterministic offset (0 <= result < staggerMs) for a given job ID.
 *
 * @param staggerMs  The stagger window in milliseconds.  Must be > 0.
 * @param jobId      The unique job identifier used as entropy source.
 */
export function deterministicStagger(staggerMs: number, jobId: string): number {
  if (staggerMs <= 0) return 0;
  const hash = djb2(jobId);
  return hash % staggerMs;
}

/**
 * DJB2 (Bernstein) hash — fast, reasonably well-distributed for strings.
 *
 * h = 5381
 * h = (h * 33) ^ char
 */
function djb2(s: string): number {
  // Use unsigned 32-bit arithmetic for predictability.
  let hash = 5381;
  for (let i = 0; i < s.length; i++) {
    hash = ((hash << 5) + hash + s.charCodeAt(i)) | 0; // | 0 truncates to 32-bit
  }
  // Ensure non-negative modulo for staggerMs
  return hash >>> 0; // convert to unsigned
}
