export interface AllowScriptsKey {
  kind: AllowScriptsKeyKind;
  name: null | string;
  reason: AllowScriptsKeyReason | null;
  versions: string[];
}

/** Classification of one `allowScripts` key. */
export type AllowScriptsKeyKind = "disjunction" | "invalid" | "name-only" | "version";

/** Reason an `allowScripts` key cannot be honoured by npm. */
export type AllowScriptsKeyReason =
  "dist-tag" | "empty" | "name" | "non-registry" | "padded" | "range" | "whitespace";

export type AllowScriptsPlan = Record<string, boolean>;

export interface InstallScriptGateOptions {
  argv?: string[];
  lockfilePath?: string;
  log?: (message: string) => void;
  manifestPath?: string;
  readLockfile?: (filePath: string) => string;
  readManifest?: (filePath: string) => string;
  warn?: (message: string) => void;
  writeManifest?: (filePath: string, text: string) => void;
}

export interface InstallScriptGateResult {
  findings: PolicyFinding[];
  plan: AllowScriptsPlan | null;
  updates: string[];
  warnings: PolicyWarning[];
  write: boolean;
}

export interface InstallScriptPackage {
  inBundle: false;
  name: string;
  path: string;
  version: string;
}

export interface InstallScriptPackages {
  packages: InstallScriptPackage[];
  unattestable: UnattestablePackage[];
}

export interface PolicyEvaluation {
  findings: PolicyFinding[];
  required: string[];
  warnings: PolicyWarning[];
}

export interface PolicyFinding {
  code: PolicyFindingCode;
  detail: string;
  key: null | string;
  name: null | string;
  remediation: null | string;
  versions: string[];
}

/** Fatal problem that makes `npm ci` fail or leaves an install script unreviewed. */
export type PolicyFindingCode =
  "bundled" | "drift" | "invalid-entry" | "missing" | "unattestable" | "unpinned";

export interface PolicyWarning {
  code: PolicyWarningCode;
  detail: string;
  key: null | string;
  name: null | string;
}

/** Advisory note that does not stop an installation. */
export type PolicyWarningCode = "denied" | "stale-entry" | "stale-version";

export interface RewritePlan {
  plan: AllowScriptsPlan;
  updates: string[];
}

export interface UnattestablePackage {
  inBundle: boolean;
  name: string;
  path: string;
  reason: "bundled" | "missing-resolved" | "non-registry";
  version: string;
}

/** Maximum UTF-8 byte size accepted for every package.json input. */
export const MAXIMUM_MANIFEST_BYTES: number;
/** Maximum UTF-8 byte size accepted for every package-lock.json input. */
export const MAXIMUM_LOCKFILE_BYTES: number;

export function collectInstallScriptPackages(lockValue: unknown): InstallScriptPackages;
export function evaluateInstallScriptPolicy(
  manifest: unknown,
  lockValue: unknown,
): PolicyEvaluation;
export function isInstallableOnSupportedPlatform(
  entry: { cpu?: unknown; libc?: unknown; os?: unknown },
  description: string,
): boolean;
export function main(options?: InstallScriptGateOptions): void;
export function parseAllowScriptsKey(key: unknown): AllowScriptsKey;
export function planAllowScriptsRewrite(manifest: unknown, lockValue: unknown): RewritePlan;
export function renderAllowScriptsBlock(manifestText: string, plan: AllowScriptsPlan): string;
export function runInstallScriptGate(options?: InstallScriptGateOptions): InstallScriptGateResult;
export function trustedLockIdentity(entry: {
  link?: unknown;
  name?: unknown;
  resolved?: unknown;
  version?: unknown;
}): null | { name: string; version: string };
