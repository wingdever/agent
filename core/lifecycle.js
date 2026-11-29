"use strict";

// Process-level lifecycle registry. Services register the cleanup they own in
// construction order; dispose runs in reverse order so dependents stop before
// the services they use. This is the single owner of core shutdown; the
// launcher must not know individual service methods (docs/history/architecture-review.md F3).

class Lifecycle {
  constructor({ logger = console } = {}) {
    this.logger = logger;
    this.items = [];
    this.disposed = false;
  }

  add(name, dispose) {
    if (typeof name !== "string" || !name) throw new Error("lifecycle: name is required");
    if (typeof dispose !== "function") throw new Error(`lifecycle: ${name} dispose must be a function`);
    if (this.disposed) throw new Error(`lifecycle: cannot add ${name} after dispose`);
    this.items.push({ name, dispose });
    return this;
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const errors = [];
    for (const item of [...this.items].reverse()) {
      try {
        await item.dispose();
      } catch (error) {
        errors.push({ name: item.name, error });
        try {
          this.logger?.error?.(`[lifecycle] ${item.name} dispose failed:`, error);
        } catch (_) { /* logging never breaks shutdown */ }
      }
    }
    if (errors.length) {
      const message = errors.map((entry) => `${entry.name}: ${(entry.error && entry.error.message) || entry.error}`).join("; ");
      throw new Error(`lifecycle dispose failed: ${message}`);
    }
  }
}

export { Lifecycle };
export default Lifecycle;
