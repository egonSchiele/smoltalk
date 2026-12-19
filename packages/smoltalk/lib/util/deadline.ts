import { SmolTimeoutError } from "../smolError.js";

/** One call's time limit, and the signal that ends the call at it. */
export type Deadline = {
  /** Fires when the caller aborts or the time is up. */
  signal: AbortSignal | undefined;
  /** The error for a call this deadline ended, or undefined when it did not. */
  error: () => SmolTimeoutError | undefined;
};

/** A deadline `timeoutMs` from now, next to the caller's own signal. With no
 *  `timeoutMs` it is only the caller's signal. */
export function startDeadline(
  timeoutMs: number | undefined,
  callerSignal: AbortSignal | undefined,
): Deadline {
  if (timeoutMs === undefined) {
    return { signal: callerSignal, error: () => undefined };
  }
  const timer = AbortSignal.timeout(timeoutMs);
  return {
    signal: callerSignal ? AbortSignal.any([callerSignal, timer]) : timer,
    error: () =>
      timer.aborted && !callerSignal?.aborted
        ? new SmolTimeoutError(`Request timed out after ${timeoutMs}ms.`)
        : undefined,
  };
}
