/**
 * Install-script approval gate for `package.json#allowScripts` and `package-lock.json`.
 *
 * npm runs the `preinstall`, `install` and `postinstall` lifecycle scripts of a dependency only when
 * the `allowScripts` policy of the project covers that dependency, and `strict-allow-scripts` turns
 * every uncovered dependency into an `npm ci` failure. Because an approval pin is an exact version, a
 * dependency update that moves such a package breaks the install until someone re-approves it.
 *
 * This gate reads the two manifests only: no dependency installation, no registry request, no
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
 * - A dependency counts as script-carrying when the lockfile flags it with `hasInstallScript` or
 *   when it declares a `preinstall`, `install` or `postinstall` script itself.
 * - A dependency whose `os`, `cpu` or `libc` constraint excludes every platform this repository
 *   installs on is inert, exactly as npm skips installing it.
 * - Bundled dependencies never run install scripts and cannot be approved.
 */
import { readFileSync, statSync, writeFileSync } from "node:fs";

/** Maximum UTF-8 byte size accepted for every package-lock.json input. */
export const MAXIMUM_LOCKFILE_BYTES = 2 * 1024 * 1024;
/** Maximum UTF-8 byte size accepted for every package.json input. */
export const MAXIMUM_MANIFEST_BYTES = 1024 * 1024;

const CANONICAL_REGISTRY_ORIGIN = "https://registry.npmjs.org";
const DISJUNCTION_SPEC = /^[^\s|]+(?:\s*\|\|\s*[^\s|]+)*$/;
const DIST_TAG = /^[A-Za-z][A-Za-z0-9._-]*$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const PACKAGE_NAME = /^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Operating systems and CPU architectures on which this repository installs dependencies. */
const INSTALL_PLATFORMS = [
  ["darwin", "arm64"],
  ["darwin", "x64"],
  ["linux", "arm64"],
  ["linux", "x64"],
  ["win32", "arm64"],
  ["win32", "x64"],
];
const SUPPORTED_OS = [...new Set(INSTALL_PLATFORMS.map(([platformOs]) => platformOs))];
const SUPPORTED_CPU = [...new Set(INSTALL_PLATFORMS.map(([, cpu]) => cpu))];
/** libc variants this repository installs on; every other variant makes a dependency inert. */
const SUPPORTED_LIBC = ["glibc"];

/**
 * Collect the lockfile dependencies whose install scripts npm gates behind `allowScripts`.
 * @param lockValue - Parsed package-lock.json v3 value
 * @returns `{ packages, unattestable }` install-script dependencies and those without an attested identity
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
    if (entry.hasInstallScript !== true && !declaresInstallScript(entry, path)) continue;
    const declared = nameFromLockfilePath(path);
    const name =
      typeof entry.name === "string" && entry.name !== "" ? entry.name : (declared ?? path);
    const version = typeof entry.version === "string" ? entry.version : "";
    if (entry.inBundle === true) {
      unattestable.push({ inBundle: true, name, path, reason: "bundled", version });
      continue;
    }
    if (!isInstallableOnSupportedPlatform(entry, path)) continue;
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
  return { packages, unattestable };
}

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

  const { packages, unattestable } = collectInstallScriptPackages(lockValue);
  const entries = Object.entries(policy ?? {}).map(([key, value]) => ({
    deny: value === false,
    key,
    parsed: parseAllowScriptsKey(key),
    value,
  }));

  const findings = [];
  const warnings = [];
  for (const entry of entries) {
    if (entry.parsed.kind === "invalid") {
      findings.push({
        code: "invalid-entry",
        detail: `allowScripts entry ${JSON.stringify(entry.key)} is ${entry.parsed.reason}; npm drops such an entry, so it approves nothing`,
        key: entry.key,
        name: entry.parsed.name,
        remediation: 'Use an exact name@version, or exact versions joined by " || "',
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
        remediation: `Pin the entry to ${entry.parsed.name}@<exact version>, then run npm run sync-install-scripts`,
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
    if (approved.length > 0) continue;
    const denied = covering.filter((entry) => entry.deny);
    if (denied.length > 0) {
      warnings.push({
        code: "denied",
        detail: `${pkg.name}@${pkg.version} install scripts are suppressed by allowScripts entry ${JSON.stringify(denied[0].key)}`,
        key: denied[0].key,
        name: pkg.name,
      });
      continue;
    }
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
        : "Review the install scripts and record the approval manually",
      versions: [],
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
        detail: `allowScripts entry ${JSON.stringify(entry.key)} matches no install-script dependency of package-lock.json; run npm install-scripts prune`,
        key: entry.key,
        name: entry.parsed.name,
      });
      continue;
    }
    const resolved = resolvedVersions.get(entry.parsed.name) ?? new Set();
    const unmatched = approved.filter((version) => !resolved.has(version));
    if (unmatched.length === 0) continue;
    const whollyStale = unmatched.length === approved.length;
    // A wholly stale pin of a package the tree still resolves is what the rewrite moves; a package
    // that left the tree altogether is npm's own prune.
    const fix =
      whollyStale && resolved.size > 0
        ? "run npm run sync-install-scripts"
        : "run npm install-scripts prune";
    warnings.push({
      code: whollyStale ? "stale-entry" : "stale-version",
      detail: whollyStale
        ? `allowScripts entry ${JSON.stringify(entry.key)} matches no install-script dependency of package-lock.json; ${fix}`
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
 * Decide whether a lockfile entry can be installed on a platform this repository installs on.
 * @param entry - Lockfile package entry
 * @param description - Diagnostic source name
 * @returns Whether the operating system, CPU and libc constraints admit an installation platform
 */
export function isInstallableOnSupportedPlatform(entry, description) {
  return (
    platformSatisfies(entry.os, SUPPORTED_OS, `${description} os`) &&
    platformSatisfies(entry.cpu, SUPPORTED_CPU, `${description} cpu`) &&
    platformSatisfies(entry.libc, SUPPORTED_LIBC, `${description} libc`)
  );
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
  const text = key.trim();
  if (text !== key) return invalid("padded");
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
 * Compute the `allowScripts` map that covers the install scripts a lockfile needs, without naming a
 * package the manifest does not already approve. Each stalled package whose keys are all exact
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
  const stalled = new Set(
    findings.filter((finding) => finding.code === "drift").map((finding) => finding.name),
  );
  const versionsByName = new Map();
  for (const pkg of collectInstallScriptPackages(lockValue).packages) {
    const versions = versionsByName.get(pkg.name) ?? new Set();
    versions.add(pkg.version);
    versionsByName.set(pkg.name, versions);
  }

  for (const [name, versionSet] of versionsByName) {
    if (!stalled.has(name)) continue;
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
    !/^[ \t]*:[ \t]*$/.test(manifestText.slice(keyIndex + keyToken.length, braceIndex))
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
 * @param options.readLockfile - Lockfile reader
 * @param options.readManifest - Manifest reader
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
    readLockfile = (filePath) => readBoundedFile(filePath, filePath, MAXIMUM_LOCKFILE_BYTES),
    readManifest = (filePath) => readBoundedFile(filePath, filePath, MAXIMUM_MANIFEST_BYTES),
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
 * Order exact versions so a rewrite can compare the pinned version with the resolved one.
 * @param left - Exact version
 * @param right - Exact version
 * @returns Comparison result
 */
function compareVersions(left, right) {
  const [leftCore = "", leftPre = ""] = left.split("-");
  const [rightCore = "", rightPre = ""] = right.split("-");
  const leftParts = leftCore.split(".").map((part) => Number(part));
  const rightParts = rightCore.split(".").map((part) => Number(part));
  for (let index = 0; index < 3; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (leftPre === rightPre) return 0;
  if (leftPre === "") return 1;
  if (rightPre === "") return -1;
  return leftPre < rightPre ? -1 : 1;
}

/**
 * Report whether a lockfile entry declares an install-time lifecycle script of its own.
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
  return ["install", "postinstall", "preinstall"].some(
    (hook) => typeof scripts[hook] === "string" && scripts[hook].trim() !== "",
  );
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
 * Match one `os`, `cpu` or `libc` constraint, including `!` negation, against installation platforms.
 * @param constraint - Lockfile constraint value
 * @param candidates - Platform values this repository installs on
 * @param description - Diagnostic source name
 * @returns Whether any candidate platform is admitted
 */
function platformSatisfies(constraint, candidates, description) {
  if (constraint === undefined || constraint === null) return true;
  const values = Array.isArray(constraint) ? constraint : [constraint];
  if (values.length === 0) {
    throw new Error(`Invalid empty ${description} constraint`);
  }
  if (values.some((value) => typeof value !== "string" || value.replace("!", "").trim() === "")) {
    throw new Error(`Invalid ${description} constraint`);
  }
  const normalized = values.map((value) => value.trim());
  if (normalized.some((value) => value !== value.trim() || value.includes(" "))) {
    throw new Error(`Invalid ${description} constraint`);
  }
  const positive = normalized.filter((value) => !value.startsWith("!"));
  const negative = normalized
    .filter((value) => value.startsWith("!"))
    .map((value) => value.slice(1));
  if (normalized.some((value) => value === "!")) {
    throw new Error(`Invalid ${description} constraint`);
  }
  for (const candidate of candidates) {
    if (positive.length > 0 && !positive.includes(candidate)) continue;
    if (negative.includes(candidate)) continue;
    return true;
  }
  return false;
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
