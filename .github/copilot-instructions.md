# SAP AI Provider for Vercel AI SDK

SAP AI Provider is a TypeScript/Node.js library that provides seamless integration between SAP AI Core and the Vercel AI SDK. It enables developers to use SAP's AI services through the standardized AI SDK interface.

Always reference these instructions first and fallback to search or bash commands only when you encounter unexpected information that does not match the info here.

## Table of Contents

- [Working Effectively](#working-effectively)
- [Validation](#validation)
- [Common Tasks](#common-tasks)
- [Pull Request Review Guidelines](#pull-request-review-guidelines)

## Working Effectively

### Bootstrap and Install Dependencies

- **Prerequisites**: Node.js 22.12+ and npm 11.16+
- **Fresh install**: `npm install` -- takes ~25 seconds. NEVER CANCEL. Set timeout to 60+ seconds.
  - Use `npm install` when no package-lock.json exists (fresh clone)
  - The prepare script installs Lefthook hooks; it does not build the package
  - Run `npm run build` explicitly to create `dist/` artifacts
- **Existing install**: run `npm run check-lockfile-release-age` before `npm ci`; this local candidate
  gate needs registry access but no installed dependencies. Then allow ~15 seconds for
  `npm ci`; NEVER CANCEL and set timeout to 30+ seconds.
  - Use when package-lock.json already exists
  - Faster than `npm install` for CI/existing setups
- **Install-script policy**: `.npmrc` sets `strict-allow-scripts=true`, so `npm ci` runs install
  scripts only for the `allowScripts` entries of `package.json`. A dependency version change leaves
  its entry drifted and makes `npm ci` fail with `ESTRICTALLOWSCRIPTS` before any other check runs.
  Run `npm run check-install-scripts` before `npm ci`; it reads `package.json`, `package-lock.json`
  and `.npmrc` only, so it needs no installed dependencies. See Dependency Security for what the
  gate stops on and how to fix a finding.

### Building

- **Build main package**: `npm run build` -- takes ~3 seconds. Set timeout to 15+ seconds.
  - Builds V3, V2, and V4 artifact families serving root, `/v2`, `/v3`, and `/v4`.
  - Root and `/v3` share the same CommonJS, ESM, declarations and sourcemaps.
- **Watch main build**: `npm run build:watch` -- continuous rebuild of all main entrypoints.
- **Check main build outputs**: `npm run check-build` -- verifies V3, V2, and V4 artifacts.
- **Check the V4 facade explicitly**: `npm run check-build:v4`.
- **Check the standalone V2 freeze**: `npm run check-v2-package` -- reads the npm registry and stops when the freeze cannot be attested: a version set that differs from the 53 frozen versions (any added or removed version), a `latest` dist-tag that moved away from that version or that the versions table does not list, another dist-tag pointing outside that table, a version key outside the gate's grammar or length cap, a version record whose own `name` or `version` does not match its key, or a document it cannot read, including a registry that answers 404; otherwise it reports how many published versions carry the deprecation message. Takes ~1 second. Set timeout to 15+ seconds.
- **Check standalone V2 deprecation coverage**: `npm run verify-v2-package` -- same registry read, exit 1 while any published version lacks the canonical deprecation message. Not part of CI until the one-time write has run; `ARCHITECTURE.md` (Build Process) owns that rule.

**Versioned Entrypoint Architecture:**

This repository publishes one npm package:

- `@jerome-benoit/sap-ai-provider` — V3 root plus `/v2`, `/v3`, and `/v4` subpaths.

The standalone `@jerome-benoit/sap-ai-provider-v2` package is deprecated and frozen at
5.1.2: it receives no further release, and `npm run check-v2-package` guards that freeze
in continuous integration. That guard detects rather than prevents. The published 5.1.2 manifest records publication
by a trusted publisher; it does not establish whether a trusted-publisher configuration is
still active. Verify and remove any still-active trusted-publisher configuration in the npm
package settings. A pull request can delete the guard step, so also require the guard to
pass in branch protection. These preventive controls live outside this repository.

Use the root or identical `/v3` entrypoint for AI SDK 6, `/v4` for AI SDK 7, and the
`/v2` subpath for AI SDK 5 and AI SDK 6 compatibility. Package release versions, provider
specifications (V2/V3/V4), and AI SDK majors (5/6/7) are independent.

### Testing

- **Run the canonical Node.js suite**: `npm run test:node` (`npm test` is an alias) -- takes ~1 second. Set timeout to 15+ seconds.
- **Run Edge runtime tests**: `npm run test:edge` -- takes ~1 second. Set timeout to 15+ seconds.
- **Watch Node.js tests**: `npm run test:node:watch` (`npm run test:watch` is an alias)

The Edge suite tests provider source behavior. Published bundles still use
Node built-ins through the ESM banner and SAP SDK dependencies; passing this
suite does not establish deployability to an Edge isolate without Node compatibility.

### Dependency Security

- `strict-allow-scripts=true` in `.npmrc` makes `npm ci` run install scripts only for the
  `allowScripts` entries of `package.json`. Every entry here pins an exact `name@version`, and a
  dependency version change that leaves such a pin behind fails `npm ci` with
  `ESTRICTALLOWSCRIPTS`. `npm run check-install-scripts` (entry
  `scripts/check-install-scripts-cli.mjs`, library `scripts/check-install-scripts.mjs`, types
  `scripts/check-install-scripts.d.mts`) is the dependency-free gate that reads `package.json`,
  `package-lock.json` and `.npmrc` only. It stops on a missing, malformed, unpinned, or drifted
  approval, on a package the manifest never approved, on a dependency under `node_modules` npm
  fetches from anywhere but the canonical registry (npm runs the `prepare` script of such a
  dependency and a lockfile carries no `scripts` map), on a non-optional dependency whose `os`,
  `cpu` or `libc` constraint admits none of the platforms this repository installs on (`npm ci`
  fails with `EBADPLATFORM`), and on an `.npmrc` that drops `strict-allow-scripts=true` or adds
  `dangerously-allow-all-scripts` or `allow-scripts`. It names the package and the fix. npm does
  honour a bare name or a `name@*` key as covering every version, so the gate reports an unpinned
  approval instead of accepting it. It only warns about a `false` denial, an entry key padded with
  spaces that npm trims, and an approval naming a version the lockfile no longer resolves.
  `npm run sync-install-scripts` rewrites an exact pin of an already approved package onto the
  version the lockfile resolves, by semver precedence, and only while a drifted pin is the only
  finding: it never adds a package, never downgrades, and never widens a key, so a new package, a
  disjunction, a denial, an unpinned entry, or a tree holding two versions of one package stays a
  human decision. The gate cannot read the code behind an approval: it trusts the lockfile
  `hasInstallScript` flag, and it does not model `engines`, so reading the dependency stays
  mandatory. CI runs the check in the step `Check install-script approvals` of
  `.github/workflows/check-pr.yaml` before `npm ci`. No workflow rewrites `allowScripts`, so a
  dependency PR that bumps an approved package needs `npm run sync-install-scripts` on its branch
  and an explicit review of that line. The pre-commit hook runs the check when `package.json`,
  `package-lock.json` or `.npmrc` is staged. Never bypass with `--dangerously-allow-all-scripts`.
- Run `npm run check-dependency-audit` with registry access. Its entry is
  `scripts/check-dependency-audit-cli.ts`, and the checker library runs nothing on import. It forces production,
  development, optional, and peer scopes despite inherited npm `omit` settings, and audits the
  committed `package-lock.json` alone, ignoring `node_modules`, so every reported node is a
  lockfile instance.
  Every canonical `https://github.com/advisories/GHSA-…` reference without an exception entry
  is looked up in the GitHub Advisory Database, the upstream source of npm audit data, so CI
  also needs `https://api.github.com`. GitHub retracts an advisory with a `withdrawn_at`
  timestamp: the checker prints `Withdrawn advisory ignored: <GHSA-id>` and drops the
  reference before policy validation, so a retraction needs no exception, while a response
  without that timestamp keeps the advisory in the gate. It validates the vulnerability
  records it consumes first, so a retraction can never mask a malformed report. A
  vulnerability whose causes are all withdrawn advisories disappears; one left with advisory
  causes only reports the most severe retained one; one that keeps a transitive cause keeps
  npm's severity. Lookup failures fail closed: transport errors, redirects, non-2xx
  responses including a deleted advisory (HTTP 404), an unexpected response origin, invalid
  JSON, a mismatched `ghsa_id`, an unparseable or future `withdrawn_at`, and a missing, stalled,
  or oversized body. CI runs it in the step `Check dependency vulnerabilities`
  of `.github/workflows/check-pr.yaml` and of `.github/workflows/npm-publish-packages.yml`,
  and supplies `GITHUB_TOKEN` for the advisory API rate limit.
  Record a temporary exception in the `allowedAdvisories` map of
  `scripts/check-dependency-audit.ts`, never in a manifest a pull request controls. Such an
  exception starts only from npm audit's exact nodes in the lockfile-v3 package-instance graph,
  using Node ancestor resolution semantics. Validation covers
  every edge up to the directly declared root anchor and the identity coherence of
  every edge entering that anchor; coherent shared references above it are not
  recursively treated as new provenance. Scope, severity, directness, and audit
  `effects`/`via` meta-links are also checked. npm 11 `fixAvailable` is validated as
  exactly `false`, `true`, or a strict named-version object; only literal `true`
  invalidates an allowlisted root vulnerability. An exception is enforced while it is used:
  an entry whose advisory the report no longer contains, an entry whose expiry has passed,
  and an expiry that is not a real `YYYY-MM-DD` calendar day all stop the gate.
- npm `min-release-age` filters resolution only; `npm ci` installs an existing
  lockfile verbatim. Policy is exactly 3 days against `https://registry.npmjs.org/`.
  The checker fetches raw canonical packuments directly, without redirects, caching
  one request per package. It uses only top-level `time[version]` and requires the
  matching `versions[version]` name, version, integrity, and tarball to equal the
  lockfile; unavailable, non-JSON, incomplete, or divergent metadata fails closed.
  Every decoded packument response body is limited to 64 MiB, every lockfile input
  to 2 MiB of UTF-8 data, and every deduplicated selection to 1,024 artifacts.
  Metadata uses at most eight concurrent requests, a 10-second complete-request
  timeout, and fail-fast cancellation.
- Default comparison lockfile:
  `3f869c5f5371b35e53ef38bae2173541ab6c209a:package-lock.json`. Only registry
  artifacts absent from that lockfile are age-validated. `-- --all` validates
  every artifact; `-- --base <full-git-sha>` selects another comparison lockfile.
  The trusted workflow resolves the exact PR head and base commits through the
  GitHub API, downloads only their raw lockfiles as data, and invokes
  `--head-lockfile <path> --base-lockfile <path>`. It never imports, checks out, or
  executes the head, then publishes status context
  `dependency-security/trusted-lockfile-release-age` on the exact PR head.
  PR/autofix gates are explicitly non-authoritative candidate checks. Releases require
  an exact-SHA successful `push` run on literal `main` of
  `.github/workflows/trusted-lockfile-release-age.yml` and re-run the checker. The
  trusted job has a 30-minute timeout.
- A branch ruleset must externally require that exact status context and restrict its
  source. The shared GitHub Actions App identity plus a context name cannot uniquely
  identify this workflow, so an organization required workflow/Actions event policy
  or dedicated external GitHub App is needed to prevent spoofing by a homonymous or
  untrusted workflow. External policy must also protect the trusted/release workflows,
  checker scripts, `.npmrc`, and `package.json`. No such external policy is
  claimed active.

### Type Checking and Linting

- **Type checking**: `npm run type-check` -- takes ~2 seconds. Set timeout to 15+ seconds.
- **Prettier formatting check**: `npm run prettier-check` -- takes ~1 second. Set timeout to 10+ seconds.
- **Auto-fix formatting**: `npm run prettier-fix`
- **Linting**: `npm run lint` -- takes ~2 seconds. Set timeout to 15+ seconds.
  - Runs `lint:md:all` (Markdown linting + TOC validation + Mermaid diagram validation) then ESLint
  - `lint:md` — markdownlint on all `*.md` files
  - `lint:md:toc` — validates Table of Contents via `scripts/check-toc.ts`
  - `lint:md:mermaid` — validates Mermaid diagrams in Markdown files
  - `lint:md:fix` — auto-fix Markdown lint issues
- **Auto-fix linting issues**: `npm run lint-fix`
- **Clean build outputs**: `npm run clean` -- removes `dist/` directory

### Development Workflow

**For comprehensive workflow and standards**, see [Contributing Guide](../CONTRIBUTING.md#development-workflow)

**Quick workflow summary:**

1. **Bootstrap**: `npm run check-lockfile-release-age && npm run check-install-scripts && npm ci` (always first)
2. **Make changes** in `/src`
3. **Validate**: `npm run check-lockfile-release-age && npm run check-dependency-audit && npm run type-check && npm run test:node && npm run test:edge && npm run prettier-check`
4. **Build**: `npm run build && npm run check-build`

## Validation

### Pre-commit Requirements

**ALWAYS run this command before committing (CI will fail otherwise):**

```bash
npm run check-install-scripts && npm run check-lockfile-release-age && npm run check-dependency-audit && npm run type-check && npm run test:node && npm run test:edge && npm run prettier-check && npm run lint && npm run build && npm run check-build && npm run check-v2-package
```

**Detailed checklist and standards**: See [Contributing Guide - Pre-Commit Checklist](../CONTRIBUTING.md#pre-commit-checklist)

### Manual Testing with Examples

**For environment setup and authentication**, see [Environment Setup](../ENVIRONMENT_SETUP.md)

- **Examples location**: `/examples`; examples target the V4 entrypoint with the AI SDK 7 development dependency
- **Running examples**: `npx tsx examples/example-simple-chat-completion.ts`
- **Authentication**: Examples use `AICORE_SERVICE_KEY` locally or `VCAP_SERVICES` on SAP BTP
- **Without credentials**: The simple example warns before making a request; authentication errors are reported by SAP AI SDK
- **Local setup**: Create `.env` with `AICORE_SERVICE_KEY=<your-service-key-json>`

### Complete End-to-End Validation Scenario

Since full example testing requires SAP credentials, validate changes using this comprehensive approach:

1. **Install and setup**: run `npm run check-lockfile-release-age && npm run check-install-scripts`,
   then `npm ci` when the lockfile exists (`npm install` is only for a checkout without one)
2. **Run all tests**: `npm run test:node && npm run test:edge`
3. **Build successfully**: `npm run build && npm run check-build`
4. **Type check passes**: `npm run type-check`
5. **Formatting is correct**: `npm run prettier-check`
6. **Try running an example**: `npx tsx examples/example-simple-chat-completion.ts`
7. **Expected result without credentials**: A warning followed by a SAP authentication/configuration error; successful requests require valid credentials

**Complete CI-like validation command:**

```bash
npm run check-install-scripts && npm run check-lockfile-release-age && npm run check-dependency-audit && npm run type-check && npm run test:node && npm run test:edge && npm run prettier-check && npm run lint && npm run build && npm run check-build && npm run check-v2-package
```

All commands should pass; execution time depends on the environment.

## Common Tasks

### Repository Structure

```text
.
├── .github/               # GitHub Actions workflows and configs
├── examples/              # Example usage files (AI SDK 7 / V4)
├── scripts/               # Build and publish scripts
│   ├── check-build-artifacts-cli.ts                  # Build artifact checker command entry
│   ├── check-lockfile-release-age-cli.mjs            # Release-age gate command entry
│   ├── check-toc.ts                                  # Markdown TOC validation (used by lint:md:toc)
│   ├── check-toc.test.ts                              # Tests for check-toc
│   ├── check-package-exports.ts                       # ESM/CommonJS declaration routing validation
│   ├── v2-package-deprecation.ts                       # Standalone V2 freeze and deprecation library
│   ├── v2-package-deprecation-cli.ts                   # Standalone V2 freeze gate entry
│   └── v2-package-deprecation.node.test.ts             # Tests for the freeze gate
├── src/                   # TypeScript source code
│   │   # V3 Implementation (AI SDK 6: LanguageModelV3/EmbeddingModelV3)
│   ├── index.ts                                      # V3 public API exports (AI SDK 6 root)
│   ├── sap-ai-provider.ts                            # V3 provider factory
│   ├── sap-ai-language-model.ts                      # V3 language model
│   ├── sap-ai-embedding-model.ts                     # V3 embedding model
│   │
│   │   # V4 Facade Layer (AI SDK 7: LanguageModelV4/EmbeddingModelV4)
│   ├── index-v4.ts                                   # V4 public API exports (AI SDK 7 facade)
│   ├── sap-ai-provider-v4.ts                         # V4 provider factory
│   ├── sap-ai-language-model-v4.ts                   # Native Responses and legacy API dispatch
│   ├── sap-ai-embedding-model-v4.ts                  # V4 embedding model facade
│   ├── sap-ai-adapters-v4-to-v3.ts                   # Legacy API prompt normalization
│   ├── sap-ai-adapters-v3-to-v4.ts                   # Legacy API result and stream conversion
│   │
│   │   # V2 Facade Layer (AI SDK 5: LanguageModelV2/EmbeddingModelV2)
│   ├── index-v2.ts                                   # V2 public API exports (AI SDK 5 facade)
│   ├── sap-ai-provider-v2.ts                         # V2 provider factory
│   ├── sap-ai-language-model-v2.ts                   # V2 language model (wraps V3)
│   ├── sap-ai-embedding-model-v2.ts                  # V2 embedding model (wraps V3)
│   ├── sap-ai-adapters-v3-to-v2.ts                   # V3→V2 format conversion
│   │
│   │   # Shared Infrastructure
│   ├── sap-ai-provider-options.ts                    # Provider options & Zod schemas
│   ├── sap-ai-settings.ts                            # Settings and type definitions
│   ├── sap-ai-error.ts                               # Error handling system
│   ├── sap-ai-validation.ts                          # API resolution & validation
│   ├── sap-ai-strategy.ts                            # Strategy factory (lazy loading)
│   ├── language-model-invocation.ts                 # Shared per-call API preparation
│   ├── strategy-utils.ts                             # Shared strategy utilities
│   ├── stream-transformer.ts                         # SAP stream lifecycle and V3 event conversion
│   ├── base-language-model-strategy.ts              # Base class for language model strategies (Template Method)
│   ├── base-embedding-model-strategy.ts             # Base class for embedding model strategies (Template Method)
│   ├── orchestration-language-model-strategy.ts     # Orchestration API strategy
│   ├── orchestration-embedding-model-strategy.ts    # Orchestration embedding strategy
│   ├── foundation-models-language-model-strategy.ts # Foundation Models API strategy
│   ├── foundation-models-embedding-model-strategy.ts# Foundation Models embedding strategy
│   ├── convert-to-sap-messages.ts                   # Message format conversion
│   ├── responses-prompt.ts                          # Native V4 tagged-media and history preparation
│   ├── deep-merge.ts                                 # Deep merge utility
│   ├── version.ts                                    # Package version constant
│   └── *.test.ts                                     # Co-located unit tests
├── dist/                  # Build outputs (gitignored)
├── eslint.config.js      # ESLint flat configuration
├── package.json          # Dependencies and scripts
├── tsconfig.json         # TypeScript configuration
├── tsup.config.ts        # Main V3/V2/V4 build configuration
├── vitest.node.config.ts # Node.js test configuration
├── vitest.edge.config.ts # Edge runtime test configuration
├── README.md             # Getting started and usage guide
├── API_REFERENCE.md      # Complete API documentation
├── ARCHITECTURE.md       # Technical architecture and design
├── CONTRIBUTING.md       # Contribution guidelines and standards
├── ENVIRONMENT_SETUP.md  # Authentication and environment configuration
├── TROUBLESHOOTING.md    # Common issues and solutions
├── MIGRATION_GUIDE.md    # Version migration instructions
├── CURL_API_TESTING_GUIDE.md # Direct SAP AI Core API testing
└── AGENTS.md             # AI agent instructions
```

### Key Files to Understand

**Core Source Code (V3 - AI SDK 6 root and shared implementation):**

- **`src/index.ts`**: V3 public API exports - main package root for AI SDK 6
- **`src/sap-ai-provider.ts`**: V3 provider factory (`ProviderV3`)
- **`src/sap-ai-language-model.ts`**: V3 language model (`LanguageModelV3`)
- **`src/sap-ai-embedding-model.ts`**: V3 embedding model (`EmbeddingModelV3`)

**V4 Layer (AI SDK 7: native Responses, V3 compatibility for other APIs):**

- **`src/index-v4.ts`**: V4 public API exports
- **`src/sap-ai-provider-v4.ts`**: V4 provider factory (`ProviderV4`)
- **`src/sap-ai-language-model-v4.ts`**: Native Responses and legacy API dispatch
- **`src/sap-ai-embedding-model-v4.ts`**: V4 embedding facade wrapping V3
- **`src/language-model-invocation.ts`**: Shared per-call API resolution and validation
- **`src/responses-prompt.ts`**: Native V4 Responses history preparation
- **`src/sap-ai-adapters-v4-to-v3.ts`**: V4 prompt normalization for legacy APIs
- **`src/sap-ai-adapters-v3-to-v4.ts`**: Legacy API result and stream conversion

**V2 Facade Layer (AI SDK 5; also AI SDK 6 compatibility, wraps V3 internally):**

- **`src/index-v2.ts`**: V2 public API exports for the `/v2` subpath
- **`src/sap-ai-provider-v2.ts`**: V2 provider factory (`ProviderV2`, only `textEmbeddingModel()` for embeddings)
- **`src/sap-ai-language-model-v2.ts`**: V2 language model (wraps V3)
- **`src/sap-ai-embedding-model-v2.ts`**: V2 embedding model (wraps V3)
- **`src/sap-ai-adapters-v3-to-v2.ts`**: V3→V2 format conversion

**Build and Scripts:**

- **`package.json`**: All available npm scripts and dependencies
- **`tsup.config.ts`**: Main V3/V2/V4 build configuration
- **`scripts/v2-package-deprecation.ts`**: Standalone V2 freeze check and deprecation driver
- **`scripts/v2-package-deprecation-cli.ts`**: Command-line entry for `check`, `verify`, and `deprecate`
- **`examples/`**: Working examples of how to use the library

**Documentation:**

- **`README.md`**: Quick start guide and basic usage
- **`API_REFERENCE.md`**: Complete API documentation with all exports, types, and models
- **`ARCHITECTURE.md`**: System architecture and design decisions
- **`CONTRIBUTING.md`**: Development workflow, coding standards, and guidelines
- **`ENVIRONMENT_SETUP.md`**: Authentication setup and SAP AI Core configuration
- **`TROUBLESHOOTING.md`**: Common problems and their solutions
- **`MIGRATION_GUIDE.md`**: Package migration history and current entrypoint selection
- **`CURL_API_TESTING_GUIDE.md`**: Direct API testing without the SDK

### CI/CD Pipeline

- **GitHub Actions**: `.github/workflows/check-pr.yaml` runs on PRs targeting `main` and pushes to `main`
- **CI checks**: candidate dependency-free gates run before installs in validation and autofix; the separate `pull_request_target`/`push` trusted workflow never checks out or executes PR head code and publishes its dedicated status context on the exact PR head; the candidate lockfile attestation job runs first, then the `validation` job installs and runs the complete-scope dependency audit, type-check, Node/Edge tests, and builds on Ubuntu, macOS, and Windows with Node.js 24; lint and format run once on Ubuntu
- **Build coverage**: portable artifact checks validate the main V3/V2/V4 build on every OS; the main build also validates ESM/CommonJS declaration routing
- **Publishing**: `.github/workflows/npm-publish-packages.yml` requires the exact release SHA on `main` with a successful exact-SHA `push` run of the dedicated trusted lockfile workflow; its `build` job re-runs the release-age checker, the complete-scope dependency audit, and the standalone V2 freeze check, and the publish job requires that job, then publishes the package
- **Runtime coverage**: Node and Edge suites run sequentially within each OS job; Edge excludes `*.node.test.ts`

### Package Dependencies

- **Runtime**: AI SDK provider contracts/utilities, SAP AI and Cloud SDKs, and Zod (exact packages and ranges in `package.json`)
- **Peer**: `ai` (main package: `^5.0.0 || ^6.0.0 || ^7.0.0`)
- **Dev**: `@ai-sdk/provider-v2` (official V2 types bundled into declarations, never a consumer dependency), `ai` 7, TypeScript, Vitest, tsup, ESLint, Prettier, dotenv; `ai` is not a direct runtime dependency
- **Node requirement**: Node.js 22.12+

### Common Commands Quick Reference

```bash
# Fresh setup (no package-lock.json)
npm install               # Install deps + Lefthook hooks (no build)
# or existing setup (with package-lock.json)
npm run check-lockfile-release-age # Local candidate policy-baseline attestation
npm ci                    # Clean install + Lefthook hooks (no build)

# Development
npm run check-install-scripts # Install-script approvals against the lockfile (no install)
npm run sync-install-scripts # Move one drifted pin onto the newer locked version (never back)
npm run type-check        # ~2s - TypeScript validation
npm run test:node        # ~1s - Canonical Node.js suite
npm run test:edge        # ~1s - Edge runtime tests
npm run build            # ~3s - Build main V3/V2/V4 entrypoints
npm run build:watch      # Continuous main-package rebuild
npm run check-v2-package # ~1s - Guard the standalone V2 package freeze
npm run deprecate-v2-package # Dry-run the standalone V2 deprecation write
npm run verify-v2-package # Fail until every published version carries the message
npm run check-build      # <1s - Verify all main-package outputs
npm run check-build:v4   # <1s - Verify V4 outputs explicitly
npm run prettier-check   # ~1s - Check formatting
npm run lint             # ~2s - Markdown lint + TOC + Mermaid + ESLint
npm run lint-fix         # Auto-fix lint issues
npm run lint:md:fix      # Auto-fix Markdown lint issues
npm run clean            # Remove dist/ directory

# Complete validation
npm run check-install-scripts && npm run check-lockfile-release-age && npm run check-dependency-audit && npm run type-check && npm run test:node && npm run test:edge && npm run prettier-check && npm run lint && npm run build && npm run check-build && npm run check-v2-package

# Examples (requires SAP service key)
npx tsx examples/example-generate-text.ts
npx tsx examples/example-simple-chat-completion.ts
npx tsx examples/example-streaming-chat.ts
npx tsx examples/example-chat-completion-tool.ts
npx tsx examples/example-image-recognition.ts
npx tsx examples/example-data-masking.ts
npx tsx examples/example-document-grounding.ts
npx tsx examples/example-translation.ts
npx tsx examples/example-embeddings.ts
npx tsx examples/example-foundation-models.ts
```

### Known Issues

- **Examples**: Cannot be fully tested without valid SAP AI service key credentials

### Troubleshooting

**For comprehensive troubleshooting guide**, see [Troubleshooting Guide](../TROUBLESHOOTING.md)

**Quick fixes:**

- **Build fails**: Check TypeScript errors with `npm run type-check`
- **Tests fail**: Run `npm run test:watch` for detailed test output
- **Formatting issues**: Use `npm run prettier-fix` to auto-fix
- **Missing dependencies**: Run `npm run check-lockfile-release-age && npm run check-install-scripts && npm ci` to attest and restore the locked dependency tree; do not delete `package-lock.json` as routine troubleshooting
- **Example errors**: Verify `.env` file exists with valid `AICORE_SERVICE_KEY`

## Pull Request Review Guidelines

**For complete coding standards and contribution process**, see [Contributing Guide](../CONTRIBUTING.md)

When acting as a PR reviewer, you must first thoroughly analyze and understand the entire codebase before providing any reviews. Follow this comprehensive review process:

### Pre-Review Codebase Analysis

**ALWAYS start by understanding the codebase:**

1. **Read core architecture and guidelines**:
   - `ARCHITECTURE.md` - System design and component interactions
   - `README.md` - Quick start and usage patterns
   - `CONTRIBUTING.md` - Development workflow and coding standards
   - `API_REFERENCE.md` - Complete API documentation
2. **Understand the API surface**: Check `src/index.ts`, `src/index-v2.ts`, and `src/index-v4.ts` for their corresponding public contracts
3. **Study key components**: Review `src/sap-ai-provider.ts` and `src/sap-ai-language-model.ts`
4. **Check existing patterns**: Look at test files (`*.test.ts`) to understand testing patterns
5. **Review examples**: Check `/examples` directory for usage patterns
6. **Understand build/test setup**: Check `package.json`, `tsconfig.json`, and config files

### Coding Standards Enforcement

**For complete coding standards**, see [Contributing Guide - Coding Standards](../CONTRIBUTING.md#coding-standards)

**Key requirements:**

- Strict TypeScript with JSDoc for all public APIs
- Follow Prettier/ESLint configuration (`npm run prettier-check && npm run lint`)
- Use Vercel AI SDK standard errors with clear messages
- Update documentation (README.md, API_REFERENCE.md) for API changes

### Architecture and Design Compliance

**For complete architecture guidelines**, see [Contributing Guide - Architecture Guidelines](../CONTRIBUTING.md#architecture-guidelines)

**Key patterns to follow:**

- Implement Vercel AI SDK interfaces correctly (V3 / AI SDK 6 core, V2 / AI SDK 5 facade with AI SDK 6 compatibility, V4 / AI SDK 7 facade)
- Maintain Node.js compatibility and the Edge-tested source paths. Edge deployment remains a portability goal; published bundles and SAP transport currently require Node-compatible APIs.
- Keep components focused and single-purpose
- Follow existing authentication and caching patterns

### Testing Requirements

**For complete testing guidelines**, see [Contributing Guide - Testing Guidelines](../CONTRIBUTING.md#testing-guidelines)

**Essential checks:**

- Tests must pass in both Node.js (`npm run test:node`) and Edge (`npm run test:edge`)
- Use existing Vitest patterns and mocking utilities
- Cover error conditions and edge cases
- Test files mirror source file structure

### Security Review

**Credential Handling:**

- Never expose service keys or tokens in logs/errors
- Follow existing patterns for secure credential management
- Validate all external inputs using zod schemas
- Check for potential injection vulnerabilities

**API Security:**

- Ensure proper authentication headers are required
- Validate response data structure before processing
- Handle network errors gracefully
- Follow existing security patterns

### Pre-Commit Validation Checklist

Before approving any PR, verify ALL of these pass:

```bash
npm run check-install-scripts &&
npm run check-lockfile-release-age &&
npm run check-dependency-audit &&
npm run type-check &&
npm run test:node &&
npm run test:edge &&
npm run prettier-check &&
npm run lint &&
npm run build &&
npm run check-build &&
npm run check-v2-package
```

**Documentation Checks:**

- [ ] JSDoc comments added/updated for public APIs
- [ ] README.md updated if public API changed
- [ ] Examples still work (verify error handling if no SAP credentials)

**Code Quality Checks:**

- [ ] Follows existing TypeScript patterns and strictness
- [ ] Proper error handling with meaningful messages
- [ ] Tests cover new functionality and edge cases
- [ ] No breaking changes to existing APIs
- [ ] Performance impact considered for new features

**Integration Checks:**

- [ ] Compatible with Vercel AI SDK patterns
- [ ] Published bundles work on Node.js and the Edge source suite passes; any Edge deployment claim is separately verified against the published bundle and SAP transport
- [ ] Maintains backward compatibility
- [ ] Example applications still demonstrate correct usage

### Review Tone and Approach

**Be Constructive:**

- Explain the "why" behind requested changes
- Reference existing code patterns as examples
- Suggest specific improvements rather than just pointing out issues
- Acknowledge good practices when you see them

**Be Thorough:**

- Check for consistency with existing codebase patterns
- Verify that changes align with architecture decisions
- Look for potential side effects of changes
- Consider maintainability and future extensibility

**Be Educational:**

- Share knowledge about best practices
- Point to relevant documentation or examples
- Help contributors understand the project's standards
- Suggest resources for learning when appropriate
