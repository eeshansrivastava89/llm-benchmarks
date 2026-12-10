import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  checkDependencies,
  compareVersions,
  dependencyNotice,
  dependencySummary,
  dependencyTableLines,
  fetchPackument,
  outdatedRows,
  readCachedDependencyCheck,
  readDeclaredDependencies,
  readInstalledVersion,
  satisfiesRange,
  targetVersion,
  writeCachedDependencyCheck,
} from "../src/dependency-versions.mjs";
import { BenchError } from "../src/errors.mjs";

async function withTempRoot(run) {
  const root = await mkdtemp(join(tmpdir(), "bench-deps-"));
  try {
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writeManifest(root, dependencies) {
  await writeFile(join(root, "package.json"), `${JSON.stringify({ dependencies }, null, 2)}\n`, "utf8");
}

async function writeInstalled(root, name, version) {
  const directory = join(root, "node_modules", name);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), `${JSON.stringify({ name, version })}\n`, "utf8");
}

function registryFetch(packuments) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const name = decodeURIComponent(url.split("/").at(-1));
    const packument = packuments[name];
    if (!packument) return { ok: false, status: 404, json: async () => ({}) };
    const versions = Object.fromEntries([...packument].map((version) => [version, {}]));
    const latest = packument.at(-1);
    return { ok: true, status: 200, json: async () => ({ "dist-tags": { latest }, versions }) };
  };
  return { fetchImpl, calls };
}

test("compareVersions orders releases numerically and keeps prereleases below releases", () => {
  assert.equal(compareVersions("1.1.0", "1.5.2"), -1);
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
  assert.equal(compareVersions("2.0.0", "2.0.0"), 0);
  assert.equal(compareVersions("2.0.0-beta.1", "2.0.0"), -1);
  assert.equal(compareVersions("2.0.0-beta.2", "2.0.0-beta.1"), 1);
});

test("satisfiesRange understands exact pins and caret ranges only", () => {
  assert.equal(satisfiesRange("1.5.2", "1.5.2"), true);
  assert.equal(satisfiesRange("1.1.0", "1.5.2"), false);
  assert.equal(satisfiesRange("7.3.8", "^7.3.8"), true);
  assert.equal(satisfiesRange("7.9.0", "^7.3.8"), true);
  assert.equal(satisfiesRange("8.0.0", "^7.3.8"), false);
  assert.equal(satisfiesRange("0.9.10", "^0.9.10"), true);
  assert.equal(satisfiesRange("0.10.0", "^0.9.10"), false);
  assert.equal(satisfiesRange("4.3.0", "*"), true);
  assert.throws(() => satisfiesRange("1.2.3", "~1.2.3", "pkg"), BenchError);
  assert.throws(() => satisfiesRange("1.2.3", ">=1.0.0", "pkg"), BenchError);
});

test("readDeclaredDependencies and readInstalledVersion report the declared and installed trees", async () => {
  await withTempRoot(async (root) => {
    await writeManifest(root, { "@scope/pkg": "1.1.0", astro: "^7.3.8" });
    await writeInstalled(root, "@scope/pkg", "1.1.0");
    assert.deepEqual(await readDeclaredDependencies(root), [
      { name: "@scope/pkg", range: "1.1.0" },
      { name: "astro", range: "^7.3.8" },
    ]);
    assert.equal(await readInstalledVersion(root, "@scope/pkg"), "1.1.0");
    assert.equal(await readInstalledVersion(root, "astro"), null);
  });
});

test("fetchPackument reads registry versions and reports failures", async () => {
  const { fetchImpl, calls } = registryFetch({ "@scope/pkg": ["1.1.0", "1.5.2", "2.0.0-beta.1"] });
  const packument = await fetchPackument("@scope/pkg", { fetchImpl, registry: "https://r.test" });
  assert.equal(packument.latest, "2.0.0-beta.1");
  assert.deepEqual(packument.versions, ["1.1.0", "1.5.2"]);
  assert.deepEqual(calls, ["https://r.test/@scope%2Fpkg"]);

  await assert.rejects(
    fetchPackument("missing", { fetchImpl, registry: "https://r.test" }),
    /HTTP 404 for missing/,
  );
  await assert.rejects(
    fetchPackument("pkg", {
      fetchImpl: async () => { throw new Error("offline"); },
    }),
    /Could not reach the npm registry for pkg: offline/,
  );
  await assert.rejects(
    fetchPackument("pkg", { fetchImpl: async () => ({ ok: true, json: async () => ({}) }) }),
    /returned no latest version for pkg/,
  );
});

test("targetVersion keeps range dependencies inside their declared range", () => {
  const packument = { latest: "8.0.0", versions: ["7.3.8", "7.4.13", "8.0.0"] };
  assert.equal(targetVersion("^7.3.8", packument), "7.4.13");
  assert.equal(targetVersion("7.3.8", packument), "8.0.0");
  assert.equal(targetVersion("^1.0.0", { latest: "2.0.0", versions: [] }), "2.0.0");
});

test("checkDependencies separates behind, current, unsatisfied, and missing packages", async () => {
  await withTempRoot(async (root) => {
    await writeManifest(root, {
      behind: "1.1.0",
      current: "^7.3.8",
      unsatisfied: "1.5.2",
      missing: "1.0.0",
    });
    await writeInstalled(root, "behind", "1.1.0");
    await writeInstalled(root, "current", "7.4.0");
    await writeInstalled(root, "unsatisfied", "1.1.0");
    const { fetchImpl } = registryFetch({
      behind: ["1.1.0", "1.5.2"],
      current: ["7.3.8", "7.4.0"],
      unsatisfied: ["1.1.0", "1.5.2"],
      missing: ["1.0.0"],
    });

    const rows = await checkDependencies({ rootDir: root, fetchImpl, registry: "https://r.test" });
    assert.deepEqual(
      rows.map((row) => [row.name, row.installed, row.latest, row.target, row.status]),
      [
        ["behind", "1.1.0", "1.5.2", "1.5.2", "behind"],
        ["current", "7.4.0", "7.4.0", "7.4.0", "current"],
        ["unsatisfied", "1.1.0", "1.5.2", "1.5.2", "unsatisfied"],
        ["missing", null, "1.0.0", "1.0.0", "missing"],
      ],
    );
    assert.deepEqual(outdatedRows(rows).map((row) => row.name), ["behind", "unsatisfied", "missing"]);
    assert.equal(dependencySummary(rows), "3 of 4 declared dependencies are out of date.");
    assert.match(dependencyTableLines(rows)[0], /^NAME\s+DECLARED\s+INSTALLED\s+LATEST\s+TARGET\s+STATUS$/);
  });
});

test("the cached check expires after its TTL", async () => {
  await withTempRoot(async (root) => {
    const rows = [{ name: "pkg", range: "1.0.0", installed: "1.0.0", latest: "1.1.0", target: "1.1.0", status: "behind" }];
    await writeCachedDependencyCheck(root, rows, { now: 1_000 });
    assert.deepEqual(await readCachedDependencyCheck(root, { now: 2_000 }), rows);
    assert.equal(await readCachedDependencyCheck(root, { now: 1_000 + 24 * 60 * 60 * 1_000 + 1 }), null);
    assert.equal(await readCachedDependencyCheck(join(root, "nowhere")), null);
  });
});

test("dependencyNotice stays silent when the check is disabled, current, or unreachable", async () => {
  await withTempRoot(async (root) => {
    await writeManifest(root, { pkg: "1.0.0" });
    await writeInstalled(root, "pkg", "1.0.0");
    const { fetchImpl } = registryFetch({ pkg: ["1.0.0", "1.5.2"] });

    const notice = await dependencyNotice(root, { fetchImpl, registry: "https://r.test", env: {} });
    assert.match(notice, /1 dependency is behind npm\. Run `bench update` after this session\./);

    const cached = await readFile(join(root, ".bench-runtime", "dependency-check.json"), "utf8");
    assert.match(cached, /"checkedAt"/);

    assert.equal(await dependencyNotice(root, { fetchImpl, registry: "https://r.test", env: { BENCH_NO_UPDATE_CHECK: "1" } }), null);

    const current = registryFetch({ pkg: ["1.0.0"] });
    await rm(join(root, ".bench-runtime"), { recursive: true, force: true });
    assert.equal(await dependencyNotice(root, { fetchImpl: current.fetchImpl, registry: "https://r.test", env: {} }), null);

    await rm(join(root, ".bench-runtime"), { recursive: true, force: true });
    const offline = async () => { throw new Error("offline"); };
    assert.equal(await dependencyNotice(root, { fetchImpl: offline, registry: "https://r.test", env: {} }), null);
  });
});
