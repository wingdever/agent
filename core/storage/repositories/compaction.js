"use strict";

// Compaction repository: anchors over the message chain. The summary never
// enters the chain; an anchor records the last message it covers.
class CompactionRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  addAnchor(p) {
    return this.store.repos.conversation.addCompactionAnchor(p);
  }

  listAnchors(p) {
    return this.store.repos.conversation.listCompactionAnchors(p);
  }

  listCompactions(p) {
    return this.store.repos.conversation.listCompactionRecords(p);
  }
}

export { CompactionRepository };
export default { CompactionRepository };
