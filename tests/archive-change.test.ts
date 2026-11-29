import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { archiveChange, archivePreview } from "../src/archive-change";
import type { RunOpenSpec } from "../src/source-resolver";

test("archives only the confirmed root and current task count using native validation", async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bb-openspec-archive-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "openspec/changes/example"), { recursive: true });
  const calls: string[][] = [];
  let reportedRoot = root;
  const run: RunOpenSpec = async (args, cwd) => {
    assert.equal(cwd, root);
    calls.push(args);
    if (args[0] === "list") return {
      root: { path: reportedRoot }, changes: [{ name: "example", completedTasks: 1, totalTasks: 2 }],
    };
    return { root: { path: reportedRoot }, archive: {
      change: "example", archivedAs: "2026-11-29-example", path: path.join(root, "openspec/changes/archive/2026-11-29-example"),
    } };
  };
  assert.deepEqual(await archivePreview(root, "example", run), { pending: 1 });
  await assert.rejects(archiveChange(root, "example", 0, run), /unchecked tasks changed/);
  reportedRoot = path.join(root, "other");
  await assert.rejects(archiveChange(root, "example", 1, run), /differs from the selected planning checkout/);
  assert.ok(calls.every(([command]) => command === "list"));
  reportedRoot = root;
  assert.deepEqual(await archiveChange(root, "example", 1, run), { changeId: "archive/2026-11-29-example", warnings: [] });
  assert.deepEqual(calls.at(-1), ["archive", "example", "--json", "--yes"]);
});
