/**
 * Install-script approval gate for `package.json#allowScripts` and `package-lock.json`.
 *
 * npm runs the `preinstall`, `install` and `postinstall` lifecycle scripts of a dependency, plus the
 * `prepare` script of a dependency npm does not fetch from a registry, only when the `allowScripts`
 * policy of the project covers that dependency, and `strict-allow-scripts` turns every uncovered
 * dependency into an `npm ci` failure. Because an approval pin is an exact version, a dependency update
 * that moves such a package breaks the install until someone re-approves it.
 *
 * This gate reads `package.json`, `package-lock.json` and `.npmrc` only: no dependency installation, no
 * execution of installed code. It mirrors the npm policy semantics (npm 11,
 * `@npmcli/arborist/lib/script-allowed.js`, `lib/utils/resolve-allow-scripts.js`,
 * `lib/utils/allow-scripts-writer.js`):
 *
 * - A key is `<name>`, `<name>@*`, `<name>@<exact version>`, or
 *   `<name>@<exact version> || <exact version>`. npm honours a bare name and `<name>@*` as covering
 *   every version, while semver ranges (`^`, `~`, `>=`, `<`), dist-tags and `*` inside a disjunction
 *   are dropped and approve nothing. An unpinned entry therefore switches the pin check off for that
 *   package forever, so this gate requires an exact pin and reports an unpinned approval.
 * - `false` denies; a deny wins over an allow and suppresses the script without failing the install.
 * - npm matches a dependency by the name and version of the lockfile `resolved` tarball URL, never by
 *   the manifest inside the tarball, so the identity used here comes from that URL too.
 * - A dependency counts as script-carrying when the lockfile flags it with `hasInstallScript`, when it
 *   declares a `preinstall`, `install` or `postinstall` script itself, or, when npm fetches it from
 *   anywhere but a registry, when it declares a `prepare` script.
 * - Every dependency npm fetches for this repository comes from the canonical registry, so any other
 *   origin under `node_modules` stops the gate whether or not a script is visible: npm runs the `prepare`
 *   script of a non-registry dependency, and a lockfile never carries a `scripts` map. Entries outside
 *   `node_modules` are this project's own packages, and npm gates no approval on their scripts.
 * - A dependency whose `os`, `cpu` or `libc` constraint admits no platform this repository installs on is
 *   inert when it is optional, exactly as npm drops it, and a finding when it is not, because `npm ci`
 *   then fails with `EBADPLATFORM` before any script runs. A lone `any` entry admits every platform,
 *   exactly as `npm-install-checks` does, and npm runs this check before it looks for a script, so a
 *   scriptless dependency is checked too.
 * - The gate is stricter than npm where npm is permissive: an empty `os`, `cpu` or `libc` list and a bare
 *   `!` entry pass the npm check and stop this gate. The gate does not model `engines`, where npm only
 *   warns and marks an optional dependency inert, so the gate can ask for an approval npm would not need.
 * - `strict-allow-scripts` is what makes an uncovered install script fail the install, so the gate reads
 *   the project `.npmrc` as well.
 * - A bundled dependency never runs install scripts and cannot be approved. A scriptless entry npm
 *   unpacks with its bundle parent is attested through that parent, so its own absent `resolved` URL is
 *   no origin problem.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";

/** Maximum UTF-8 byte size accepted for every package-lock.json input. */
export const MAXIMUM_LOCKFILE_BYTES = 2 * 1024 * 1024;
/** Maximum UTF-8 byte size accepted for every package.json input. */
export const MAXIMUM_MANIFEST_BYTES = 1024 * 1024;
/** Largest `.npmrc` size the gate accepts, in UTF-8 bytes. */
export const MAXIMUM_NPMRC_BYTES = 64 * 1024;

const CANONICAL_REGISTRY_ORIGIN = "https://registry.npmjs.org";
const DISJUNCTION_SPEC = /^[^\s|]+(?:\s*\|\|\s*[^\s|]+)*$/;
const DIST_TAG = /^[A-Za-z][A-Za-z0-9._-]*$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const PACKAGE_NAME = /^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Platform triples on which this repository installs dependencies, as npm evaluates them. */
const INSTALL_PLATFORMS = [
  { cpu: "arm64", libc: null, os: "darwin" },
  { cpu: "x64", libc: null, os: "darwin" },
  { cpu: "arm64", libc: "glibc", os: "linux" },
  { cpu: "x64", libc: "glibc", os: "linux" },
  { cpu: "arm64", libc: null, os: "win32" },
  { cpu: "x64", libc: null, os: "win32" },
];

/**
 * Collect the lockfile dependencies whose install scripts npm gates behind `allowScripts`.
 * @param lockValue - Parsed package-lock.json v3 value
 * @returns `{ packages, excluded, unattestable }` dependencies to approve, dependencies no installation
 * platform admits, and dependencies without an attested identity
 */
export function collectInstallScriptPackages(lockValue) {
  if (
    !lockValue ||
    typeof lockValue !== "object" ||
    Array.isArray(lockValue) ||
    lockValue.lockfileVersion !== 3 ||
    !lockValue.packages ||
    typeof lockValue.packages !== "object" ||
    Array.isArray(lockValue.packages)
  ) {
    throw new Error("Expected a package-lock.json v3 packages map");
  }

  const excluded = [];
  const packages = [];
  const unattestable = [];
  for (const [path, entry] of Object.entries(lockValue.packages)) {
    if (path === "") continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Invalid lockfile entry ${path}`);
    }
    if (
      entry.hasInstallScript !== undefined &&
      entry.hasInstallScript !== true &&
      entry.hasInstallScript !== false
    ) {
      throw new Error(`Invalid hasInstallScript state at ${path}`);
    }
    if (entry.optional !== undefined && entry.optional !== true && entry.optional !== false) {
      throw new Error(`Invalid optional state at ${path}`);
    }
    const declared = nameFromLockfilePath(path);
    const name =
      typeof entry.name === "string" && entry.name !== "" ? entry.name : (declared ?? path);
    const version = typeof entry.version === "string" ? entry.version : "";
    const carriesScript = entry.hasInstallScript === true || declaresInstallScript(entry, path);
    if (carriesScript && entry.inBundle === true) {
      unattestable.push({ inBundle: true, name, path, reason: "bundled", version });
      continue;
    }
    const fetched = path.includes("node_modules/") && entry.link !== true;
    // npm fetches no other origin here, and a lockfile hides a `prepare` script: an entry npm fetches
    // from anywhere but the canonical registry carries an approval this repository cannot write. npm
    // unpacks a bundled child with its parent, so that child's absent `resolved` URL says nothing about
    // an origin.
    if (fetched && entry.inBundle !== true && !isCanonicalRegistryOrigin(entry)) {
      unattestable.push({
        inBundle: false,
        name,
        path,
        reason: typeof entry.resolved === "string" ? "non-registry" : "missing-resolved",
        version,
      });
      continue;
    }
    // npm checks the platform before it looks for a script: a non-optional dependency no supported
    // platform admits fails `npm ci` with `EBADPLATFORM` whether or not it carries an install script,
    // and npm drops an optional one that fails the check.
    if (fetched && !isInstallableOnSupportedPlatform(entry, path)) {
      if (entry.optional === true) continue;
      excluded.push({ name, path, version });
      continue;
    }
    if (!carriesScript) continue;
    const identity = trustedLockIdentity(entry);
    if (identity === null) {
      unattestable.push({
        inBundle: false,
        name,
        path,
        reason: entry.resolved === undefined ? "missing-resolved" : "non-registry",
        version,
      });
      continue;
    }
    packages.push({ ...identity, inBundle: false, path });
  }
  return { excluded, packages, unattestable };
}

/** How the gate names each key form it will not approve, by parser reason. */
const INVALID_KEY_TEXT = {
  "dist-tag": "a dist-tag npm drops, so it approves nothing",
  empty: "not a package key npm can parse",
  name: "not a package name npm can parse",
  "non-registry":
    "not a canonical registry package key, and this repository approves registry pins only",
  range: "a version range npm drops, so it approves nothing",
  whitespace: "text npm cannot parse as an exact package version",
};

/**
 * Evaluate the `allowScripts` policy of a manifest against the install scripts a lockfile needs.
 * @param manifest - Parsed package.json value
 * @param lockValue - Parsed package-lock.json v3 value
 * @returns `{ findings, required, warnings }`; findings stop the install, warnings advise
 */
export function evaluateInstallScriptPolicy(manifest, lockValue) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Expected a package.json object");
  }
  const policy = manifest.allowScripts;
  if (
    policy !== undefined &&
    (policy === null || typeof policy !== "object" || Array.isArray(policy))
  ) {
    throw new Error("Expected package.json allowScripts to be an object");
  }

  const { excluded, packages, unattestable } = collectInstallScriptPackages(lockValue);
  const entries = Object.entries(policy ?? {}).map(([key, value]) => ({
    deny: value === false,
    key,
    padded: typeof key === "string" && key !== key.trim(),
    parsed: parseAllowScriptsKey(key),
    value,
  }));

  const findings = [];
  const warnings = [];
  for (const entry of entries) {
    if (entry.padded) {
      warnings.push({
        code: "padded-entry",
        detail: `allowScripts entry ${JSON.stringify(entry.key)} carries surrounding whitespace; npm trims it, so drop the padding to match what this repository writes`,
        key: entry.key,
        name: entry.parsed.name,
      });
    }
    if (entry.parsed.kind === "invalid") {
      const nonRegistry = entry.parsed.reason === "non-registry";
      findings.push({
        code: "invalid-entry",
        detail: `allowScripts entry ${JSON.stringify(entry.key)} is ${INVALID_KEY_TEXT[entry.parsed.reason] ?? INVALID_KEY_TEXT.name}`,
        key: entry.key,
        name: entry.parsed.name,
        remediation: nonRegistry
          ? "Depend on a canonical registry release instead, or remove the install scripts: a dependency npm fetches elsewhere has no accepted key here"
          : 'Use an exact name@version, or exact versions joined by " || "',
        versions: [],
      });
      continue;
    }
    if (entry.parsed.kind === "name-only" && entry.value === true) {
      findings.push({
        code: "unpinned",
        detail: `allowScripts entry ${JSON.stringify(entry.key)} approves every version of ${entry.parsed.name}; npm honours an unpinned entry, so every future version runs its install scripts unreviewed`,
        key: entry.key,
        name: entry.parsed.name,
        remediation: `Pin the entry to ${entry.parsed.name}@<exact version> the lockfile resolves, then run npm run check-install-scripts`,
        versions: [],
      });
    }
    if (entry.value !== true && entry.value !== false) {
      findings.push({
        code: "invalid-entry",
        detail: `allowScripts entry ${JSON.stringify(entry.key)} must be true or false, got ${JSON.stringify(entry.value)}`,
        key: entry.key,
        name: entry.parsed.name,
        remediation: "Use true to approve or false to deny the install scripts",
        versions: [],
      });
    }
  }

  const matchedKeys = new Set();
  for (const pkg of packages) {
    const sameName = entries.filter((entry) => entry.parsed.name === pkg.name);
    const covering = sameName.filter(
      (entry) =>
        entry.parsed.kind === "name-only" ||
        (entry.parsed.kind !== "invalid" && entry.parsed.versions.includes(pkg.version)),
    );
    for (const entry of covering) matchedKeys.add(entry.key);
    const approved = covering.filter((entry) => !entry.deny);
    const denied = covering.filter((entry) => entry.deny);
    // A denial wins over an approval, exactly as npm suppresses the script of a denied dependency.
    if (denied.length > 0) {
      const [firstDenied = null] = denied;
      warnings.push({
        code: "denied",
        detail: `${pkg.name}@${pkg.version} install scripts are suppressed by allowScripts entry ${JSON.stringify(firstDenied?.key)}${
          approved.length > 0 ? ", which overrides the approval of the same package" : ""
        }`,
        key: firstDenied?.key ?? null,
        name: pkg.name,
      });
      continue;
    }
    if (approved.length > 0) continue;
    findings.push({
      code: sameName.length > 0 ? "drift" : "missing",
      detail:
        sameName.length > 0
          ? `allowScripts pins ${sameName.map((entry) => JSON.stringify(entry.key)).join(", ")} for ${pkg.name}, but package-lock.json resolves ${pkg.name}@${pkg.version}`
          : `package-lock.json resolves ${pkg.name}@${pkg.version}, which has install scripts and no allowScripts entry`,
      key: sameName.length === 1 ? sameName[0].key : null,
      name: pkg.name,
      remediation:
        sameName.length > 0
          ? "npm run sync-install-scripts"
          : `Add allowScripts entry ${JSON.stringify(`${pkg.name}@${pkg.version}`)} after reviewing its install scripts`,
      versions: [pkg.version],
    });
  }

  for (const pkg of unattestable) {
    const label = pkg.version === "" ? pkg.name : `${pkg.name}@${pkg.version}`;
    findings.push({
      code: pkg.inBundle ? "bundled" : "unattestable",
      detail: pkg.inBundle
        ? `${label} is bundled at ${pkg.path} and has install scripts; npm never runs and never approves the install scripts of a bundled dependency`
        : `${label} at ${pkg.path} has install scripts and a ${pkg.reason} source; this gate attests canonical registry packages only`,
      key: null,
      name: pkg.name,
      remediation: pkg.inBundle
        ? "Unbundle the dependency, or remove its install scripts"
        : "Depend on a canonical registry release instead, or remove the install scripts",
      versions: [],
    });
  }

  for (const pkg of excluded) {
    findings.push({
      code: "platform",
      detail: `package-lock.json resolves ${pkg.name}@${pkg.version} at ${pkg.path}, whose os, cpu or libc constraint admits no platform this repository installs on; the dependency is not optional, so npm fails the install with EBADPLATFORM`,
      key: null,
      name: pkg.name,
      remediation:
        "Drop the dependency, or take a version that installs on darwin, linux and win32 on x64 and arm64",
      versions: [pkg.version],
    });
  }

  const resolvedVersions = new Map();
  for (const pkg of packages) {
    const versions = resolvedVersions.get(pkg.name) ?? new Set();
    versions.add(pkg.version);
    resolvedVersions.set(pkg.name, versions);
  }
  for (const entry of entries) {
    const approved = entry.parsed.versions;
    if (approved.length === 0) {
      if (matchedKeys.has(entry.key)) continue;
      warnings.push({
        code: "stale-entry",
        detail: `allowScripts entry ${JSON.stringify(entry.key)} matches no install-script dependency of package-lock.json; remove the entry from allowScripts`,
        key: entry.key,
        name: entry.parsed.name,
      });
      continue;
    }
    const resolved = resolvedVersions.get(entry.parsed.name) ?? new Set();
    const unmatched = approved.filter((version) => !resolved.has(version));
    if (unmatched.length === 0) continue;
    const pinEntirelyStale = unmatched.length === approved.length;
    // A wholly stale pin of a package the tree still resolves is what the rewrite moves; an entry of a
    // package that left the tree is removed by hand, because npm's own prune needs an installed tree this
    // gate runs before.
    warnings.push({
      code: pinEntirelyStale ? "stale-entry" : "stale-version",
      detail: pinEntirelyStale
        ? resolved.size > 0
          ? `allowScripts entry ${JSON.stringify(entry.key)} matches no install-script dependency of package-lock.json; npm run sync-install-scripts moves it onto the version the lockfile resolves`
          : `allowScripts entry ${JSON.stringify(entry.key)} matches no install-script dependency of package-lock.json; remove the entry from allowScripts`
        : `allowScripts entry ${JSON.stringify(entry.key)} approves ${unmatched.join(", ")}, which package-lock.json no longer resolves; drop that version from the entry`,
      key: entry.key,
      name: entry.parsed.name,
    });
  }

  return {
    findings,
    required: packages.map((pkg) => `${pkg.name}@${pkg.version}`).sort(),
    warnings,
  };
}

/**
 * Attest the npm configuration that turns the install-script policy into an install failure.
 *
 * `strict-allow-scripts` is the setting that makes `npm ci` fail on an uncovered install script;
 * `dangerously-allow-all-scripts` and an npmrc `allow-scripts` list both undo that enforcement, so the
 * gate reports a finding when the project npmrc drops the guarantee this gate documents.
 * @param text - Complete .npmrc text
 * @returns `{ findings }` fatal findings about the project npmrc
 */
export function evaluateNpmrcPolicy(text) {
  const values = parseNpmrc(text);
  const findings = [];
  const truthy = (value) => value !== undefined && value !== "" && value.toLowerCase() !== "false";
  if (values.get("strict-allow-scripts") !== "true") {
    findings.push({
      code: "npmrc",
      detail:
        ".npmrc does not set strict-allow-scripts=true; npm then runs the install scripts of an uncovered dependency with a notice instead of failing the install",
      key: null,
      name: null,
      remediation: "Set strict-allow-scripts=true in .npmrc",
      versions: [],
    });
  }
  if (truthy(values.get("dangerously-allow-all-scripts"))) {
    findings.push({
      code: "npmrc",
      detail:
        ".npmrc sets dangerously-allow-all-scripts, which runs every install script and bypasses the approval policy entirely",
      key: null,
      name: null,
      remediation: "Remove dangerously-allow-all-scripts from .npmrc",
      versions: [],
    });
  }
  if (values.has("allow-scripts")) {
    findings.push({
      code: "npmrc",
      detail:
        ".npmrc carries a second allow-scripts policy; package.json#allowScripts is the only approval record this repository reviews",
      key: null,
      name: null,
      remediation:
        "Remove allow-scripts from .npmrc and keep every approval in package.json#allowScripts",
      versions: [],
    });
  }
  return { findings };
}

/**
 * Decide whether a lockfile entry can be installed on a platform this repository installs on, exactly as
 * npm `checkPlatform` does: every `os`, `cpu` and `libc` constraint has to admit one candidate platform,
 * and a `libc` constraint never admits a platform without a libc variant.
 * @param entry - Lockfile package entry
 * @param description - Diagnostic source name
 * @returns Whether one installation platform is admitted
 */
export function isInstallableOnSupportedPlatform(entry, description) {
  return INSTALL_PLATFORMS.some((platform) => {
    if (
      entry.os !== undefined &&
      entry.os !== null &&
      !listAdmits(platform.os, entry.os, `${description} os`)
    ) {
      return false;
    }
    if (
      entry.cpu !== undefined &&
      entry.cpu !== null &&
      !listAdmits(platform.cpu, entry.cpu, `${description} cpu`)
    ) {
      return false;
    }
    if (entry.libc === undefined || entry.libc === null) return true;
    return platform.libc !== null && listAdmits(platform.libc, entry.libc, `${description} libc`);
  });
}

/**
 * Command-line entry.
 * @param options - Optional injected command dependencies
 */
export function main(options = {}) {
  runInstallScriptGate({ argv: process.argv.slice(2), ...options });
}

/**
 * Classify one `allowScripts` key with npm's grammar.
 * @param key - Key of the `allowScripts` map
 * @returns `{ kind, name, reason, versions }`; `kind` is `name-only`, `version`, `disjunction` or
 * `invalid`, and `reason` explains an invalid key
 */
export function parseAllowScriptsKey(key) {
  const invalid = (reason) => ({ kind: "invalid", name: null, reason, versions: [] });
  if (typeof key !== "string") return invalid("empty");
  // npm parses an entry key with `npm-package-arg`, which tolerates surrounding whitespace.
  const text = key.trim();
  if (text === "") return invalid("empty");
  if (/^[./]/.test(text) || /[:#]/.test(text)) return invalid("non-registry");
  const atIndex = text.indexOf("@", text.startsWith("@") ? 1 : 0);
  if (atIndex < 0) {
    return /\s/.test(text)
      ? invalid("whitespace")
      : PACKAGE_NAME.test(text)
        ? { kind: "name-only", name: text, reason: null, versions: [] }
        : invalid("name");
  }
  const name = text.slice(0, atIndex);
  const spec = text.slice(atIndex + 1);
  if (!PACKAGE_NAME.test(name)) return invalid("name");
  if (spec === "") return invalid("empty");
  if (spec === "*") return { kind: "name-only", name, reason: null, versions: [] };
  if (!DISJUNCTION_SPEC.test(spec)) {
    return invalid(/[*^~>=<(]/.test(spec) ? "range" : "whitespace");
  }
  const parts = spec.split("||").map((part) => part.trim());
  const offending = parts.find((part) => !EXACT_VERSION.test(part));
  if (offending !== undefined) {
    return invalid(DIST_TAG.test(offending) ? "dist-tag" : "range");
  }
  return {
    kind: parts.length === 1 ? "version" : "disjunction",
    name,
    reason: null,
    versions: parts,
  };
}

/**
 * Parse the `key = value` pairs of an npmrc text as npm's INI parser reads them: a bare `key` line means
 * `true`, a `key[]` suffix declares an array entry, and a `[section]` header is skipped.
 * @param text - Complete npmrc text
 * @returns Lower-cased keys mapped to their trimmed values
 */
export function parseNpmrc(text) {
  const values = new Map();
  if (typeof text !== "string") throw new Error("Invalid npmrc text");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    if (trimmed.startsWith("[")) continue;
    const separator = trimmed.indexOf("=");
    const rawKey = (separator === -1 ? trimmed : trimmed.slice(0, separator)).trim().toLowerCase();
    if (rawKey === "") continue;
    const key = rawKey.endsWith("[]") ? rawKey.slice(0, -2) : rawKey;
    if (key === "") continue;
    values.set(key, separator === -1 ? "true" : trimmed.slice(separator + 1).trim());
  }
  return values;
}

/**
 * Compute the `allowScripts` map that covers the install scripts a lockfile needs, without naming a
 * package the manifest does not already approve. Each drifted package whose keys are all exact
 * approvals is rewritten onto the single newer version the lockfile resolves, so a rewrite never
 * widens an approval. A downgrade, a tree resolving several versions of one package, a disjunction,
 * a denial, an unpinned key, a map holding a value that is not a boolean and an unknown package are
 * all left to a human.
 * @param manifest - Parsed package.json value
 * @param lockValue - Parsed package-lock.json v3 value
 * @returns `{ plan, updates }` with the replacement map and one line per rewritten key
 */
export function planAllowScriptsRewrite(manifest, lockValue) {
  const source = { ...(manifest?.allowScripts ?? {}) };
  let plan = source;
  const updates = [];
  // A value that is not a boolean is neither an approval nor a denial: only a human can fix it.
  if (Object.values(source).some((value) => typeof value !== "boolean")) {
    return { plan: source, updates };
  }
  const { findings } = evaluateInstallScriptPolicy(manifest, lockValue);
  const drifted = new Set(
    findings.filter((finding) => finding.code === "drift").map((finding) => finding.name),
  );
  const versionsByName = new Map();
  for (const pkg of collectInstallScriptPackages(lockValue).packages) {
    const versions = versionsByName.get(pkg.name) ?? new Set();
    versions.add(pkg.version);
    versionsByName.set(pkg.name, versions);
  }

  for (const [name, versionSet] of versionsByName) {
    if (!drifted.has(name)) continue;
    const keys = Object.keys(plan).filter((key) => parseAllowScriptsKey(key).name === name);
    if (keys.length === 0) continue;
    const pins = keys.map((key) => parseAllowScriptsKey(key));
    const rewritable = pins.every(
      (pin, index) => pin.kind === "version" && plan[keys[index] ?? ""] === true,
    );
    if (!rewritable) continue;
    // Never widen an approval: one newer version only, never a downgrade or a split tree.
    if (versionSet.size !== 1) continue;
    const [resolvedVersion = ""] = [...versionSet];
    const pinned = pins
      .flatMap((pin) => pin.versions)
      .sort(compareVersions)
      .at(-1);
    if (pinned === undefined || compareVersions(resolvedVersion, pinned) <= 0) continue;
    const rewritten = `${name}@${resolvedVersion}`;
    const next = {};
    let replaced = false;
    for (const key of Object.keys(plan)) {
      if (keys.includes(key)) {
        if (replaced) continue;
        replaced = true;
        next[rewritten] = true;
        updates.push(`"${key}" -> "${rewritten}"`);
        continue;
      }
      next[key] = plan[key];
    }
    plan = next;
  }
  return { plan, updates };
}

/**
 * Rewrite the `allowScripts` block of a package.json text in place, leaving every other byte alone.
 * @param manifestText - Complete package.json text
 * @param plan - Replacement `allowScripts` map
 * @returns Updated package.json text
 */
export function renderAllowScriptsBlock(manifestText, plan) {
  const keyToken = '"allowScripts"';
  const keyIndex = manifestText.indexOf(keyToken);
  if (keyIndex === -1) throw new Error("package.json has no allowScripts object to update");
  if (manifestText.indexOf(keyToken, keyIndex + keyToken.length) !== -1) {
    throw new Error("package.json has more than one allowScripts key");
  }
  const braceIndex = manifestText.indexOf("{", keyIndex + keyToken.length);
  if (
    braceIndex === -1 ||
    !/^\s*:\s*$/.test(manifestText.slice(keyIndex + keyToken.length, braceIndex))
  ) {
    throw new Error("package.json allowScripts value is not an object");
  }

  let bodyEnd = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = braceIndex; index < manifestText.length; index += 1) {
    const character = manifestText[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        bodyEnd = index;
        break;
      }
    }
  }
  if (bodyEnd === -1) throw new Error("package.json allowScripts object is not balanced");

  const lineStart = manifestText.lastIndexOf("\n", keyIndex) + 1;
  const indent = /^[ \t]*/.exec(manifestText.slice(lineStart, keyIndex))?.[0] ?? "";
  const body = manifestText.slice(braceIndex + 1, bodyEnd);
  const entryIndent = /^[ \t]+"/.exec(body)?.[0]?.trimEnd() ?? `${indent}  `;
  const rendered = Object.entries(plan).map(([key, value]) => {
    if (typeof value !== "boolean") {
      throw new Error(`allowScripts plan entry ${JSON.stringify(key)} is not a boolean`);
    }
    return `${entryIndent}${JSON.stringify(key)}: ${value}`;
  });
  const prefix = manifestText.slice(0, braceIndex + 1);
  const suffix = manifestText.slice(bodyEnd);
  const updated = `${prefix}${rendered.length === 0 ? "" : `\n${rendered.join(",\n")}\n${indent}`}${suffix}`;
  if (JSON.stringify(JSON.parse(updated).allowScripts ?? {}) !== JSON.stringify(plan)) {
    throw new Error("Updated package.json allowScripts block does not match the plan");
  }
  return updated;
}

/**
 * Check or rewrite the install-script approvals of a project.
 * @param options - Command dependencies and mode
 * @param options.argv - Arguments after the node and script entries
 * @param options.lockfilePath - package-lock.json path
 * @param options.log - Standard output sink
 * @param options.manifestPath - package.json path
 * @param options.npmrcPath - .npmrc path
 * @param options.readLockfile - Lockfile reader
 * @param options.readManifest - Manifest reader
 * @param options.readNpmrc - npmrc reader
 * @param options.warn - Warning sink
 * @param options.writeManifest - Manifest writer
 * @returns `{ findings, plan, updates, warnings, write }`
 */
export function runInstallScriptGate(options = {}) {
  const {
    argv = [],
    lockfilePath = "package-lock.json",
    log = (message) => console.log(message),
    manifestPath = "package.json",
    npmrcPath = ".npmrc",
    readLockfile = (filePath) => readBoundedFile(filePath, filePath, MAXIMUM_LOCKFILE_BYTES),
    readManifest = (filePath) => readBoundedFile(filePath, filePath, MAXIMUM_MANIFEST_BYTES),
    readNpmrc = (filePath) =>
      existsSync(filePath) ? readBoundedFile(filePath, filePath, MAXIMUM_NPMRC_BYTES) : "",
    warn = (message) => console.warn(message),
    writeManifest = (filePath, text) => writeFileSync(filePath, text),
  } = options;
  const unexpected = argv.find((argument) => argument !== "--write");
  if (unexpected !== undefined) throw new Error(`Unknown argument: ${unexpected}`);
  const write = argv.includes("--write");

  const manifestText = readManifest(manifestPath);
  assertSize(manifestText, manifestPath, MAXIMUM_MANIFEST_BYTES);
  const lockText = readLockfile(lockfilePath);
  assertSize(lockText, lockfilePath, MAXIMUM_LOCKFILE_BYTES);
  const manifest = parseJson(manifestText, manifestPath);
  const lockValue = parseJson(lockText, lockfilePath);
  let { findings, required, warnings } = evaluateInstallScriptPolicy(manifest, lockValue);
  // The `.npmrc` attestation never blocks a rewrite of drifted approvals, so it joins the findings last.
  const enforcement = evaluateNpmrcPolicy(readNpmrc(npmrcPath)).findings;

  for (const warning of warnings) warn(`install-scripts: ${warning.detail}`);

  let plan = null;
  let updates = [];
  // A rewrite moves stale exact approvals only; any other finding is a human decision, so the
  // manifest keeps its bytes and the findings below carry the fix.
  const rewritable = findings.every((finding) => finding.code === "drift");
  if (write && rewritable) {
    const rewrite = planAllowScriptsRewrite(manifest, lockValue);
    plan = rewrite.plan;
    updates = rewrite.updates;
    if (updates.length > 0) {
      const updated = renderAllowScriptsBlock(manifestText, plan);
      const rerun = evaluateInstallScriptPolicy(parseJson(updated, manifestPath), lockValue);
      if (rerun.findings.length > 0) {
        log("Kept package.json unchanged: the rewrite still leaves unapproved install scripts");
      } else {
        writeManifest(manifestPath, updated);
        for (const update of updates) log(`Rewrote allowScripts ${update}`);
        for (const warning of rerun.warnings.filter(
          (entry) => !warnings.some((seen) => seen.key === entry.key),
        )) {
          warn(`install-scripts: ${warning.detail}`);
        }
        findings = rerun.findings;
        required = rerun.required;
      }
    }
  }

  if (write && !rewritable && findings.length > 0) {
    log(
      "Kept package.json unchanged: npm run sync-install-scripts moves drifted pins only when they are the only findings",
    );
  }

  findings = [...findings, ...enforcement];

  if (findings.length > 0) {
    throw new Error(
      `${findings.length} install-script approval problem(s):\n${findings
        .map((finding, index) => formatFinding(finding, index))
        .join("\n")}`,
    );
  }
  log(
    `Verified install-script approvals for ${required.length} install-script dependenc${required.length === 1 ? "y" : "ies"}.`,
  );
  return { findings, plan, updates, warnings, write };
}

/**
 * Derive the trusted name and version of a registry dependency from the raw text of its `resolved`
 * tarball URL, exactly as npm matches an approval against it.
 * @param entry - Lockfile package entry
 * @returns `{ name, version }`, or `null` when the identity cannot be attested
 */
export function trustedLockIdentity(entry) {
  const resolved = entry.resolved;
  if (entry.link === true || typeof resolved !== "string") return null;
  let url;
  try {
    url = new URL(resolved);
  } catch {
    return null;
  }
  if (url.origin !== CANONICAL_REGISTRY_ORIGIN || url.username || url.password) return null;
  if (url.search !== "" || url.hash !== "") return null;
  const pathname = url.pathname;
  const match = /^\/(.+)\/-\/([^/]+)\.tgz$/.exec(pathname);
  if (!match) return null;
  const name = match[1] ?? "";
  const file = match[2] ?? "";
  const basename = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  if (!PACKAGE_NAME.test(name) || !file.startsWith(`${basename}-`)) return null;
  const version = file.slice(basename.length + 1);
  if (!EXACT_VERSION.test(version)) return null;
  if (typeof entry.version === "string" && entry.version !== version) return null;
  if (typeof entry.name === "string" && entry.name !== "" && entry.name !== name) return null;
  return { name, version };
}

/**
 * Reject oversized text before parsing.
 * @param text - File text
 * @param description - Diagnostic source name
 * @param maximumBytes - Accepted size bound
 */
function assertSize(text, description, maximumBytes) {
  if (Buffer.byteLength(text, "utf8") > maximumBytes) {
    throw new Error(`${description} exceeds maximum size of ${maximumBytes} UTF-8 bytes`);
  }
}

/**
 * Order two prerelease parts dot by dot, comparing numeric identifiers as numbers, as npm semver does.
 * @param left - Prerelease part of the left version
 * @param right - Prerelease part of the right version
 * @returns Comparison result
 */
function comparePrerelease(left, right) {
  const leftParts = left.split(".");
  const rightParts = right.split(".");
  const shared = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < shared; index += 1) {
    const leftPart = leftParts[index];
    const rightPart = rightParts[index];
    // A shorter set of identifiers precedes a longer one when every shared identifier is equal.
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumber = /^\d+$/.test(leftPart);
    const rightNumber = /^\d+$/.test(rightPart);
    // A numeric identifier has lower precedence than a non-numeric one.
    if (leftNumber && rightNumber) return Number(leftPart) - Number(rightPart);
    if (leftNumber) return -1;
    if (rightNumber) return 1;
    return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

/**
 * Order exact versions so a rewrite can compare the pinned version with the resolved one.
 * @param left - Exact version
 * @param right - Exact version
 * @returns Comparison result
 */
function compareVersions(left, right) {
  const [leftCore = "", leftPre = ""] = splitVersion(left);
  const [rightCore = "", rightPre = ""] = splitVersion(right);
  const leftParts = leftCore.split(".").map((part) => Number(part));
  const rightParts = rightCore.split(".").map((part) => Number(part));
  for (let index = 0; index < 3; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (leftPre === rightPre) return 0;
  // A version with a prerelease precedes the same version without one, as npm semver orders them.
  if (leftPre === "") return 1;
  if (rightPre === "") return -1;
  return comparePrerelease(leftPre, rightPre);
}

/**
 * Normalise one `os`, `cpu` or `libc` constraint list, rejecting the shapes no lockfile writer produces.
 * @param constraint - Lockfile constraint value
 * @param description - Diagnostic source name
 * @returns Normalised constraint values
 */
function constraintValues(constraint, description) {
  const values = Array.isArray(constraint) ? constraint : [constraint];
  if (values.length === 0) {
    throw new Error(`Invalid empty ${description} constraint`);
  }
  if (values.some((value) => typeof value !== "string" || value.replace("!", "").trim() === "")) {
    throw new Error(`Invalid ${description} constraint`);
  }
  const normalized = values.map((value) => value.trim());
  if (normalized.some((value) => value !== value.trim() || value.includes(" ") || value === "!")) {
    throw new Error(`Invalid ${description} constraint`);
  }
  return normalized;
}

/**
 * Report whether a lockfile entry declares an install-time lifecycle script of its own.
 *
 * npm runs the `prepare` script of a dependency it does not fetch from a registry, so such a dependency
 * counts as script-carrying on `prepare` alone; a registry dependency does not run `prepare` on install.
 * @param entry - Lockfile package entry
 * @param path - Lockfile package path
 * @returns Whether npm would gate this entry even without the `hasInstallScript` flag
 */
function declaresInstallScript(entry, path) {
  const scripts = entry.scripts;
  if (scripts === undefined || scripts === null) return false;
  if (typeof scripts !== "object" || Array.isArray(scripts)) {
    throw new Error(`Invalid scripts map at ${path}`);
  }
  const hooks = isRegistryShaped(entry)
    ? ["install", "postinstall", "preinstall"]
    : ["install", "postinstall", "preinstall", "prepare"];
  return hooks.some((hook) => typeof scripts[hook] === "string" && scripts[hook].trim() !== "");
}

/**
 * Format one fatal finding.
 * @param finding - Fatal finding
 * @param index - Position in the collection
 * @returns Message line
 */
function formatFinding(finding, index) {
  const fix = finding.remediation === null ? "" : `\n     Fix: ${finding.remediation}`;
  return `  ${index + 1}. ${finding.detail}${fix}`;
}

/**
 * Report whether npm would fetch a lockfile entry from the canonical registry origin.
 *
 * This is the origin part of {@link trustedLockIdentity}, without the tarball name and version shape: an
 * entry npm fetches from any other origin carries an approval this repository cannot write.
 * @param entry - Lockfile package entry
 * @returns Whether the `resolved` location is the canonical registry origin
 */
function isCanonicalRegistryOrigin(entry) {
  const resolved = entry.resolved;
  if (typeof resolved !== "string") return false;
  let url;
  try {
    url = new URL(resolved);
  } catch {
    return false;
  }
  return (
    url.origin === CANONICAL_REGISTRY_ORIGIN &&
    !url.username &&
    !url.password &&
    url.search === "" &&
    url.hash === ""
  );
}

/**
 * Report whether npm would read a lockfile entry as a registry dependency, matching its own shape check.
 * @param entry - Lockfile package entry
 * @returns Whether the resolved location looks like a registry tarball
 */
function isRegistryShaped(entry) {
  const resolved = entry.resolved;
  if (typeof resolved !== "string") return true;
  return /^https?:\/\/[^/]+\/.+\/-\/[^/]+-\d/.test(resolved);
}

/**
 * Admit one platform value against a constraint list, as the npm `checkList` helper does: a lone `any`
 * admits every value, a `!` match rejects, and a list of only negations admits anything else.
 * @param value - Platform value of one candidate installation platform
 * @param constraint - Lockfile constraint value
 * @param description - Diagnostic source name
 * @returns Whether the value is admitted
 */
function listAdmits(value, constraint, description) {
  const normalized = constraintValues(constraint, description);
  if (normalized.length === 1 && normalized[0] === "any") return true;
  let negated = 0;
  let match = false;
  for (const entry of normalized) {
    if (!entry.startsWith("!")) {
      match = match || entry === value;
      continue;
    }
    negated += 1;
    if (entry.slice(1) === value) return false;
  }
  return match || negated === normalized.length;
}

/**
 * Infer a package name from its lockfile path.
 * @param path - Lockfile package path
 * @returns Inferred name, or `null` when the path carries none
 */
function nameFromLockfilePath(path) {
  const marker = "node_modules/";
  const markerIndex = typeof path === "string" ? path.lastIndexOf(marker) : -1;
  if (markerIndex < 0) return null;
  const suffix = path.slice(markerIndex + marker.length);
  const segments = suffix.split("/");
  if (suffix.startsWith("@")) return segments.length >= 2 ? `${segments[0]}/${segments[1]}` : null;
  return segments[0] === "" ? null : segments[0];
}

/**
 * Parse JSON with a source-named diagnostic.
 * @param text - JSON text
 * @param description - Diagnostic source name
 * @returns Parsed JSON value
 */
function parseJson(text, description) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${description} is not valid JSON`, { cause: error });
  }
}

/**
 * Read a file after a cheap filesystem-size check.
 * @param filePath - File path
 * @param description - Diagnostic source name
 * @param maximumBytes - Accepted size bound
 * @returns Complete UTF-8 file text
 */
function readBoundedFile(filePath, description, maximumBytes) {
  if (statSync(filePath).size > maximumBytes) {
    throw new Error(`${description} exceeds maximum size of ${maximumBytes} UTF-8 bytes`);
  }
  return readFileSync(filePath, "utf8");
}

/**
 * Split an exact version into its core and its prerelease part.
 * @param version - Exact version
 * @returns `[core, prerelease]`, with an empty prerelease when the version has none
 */
function splitVersion(version) {
  const dash = version.indexOf("-");
  return dash === -1 ? [version, ""] : [version.slice(0, dash), version.slice(dash + 1)];
}
