import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  collectInstallScriptPackages,
  evaluateInstallScriptPolicy,
  evaluateNpmrcPolicy,
  isInstallableOnSupportedPlatform,
  MAXIMUM_LOCKFILE_BYTES,
  parseAllowScriptsKey,
  parseNpmrc,
  planAllowScriptsRewrite,
  renderAllowScriptsBlock,
  runInstallScriptGate,
  trustedLockIdentity,
} from "./check-install-scripts.mjs";

const MANIFEST_TEXT = `{
  "name": "project",
  "allowScripts": {
    "esbuild@0.28.2": true,
    "lefthook@2.2.3": true
  },
  "engines": {
    "node": ">=22.12.0"
  }
}
`;

/**
 * Build a lockfile entry for a registry dependency that carries an install script.
 * @param name - Package name the lockfile entry resolves
 * @param version - Resolved version of the package
 * @param extra - Additional lockfile fields to merge in
 * @returns Lockfile package entry with an install script
 */
function dependency(name: string, version: string, extra: Record<string, unknown> = {}) {
  return {
    hasInstallScript: true,
    resolved: tarball(name, version),
    version,
    ...extra,
  };
}

/**
 * Build a lockfile-v3 document from package entries.
 * @param packages - Lockfile `packages` map keyed by install path
 * @returns Lockfile document with a root package entry
 */
function lock(packages: Record<string, unknown> = {}) {
  return { lockfileVersion: 3, packages: { "": { name: "project" }, ...packages } };
}

/**
 * Build a package.json manifest with an optional allowScripts map.
 * @param allowScripts - `allowScripts` map to publish, or `undefined` for no key
 * @returns Manifest object shaped like package.json
 */
function manifest(allowScripts?: Record<string, boolean>) {
  return allowScripts === undefined ? { name: "project" } : { allowScripts, name: "project" };
}

/**
 * Canonical npm registry tarball URL for a package version.
 * @param name - Package name the tarball belongs to
 * @param version - Version the tarball carries
 * @returns Canonical `https://registry.npmjs.org/` tarball URL
 */
function tarball(name: string, version: string) {
  const base = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  return `https://registry.npmjs.org/${name}/-/${base}-${version}.tgz`;
}

describe("parseAllowScriptsKey", () => {
  it("reads a bare name as a name-only approval", () => {
    expect(parseAllowScriptsKey("lefthook")).toEqual({
      kind: "name-only",
      name: "lefthook",
      reason: null,
      versions: [],
    });
    expect(parseAllowScriptsKey("@scope/pkg")).toEqual({
      kind: "name-only",
      name: "@scope/pkg",
      reason: null,
      versions: [],
    });
    expect(parseAllowScriptsKey("lefthook@*")).toEqual({
      kind: "name-only",
      name: "lefthook",
      reason: null,
      versions: [],
    });
  });

  it("reads exact versions and exact-version disjunctions", () => {
    expect(parseAllowScriptsKey("lefthook@2.2.4")).toMatchObject({
      kind: "version",
      name: "lefthook",
      versions: ["2.2.4"],
    });
    expect(parseAllowScriptsKey("esbuild@0.28.2 || 0.29.0")).toMatchObject({
      kind: "disjunction",
      name: "esbuild",
      versions: ["0.28.2", "0.29.0"],
    });
    expect(parseAllowScriptsKey("esbuild@0.28.2||0.29.0")).toMatchObject({ kind: "disjunction" });
    expect(parseAllowScriptsKey("lefthook@2.3.0-beta.1")).toMatchObject({
      kind: "version",
      versions: ["2.3.0-beta.1"],
    });
  });

  it("rejects every key form this repository will not approve", () => {
    expect(parseAllowScriptsKey("lefthook@^2.2.4")).toMatchObject({
      kind: "invalid",
      reason: "range",
    });
    expect(parseAllowScriptsKey("lefthook@~2.2")).toMatchObject({
      kind: "invalid",
      reason: "range",
    });
    expect(parseAllowScriptsKey("lefthook@>=2")).toMatchObject({
      kind: "invalid",
      reason: "range",
    });
    expect(parseAllowScriptsKey("lefthook@2.x")).toMatchObject({
      kind: "invalid",
      reason: "range",
    });
    expect(parseAllowScriptsKey("lefthook@latest")).toMatchObject({
      kind: "invalid",
      reason: "dist-tag",
    });
    expect(parseAllowScriptsKey("npm:lefthook@2.2.4")).toMatchObject({
      kind: "invalid",
      reason: "non-registry",
    });
    expect(parseAllowScriptsKey("git+https://github.com/evilmartians/lefthook.git")).toMatchObject({
      kind: "invalid",
      reason: "non-registry",
    });
    expect(parseAllowScriptsKey("lefthook@")).toMatchObject({ kind: "invalid", reason: "empty" });
    expect(parseAllowScriptsKey("")).toMatchObject({ kind: "invalid", reason: "empty" });
    expect(parseAllowScriptsKey("not a name@2.2.4")).toMatchObject({
      kind: "invalid",
      reason: "name",
    });
    expect(parseAllowScriptsKey("lefthook@2.2.4 extra")).toMatchObject({
      kind: "invalid",
      reason: "whitespace",
    });
  });

  it("reads a padded key after trimming it", () => {
    // npm trims an entry key, so padding is a style drift the policy reports, not a broken key.
    expect(parseAllowScriptsKey(" lefthook@2.2.4")).toMatchObject({
      kind: "version",
      name: "lefthook",
      versions: ["2.2.4"],
    });
    expect(parseAllowScriptsKey("lefthook ")).toMatchObject({
      kind: "name-only",
      name: "lefthook",
    });
  });
});

describe("isInstallableOnSupportedPlatform", () => {
  it("keeps packages installable on a CI platform", () => {
    expect(isInstallableOnSupportedPlatform({}, "node_modules/a")).toBe(true);
    expect(isInstallableOnSupportedPlatform({ os: ["darwin"] }, "node_modules/fsevents")).toBe(
      true,
    );
    expect(isInstallableOnSupportedPlatform({ os: ["linux", "darwin"] }, "node_modules/a")).toBe(
      true,
    );
    expect(isInstallableOnSupportedPlatform({ os: ["!win32"] }, "node_modules/a")).toBe(true);
    expect(isInstallableOnSupportedPlatform({ cpu: ["x64"] }, "node_modules/a")).toBe(true);
    expect(isInstallableOnSupportedPlatform({ libc: ["glibc"] }, "node_modules/a")).toBe(true);
    expect(isInstallableOnSupportedPlatform({ cpu: ["any"] }, "node_modules/a")).toBe(true);
    expect(isInstallableOnSupportedPlatform({ libc: ["any"] }, "node_modules/a")).toBe(true);
    expect(isInstallableOnSupportedPlatform({ os: ["any", "linux"] }, "node_modules/a")).toBe(true);
  });

  it("drops packages no CI platform installs", () => {
    expect(isInstallableOnSupportedPlatform({ os: ["freebsd"] }, "node_modules/a")).toBe(false);
    expect(isInstallableOnSupportedPlatform({ os: ["linux", "!linux"] }, "node_modules/a")).toBe(
      false,
    );
    expect(isInstallableOnSupportedPlatform({ cpu: ["riscv64"] }, "node_modules/a")).toBe(false);
    expect(isInstallableOnSupportedPlatform({ libc: ["musl"] }, "node_modules/a")).toBe(false);
  });

  it("fails closed on a malformed constraint", () => {
    expect(() => isInstallableOnSupportedPlatform({ os: 5 }, "node_modules/a")).toThrow(
      "Invalid node_modules/a os constraint",
    );
    expect(() => isInstallableOnSupportedPlatform({ os: [] }, "node_modules/a")).toThrow(
      "Invalid empty node_modules/a os constraint",
    );
    expect(() => isInstallableOnSupportedPlatform({ cpu: ["!"] }, "node_modules/a")).toThrow(
      "Invalid node_modules/a cpu constraint",
    );
  });
});

describe("trustedLockIdentity", () => {
  it("derives the identity from the canonical tarball URL", () => {
    expect(trustedLockIdentity(dependency("lefthook", "2.2.4"))).toEqual({
      name: "lefthook",
      version: "2.2.4",
    });
    expect(trustedLockIdentity(dependency("@scope/pkg", "1.0.0"))).toEqual({
      name: "@scope/pkg",
      version: "1.0.0",
    });
  });

  it("refuses an identity it cannot attest", () => {
    expect(trustedLockIdentity({ ...dependency("a", "1.0.0"), version: "9.9.9" })).toBeNull();
    expect(
      trustedLockIdentity({
        ...dependency("a", "1.0.0"),
        resolved: "git+ssh://git@github.com/owner/a.git#abcdef",
      }),
    ).toBeNull();
    expect(
      trustedLockIdentity({
        ...dependency("a", "1.0.0"),
        resolved: "https://registry.internal.example/a/-/a-1.0.0.tgz",
      }),
    ).toBeNull();
    expect(
      trustedLockIdentity({
        ...dependency("a", "1.0.0"),
        resolved: `${tarball("a", "1.0.0")}?token=1`,
      }),
    ).toBeNull();
    expect(trustedLockIdentity({ ...dependency("a", "1.0.0"), link: true })).toBeNull();
    expect(trustedLockIdentity({ ...dependency("real", "1.0.0"), name: "other" })).toBeNull();
    expect(
      trustedLockIdentity({
        ...dependency("a", "1.0.0"),
        resolved: "https://registry.npmjs.org/l%65a/-/l%65a-1.0.0.tgz",
      }),
    ).toBeNull();
  });
});

describe("collectInstallScriptPackages", () => {
  it("keeps only gated dependencies that an install runs", () => {
    const collected = collectInstallScriptPackages(
      lock({
        "node_modules/freebsd-only": dependency("freebsd-only", "1.0.0", { os: ["freebsd"] }),
        "node_modules/lefthook": dependency("lefthook", "2.2.4"),
        "node_modules/musl-only": dependency("musl-only", "1.0.0", { libc: ["musl"] }),
        "node_modules/optional-freebsd": dependency("optional-freebsd", "1.0.0", {
          optional: true,
          os: ["freebsd"],
        }),
        "node_modules/pkg": dependency("@scope/pkg", "1.0.0"),
        "node_modules/plain": { resolved: tarball("plain", "1.0.0"), version: "1.0.0" },
        "node_modules/scripted": {
          resolved: tarball("scripted", "1.0.0"),
          scripts: { install: "node-gyp rebuild" },
          version: "1.0.0",
        },
      }),
    );
    expect(collected.packages).toEqual([
      { inBundle: false, name: "lefthook", path: "node_modules/lefthook", version: "2.2.4" },
      { inBundle: false, name: "@scope/pkg", path: "node_modules/pkg", version: "1.0.0" },
      { inBundle: false, name: "scripted", path: "node_modules/scripted", version: "1.0.0" },
    ]);
    expect(collected.unattestable).toEqual([]);
    // npm marks the optional entry inert and fails the install for each non-optional one.
    expect(collected.excluded).toEqual([
      { name: "freebsd-only", path: "node_modules/freebsd-only", version: "1.0.0" },
      { name: "musl-only", path: "node_modules/musl-only", version: "1.0.0" },
    ]);
  });

  it("reports sources the gate cannot attest", () => {
    const collected = collectInstallScriptPackages(
      lock({
        "node_modules/bundled": dependency("bundled", "1.0.0", {
          inBundle: true,
        }),
        "node_modules/from-git": {
          hasInstallScript: true,
          resolved: "git+ssh://git@github.com/owner/from-git.git#abcdef",
          version: "1.0.0",
        },
      }),
    );
    expect(collected.packages).toEqual([]);
    expect(collected.unattestable.map((entry) => entry.reason)).toEqual([
      "bundled",
      "non-registry",
    ]);
  });

  it("rejects a lockfile this gate cannot read", () => {
    expect(() => collectInstallScriptPackages({ lockfileVersion: 2 })).toThrow(
      "Expected a package-lock.json v3 packages map",
    );
    expect(() =>
      collectInstallScriptPackages(lock({ "node_modules/a": { hasInstallScript: "yes" } })),
    ).toThrow("Invalid hasInstallScript state at node_modules/a");
  });

  it("excludes a scriptless dependency no platform installs on", () => {
    // npm checks the platform before it looks for a script, so EBADPLATFORM needs no script.
    const collected = collectInstallScriptPackages(
      lock({
        "node_modules/freebsd-only": {
          os: ["freebsd"],
          resolved: tarball("freebsd-only", "1.0.0"),
          version: "1.0.0",
        },
      }),
    );
    expect(collected.packages).toEqual([]);
    expect(collected.unattestable).toEqual([]);
    expect(collected.excluded).toEqual([
      { name: "freebsd-only", path: "node_modules/freebsd-only", version: "1.0.0" },
    ]);
  });

  it("attests a scriptless bundled child through its parent", () => {
    // npm unpacks a bundled child with its parent, so the child carries no `resolved` URL of its own.
    const collected = collectInstallScriptPackages(
      lock({
        "node_modules/parent": dependency("parent", "1.0.0"),
        "node_modules/parent/node_modules/child": { inBundle: true, version: "2.0.0" },
      }),
    );
    expect(collected.unattestable).toEqual([]);
    expect(collected.excluded).toEqual([]);
    expect(collected.packages).toEqual([
      { inBundle: false, name: "parent", path: "node_modules/parent", version: "1.0.0" },
    ]);
  });
});

describe("evaluateInstallScriptPolicy", () => {
  it("accepts exact pins that cover the lockfile", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "esbuild@0.28.2": true, "lefthook@2.2.4": true }),
      lock({
        "node_modules/esbuild": dependency("esbuild", "0.28.2"),
        "node_modules/lefthook": dependency("lefthook", "2.2.4"),
      }),
    );
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.warnings).toEqual([]);
    expect(evaluation.required).toEqual(["esbuild@0.28.2", "lefthook@2.2.4"]);
  });

  it("reports a pin left behind by a dependency update", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "lefthook@2.2.3": true }),
      lock({ "node_modules/lefthook": dependency("lefthook", "2.2.4") }),
    );
    expect(evaluation.findings).toEqual([
      {
        code: "drift",
        detail:
          'allowScripts pins "lefthook@2.2.3" for lefthook, but package-lock.json resolves lefthook@2.2.4',
        key: "lefthook@2.2.3",
        name: "lefthook",
        remediation: "npm run sync-install-scripts",
        versions: ["2.2.4"],
      },
    ]);
  });

  it("reports an install-script dependency nobody approved", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "esbuild@0.28.2": true }),
      lock({ "node_modules/lefthook": dependency("lefthook", "2.2.4") }),
    );
    expect(evaluation.findings).toMatchObject([
      { code: "missing", key: null, name: "lefthook", versions: ["2.2.4"] },
    ]);
  });

  it("reports an unpinned key that would cover every version", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ lefthook: true }),
      lock({ "node_modules/lefthook": dependency("lefthook", "9.9.9") }),
    );
    expect(evaluation.findings).toMatchObject([
      { code: "unpinned", key: "lefthook", name: "lefthook" },
    ]);
    expect(evaluation.warnings).toEqual([]);
    const wildcard = evaluateInstallScriptPolicy(
      manifest({ "lefthook@*": true }),
      lock({ "node_modules/lefthook": dependency("lefthook", "9.9.9") }),
    );
    expect(wildcard.findings.map((finding) => finding.code)).toEqual(["unpinned"]);
  });

  it("honours deny entries without failing the install", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "lefthook@2.2.4": false }),
      lock({ "node_modules/lefthook": dependency("lefthook", "2.2.4") }),
    );
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.warnings.map((warning) => warning.code)).toEqual(["denied"]);
  });

  it("fails closed on an entry npm drops and on an entry nobody needs", () => {
    const evaluation = evaluateInstallScriptPolicy(manifest({ "lefthook@^2.2.4": true }), lock({}));
    expect(evaluation.findings.map((finding) => finding.code)).toEqual(["invalid-entry"]);
    expect(evaluation.warnings.map((warning) => warning.code)).toEqual(["stale-entry"]);

    const typed = evaluateInstallScriptPolicy(
      { allowScripts: { "lefthook@2.2.4": "yes" }, name: "project" },
      lock({ "node_modules/lefthook": dependency("lefthook", "2.2.4") }),
    );
    expect(typed.findings.map((finding) => finding.code)).toEqual(["invalid-entry"]);
  });

  it("warns about an approved version the lockfile no longer resolves", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "esbuild@0.27.0 || 0.28.2": true }),
      lock({ "node_modules/esbuild": dependency("esbuild", "0.28.2") }),
    );
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.warnings.map((warning) => warning.code)).toEqual(["stale-version"]);
    expect(evaluation.warnings[0]?.detail).toContain("approves 0.27.0");
    expect(evaluation.warnings[0]?.detail).toContain("drop that version from the entry");
  });

  it("points a wholly stale pin of a kept package at the rewrite", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "lefthook@2.2.3": true }),
      lock({ "node_modules/lefthook": dependency("lefthook", "2.2.4") }),
    );
    expect(evaluation.warnings.map((warning) => warning.code)).toEqual(["stale-entry"]);
    expect(evaluation.warnings[0]?.detail).toContain("npm run sync-install-scripts");
  });

  it("requires every resolved version of a package the tree holds twice", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "esbuild@0.28.2": true }),
      lock({
        "node_modules/esbuild": dependency("esbuild", "0.28.2"),
        "node_modules/tool/node_modules/esbuild": dependency("esbuild", "0.27.0"),
      }),
    );
    expect(evaluation.findings).toMatchObject([{ code: "drift", versions: ["0.27.0"] }]);
    expect(evaluation.required).toEqual(["esbuild@0.27.0", "esbuild@0.28.2"]);
  });

  it("passes a project without gated dependencies", () => {
    const evaluation = evaluateInstallScriptPolicy(manifest(), lock());
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.required).toEqual([]);
  });

  it("rejects a malformed allowScripts value", () => {
    expect(() => evaluateInstallScriptPolicy({ allowScripts: [], name: "p" }, lock())).toThrow(
      "Expected package.json allowScripts to be an object",
    );
  });

  it("stops on a dependency no CI platform installs and nobody marked optional", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "freebsd-only@1.0.0": true }),
      lock({
        "node_modules/freebsd-only": dependency("freebsd-only", "1.0.0", { os: ["freebsd"] }),
      }),
    );
    expect(evaluation.findings.map((finding) => finding.code)).toEqual(["platform"]);
    expect(evaluation.findings[0]?.detail).toContain("EBADPLATFORM");
  });

  it("passes a dependency npm still installs under a lone any constraint", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "lefthook@2.2.4": true }),
      lock({
        "node_modules/lefthook": dependency("lefthook", "2.2.4", { cpu: ["any"], os: ["any"] }),
      }),
    );
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.warnings).toEqual([]);
  });

  it("lets a denial win over an approval of the same version", () => {
    const evaluation = evaluateInstallScriptPolicy(
      { allowScripts: { "lefthook@2.2.4": false, "lefthook@2.2.4 ": true }, name: "project" },
      lock({ "node_modules/lefthook": dependency("lefthook", "2.2.4") }),
    );
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.warnings.map((warning) => warning.code)).toEqual(["padded-entry", "denied"]);
    expect(evaluation.warnings[1]?.detail).toContain("overrides the approval");
  });

  it("stops on a non-registry dependency whose scripts the lockfile hides", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest(),
      lock({
        "node_modules/from-git": {
          resolved: "git+ssh://git@github.com/owner/from-git.git#abcdef",
          version: "1.0.0",
        },
      }),
    );
    expect(evaluation.findings.map((finding) => finding.code)).toEqual(["unattestable"]);
    expect(evaluation.findings[0]?.remediation).toContain("canonical registry release");
  });

  it("stops on a scriptless dependency no platform installs on", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest(),
      lock({
        "node_modules/freebsd-only": {
          os: ["freebsd"],
          resolved: tarball("freebsd-only", "1.0.0"),
          version: "1.0.0",
        },
      }),
    );
    expect(evaluation.findings.map((finding) => finding.code)).toEqual(["platform"]);
    expect(evaluation.findings[0]?.detail).toContain("EBADPLATFORM");
    expect(evaluation.required).toEqual([]);
  });

  it("accepts a scriptless bundled child with no resolved URL", () => {
    const evaluation = evaluateInstallScriptPolicy(
      manifest({ "parent@1.0.0": true }),
      lock({
        "node_modules/parent": dependency("parent", "1.0.0"),
        "node_modules/parent/node_modules/child": { inBundle: true, version: "2.0.0" },
      }),
    );
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.required).toEqual(["parent@1.0.0"]);
  });
});

describe("planAllowScriptsRewrite", () => {
  const gated = lock({
    "node_modules/esbuild": dependency("esbuild", "0.28.2"),
    "node_modules/lefthook": dependency("lefthook", "2.2.4"),
  });

  it("moves an exact pin onto the version the lockfile resolves", () => {
    const { plan, updates } = planAllowScriptsRewrite(
      manifest({ "esbuild@0.28.2": true, "lefthook@2.2.3": true }),
      gated,
    );
    expect(plan).toEqual({ "esbuild@0.28.2": true, "lefthook@2.2.4": true });
    expect(Object.keys(plan)).toEqual(["esbuild@0.28.2", "lefthook@2.2.4"]);
    expect(updates).toEqual(['"lefthook@2.2.3" -> "lefthook@2.2.4"']);
  });

  it("never writes a package name the manifest does not already approve", () => {
    const { plan, updates } = planAllowScriptsRewrite(manifest({ "esbuild@0.28.2": true }), gated);
    expect(plan).toEqual({ "esbuild@0.28.2": true });
    expect(updates).toEqual([]);
  });

  it("leaves a tree that resolves several versions of one package to a human", () => {
    const { plan, updates } = planAllowScriptsRewrite(
      manifest({ "esbuild@0.27.0": true, "lefthook@2.2.4": true }),
      lock({
        "node_modules/esbuild": dependency("esbuild", "0.28.2"),
        "node_modules/lefthook": dependency("lefthook", "2.2.4"),
        "node_modules/tool/node_modules/esbuild": dependency("esbuild", "0.27.0"),
      }),
    );
    expect(plan).toEqual({ "esbuild@0.27.0": true, "lefthook@2.2.4": true });
    expect(updates).toEqual([]);
  });

  it("leaves disjunctions and denials to a human", () => {
    const disjunction = planAllowScriptsRewrite(
      manifest({ "esbuild@0.27.0 || 0.28.2": true, "lefthook@2.2.3": true }),
      lock({
        "node_modules/esbuild": dependency("esbuild", "0.27.0"),
        "node_modules/lefthook": dependency("lefthook", "2.2.4"),
      }),
    );
    expect(disjunction.plan).toEqual({ "esbuild@0.27.0 || 0.28.2": true, "lefthook@2.2.4": true });
    expect(disjunction.updates).toEqual(['"lefthook@2.2.3" -> "lefthook@2.2.4"']);

    const denied = planAllowScriptsRewrite(manifest({ "esbuild@0.27.0": false }), lock());
    expect(denied.updates).toEqual([]);
  });

  it("never rewrites onto an older version or onto an unpinned approval", () => {
    const downgrade = planAllowScriptsRewrite(
      manifest({ "lefthook@2.2.4": true }),
      lock({ "node_modules/lefthook": dependency("lefthook", "2.2.3") }),
    );
    expect(downgrade.updates).toEqual([]);
    const unpinned = planAllowScriptsRewrite(
      manifest({ lefthook: true }),
      lock({ "node_modules/lefthook": dependency("lefthook", "2.2.4") }),
    );
    expect(unpinned.updates).toEqual([]);
  });

  it("is a no-op when the manifest already agrees with the lockfile", () => {
    const { plan, updates } = planAllowScriptsRewrite(
      manifest({ "esbuild@0.28.2": true, "lefthook@2.2.4": true }),
      gated,
    );
    expect(updates).toEqual([]);
    expect(plan).toEqual({ "esbuild@0.28.2": true, "lefthook@2.2.4": true });
  });

  it("leaves a map holding a value that is not a boolean to a human", () => {
    const { plan, updates } = planAllowScriptsRewrite(
      { allowScripts: { "esbuild@0.28.2": null, "lefthook@2.2.3": true }, name: "project" },
      gated,
    );
    expect(updates).toEqual([]);
    expect(plan).toEqual({ "esbuild@0.28.2": null, "lefthook@2.2.3": true });
  });

  it("moves a prerelease pin by semver precedence", () => {
    const newer = planAllowScriptsRewrite(
      manifest({ "pkg@2.0.0-beta.2": true }),
      lock({ "node_modules/pkg": dependency("pkg", "2.0.0-beta.10") }),
    );
    expect(newer.updates).toEqual(['"pkg@2.0.0-beta.2" -> "pkg@2.0.0-beta.10"']);
    const release = planAllowScriptsRewrite(
      manifest({ "pkg@2.0.0-beta": true }),
      lock({ "node_modules/pkg": dependency("pkg", "2.0.0") }),
    );
    expect(release.updates).toEqual(['"pkg@2.0.0-beta" -> "pkg@2.0.0"']);
    const older = planAllowScriptsRewrite(
      manifest({ "pkg@2.0.0-beta.10": true }),
      lock({ "node_modules/pkg": dependency("pkg", "2.0.0-beta.9") }),
    );
    expect(older.updates).toEqual([]);
  });

  it("orders prerelease identifiers that hold a hyphen", () => {
    // semver keeps a hyphen inside the prerelease part and compares alphanumeric identifiers by
    // ASCII order, so alpha-10 sits below alpha-2.
    const newer = planAllowScriptsRewrite(
      manifest({ "pkg@1.0.0-alpha-beta.1": true }),
      lock({ "node_modules/pkg": dependency("pkg", "1.0.0-alpha-beta.2") }),
    );
    expect(newer.updates).toEqual(['"pkg@1.0.0-alpha-beta.1" -> "pkg@1.0.0-alpha-beta.2"']);
    const lexical = planAllowScriptsRewrite(
      manifest({ "pkg@1.0.0-alpha-2": true }),
      lock({ "node_modules/pkg": dependency("pkg", "1.0.0-alpha-10") }),
    );
    expect(lexical.updates).toEqual([]);
    const forward = planAllowScriptsRewrite(
      manifest({ "pkg@1.0.0-alpha-2": true }),
      lock({ "node_modules/pkg": dependency("pkg", "1.0.0-alpha-3") }),
    );
    expect(forward.updates).toEqual(['"pkg@1.0.0-alpha-2" -> "pkg@1.0.0-alpha-3"']);
  });
});

describe("renderAllowScriptsBlock", () => {
  it("rewrites only the allowScripts block", () => {
    const updated = renderAllowScriptsBlock(MANIFEST_TEXT, {
      "esbuild@0.28.2": true,
      "lefthook@2.2.4": true,
    });
    expect(updated).toBe(
      `{
  "name": "project",
  "allowScripts": {
    "esbuild@0.28.2": true,
    "lefthook@2.2.4": true
  },
  "engines": {
    "node": ">=22.12.0"
  }
}
`,
    );
    expect((JSON.parse(updated) as { allowScripts: unknown }).allowScripts).toEqual({
      "esbuild@0.28.2": true,
      "lefthook@2.2.4": true,
    });
  });

  it("keeps denials and an empty map", () => {
    const updated = renderAllowScriptsBlock(MANIFEST_TEXT, { "lefthook@2.2.4": false });
    expect(updated).toContain('"lefthook@2.2.4": false');
    expect(renderAllowScriptsBlock(MANIFEST_TEXT, {})).toContain('"allowScripts": {},');
  });

  it("refuses a plan value that is not a boolean", () => {
    expect(() =>
      renderAllowScriptsBlock(MANIFEST_TEXT, {
        "lefthook@2.2.4": null,
      } as unknown as Record<string, boolean>),
    ).toThrow('allowScripts plan entry "lefthook@2.2.4" is not a boolean');
  });

  it("refuses a manifest whose block it cannot locate", () => {
    expect(() => renderAllowScriptsBlock('{"name":"project"}', {})).toThrow(
      "package.json has no allowScripts object to update",
    );
    expect(() =>
      renderAllowScriptsBlock('{"allowScripts": {}, "nested": {"allowScripts": {}}}', {}),
    ).toThrow("package.json has more than one allowScripts key");
  });

  it("accepts whitespace between the allowScripts key and its block", () => {
    const updated = renderAllowScriptsBlock(
      '{\n  "allowScripts"\n  : {\n    "lefthook@2.2.3": true\n  }\n}\n',
      { "lefthook@2.2.4": true },
    );
    expect(updated).toContain('"lefthook@2.2.4": true');
    expect(updated).toContain('"allowScripts"\n  : {');
  });
});

describe("runInstallScriptGate", () => {
  /**
   * Run the gate against in-memory manifest and lockfile documents.
   * @param input - Gate inputs
   * @param input.allowScripts - `allowScripts` map for the generated manifest
   * @param input.lockPackages - Lockfile `packages` map to resolve against
   * @param input.manifestText - package.json text to use instead of a generated one
   * @param input.write - Whether the gate may rewrite the manifest
   * @returns Gate result, printed output lines, and the texts written to disk
   */
  function harness(input: {
    allowScripts?: Record<string, boolean>;
    lockPackages: Record<string, unknown>;
    manifestText?: string;
    write?: boolean;
  }) {
    const output: string[] = [];
    const written: [string, string][] = [];
    const manifestText =
      input.manifestText ??
      JSON.stringify({ allowScripts: input.allowScripts ?? {}, name: "project" }, null, 2);
    const result = () =>
      runInstallScriptGate({
        argv: input.write === true ? ["--write"] : [],
        lockfilePath: "package-lock.json",
        log: (message) => output.push(message),
        manifestPath: "package.json",
        readLockfile: () => JSON.stringify(lock(input.lockPackages)),
        readManifest: () => manifestText,
        readNpmrc: () => "strict-allow-scripts=true\n",
        warn: (message) => output.push(message),
        writeManifest: (filePath, text) => written.push([filePath, text]),
      });
    return { output, result, written };
  }

  it("verifies a consistent project", () => {
    const { output, result } = harness({
      allowScripts: { "lefthook@2.2.4": true },
      lockPackages: { "node_modules/lefthook": dependency("lefthook", "2.2.4") },
    });
    expect(result()).toMatchObject({ findings: [], updates: [], write: false });
    expect(output).toContain("Verified install-script approvals for 1 install-script dependency.");
  });

  it("fails on drift without writing", () => {
    const { result, written } = harness({
      allowScripts: { "lefthook@2.2.3": true },
      lockPackages: { "node_modules/lefthook": dependency("lefthook", "2.2.4") },
    });
    expect(result).toThrow(
      'allowScripts pins "lefthook@2.2.3" for lefthook, but package-lock.json resolves lefthook@2.2.4',
    );
    expect(written).toEqual([]);
  });

  it("writes the corrected pin when asked and then passes", () => {
    const { output, result, written } = harness({
      lockPackages: { "node_modules/lefthook": dependency("lefthook", "2.2.4") },
      manifestText: MANIFEST_TEXT,
      write: true,
    });
    expect(result()).toMatchObject({ updates: ['"lefthook@2.2.3" -> "lefthook@2.2.4"'] });
    expect(written).toHaveLength(1);
    expect((JSON.parse(written[0]?.[1] ?? "") as { allowScripts: unknown }).allowScripts).toEqual({
      "esbuild@0.28.2": true,
      "lefthook@2.2.4": true,
    });
    expect(output.join("\n")).toContain("Verified install-script approvals");
  });

  it("still fails when the correction needs a new package name", () => {
    const { result, written } = harness({
      allowScripts: {},
      lockPackages: { "node_modules/lefthook": dependency("lefthook", "2.2.4") },
      write: true,
    });
    expect(result).toThrow(
      "package-lock.json resolves lefthook@2.2.4, which has install scripts and no allowScripts entry",
    );
    expect(written).toEqual([]);
  });

  it("refuses to rewrite when an install-script dependency has no approval", () => {
    const { output, result, written } = harness({
      allowScripts: { "lefthook@2.2.3": true },
      lockPackages: {
        "node_modules/lefthook": dependency("lefthook", "2.2.4"),
        "node_modules/tool": dependency("tool", "1.0.0"),
      },
      write: true,
    });
    expect(result).toThrow("install-script approval problem(s)");
    expect(written).toEqual([]);
    expect(output.join("\n")).not.toContain("Rewrote allowScripts");
    expect(output.join("\n")).toContain("moves drifted pins only when they are the only findings");
  });

  it("refuses to rewrite when another entry is malformed", () => {
    const { result, written } = harness({
      allowScripts: {
        "lefthook@2.2.3": true,
        "tool@1.0.0": null,
      } as unknown as Record<string, boolean>,
      lockPackages: {
        "node_modules/lefthook": dependency("lefthook", "2.2.4"),
        "node_modules/tool": dependency("tool", "1.0.0"),
      },
      write: true,
    });
    expect(result).toThrow("install-script approval problem(s)");
    expect(result).not.toThrow("does not match the plan");
    expect(written).toEqual([]);
  });

  it("keeps package.json unchanged when a rewrite is not enough", () => {
    const { output, result, written } = harness({
      allowScripts: { "esbuild@0.28.1": true, "lefthook@2.2.3": true },
      lockPackages: {
        "node_modules/esbuild": dependency("esbuild", "0.28.2"),
        "node_modules/lefthook": dependency("lefthook", "2.2.4"),
        "node_modules/tool/node_modules/lefthook": dependency("lefthook", "2.2.5"),
      },
      write: true,
    });
    expect(result).toThrow("install-script approval problem(s)");
    expect(written).toEqual([]);
    expect(output.join("\n")).toContain("Kept package.json unchanged");
  });

  it("reports an unknown argument", () => {
    expect(() => runInstallScriptGate({ argv: ["--fix"] })).toThrow("Unknown argument: --fix");
  });

  it("passes on this repository", () => {
    const output: string[] = [];
    expect(() =>
      runInstallScriptGate({
        lockfilePath: fileURLToPath(new URL("../package-lock.json", import.meta.url)),
        log: (message) => output.push(message),
        manifestPath: fileURLToPath(new URL("../package.json", import.meta.url)),
        warn: (message) => output.push(message),
      }),
    ).not.toThrow();
    expect(output.join("\n")).toMatch(/Verified install-script approvals for \d+ /);
  });
});

describe("npm configuration", () => {
  it("reads a bare npmrc key as true and ignores comments and sections", () => {
    const values = parseNpmrc("# comment\n[here]\nStrict-Allow-Scripts = true\n; note\nnovalue\n");
    expect(values.get("strict-allow-scripts")).toBe("true");
    expect(values.get("novalue")).toBe("true");
    expect(values.has("here")).toBe(false);
  });

  it("reports each way the npmrc drops the enforcement", () => {
    expect(evaluateNpmrcPolicy("").findings.map((finding) => finding.code)).toEqual(["npmrc"]);
    expect(evaluateNpmrcPolicy("strict-allow-scripts=true\n").findings).toEqual([]);
    expect(
      evaluateNpmrcPolicy(
        "strict-allow-scripts=true\ndangerously-allow-all-scripts=1\nallow-scripts=lefthook@2.2.4=true\n",
      ).findings,
    ).toHaveLength(2);
  });

  it("reads a bare flag as true and an array key by its base name", () => {
    // npm's INI parser turns a bare `key` line into `key = true` and `key[]` into the `key` array.
    expect(parseNpmrc("strict-allow-scripts\n").get("strict-allow-scripts")).toBe("true");
    expect(parseNpmrc("allow-scripts[]=foo@1.0.0\n").get("allow-scripts")).toBe("foo@1.0.0");
    const bare = evaluateNpmrcPolicy("strict-allow-scripts=true\ndangerously-allow-all-scripts\n");
    expect(bare.findings.map((finding) => finding.detail)).toEqual([
      expect.stringContaining("dangerously-allow-all-scripts"),
    ]);
    const array = evaluateNpmrcPolicy(
      "strict-allow-scripts=true\nallow-scripts[]=lefthook@2.2.4=true\n",
    );
    expect(array.findings.map((finding) => finding.detail)).toEqual([
      expect.stringContaining("second allow-scripts policy"),
    ]);
  });
});

describe("command line", () => {
  const cliPath = fileURLToPath(new URL("./check-install-scripts-cli.mjs", import.meta.url));

  /**
   * Run the command entry in a throwaway project directory.
   * @param files - File texts to write before the run
   * @returns Spawn result of the command
   */
  function runCli(files: Record<string, string>) {
    const cwd = mkdtempSync(join(tmpdir(), "install-scripts-"));
    try {
      const texts = { ".npmrc": "strict-allow-scripts=true\n", ...files };
      for (const [name, text] of Object.entries(texts)) writeFileSync(join(cwd, name), text);
      return spawnSync(process.execPath, [cliPath], { cwd, encoding: "utf8" });
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  }

  it("exits non-zero on a stale approval and zero on a pinned one", () => {
    const lockText = JSON.stringify(
      lock({ "node_modules/lefthook": dependency("lefthook", "2.2.4") }),
      null,
      2,
    );
    const stale = runCli({
      "package-lock.json": lockText,
      "package.json": JSON.stringify({ allowScripts: { "lefthook@2.2.3": true } }, null, 2),
    });
    expect(stale.status).toBe(1);
    expect(`${stale.stderr}${stale.stdout}`).toContain("resolves lefthook@2.2.4");
    const pinned = runCli({
      "package-lock.json": lockText,
      "package.json": JSON.stringify({ allowScripts: { "lefthook@2.2.4": true } }, null, 2),
    });
    expect(pinned.status).toBe(0);
    expect(pinned.stdout).toContain("Verified install-script approvals for 1");
  });

  it("refuses a lockfile over the accepted size", () => {
    const spawn = runCli({
      "package-lock.json": JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { name: "project" },
          pad: { pad: "b".repeat(MAXIMUM_LOCKFILE_BYTES) },
        },
      }),
      "package.json": JSON.stringify({ allowScripts: {} }),
    });
    expect(spawn.status).toBe(1);
    expect(`${spawn.stderr}${spawn.stdout}`).toContain("exceeds maximum size");
  });

  it("exits non-zero when the npmrc drops the enforcement", () => {
    const files = {
      "package-lock.json": JSON.stringify(
        lock({ "node_modules/lefthook": dependency("lefthook", "2.2.4") }),
        null,
        2,
      ),
      "package.json": JSON.stringify({ allowScripts: { "lefthook@2.2.4": true } }, null, 2),
    };
    const loose = runCli({ ...files, ".npmrc": "" });
    expect(loose.status).toBe(1);
    expect(`${loose.stderr}${loose.stdout}`).toContain("strict-allow-scripts=true");
    const bypassed = runCli({
      ...files,
      ".npmrc": "strict-allow-scripts=true\ndangerously-allow-all-scripts=true\n",
    });
    expect(bypassed.status).toBe(1);
    expect(`${bypassed.stderr}${bypassed.stdout}`).toContain("dangerously-allow-all-scripts");
  });
});
