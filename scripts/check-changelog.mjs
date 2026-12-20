import { execFileSync } from "node:child_process";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const changelog = "CHANGELOG.md";

function exempt(path) {
  // Markdown in benchmarks contains executable prompts and grading instructions.
  return /^(?:docs|internal-docs|test|tests|public\/export)\//.test(path)
    || /^(?:playwright|vitest)\.config\.ts$/.test(path)
    || (path.endsWith(".md") && !path.startsWith("benchmarks/"))
    || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);
}

function notes(ref, validate = false) {
  const entries = [];
  let date;
  let newest;
  if (!ref || !git("ls-tree", ref, "--", changelog)) return entries;
  for (const line of git("show", `${ref}:${changelog}`).split(/\r?\n/)) {
    if (validate && line.startsWith("## ")) {
      const next = /^## (\d{4}-\d{2}-\d{2})$/.exec(line)?.[1];
      const time = Date.parse(next);
      if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== next || (date && next >= date)) {
        throw new Error("Use unique ## YYYY-MM-DD headings in CHANGELOG.md, newest first.");
      }
      date = next;
      newest ??= date;
      continue;
    }
    const match = /^- \*\*(Added|Changed|Fixed|Removed|Security)\*\* (.+)$/.exec(line);
    if (!line.trim() || line === "# Changelog") continue;
    if (validate && (!date || !match)) throw new Error("Use a dated bullet such as - **Fixed** Live reconnects after sleep.");
    // A pushed formatting mistake must not prevent its own correction.
    if (!match) continue;
    const text = match[2].replace(/ \[(Changes|History)\]\(.+\)$/, "").trim().toLowerCase();
    if (!/[a-z0-9]/.test(text) || /^(todo|tbd|placeholder)\b/.test(text)) {
      if (!validate) continue;
      throw new Error("Replace the placeholder with a short changelog entry.");
    }
    entries.push({ text, latest: date === newest });
  }
  return entries;
}

function check(base, head) {
  if (![base, head].every(id => /^[0-9a-f]{40}$/.test(id))) {
    throw new Error("Expected base and head commit SHAs. Fetch origin/main if the base is missing.");
  }
  // A new remote branch has an all-zero base.
  const initial = /^0+$/.test(base);
  const paths = initial ? git("ls-tree", "-rz", "--name-only", head)
    : git("diff", "--no-renames", "--name-only", "-z", base, head);
  const changed = paths.split("\0").filter(Boolean);
  const product = changed.find(path => !exempt(path));
  if (!product && !changed.includes(changelog)) return;

  const after = notes(head, true);
  if (!after.length) throw new Error("Keep CHANGELOG.md with at least one dated entry.");
  if (!product) return;

  const before = notes(initial ? null : base);
  const old = new Set(before.map(n => n.text));
  if (new Set(after.map(n => n.text)).size <= old.size || !after.some(n => n.latest && !old.has(n.text))) {
    throw new Error(`${product} changed. Add a new bullet under the latest ## YYYY-MM-DD in CHANGELOG.md.\nUse - **Added**, **Changed**, **Fixed**, **Removed** or **Security** followed by a short sentence. Commit the note and push again.`);
  }
}

try {
  check(...process.argv.slice(2));
} catch (error) {
  console.error("Changelog check failed.", error.message);
  process.exitCode = 1;
}
