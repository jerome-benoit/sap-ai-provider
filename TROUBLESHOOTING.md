# Troubleshooting Guide

This guide helps diagnose and resolve common issues when using the SAP AI Core
Provider.
Examples below use AI SDK 6 and the V3 root entrypoint. For AI SDK 7, use
`@jerome-benoit/sap-ai-provider/v4`; for AI SDK 5, use `/v2` and
`textEmbeddingModel()` instead of `embedding()`.

The explicit `@jerome-benoit/sap-ai-provider/v3` subpath is identical to the
root V3 entrypoint. The deprecated standalone V2 package never provided a `/v3`
subpath.

## Quick Reference

| Issue                   | Section                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| 401 Unauthorized        | [Authentication Issues](#problem-authentication-failed-or-401-errors)                           |
| 403 Forbidden           | [Authentication Issues](#problem-403-forbidden)                                                 |
| 404 Not Found           | [Model and Deployment Issues](#problem-404-modeldeployment-not-found)                           |
| 400 Bad Request         | [API Errors](#problem-400-bad-request)                                                          |
| 400 Template errors     | [Problem: Template Placeholder Conflicts](#problem-template-placeholder-conflicts)              |
| 429 Rate Limit          | [API Errors](#problem-429-rate-limit-exceeded)                                                  |
| 500-504 Server Errors   | [API Errors](#problem-500502503504-server-errors)                                               |
| UnsupportedFeatureError | [API-specific feature mismatch](#problem-api-specific-feature-mismatch-unsupportedfeatureerror) |
| ApiSwitchError          | [API switch conflict](#problem-api-switch-conflict-apiswitcherror)                              |
| TooManyEmbeddings       | [Embedding Issues](#problem-too-many-embedding-values-toomanyembeddingvaluesforcallerror)       |
| Tools not called        | [Tool Calling Issues](#problem-tools-not-being-called)                                          |
| Stream issues           | [Streaming Issues](#problem-streaming-not-working-or-incomplete)                                |
| Slow responses          | [Performance Issues](#problem-slow-response-times)                                              |

## Common Problems (Top 5)

Quick solutions for the most frequent issues:

1. **🔴 401 Unauthorized**
   - **Cause:** Missing or invalid `AICORE_SERVICE_KEY`
   - **Fix:** [Authentication Setup Guide](./ENVIRONMENT_SETUP.md)
   - **ETA:** 2 minutes

2. **🟠 404 Model Not Found**
   - **Cause:** Model not available in your tenant/region
   - **Fix:** [Model Availability Guide](#problem-404-modeldeployment-not-found)
   - **ETA:** 5 minutes

3. **🟡 429 Rate Limit Exceeded**
   - **Cause:** Too many requests
   - **Fix:** Use bounded AI SDK retries and reduce request volume; see
     [rate-limit guidance](#problem-429-rate-limit-exceeded)
   - **ETA:** Depends on tenant quota and service limits

4. **🟢 Streaming Not Working**
   - **Cause:** Incorrect iteration pattern
   - **Fix:** [Streaming Guide](#problem-streaming-not-working-or-incomplete)
   - **ETA:** 2 minutes

5. **🔵 Tools Not Being Called**
   - **Cause:** Vague tool descriptions
   - **Fix:** [Tool Calling Guide](#problem-tools-not-being-called)
   - **ETA:** 5 minutes

**For other issues**, see the detailed [Table of Contents](#table-of-contents)
below.

## Table of Contents

- [Quick Reference](#quick-reference)
- [Common Problems (Top 5)](#common-problems-top-5)
- [Authentication Issues](#authentication-issues)
  - [Problem: "Authentication failed" or 401 errors](#problem-authentication-failed-or-401-errors)
  - [Problem: "Cannot find module 'dotenv'"](#problem-cannot-find-module-dotenv)
  - [Problem: 403 Forbidden](#problem-403-forbidden)
- [API Errors](#api-errors)
  - [Parsing SAP Error Metadata (v3.0.0+)](#parsing-sap-error-metadata-v300)
  - [Problem: 400 Bad Request](#problem-400-bad-request)
  - [Problem: Template Placeholder Conflicts](#problem-template-placeholder-conflicts)
  - [Problem: 429 Rate Limit Exceeded](#problem-429-rate-limit-exceeded)
  - [Problem: 500/502/503/504 Server Errors](#problem-500502503504-server-errors)
- [Model and Deployment Issues](#model-and-deployment-issues)
  - [Problem: 404 Model/Deployment Not Found](#problem-404-modeldeployment-not-found)
  - [Problem: Model doesn't support features](#problem-model-doesnt-support-features)
  - [Problem: API-specific feature mismatch (UnsupportedFeatureError)](#problem-api-specific-feature-mismatch-unsupportedfeatureerror)
  - [Problem: API switch conflict (ApiSwitchError)](#problem-api-switch-conflict-apiswitcherror)
- [Streaming Issues](#streaming-issues)
  - [Problem: Model requires Responses](#problem-model-requires-responses)
  - [Problem: Streaming not working or incomplete](#problem-streaming-not-working-or-incomplete)
  - [Problem: Reasoning appears as response text](#problem-reasoning-appears-as-response-text)
- [Tool Calling Issues](#tool-calling-issues)
  - [Problem: Tools not being called](#problem-tools-not-being-called)
  - [Problem: Tool execution errors](#problem-tool-execution-errors)
- [Performance Issues](#performance-issues)
  - [Problem: Slow response times](#problem-slow-response-times)
  - [Problem: High token usage / costs](#problem-high-token-usage--costs)
- [Debugging Tools](#debugging-tools)
  - [Control SAP Cloud SDK Log Level](#control-sap-cloud-sdk-log-level)
  - [Use cURL for Direct API Testing](#use-curl-for-direct-api-testing)
  - [Check Token Validity](#check-token-validity)
  - [Test with Minimal Request](#test-with-minimal-request)
  - [Verify Configuration](#verify-configuration)
- [Getting Help](#getting-help)
- [Embedding Issues](#embedding-issues)
  - [Problem: Too many embedding values (TooManyEmbeddingValuesForCallError)](#problem-too-many-embedding-values-toomanyembeddingvaluesforcallerror)
- [Known Limitations](#known-limitations)
  - [Streaming Response ID Source](#streaming-response-id-source)
- [V2 Facade Package Issues](#v2-facade-package-issues)
- [Related Documentation](#related-documentation)

## Authentication Issues

### Problem: "Authentication failed" or 401 errors

**Symptoms:** HTTP 401, "Invalid token", authentication fails when making a request,
`LoadAPIKeyError` or `APICallError` thrown depending on the error shape

**Solutions:**

1. Verify `AICORE_SERVICE_KEY` environment variable is set and contains valid
   JSON
2. **→ Complete setup guide:** [Environment Setup Guide](./ENVIRONMENT_SETUP.md)

### Problem: "Cannot find module 'dotenv'"

**Solution:** `npm install dotenv` and add `import "dotenv/config";` at top of
entry file

### Problem: 403 Forbidden

**Symptoms:** HTTP 403, "Insufficient permissions"

**Solutions:**

1. Verify service key has necessary permissions
2. Check `AI-Resource-Group` header matches deployment
3. Confirm SAP BTP account has SAP AI Core access
4. Check model entitlements in tenant

## API Errors

For a complete error code reference, see
[API Reference - Error Handling](./API_REFERENCE.md#error-handling--reference).

### Parsing SAP Error Metadata (v3.0.0+)

**v3.0.0 Breaking Change:** `SAPAIError` removed. Use standard Vercel AI SDK
error types from `@ai-sdk/provider`.

For complete error handling examples with all error types and SAP-specific
metadata fields, see
[API Reference - Error Handling](./API_REFERENCE.md#error-handling--reference).

Repository examples report error names, HTTP status and validated request IDs
without automatically printing backend messages. Raw `error.message`,
`responseBody` and nested transport diagnostics can contain credentials or prompt
data; inspect them privately and redact sensitive values before logging or sharing.

### Problem: 400 Bad Request

**Common Causes:** Invalid model parameters (temperature, maxTokens), malformed
request, incompatible features

**Solutions:**

- Validate configuration against TypeScript types
- Check API Reference for valid parameter ranges
- Enable verbose SDK logging (`logLevel: 'debug'` on the provider) for diagnostics;
  this does not guarantee the full request body is logged

### Problem: Template Placeholder Conflicts

**Symptoms:** HTTP 400 with error messages like:

- `"Unused parameters: [...]"`
- Template parsing errors when message content contains `{{`, `{%`, or `{#`

**Cause:** SAP AI Core's orchestration API uses template syntax
(`{{variable}}`, `{{?variable}}`, `{% if %}`, `{# comment #}`) for prompt templating. When tool results or
message content contains these patterns, the API incorrectly interprets them as template directives.

**Solutions:**

The `escapeTemplatePlaceholders` option is **enabled by default**,
which should prevent this issue. If you still encounter it, verify that you
haven't explicitly disabled escaping:

```typescript
// Escaping is enabled by default - no configuration needed
const provider = createSAPAIProvider();

// If you need to disable escaping (e.g., to use SAP orchestration templating)
const provider = createSAPAIProvider({
  defaultSettings: {
    escapeTemplatePlaceholders: false, // Opt-out of automatic escaping
  },
});
```

**How it works:**

The option inserts a zero-width space (U+200B) between template opening delimiters
(`{{` becomes `{\u200B{`, `{%` becomes `{\u200B%`, `{#` becomes `{\u200B#`),
breaking the pattern while keeping content visually unchanged. JSON structures
with `}}` (closing braces) are preserved.

**Manual escaping utilities:**

```typescript
import { escapeOrchestrationPlaceholders, unescapeOrchestrationPlaceholders } from "@jerome-benoit/sap-ai-provider";

const escaped = escapeOrchestrationPlaceholders("Use {{?question}} to prompt");
// Result: "Use {\u200B{?question}} to prompt"

const restored = unescapeOrchestrationPlaceholders(escaped);
// Result: "Use {{?question}} to prompt"
```

### Problem: 429 Rate Limit Exceeded

**Solutions:**

1. High-level AI SDK calls retry eligible errors with exponential backoff,
   bounded by `maxRetries`; direct provider calls do not retry automatically
2. Reduce request concurrency and honor service quota limits
3. Cache reusable results and reduce `maxOutputTokens` (or provider
   `modelParams.maxTokens`) where output-token quotas apply; streaming alone
   does not reduce request volume or token usage

### Problem: 500/502/503/504 Server Errors

**Solutions:**

1. High-level AI SDK calls retry eligible errors with exponential backoff
   before a stream starts; handle failures after streaming begins in your app
2. Check SAP AI Core service status
3. Reduce request complexity: simplify prompts, remove optional features

## Model and Deployment Issues

### Problem: 404 Model/Deployment Not Found

**Symptoms:** "Model not found", "Deployment not found", HTTP 404,
`NoSuchModelError` or `APICallError` thrown depending on the error shape

**Solutions:**

1. **Verify model availability** in your SAP AI Core tenant/region
   ([supported models](./API_REFERENCE.md#sapaimodelid))
2. **Check resource group:**

   ```typescript
   const provider = createSAPAIProvider({
     resourceGroup: "default", // Must match deployment
   });
   ```

3. **Verify deployment status:** Ensure deployment is running, check deployment
   ID
4. **Test with known model:** Try `gpt-4.1` - if it works, issue is
   model-specific

### Problem: Model doesn't support features

**Example:** "Tool calling not supported", "Streaming not available"

**Solutions:**

1. Check the deployed model and SAP API support for the requested feature; see
   [Model-Specific Tool Limitations](./API_REFERENCE.md#model-specific-tool-limitations)
   for tool-calling references.
2. Remove unsupported features or use alternatives (JSON mode instead of
   structured outputs)

### Problem: API-specific feature mismatch (UnsupportedFeatureError)

**Symptoms:** `UnsupportedFeatureError` thrown at runtime with message like
"Content filtering is not supported with Foundation Models API"

**Cause:** Attempting to use features that are only available on one API with the
other API:

- **Orchestration-only features:** `filtering`, `grounding`, `masking`,
  `translation`, `escapeTemplatePlaceholders`
- **Foundation Models-only features:** `dataSources` (Azure OpenAI On Your Data)

**Solutions:**

1. **Check which API you're using:**

   ```typescript
   import { generateText } from "ai";
   import { createSAPAIProvider, SAP_AI_PROVIDER_NAME } from "@jerome-benoit/sap-ai-provider";

   // Provider-level (affects all models)
   const provider = createSAPAIProvider({ api: "orchestration" }); // default

   // Model-level (overrides provider)
   const model = provider("gpt-4.1", { api: "foundation-models" });

   // Call-level (overrides model and provider)
   await generateText({
     model,
     prompt: "Hello",
     providerOptions: { [SAP_AI_PROVIDER_NAME]: { api: "orchestration" } },
   });
   ```

2. **Match features to the correct API:**

   ```typescript
   // ✅ Correct: Use filtering with Orchestration API (default)
   const provider = createSAPAIProvider({
     defaultSettings: {
       filtering: { input: { filters: [...] } },
     },
   });

   // ❌ Wrong: Using filtering with Foundation Models API
   const provider = createSAPAIProvider({
     api: "foundation-models",
     defaultSettings: {
       filtering: { ... }, // Throws UnsupportedFeatureError!
     },
   });
   ```

3. **Handle the error gracefully:**

   ```typescript
   import { UnsupportedFeatureError } from "@jerome-benoit/sap-ai-provider";

   try {
     await generateText({ model, prompt: "Hello" });
   } catch (error) {
     if (error instanceof UnsupportedFeatureError) {
       console.error("Feature:", error.feature);
       console.error("Current API:", error.api);
       console.error("Required API:", error.suggestedApi);
     }
   }
   ```

**Reference:** See
[API Reference - API Comparison](./API_REFERENCE.md#api-comparison-orchestration-vs-foundation-models)
for complete feature comparison.

### Problem: API switch conflict (ApiSwitchError)

**Symptoms:** `ApiSwitchError` thrown when calling `generateText` or `streamText`
with `providerOptions` that specify a different API than configured.

**Cause:** You're trying to switch APIs at call-time while using features that
require a specific API. For example, switching to `foundation-models` when
`masking` or `filtering` is configured (Orchestration-only features).

**Solutions:**

1. **Create a provider/model without incompatible settings:**

   ```typescript
   // Assume provider has masking configured in defaultSettings.
   // Switching the call API does not remove those model settings.
   const result = await generateText({
     model: provider("gpt-4.1"),
     prompt: "Hello",
     providerOptions: {
       [SAP_AI_PROVIDER_NAME]: {
         api: "foundation-models", // Conflicts with provider-level masking
       },
     },
   });

   // ✅ Correct: Create separate provider for foundation-models
   const fmProvider = createSAPAIProvider({ api: "foundation-models" });
   const result = await generateText({
     model: fmProvider("gpt-4.1"),
     prompt: "Hello",
   });
   ```

2. **Handle the error gracefully:**

   ```typescript
   import { ApiSwitchError } from "@jerome-benoit/sap-ai-provider";

   try {
     await generateText({ model, prompt: "Hello", providerOptions: {...} });
   } catch (error) {
     if (error instanceof ApiSwitchError) {
       console.error("Cannot switch to:", error.toApi);
       console.error("Reason:", error.message);
       // Consider creating a separate provider instance
     }
   }
   ```

**Reference:** See
[API Reference - Error Types](./API_REFERENCE.md#error-types) for
complete error details.

## Streaming Issues

> **Architecture Details:** For streaming implementation and SSE flow diagrams,
> see
> [Architecture - Streaming Text Generation](./ARCHITECTURE.md#streaming-text-generation-sse-flow).

### Problem: Model requires Responses

**Symptoms:** SAP returns `400` with "Streaming is not supported for this model",
or text generation works but tool calling reports that Responses is required.

Check the selected API and model deployment before disabling streaming. A model
can support streaming through Responses even when an Orchestration or Chat
Completions route rejects the request. For a Responses-capable Azure OpenAI
deployment, select the API explicitly:

```typescript
const provider = createSAPAIProvider({ api: "responses" });
const model = provider("gpt-6.1-sol", {
  responses: { reasoningEffort: "low" },
});
```

Use the model's supported reasoning levels; setting reasoning to `none` does
not replace Responses support and may itself be rejected. Keep Orchestration
modules and Foundation Models `dataSources` out of this model's settings.
See [Responses API](./API_REFERENCE.md#responses-api) and run
`npx tsx examples/example-responses.ts` to exercise streaming and a tool round trip.

If an application such as OpenCode wraps this provider, verify that it forwards
`api` and model options to the provider. A configuration entry cannot change the
transport when the application's provider loader discards those options.

### Problem: Streaming not working or incomplete

**Symptoms:** No chunks, stream ends early, chunks appear all at once

**Solutions:**

1. **Iterate correctly:**

   ```typescript
   import "dotenv/config"; // Load environment variables
   import { streamText } from "ai";
   import { createSAPAIProvider } from "@jerome-benoit/sap-ai-provider";

   const provider = createSAPAIProvider();

   const result = streamText({
     model: provider("gpt-4.1"),
     prompt: "Write a story",
   });

   for await (const chunk of result.textStream) {
     process.stdout.write(chunk);
   }
   ```

2. **Don't mix:** Use `streamText` for streaming, `generateText` for complete
   responses

3. **Check buffering:** Set HTTP headers for streaming:

   ```typescript
   "Content-Type": "text/event-stream",
   "Cache-Control": "no-cache",
   "Connection": "keep-alive"
   ```

4. **Handle errors:** Use `onError` for generation and stream failures.
   Iterating `textStream` does not expose error parts, so a surrounding
   `try/catch` alone can miss these failures.

   ```typescript
   const result = streamText({
     model: provider("gpt-4.1"),
     prompt: "Write a story",
     onError({ error }) {
       // Whole errors may contain response bodies or transport credentials.
       console.error("Stream error:", error instanceof Error ? error.name : "Unknown error");
     },
   });

   for await (const chunk of result.textStream) {
     process.stdout.write(chunk);
   }
   ```

### Problem: Reasoning appears as response text

**Symptoms:** An agent adapter receives pre-tool narration in `text-delta`
events, or no separate reasoning events are emitted when a thinking model is
used with Orchestration.

Native `reasoning_content` returned by Orchestration is mapped to
`reasoning-start`, `reasoning-delta`, and `reasoning-end` events. The
`includeReasoning` setting controls only legacy text forwarding of history
reasoning parts that lack native metadata; setting it to `false` does not
suppress reasoning in the current response. If SAP sends prose (including
"I will look that up") as ordinary `content`, it remains text, even when it
precedes a tool call.
Reasoning token counts do not identify a range of text as reasoning. The
provider does not infer reasoning from wording, position, or token counts.

To isolate the issue from an agent adapter, inspect the provider's
`doStream()` events directly, or use `streamText()` and consume
`result.fullStream` (AI SDK 5/6) or `result.stream` (AI SDK 7) rather than
`textStream`. Check event **types**, not the text alone:

- If separate reasoning events are present, handle or filter them in the
  consumer. Native reasoning metadata can be required for follow-up turns;
  preserve it when replaying messages even if the display hides reasoning.
- If only text events are present, check the selected API, model and deployment
  and whether SAP returns native reasoning blocks. Chat Completions through
  Foundation Models does not expose the native Orchestration fields. A backend
  that supplies prose as ordinary text cannot reliably be separated by the
  provider or adapter.
- For a reproducible report, include the provider and AI SDK versions, selected
  API, model/version, adapter version and redacted event types. Inspect raw
  chunks only in a controlled environment; they may contain sensitive text,
  tool arguments and provider metadata. Do not share unredacted payloads.

See [Native Orchestration reasoning](./API_REFERENCE.md#provider-metadata-in-responses)
for the reasoning lifecycle, signatures and history replay contract.

## Tool Calling Issues

### Problem: Tools not being called

**Symptoms:** Model doesn't use tools, generates text instead

**Solutions:**

1. **Improve descriptions:** Be specific in tool descriptions and parameter
   descriptions

   ```typescript
   const weatherTool = tool({
     description: "Get current weather for a specific location",
     inputSchema: z.object({
       location: z.string().describe("City name, e.g., 'Tokyo'"),
     }),
   });
   ```

2. **Make prompt explicit:** "What's the weather in Tokyo? Use the weather tool
   to check."

3. **Check compatibility:** See
   [Model-Specific Tool Limitations](./API_REFERENCE.md#model-specific-tool-limitations)
   for supported models and restrictions.

### Problem: Tool execution errors

**Solutions:**

1. **Validate arguments:** Use schema validation before executing
2. **Handle errors gracefully:** Wrap execute in try-catch, return
   `{ error: message }`
3. **Return structured data:** JSON-serializable only, avoid complex objects

## Performance Issues

### Problem: Slow response times

**Solutions:**

1. Use `streamText` for long outputs (faster perceived performance)
2. Limit output with AI SDK `maxOutputTokens` (or provider
   `modelParams.maxTokens`) and choose a smaller model (`gpt-4.1-mini`)
3. Reduce prompt size: Concise history, remove unnecessary context, summarize
   periodically

### Problem: High token usage / costs

**Solutions:**

1. Set appropriate `maxOutputTokens` (estimate actual response length)
2. Optimize prompts: Be concise, remove redundancy, use system messages
   effectively
3. Monitor usage: `console.log(result.usage)`

## Debugging Tools

### Control SAP Cloud SDK Log Level

The SAP AI SDK may emit informational messages (e.g., service key usage notices).
You can control the verbosity:

#### Option 1: Via provider configuration (recommended)

```typescript
import { createSAPAIProvider } from "@jerome-benoit/sap-ai-provider";

const provider = createSAPAIProvider({
  logLevel: "warn", // 'error' | 'warn' | 'info' | 'debug' (default: 'warn')
});
```

#### Option 2: Via environment variable

```bash
export SAP_CLOUD_SDK_LOG_LEVEL=error  # Suppress all but errors
```

Log levels:

- `error` - Only critical errors
- `warn` - Errors and warnings (default)
- `info` - Include informational messages (e.g., "Using service key for local
  testing")
- `debug` - Verbose SDK debugging

**Note:** The `SAP_CLOUD_SDK_LOG_LEVEL` environment variable takes precedence
over the `logLevel` provider option. Without that environment override, each
provider creation sets the process-wide SAP Cloud SDK log level, using `warn`
when `logLevel` is omitted. Logging is not isolated per provider instance.

### Use cURL for Direct API Testing

See [cURL API Testing Guide](./CURL_API_TESTING_GUIDE.md) for comprehensive
direct API testing.

### Check Token Validity

Decode JWT token:

```bash
printf '%s\n' "$ACCESS_TOKEN" | jq -R 'split(".")[1] | gsub("-"; "+") | gsub("_"; "/") | @base64d | fromjson'
```

Check: `exp` (expiration), `subaccountid`, `scope`. This decodes the
Base64URL payload for inspection; it does not verify the token signature.

### Test with Minimal Request

Start simple, add features gradually:

```typescript
import "dotenv/config"; // Load environment variables
import { generateText } from "ai";
import { createSAPAIProvider } from "@jerome-benoit/sap-ai-provider";

const provider = createSAPAIProvider();
const result = await generateText({
  model: provider("gpt-4.1"),
  prompt: "Hello",
});
console.log(result.text);
```

### Verify Configuration

```typescript
import "dotenv/config"; // Load environment variables
console.log("Node:", process.version);
console.log("Service key set:", !!process.env.AICORE_SERVICE_KEY);

const key = JSON.parse(process.env.AICORE_SERVICE_KEY || "{}");
console.log("OAuth URL:", key.url);
console.log("AI API URL:", key.serviceurls?.AI_API_URL);
```

## Getting Help

If issues persist:

1. **Check documentation:** [README](./README.md),
   [API Reference](./API_REFERENCE.md),
   [Environment Setup](./ENVIRONMENT_SETUP.md)
2. **Review examples:** Compare your code with `examples/` directory

3. **Open an issue:**
   [GitHub Issues](https://github.com/jerome-benoit/sap-ai-provider/issues) - Include
   error messages, code snippets (redact credentials)
4. **SAP Support:** For SAP AI Core service issues -
   [SAP AI Core Docs](https://help.sap.com/docs/ai-core)

## Embedding Issues

### Problem: Too many embedding values (TooManyEmbeddingValuesForCallError)

**Symptoms:** `TooManyEmbeddingValuesForCallError` from a direct
`embeddingModel.doEmbed({ values })` call exceeding the configured limit.

**Cause:** Direct provider calls do not split input arrays. The provider defaults
to 2048 values per call for every model; this is configurable with the model's
`maxEmbeddingsPerCall` setting, not discovered from SAP model capabilities.
Choose a value supported by your deployment.

**Solutions:**

1. **Configure the per-call limit:**

   ```typescript
   const embeddingModel = provider.embedding("text-embedding-3-small", {
     maxEmbeddingsPerCall: 128, // Example limit; match your deployment
   });
   console.log("Max per call:", embeddingModel.maxEmbeddingsPerCall);
   ```

2. **Use automatic batching in the high-level API:**

   ```typescript
   import { embedMany } from "ai";

   const { embeddings } = await embedMany({
     model: embeddingModel,
     values: largeArray,
     maxParallelCalls: 1, // Bound concurrency independently of batch size
   });
   ```

   `embedMany()` splits values according to `maxEmbeddingsPerCall` and returns
   embeddings in input order. Manual batching around it is not required.
   `embed()` submits one value.

3. **If calling `doEmbed()` directly**, split inputs into batches no larger
   than `embeddingModel.maxEmbeddingsPerCall`, or handle
   `TooManyEmbeddingValuesForCallError` and retry with smaller batches.

**Reference:** See
[API Reference - Embeddings](./API_REFERENCE.md#embeddings) for embedding model
configuration.

## V2 Facade Package Issues

### Problem: Method not found on provider

**Symptoms:** Calls to `provider.embedding()` or `provider.embeddingModel()` fail with V2.

**Cause:** V2 only exposes `textEmbeddingModel()` per the `ProviderV2` spec.

**Solution:** Use `provider.textEmbeddingModel()`, or use the V3 root (or its
`/v3` subpath) with AI SDK 6 / V4 subpath with AI SDK 7.

**Reference:** [Architecture - Versioned Packages](./ARCHITECTURE.md#versioned-package-architecture-v4--v3--v2)

### Problem: Type mismatch with AI SDK

**Symptoms:** TypeScript errors related to `LanguageModelV2` or `EmbeddingModelV2` types when using `@jerome-benoit/sap-ai-provider/v2`.

**Cause:** The selected provider specification does not match the installed
AI SDK major. V2 targets AI SDK 5 and is also supported by AI SDK 6 through its
V2 compatibility layer, but not by AI SDK 7.

**Solution:** Use `/v2` with AI SDK 5; use the V3 root or identical `/v3` subpath, or
V2 compatibility, with
AI SDK 6; use `/v4` with AI SDK 7. See [Installation](./README.md#installation)
for matching install commands.

**Reference:** Check `package.json` for AI SDK version. See the [Migration Guide](./MIGRATION_GUIDE.md#version-3x-to-4x-breaking-changes) for V2/V3 compatibility.

### Problem: V2 embeddings fail with AI SDK 6.0.0

**Symptoms:** A successful embedding request is followed by a `TypeError` when
the SDK reads `warnings.length`.

**Cause:** AI SDK 6.0.0 does not default the optional warnings absent from the
V2 embedding contract. This is an SDK consumer bug, not a SAP transport failure.

**Solution:** Upgrade to a current AI SDK 6 patch (verified with 6.0.282), or use
the V3 root or `/v3` entrypoint. No V2-specific provider workaround is required.

## Known Limitations

This section documents known limitations of the SAP AI Provider that are either
inherent to the underlying SAP AI SDK or are planned for future resolution.

### Streaming Response ID Source

**Behavior:** The `response-metadata.id` in streaming responses is extracted
from the server's completion response when available, with a client-side UUID
fallback. The `x-request-id` header is exposed via `providerMetadata` for
server-side log correlation in both streaming and non-streaming responses.

**Reference:** See
[API Reference - Provider Metadata](./API_REFERENCE.md#provider-metadata-in-responses)
for field details and examples.

## Related Documentation

- [README](./README.md) - Getting started
- [API Reference](./API_REFERENCE.md) - Complete API reference
- [Environment Setup](./ENVIRONMENT_SETUP.md) - Authentication setup
- [Architecture](./ARCHITECTURE.md) - Internal architecture
- [cURL API Testing Guide](./CURL_API_TESTING_GUIDE.md) - Direct API testing
