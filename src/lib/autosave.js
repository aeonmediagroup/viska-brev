/** Serial save queue that merges every rapid form change before persistence. */
export function createAutosave(save, initial = {}) {
  let state = { ...initial }; let pending = null; let running = Promise.resolve();
  return {
    update(patch) { state = { ...state, ...patch }; pending = state; return state; },
    async flush() { const snapshot = pending; if (!snapshot) return state; pending = null; running = running.then(() => save(snapshot)); await running; return pending ? this.flush() : state; },
    getState: () => state
  };
}
