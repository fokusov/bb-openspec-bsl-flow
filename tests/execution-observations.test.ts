import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readExecutionObservations, readVerificationDecision, resolveExecutionArtifact } from "../src/execution-observations";

const change = "sample";
const plan = "schema_version: 1\ntasks:\n  - {id: T-001, goal: Check, depends_on: [], verify: [V-001]}\n";
const report = (verdict: string, revision: string) => `# Verification\n\n**${verdict}.** Revision \`${revision}\`.\n`;
const blocked = { schema_version: 1, id: "T-001", status: "blocked", reason: "Expect 4, actual 3" };

async function write(root: string, name: string, value: string | object) {
  const file = path.join(root, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof value === "string" ? value : JSON.stringify(value));
}

test("uses a revision-bound report decision and rejects mentions in prose", () => {
  const sha = "a".repeat(40);
  assert.deepEqual(readVerificationDecision(report("FAIL", sha)), { verdict: "FAIL", revision: sha });
  assert.equal(readVerificationDecision(`# Verification\n\nNotes about PASS\n\n${report("PASS", sha)}`), null);
  assert.deepEqual(readVerificationDecision(report("PASS", "abcd")), { verdict: "PASS", revision: null });
  assert.equal(readVerificationDecision(report("PASSED", sha)), null);
});

test("reads explicit report verdicts separately from check rows and baseline revisions", () => {
  const sha = "a".repeat(40);
  const pilot = `# 1c-verify: «КонвертерМинут» (S)
| Стартовая ревизия | \`${sha}\` |
| Штатный статический гейт | \`PASS\`, код выхода 0 |
## Вердикт

\`PASS_WITH_LIMITATIONS\` — все требования постановки подтверждены фактическим GUI-прогоном.
## Замечание о целостности протокола
До исправления результат считался BLOCKED.`;
  assert.deepEqual(readVerificationDecision(pilot), { verdict: "PASS_WITH_LIMITATIONS", revision: null });
  assert.deepEqual(readVerificationDecision("# Протокол\n\nВводная.\n\n**Техническая приёмка — `PASS_WITH_LIMITATIONS`.**"), {
    verdict: "PASS_WITH_LIMITATIONS", revision: null,
  });
  assert.deepEqual(readVerificationDecision(`# Report\n\n## Verdict\n\n` +
    `**Verdict:** \`FAIL\`\n\nVerified revision: \`${sha}\`.`), { verdict: "FAIL", revision: sha });
  assert.equal(readVerificationDecision("## Checks\n\n- Static gate: PASS\n| Overall | PASS |"), null);
  assert.equal(readVerificationDecision("~~~md\n## Вердикт\n`PASS`\n~~~"), null);
  assert.equal(readVerificationDecision("Экспорт отчёта\n    **Вердикт:** `PASS`"), null);
  assert.equal(readVerificationDecision("## Вердикт\n`PASS`\n\n**Вердикт:** `FAIL`"), null);
});

test("reads real evidence and scopes verdicts to a clean matching revision", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "openspec-observations-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=OpenSpec Test", "-c", "user.email=test@example.invalid", ...args],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
    git("init");
    await write(root, "source.txt", "baseline");
    git("add", "source.txt");
    git("-c", "commit.gpgsign=false", "commit", "-m", "baseline");
    const current = git("rev-parse", "HEAD");
    const local = path.join(root, "openspec/changes", change);
    await write(local, "execution.yaml", plan);
    await write(local, "evidence/T-001.json", blocked);
    await write(local, "verification.md", report("FAIL", current));
    const result = await readExecutionObservations(root, root, change);
    assert.equal(result?.evidence[0]?.reason, blocked.reason);
    assert.equal(result?.verification?.state, "current");
    assert.equal(result?.verification?.verdict, "FAIL");
    await write(local, "verification.md", `# Verification\n\n## Verdict\n\n` +
      `\`PASS_WITH_LIMITATIONS\` — fixture verified.\n\nBaseline revision: \`${current}\`.`);
    const legacy = await readExecutionObservations(root, root, change);
    assert.equal(legacy?.verification?.verdict, "PASS_WITH_LIMITATIONS");
    assert.equal(legacy?.verification?.state, "revision-missing");
    await write(local, "state.json", { schema_version: 1, source: "evidence", tasks: { "T-001": { status: "done", reason: "" } } });
    await write(local, "verification.md", report("PASS", current));
    assert.equal((await readExecutionObservations(root, root, change))?.evidenceConflict, true);
    assert.equal((await readExecutionObservations(root, root, change))?.verification?.verdict, "PASS");
    await write(root, "source.txt", "changed");
    assert.equal((await readExecutionObservations(root, root, change))?.verification?.state, "stale");
    git("add", "source.txt");
    git("-c", "commit.gpgsign=false", "commit", "-m", "new revision");
    assert.equal((await readExecutionObservations(root, root, change))?.verification?.state, "stale");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps a shared plan and per-store observations separate across worktrees", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "openspec-observations-scope-"));
  try {
    const shared = path.join(root, "shared");
    const a = path.join(root, "a");
    const b = path.join(root, "b");
    const runtime = ".bsl-flow/openspec-stores/shared/changes/sample";
    await write(shared, "openspec/changes/sample/execution.yaml", plan);
    await write(shared, "openspec/changes/sample/evidence/T-001.json", { ...blocked, reason: "shared" });
    await write(a, `${runtime}/evidence/T-001.json`, blocked);
    await mkdir(b);
    assert.equal((await readExecutionObservations(shared, a, change, "shared"))?.evidence[0]?.reason, blocked.reason);
    const artifact = { kind: "evidence", nodeId: "T-001" } as const;
    assert.ok(await resolveExecutionArtifact(shared, a, change, "shared", artifact));
    assert.equal(await resolveExecutionArtifact(shared, b, change, "shared", artifact), null);
    assert.deepEqual((await readExecutionObservations(shared, a, change, "other"))?.evidence, []);
    const alias = path.join(a, ".bsl-flow/openspec-stores/other/changes/sample");
    await mkdir(path.dirname(alias), { recursive: true });
    await symlink(path.join(a, runtime), alias, "junction");
    assert.deepEqual((await readExecutionObservations(shared, a, change, "other"))?.evidence, []);
    assert.deepEqual((await readExecutionObservations(shared, b, change, "shared"))?.evidence, []);
    const junction = path.join(b, ".bsl-flow/openspec-stores/shared");
    await mkdir(path.dirname(junction), { recursive: true });
    await symlink(path.join(a, ".bsl-flow/openspec-stores/shared"), junction, "junction");
    assert.deepEqual((await readExecutionObservations(shared, b, change, "shared"))?.evidence, []);
    assert.equal(await resolveExecutionArtifact(shared, b, change, "shared", artifact), null);
    await write(a, "bsl-flow.yaml", "workflow:\n  enabled: false\n");
    assert.equal(await readExecutionObservations(shared, a, change, "shared"), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
