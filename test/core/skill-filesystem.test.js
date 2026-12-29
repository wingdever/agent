"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import filesystem from "../../core/skills/filesystem.js";
const { createFileSystemProvider } = filesystem;

test("discovery follows symlinked skill bundles in the commons skills root", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skill-links-"));
  try {
    const skills = path.join(dir, "skills");
    const real = path.join(dir, "real");
    fs.mkdirSync(skills, { recursive: true });
    fs.mkdirSync(path.join(real, "kb-tree-core"), { recursive: true });
    fs.writeFileSync(
      path.join(real, "kb-tree-core", "SKILL.md"),
      "---\nname: kb-tree-core\ndescription: Core rules.\n---\n\nBody.\n"
    );
    fs.symlinkSync(path.join(real, "kb-tree-core"), path.join(skills, "kb-tree-core"), "dir");

    const provider = createFileSystemProvider({ includeDefaultRoots: false, customSkillDirs: [skills] });
    const found = await provider.list({});
    assert.equal(found.length, 1);
    assert.equal(found[0].name, "kb-tree-core");
    const full = await provider.get(found[0], {});
    assert.match(full.content, /Body\./);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
