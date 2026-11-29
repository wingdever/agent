"use strict";

// Workspace repository: workspace rows and their session cascade. Sessions
// themselves belong to the conversation repository.
class WorkspaceRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  listWorkspaces() { return this.store._list("workspaces", {}, "updated_at DESC"); }

  getWorkspace({ id }) { return this.store._get("workspaces", id); }

  createWorkspace(data) { return this.store._create("workspaces", data, ["folder_path", "folder_name"]); }

  updateWorkspace({ id, ...d }) { return this.store._update("workspaces", id, d, ["folder_path", "folder_name"]); }

  async deleteWorkspace({ id }) {
    const sessions = await this.store._list("sessions", { workspace_id: id });
    for (const s of sessions) await this.store.deleteSession({ id: s.id, hard: true });
    return this.store._delete("workspaces", id);
  }
}

export { WorkspaceRepository };
export default { WorkspaceRepository };
