import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const initial = "# Changelog\n\n## 2026-12-19\n\n- **Added** Compare results.\n";
const note = "- **Fixed** Live reconnects after sleep.\n";

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), "bench-notes-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (command, ...args) => spawnSync(command, args, { cwd, encoding: "utf8" });
  function git(...args) {
    const r = run("git", ...args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  function commit(files) {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
    git("add", ".");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  }
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgSign", "false");
  git("config", "core.hooksPath", ".githooks");
  for (const file of [".githooks/pre-push", "scripts/check-changelog.mjs"]) {
    cpSync(new URL("../" + file, import.meta.url), join(cwd, file));
  }
  for (const dir of ["benchmarks", "tests", "public/export"]) mkdirSync(join(cwd, dir), { recursive: true });
  const base = commit({ "CHANGELOG.md": initial, "app.js": "old" });
  const check = (from, to) => run(process.execPath, "scripts/check-changelog.mjs", from, to);
  return { cwd, base, git, commit, check, run };
}

test("direct pushes to main require a committed note across the outgoing range", t => {
  const { cwd, git, commit, run } = repository(t);
  git("init", "--bare", "-q", join(cwd, ".git", "remote"));
  git("remote", "add", "origin", join(cwd, ".git", "remote"));
  git("push", "origin", "main");
  commit({ "app.js": "new" });
  writeFileSync(join(cwd, "CHANGELOG.md"), initial + note);
  const blocked = run("git", "push", "origin", "main");
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /app\.js changed/);
  git("push", "origin", "HEAD:refs/heads/topic");
  const head = commit({ "CHANGELOG.md": initial + note });
  git("push", "origin", "main");
  assert.equal(git("rev-parse", "origin/main"), head);
});

test("exempt files do not hide unreported changes since the last deployment", t => {
  const { base, commit, check } = repository(t);
  const task = commit({ "benchmarks/task.md": "Updated task" });
  const docs = commit({ "README.md": "Docs", "tests/test.js": "test", "public/export/a": "gallery" });
  assert.equal(check(task, docs).status, 0);
  assert.match(check(base, docs).stderr, /benchmarks\/task.md changed/);
  const fixed = commit({ "CHANGELOG.md": initial + note });
  assert.equal(check(base, fixed).status, 0);
});

test("cosmetic edits, duplicates, placeholders and old sections cannot substitute for a new note", t => {
  const { base, commit, check } = repository(t);
  for (const text of [
    initial.replace("Compare", "Review"),
    initial + "- **Changed** Compare results.\n",
    initial + "- **Added** TODO\n",
    initial + "## 2026-12-18\n" + note,
    initial + "## 2026-13-45\n" + note,
    initial + "- **Misc** Changes.\n",
  ]) {
    const head = commit({ "package-lock.json": "updated", "CHANGELOG.md": text });
    assert.notEqual(check(base, head).status, 0);
  }
  const head = commit({ "CHANGELOG.md": initial.replace("## 2026", "## 2026-12-20\n\n" + note + "\n## 2026") });
  assert.equal(check(base, head).status, 0);
});
