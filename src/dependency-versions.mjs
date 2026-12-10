import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { BenchError, errorMessage } from "./errors.mjs";

// Bench ships as a git checkout, so its dependencies are installed from
// package.json rather than resolved from the user's global Pi installation.
// A stale pin silently changes what Bench can see: pinning the Pi SDK at 1.1.0
// hides every model added to later catalogs (Gemini 4, for example). This
// module compares the declared pin, the installed tree, and the registry so
// both `bench update` and the startup notice can report that drift.
export const DEPENDENCY_CHECK_TTL_MS = 24 * 60 * 60 * 1_000;
export const DEPENDENCY_CHECK_TIMEOUT_MS = 1_500;

const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const CHECK_FILE = join(".bench-runtime", "dependency-check.json");
const CHECK_SCHEMA_VERSION = 2;

export function dependencyRegistry(env = process.env) {
  return (env.npm_config_registry ?? DEFAULT_REGISTRY).replace(/\/+$/, "");
}

function parseVersion(value, context) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value).trim());
  if (!match) {
    throw new BenchError(`Unsupported version "${value}"${context ? ` for ${context}` : ""}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

function compareTuples(left, right) {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

// Numeric comparison; a prerelease sorts below its release, as semver requires.
// Returns -1, 0, or 1 so callers can compare without knowing the distance.
export function compareVersions(left, right) {
  const leftVersion = parseVersion(left);
  const rightVersion = parseVersion(right);
  const tuple = Math.sign(compareTuples(leftVersion, rightVersion));
  if (tuple !== 0) return tuple;
  if (leftVersion.prerelease === rightVersion.prerelease) return 0;
  if (leftVersion.prerelease === null) return 1;
  if (rightVersion.prerelease === null) return -1;
  return Math.sign(leftVersion.prerelease.localeCompare(rightVersion.prerelease));
}

// Only the range forms this repository declares are understood: an exact
// version or a caret range. Anything else is reported instead of guessed, so a
// new form can never silently pass as up to date.
export function satisfiesRange(version, range, name) {
  const spec = String(range).trim();
  const context = name ? ` "${name}"` : "";
  if (spec === "*" || spec === "latest") return true;

  if (spec.startsWith("^")) {
    const base = parseVersion(spec.slice(1), `${name ?? "dependency"}`);
    const candidate = parseVersion(version, `${name ?? "dependency"}`);
    if (compareTuples(candidate, base) < 0) return false;
    if (base.major > 0) return candidate.major === base.major;
    if (base.minor > 0) return candidate.major === 0 && candidate.minor === base.minor;
    return candidate.major === 0 && candidate.minor === 0 && candidate.patch === base.patch;
  }

  if (/^\d/.test(spec)) return compareVersions(version, spec) === 0;

  throw new BenchError(`Unsupported dependency range "${range}"${context}`);
}

export async function readDeclaredDependencies(rootDir, manifestPath = resolve(rootDir, "package.json")) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    throw new BenchError(`Could not read ${manifestPath}: ${errorMessage(error)}`);
  }
  const dependencies = manifest.dependencies ?? {};
  return Object.entries(dependencies).map(([name, range]) => ({ name, range: String(range) }));
}

export async function readInstalledVersion(rootDir, name) {
  try {
    const manifest = JSON.parse(await readFile(join(rootDir, "node_modules", name, "package.json"), "utf8"));
    return typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    return null;
  }
}

export async function fetchPackument(name, options = {}) {
  const {
    registry = dependencyRegistry(),
    fetchImpl = fetch,
    timeoutMs = DEPENDENCY_CHECK_TIMEOUT_MS,
  } = options;
  const url = `${registry}/${name.replace("/", "%2F")}`;
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new BenchError(`Could not reach the npm registry for ${name}: ${errorMessage(error)}`);
  }
  if (!response.ok) {
    throw new BenchError(`npm registry returned HTTP ${response.status} for ${name}`);
  }
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw new BenchError(`npm registry returned unreadable JSON for ${name}: ${errorMessage(error)}`);
  }
  const latest = payload?.["dist-tags"]?.latest;
  if (typeof latest !== "string") {
    throw new BenchError(`npm registry returned no latest version for ${name}`);
  }
  const versions = Object.keys(payload.versions ?? {}).filter((version) => !version.includes("-"));
  return { latest, versions };
}

// An exact pin is a deliberate choice about one version, so it moves to the
// registry's latest and may cross a major. A range states which majors the
// project supports, so it moves only within that range; jumping a caret past
// its own constraint breaks peer requirements instead of updating anything.
export function targetVersion(range, packument) {
  const spec = String(range).trim();
  if (/^\d/.test(spec)) return packument.latest;
  const candidates = packument.versions.filter((version) => satisfiesRange(version, spec));
  if (candidates.length === 0) return packument.latest;
  return candidates.reduce((highest, version) => (
    compareVersions(version, highest) > 0 ? version : highest
  ));
}

async function dependencyRow(dependency, options) {
  const installed = await readInstalledVersion(options.rootDir, dependency.name);
  const packument = await options.packument(dependency.name);
  const latest = packument.latest;
  const target = targetVersion(dependency.range, packument);
  if (!installed) {
    return { ...dependency, installed, latest, target, status: "missing" };
  }
  if (!satisfiesRange(installed, dependency.range, dependency.name)) {
    return { ...dependency, installed, latest, target, status: "unsatisfied" };
  }
  const status = compareVersions(target, installed) > 0 ? "behind" : "current";
  return { ...dependency, installed, latest, target, status };
}

export async function checkDependencies(options = {}) {
  const {
    rootDir = process.cwd(),
    dependencies,
    packument = (name) => fetchPackument(name, options),
  } = options;
  const declared = dependencies ?? await readDeclaredDependencies(rootDir);
  const packuments = new Map(
    await Promise.all(declared.map(async ({ name }) => [name, await packument(name)])),
  );
  return Promise.all(declared.map((dependency) => dependencyRow(dependency, {
    rootDir,
    packument: async (name) => packuments.get(name),
  })));
}

export function outdatedRows(rows) {
  return rows.filter((row) => row.status !== "current");
}

export function dependencySummary(rows) {
  const outdated = outdatedRows(rows);
  if (outdated.length === 0) return "All declared dependencies are current.";
  return `${outdated.length} of ${rows.length} declared dependenc${rows.length === 1 ? "y is" : "ies are"} out of date.`;
}

export function dependencyTableLines(rows) {
  const widths = {
    name: Math.max(10, ...rows.map((row) => row.name.length)),
    installed: Math.max(9, ...rows.map((row) => (row.installed ?? "missing").length)),
    latest: Math.max(6, ...rows.map((row) => row.latest.length)),
    target: Math.max(6, ...rows.map((row) => row.target.length)),
    declared: Math.max(8, ...rows.map((row) => row.range.length)),
  };
  const header = [
    "NAME".padEnd(widths.name),
    "DECLARED".padEnd(widths.declared),
    "INSTALLED".padEnd(widths.installed),
    "LATEST".padEnd(widths.latest),
    "TARGET".padEnd(widths.target),
    "STATUS",
  ].join("  ");
  return [
    header,
    ...rows.map((row) => [
      row.name.padEnd(widths.name),
      row.range.padEnd(widths.declared),
      (row.installed ?? "missing").padEnd(widths.installed),
      row.latest.padEnd(widths.latest),
      row.target.padEnd(widths.target),
      row.status,
    ].join("  ")),
  ];
}

function checkPath(rootDir) {
  return resolve(rootDir, CHECK_FILE);
}

export async function readCachedDependencyCheck(rootDir, options = {}) {
  const { ttlMs = DEPENDENCY_CHECK_TTL_MS, now = Date.now() } = options;
  let cached;
  try {
    cached = JSON.parse(await readFile(checkPath(rootDir), "utf8"));
  } catch {
    return null;
  }
  if (cached?.schemaVersion !== CHECK_SCHEMA_VERSION || !Array.isArray(cached.rows)) return null;
  if (typeof cached.checkedAt !== "number" || now - cached.checkedAt > ttlMs) return null;
  return cached.rows;
}

export async function writeCachedDependencyCheck(rootDir, rows, options = {}) {
  const { now = Date.now() } = options;
  const path = checkPath(rootDir);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    `${JSON.stringify({ schemaVersion: CHECK_SCHEMA_VERSION, checkedAt: now, rows }, null, 2)}\n`,
    "utf8",
  );
}

export function updateCheckDisabled(env = process.env) {
  return env.BENCH_NO_UPDATE_CHECK === "1" || Boolean(env.CI);
}

// Startup notice: cached result when fresh, otherwise one bounded live check.
// A registry failure stays silent here because the notice is advisory; the
// explicit `bench update --check` command reports the same failure in full.
export async function dependencyNotice(cwd, options = {}) {
  if (updateCheckDisabled(options.env)) return null;
  const cached = await readCachedDependencyCheck(cwd, options);
  const rows = cached ?? await checkDependencies({ ...options, rootDir: cwd })
    .catch(() => null);
  if (!rows) return null;
  if (cached === null) await writeCachedDependencyCheck(cwd, rows, options).catch(() => {});
  const outdated = outdatedRows(rows);
  if (outdated.length === 0) return null;
  return `${outdated.length} dependenc${outdated.length === 1 ? "y is" : "ies are"} behind npm. Run \`bench update\` after this session.`;
}
