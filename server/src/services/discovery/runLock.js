// One discovery run at a time per server process — shared by manual runs and the scheduler.
// Overlapping runs would compete for the same posts and the same third-party rate limits.
// (Across several server instances, schedules are additionally protected by claimSchedule().)

export const RUN_IN_PROGRESS_MESSAGE = 'A discovery run is already in progress. Wait for it to finish.';

export function createRunLock() {
  let holder = null;
  return {
    /** Id of the session the current holder is running (set once the session row exists). */
    sessionId: null,
    get busy() {
      return holder !== null;
    },
    get holder() {
      return holder;
    },
    tryAcquire(label) {
      if (holder) return false;
      holder = label;
      this.sessionId = null;
      return true;
    },
    release() {
      holder = null;
      this.sessionId = null;
    },
  };
}
