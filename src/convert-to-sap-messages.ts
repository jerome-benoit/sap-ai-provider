import type {
  AssistantChatMessage,
  ChatMessage,
  ReasoningBlock,
  SystemChatMessage,
  ToolChatMessage,
  UserChatMessage,
  UserChatMessageContentItem,
} from "@sap-ai-sdk/orchestration";

import {
  InvalidPromptError,
  LanguageModelV3Prompt,
  type SharedV3Warning,
  UnsupportedFunctionalityError,
} from "@ai-sdk/provider";

import type { CacheControl, ParsePartProviderOptions } from "./sap-ai-provider-options.js";

import { orchestrationReasoningBlockSchema } from "./sap-ai-provider-options.js";

/**
 * Options for converting Vercel AI SDK prompts to SAP AI SDK messages.
 * @see {@link convertToSAPMessages}
 */
export interface ConvertToSAPMessagesOptions {
  /**
   * Whether to escape Jinja2 template delimiters (`{{`, `{%`, `{#`) in message content.
   * This prevents SAP orchestration from interpreting user content as template syntax.
   * @default true
   */
  readonly escapeTemplatePlaceholders?: boolean;
  /**
   * Whether to include assistant reasoning parts (wrapped in `<think>` tags).
   * @default false
   */
  readonly includeReasoning?: boolean;
  /** Configured namespace for lossless native Orchestration reasoning history. */
  readonly nativeReasoningProviderName?: string;
  /**
   * Optional callback that reads per-part `providerOptions['sap-ai']` (e.g. Anthropic
   * `cacheControl`) and forwards the result onto the SAP message item. Strategies that
   * do not honour part-level directives (Foundation Models) leave this undefined.
   * @default undefined
   */
  readonly parsePartProviderOptions?: ParsePartProviderOptions;
  /**
   * Optional sink for validation warnings raised by `parsePartProviderOptions`.
   * Issues reported by the parser are forwarded to the AI SDK call result.
   * The SAP parser deduplicates identical messages rather than warning per occurrence.
   */
  readonly warnings?: SharedV3Warning[];
}

/**
 * @internal
 */
const ZERO_WIDTH_SPACE = "\u200B";

/** Native cross-realm ArrayBuffer brand descriptor. */
const ARRAY_BUFFER_BYTE_LENGTH_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength",
);
const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype) as object;

const TYPED_ARRAY_BUFFER_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  "buffer",
);
const TYPED_ARRAY_BYTE_OFFSET_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  "byteOffset",
);

/** Native Uint8Array length descriptor, immune to subclass overrides. */
const TYPED_ARRAY_LENGTH_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  "length",
);

const SUPPORTED_IMAGE_FORMATS = ["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"];

/** Native cross-realm typed array brand descriptor. */
const TYPED_ARRAY_TAG_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  Symbol.toStringTag,
);

/** Native cross-realm URL href descriptor. */
const URL_HREF_DESCRIPTOR = Object.getOwnPropertyDescriptor(URL.prototype, "href");

/**
 * Returns the canonical href for genuine URL values across JavaScript realms.
 * @param value - The value to inspect.
 * @returns The URL href, or undefined when the value lacks URL internal slots.
 */
export function getURLHref(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || URL_HREF_DESCRIPTOR?.get === undefined) {
    return undefined;
  }
  try {
    const href: unknown = URL_HREF_DESCRIPTOR.get.call(value);
    return typeof href === "string" ? href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Normalizes foreign and shadowed local Uint8Array views without copying bytes.
 * @param bytes - Inline file bytes.
 * @returns The original local view or a local view over its native byte range.
 * @throws {UnsupportedFunctionalityError} For invalid byte views.
 * @internal
 */
export function toLocalUint8Array(bytes: Uint8Array): Uint8Array {
  if (isUint8Array(bytes)) {
    try {
      const reusable = canReuseUint8Array(bytes);
      Uint8Array.prototype.at.call(bytes, 0);
      if (reusable) return bytes;
      const buffer: unknown = TYPED_ARRAY_BUFFER_DESCRIPTOR?.get?.call(bytes);
      const byteOffset: unknown = TYPED_ARRAY_BYTE_OFFSET_DESCRIPTOR?.get?.call(bytes);
      const length: unknown = TYPED_ARRAY_LENGTH_DESCRIPTOR?.get?.call(bytes);
      if (buffer !== undefined && typeof byteOffset === "number" && typeof length === "number") {
        return new Uint8Array(buffer as ArrayBufferLike, byteOffset, length);
      }
    } catch {
      // Native checks reject detached and out-of-bounds views.
    }
  }
  throw new UnsupportedFunctionalityError({
    functionality: "Invalid Uint8Array file data.",
  });
}

/**
 * Returns the RFC 4648 value of a base64 character.
 * @param charCode - The character's UTF-16 code unit.
 * @returns The base64 sextet value, or -1 when invalid.
 */
function base64SextetValue(charCode: number): number {
  if (charCode >= 0x41 && charCode <= 0x5a) return charCode - 0x41;
  if (charCode >= 0x61 && charCode <= 0x7a) return charCode - 0x61 + 26;
  if (charCode >= 0x30 && charCode <= 0x39) return charCode - 0x30 + 52;
  if (charCode === 0x2b) return 62;
  if (charCode === 0x2f) return 63;
  return -1;
}

/**
 * Checks whether serializers can read a local view's native range properties.
 * @param bytes - A genuine Uint8Array view.
 * @returns Whether the local input can be reused without exposing range overrides.
 */
function canReuseUint8Array(bytes: Uint8Array): boolean {
  try {
    let prototype: null | object = bytes instanceof Uint8Array ? bytes : null;
    while (
      prototype !== null &&
      prototype !== TYPED_ARRAY_PROTOTYPE &&
      !Object.hasOwn(prototype, "buffer") &&
      !Object.hasOwn(prototype, "byteOffset") &&
      !Object.hasOwn(prototype, "byteLength") &&
      !Object.hasOwn(prototype, "length")
    ) {
      prototype = Object.getPrototypeOf(prototype) as null | object;
    }
    return prototype === TYPED_ARRAY_PROTOTYPE;
  } catch {
    // Use native range accessors when prototype inspection fails.
    return false;
  }
}

/**
 * Detects genuine ArrayBuffer values across JavaScript realms.
 * @param value - The value to inspect.
 * @returns Whether the value has ArrayBuffer internal slots.
 */
function isArrayBuffer(value: unknown): value is ArrayBuffer {
  if (
    typeof value !== "object" ||
    value === null ||
    ARRAY_BUFFER_BYTE_LENGTH_DESCRIPTOR?.get === undefined
  ) {
    return false;
  }
  try {
    ARRAY_BUFFER_BYTE_LENGTH_DESCRIPTOR.get.call(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates canonical RFC 4648 base64 in linear time and constant stack space.
 * @param value - The candidate base64 value.
 * @returns Whether the value is canonical RFC 4648 base64.
 */
function isCanonicalBase64(value: string): boolean {
  const length = value.length;
  if (length % 4 !== 0) return false;

  let padding = 0;
  if (length > 0 && value.charCodeAt(length - 1) === 0x3d) padding++;
  if (length > 1 && value.charCodeAt(length - 2) === 0x3d) padding++;

  const payloadLength = length - padding;
  for (let index = 0; index < payloadLength; index++) {
    if (base64SextetValue(value.charCodeAt(index)) < 0) return false;
  }

  if (padding === 0) return true;
  const lastValue = base64SextetValue(value.charCodeAt(payloadLength - 1));
  return padding === 1 ? (lastValue & 0x03) === 0 : (lastValue & 0x0f) === 0;
}

/**
 * Detects genuine Uint8Array values across JavaScript realms.
 * @param value - The value to inspect.
 * @returns Whether the value has Uint8Array internal slots.
 */
function isUint8Array(value: unknown): value is Uint8Array {
  if (
    typeof value !== "object" ||
    value === null ||
    TYPED_ARRAY_TAG_DESCRIPTOR?.get === undefined
  ) {
    return false;
  }
  try {
    return TYPED_ARRAY_TAG_DESCRIPTOR.get.call(value) === "Uint8Array";
  } catch {
    return false;
  }
}

/**
 * Serializes tool output, preserving BigInt values as strings and using a text
 * representation when JSON serialization is unavailable (for example, cycles).
 * @param value - The tool output to serialize.
 * @returns JSON or fallback text.
 * @throws {InvalidPromptError} When neither JSON nor text serialization is possible.
 * @internal
 */
function safeJsonStringify(value: unknown): string {
  try {
    const serialized: unknown = JSON.stringify(value, (_key, val) =>
      typeof val === "bigint" ? val.toString() : (val as unknown),
    );
    if (typeof serialized === "string") return serialized;
  } catch {
    // Fall back to the output's text representation.
  }
  try {
    return String(value);
  } catch {
    throw new InvalidPromptError({ message: "Tool output cannot be serialized.", prompt: value });
  }
}

/**
 * Serializes tool arguments, rejecting values that cannot be represented as JSON.
 * @param input - Tool arguments or an already serialized JSON string.
 * @returns Serialized arguments.
 */
function serializeToolCallInput(input: unknown): string {
  try {
    if (typeof input === "string") {
      JSON.parse(input);
      return input;
    }
    const serialized: unknown = JSON.stringify(input);
    if (typeof serialized === "string") return serialized;
  } catch {
    // Report invalid arguments as a prompt error instead of emitting an invalid SAP request.
  }
  throw new InvalidPromptError({
    message: "Tool call input must be JSON-serializable.",
    prompt: input,
  });
}

/**
 * Wraps a text payload as a SAP `TextContent` block, attaching `cache_control` when set.
 * @param text - Pre-escaped text payload.
 * @param cacheControl - Optional Anthropic prompt-cache directive.
 * @returns SAP `TextContent` block.
 */
function wrapAsTextContent(
  text: string,
  cacheControl: CacheControl | undefined,
): { cache_control?: CacheControl; text: string; type: "text" } {
  return cacheControl
    ? { cache_control: cacheControl, text, type: "text" }
    : { text, type: "text" };
}

/**
 * @internal
 */
const JINJA2_DELIMITERS_PATTERN = /\{(?=[{%#])/g;

/**
 * @internal
 */
const JINJA2_DELIMITERS_ESCAPED_PATTERN = new RegExp(`\\{${ZERO_WIDTH_SPACE}(?=[{%#])`, "g");

/**
 * Encodes bytes as base64 using `btoa`, without the Node.js `Buffer` global.
 * @internal
 * @param bytes - The bytes to encode.
 * @returns The base64 string (empty string for empty input).
 */
export function base64FromBytes(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let byteLength: unknown;
  try {
    // Native validation rejects detached and out-of-bounds views, including empty ones.
    Uint8Array.prototype.at.call(bytes, 0);
    byteLength = TYPED_ARRAY_LENGTH_DESCRIPTOR?.get?.call(bytes);
  } catch {
    throw new UnsupportedFunctionalityError({
      functionality: "Invalid Uint8Array file data.",
    });
  }
  if (typeof byteLength !== "number") {
    throw new UnsupportedFunctionalityError({
      functionality: "Invalid Uint8Array file data.",
    });
  }

  const codeUnits = new Array<number>(Math.min(CHUNK_SIZE, byteLength));
  let binary = "";
  for (let offset = 0; offset < byteLength; offset += CHUNK_SIZE) {
    const chunkLength = Math.min(CHUNK_SIZE, byteLength - offset);
    codeUnits.length = chunkLength;
    for (let index = 0; index < chunkLength; index++) {
      const byte = bytes[offset + index];
      if (byte === undefined) {
        throw new UnsupportedFunctionalityError({
          functionality: "Invalid Uint8Array file data.",
        });
      }
      codeUnits[index] = byte;
    }
    binary += String.fromCharCode(...codeUnits);
  }
  return btoa(binary);
}

/**
 * Converts Vercel AI SDK prompt to SAP AI SDK ChatMessage array.
 *
 * Maps V3 message roles to SAP messages:
 * - `system` → `SystemChatMessage`
 * - `user` (text/images/files) → `UserChatMessage`
 * - `assistant` (text/tool-calls, optionally reasoning) → `AssistantChatMessage`
 * - `tool` (direct text values; other output variants as JSON) → `ToolChatMessage`
 * Unsupported assistant parts and non-result tool parts are ignored, with
 * warnings when a warning sink is supplied.
 * @param prompt - The Vercel AI SDK LanguageModelV3Prompt to convert.
 * @param options - Conversion options.
 * @param options.escapeTemplatePlaceholders - Whether to escape Jinja2 template delimiters (default: true).
 * @param options.includeReasoning - Whether to include assistant reasoning parts (default: false).
 * @param options.parsePartProviderOptions - Optional callback to read per-part `providerOptions['sap-ai']`. Strategies opt in to honour part-level directives such as Anthropic `cacheControl`.
 * @param options.warnings - Optional sink the parser pushes Zod validation issues into.
 * @returns SAP AI SDK ChatMessage array ready for orchestration requests.
 * @throws {UnsupportedFunctionalityError} When encountering unsupported user content or file data types.
 * @throws {InvalidPromptError} When message roles or tool arguments are invalid, or tool output cannot be serialized.
 */
export function convertToSAPMessages(
  prompt: LanguageModelV3Prompt,
  options: ConvertToSAPMessagesOptions = {},
): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const includeReasoning = options.includeReasoning ?? false;
  const escapeTemplatePlaceholders = options.escapeTemplatePlaceholders ?? true;

  const maybeEscape = (text: string): string =>
    escapeTemplatePlaceholders ? escapeOrchestrationPlaceholders(text) : text;

  const parser = options.parsePartProviderOptions;
  const parsePart = parser
    ? (providerOptions: unknown) => parser(providerOptions, options.warnings)
    : () => undefined;

  const pushWarningOnce = (feature: string, details: string): void => {
    if (!options.warnings) return;
    if (!options.warnings.some((w) => (w as { feature?: string }).feature === feature)) {
      options.warnings.push({ details, feature, type: "unsupported" });
    }
  };

  for (const message of prompt) {
    const messageRole = message.role;
    switch (message.role) {
      case "assistant": {
        let text = "";
        const textParts: undefined | { cacheControl?: CacheControl; text: string }[] = parser
          ? []
          : undefined;
        let anyCacheControl = false;
        let reasoningContent: ReasoningBlock[] | undefined;
        const toolCalls: {
          function: { arguments: string; name: string };
          id: string;
          type: "function";
        }[] = [];

        for (const part of message.content) {
          switch (part.type) {
            case "file": {
              pushWarningOnce(
                "file content in assistant message",
                "SAP orchestration assistant messages carry text and tool calls only; file parts are ignored.",
              );
              break;
            }
            case "reasoning": {
              const nativeNamespace = options.nativeReasoningProviderName;
              const nativeOptions: unknown =
                nativeNamespace === undefined ? undefined : part.providerOptions?.[nativeNamespace];
              if (
                nativeOptions !== null &&
                typeof nativeOptions === "object" &&
                !Array.isArray(nativeOptions) &&
                Object.hasOwn(nativeOptions, "reasoningContent")
              ) {
                const parsed = orchestrationReasoningBlockSchema.safeParse(
                  (nativeOptions as Record<string, unknown>).reasoningContent,
                );
                if (!parsed.success) {
                  throw new InvalidPromptError({
                    message: "Invalid native Orchestration reasoning metadata.",
                    prompt,
                  });
                }
                (reasoningContent ??= []).push(parsed.data);
                break;
              }
              if (includeReasoning && part.text) {
                const reasoning = `<think>${part.text}</think>`;
                text += reasoning;
                textParts?.push({ text: reasoning });
              }
              break;
            }
            case "text": {
              if (!part.text) break;
              const partOpts = parsePart(part.providerOptions);
              const cacheControl = partOpts?.cacheControl;
              text += part.text;
              textParts?.push(
                cacheControl ? { cacheControl, text: part.text } : { text: part.text },
              );
              if (cacheControl) anyCacheControl = true;
              break;
            }
            case "tool-call": {
              const partOpts = parsePart(part.providerOptions);
              if (partOpts?.cacheControl) {
                pushWarningOnce(
                  "cacheControl on assistant tool-call",
                  "SAP orchestration does not expose cache_control on the assistant tool-call envelope.",
                );
              }
              const argumentsJson = serializeToolCallInput(part.input);

              // Escape tool call arguments if needed (they may contain placeholder syntax)
              toolCalls.push({
                function: {
                  arguments: maybeEscape(argumentsJson),
                  name: part.toolName,
                },
                id: part.toolCallId,
                type: "function",
              });
              break;
            }
            default: {
              pushWarningOnce(
                "unsupported assistant content",
                "Unsupported assistant content type; part ignored.",
              );
              break;
            }
          }
        }

        if (text || toolCalls.length > 0 || reasoningContent?.length) {
          const assistantMessage: AssistantChatMessage = {
            content:
              anyCacheControl && textParts
                ? textParts.map((p) => wrapAsTextContent(maybeEscape(p.text), p.cacheControl))
                : maybeEscape(text),
            role: "assistant",
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
            ...(reasoningContent && { reasoning_content: reasoningContent }),
          };
          messages.push(assistantMessage);
        }
        break;
      }

      case "system": {
        const partOpts = parsePart(message.providerOptions);
        const cacheControl = partOpts?.cacheControl;
        const text = maybeEscape(message.content);
        const systemMessage: SystemChatMessage = {
          content: cacheControl ? [wrapAsTextContent(text, cacheControl)] : text,
          role: "system",
        };
        messages.push(systemMessage);
        break;
      }

      case "tool": {
        for (const part of message.content) {
          if (part.type === "tool-result") {
            const partOpts = parsePart(part.providerOptions);
            const cacheControl = partOpts?.cacheControl;
            const outputText =
              part.output.type === "text" ? part.output.value : safeJsonStringify(part.output);
            const escaped = maybeEscape(outputText);
            const toolMessage: ToolChatMessage = {
              content: cacheControl ? [wrapAsTextContent(escaped, cacheControl)] : escaped,
              role: "tool",
              tool_call_id: part.toolCallId,
            };
            messages.push(toolMessage);
          } else {
            pushWarningOnce(
              "non-tool-result content in tool message",
              "Only tool-result parts are forwarded to SAP; other tool content is ignored.",
            );
          }
        }
        break;
      }

      case "user": {
        const contentParts: UserChatMessageContentItem[] = [];

        for (const part of message.content) {
          const partOpts = parsePart(part.providerOptions);
          const cacheControl = partOpts?.cacheControl;
          const partType = part.type;
          switch (part.type) {
            case "file": {
              const fileDataUrl = buildDataUrl(part);

              const normalizedMediaType = part.mediaType.toLowerCase();
              if (normalizedMediaType.startsWith("image/")) {
                const isWildcardImageUrl =
                  getURLHref(part.data) !== undefined && normalizedMediaType === "image/*";
                if (!isWildcardImageUrl && !SUPPORTED_IMAGE_FORMATS.includes(normalizedMediaType)) {
                  console.warn(
                    `Image format ${part.mediaType} may not be supported by all models. ` +
                      `Recommended formats: PNG, JPEG, GIF, WebP`,
                  );
                }

                contentParts.push({
                  ...(cacheControl ? { cache_control: cacheControl } : {}),
                  image_url: {
                    url: fileDataUrl,
                  },
                  type: "image_url",
                });
              } else {
                contentParts.push({
                  ...(cacheControl ? { cache_control: cacheControl } : {}),
                  file: {
                    file_data: fileDataUrl,
                    ...(part.filename ? { filename: part.filename } : {}),
                  },
                  type: "file",
                });
              }
              break;
            }
            case "text": {
              contentParts.push({
                ...(cacheControl ? { cache_control: cacheControl } : {}),
                text: maybeEscape(part.text),
                type: "text",
              });
              break;
            }
            default: {
              throw new UnsupportedFunctionalityError({
                functionality: `Content type ${partType}`,
              });
            }
          }
        }

        const firstPart = contentParts[0];
        const userMessage: UserChatMessage =
          contentParts.length === 1 &&
          firstPart?.type === "text" &&
          firstPart.cache_control === undefined
            ? {
                content: firstPart.text ?? "",
                role: "user",
              }
            : {
                content: contentParts,
                role: "user",
              };

        messages.push(userMessage);
        break;
      }

      default: {
        const _exhaustiveCheck: never = message;
        throw new InvalidPromptError({
          message: `Unsupported role: ${messageRole}`,
          prompt: JSON.stringify(message),
        });
      }
    }
  }

  return messages;
}

/**
 * Escapes Jinja2 template delimiters by inserting zero-width spaces.
 *
 * Converts `{{`, `{%`, `{#` to `{\u200B{`, `{\u200B%`, `{\u200B#` respectively.
 * This prevents SAP orchestration from interpreting user content as template syntax.
 * @param text - The text to escape.
 * @returns The escaped text with zero-width spaces inserted.
 * @see {@link unescapeOrchestrationPlaceholders} for the reverse operation.
 */
export function escapeOrchestrationPlaceholders(text: string): string {
  if (!text) return text;
  return text.replaceAll(JINJA2_DELIMITERS_PATTERN, `{${ZERO_WIDTH_SPACE}`);
}

/**
 * Reverses escaping by removing zero-width spaces from template delimiters.
 * Useful for processing model responses that may contain escaped delimiters.
 * @param text - The text to unescape.
 * @returns The unescaped text with zero-width spaces removed.
 * @see {@link escapeOrchestrationPlaceholders} for the escaping operation.
 */
export function unescapeOrchestrationPlaceholders(text: string): string {
  if (!text) return text;
  return text.replaceAll(JINJA2_DELIMITERS_ESCAPED_PATTERN, "{");
}

/**
 * Returns a file URL or builds a base64 data URL from inline file data.
 *
 * Genuine URL objects pass through without being fetched. Base64 strings are
 * embedded verbatim without validation; Uint8Array and ArrayBuffer inputs are
 * encoded. Buffer-like objects must have a custom `toString("base64")` method
 * returning canonical base64. Other objects are rejected.
 * @internal
 * @param part - The file part containing data and mediaType.
 * @param part.data - The file data.
 * @param part.mediaType - The MIME type of the file.
 * @returns The original URL string or an inline data URL.
 * @throws {UnsupportedFunctionalityError} If the data type is not supported.
 */
function buildDataUrl(part: { data: unknown; mediaType: string }): string {
  const { data, mediaType } = part;
  const href = getURLHref(data);
  if (href !== undefined) return href;

  if (typeof data === "string") return `data:${mediaType};base64,${data}`;

  if (isUint8Array(data)) {
    return `data:${mediaType};base64,${base64FromBytes(data)}`;
  }

  if (isArrayBuffer(data)) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(data);
    } catch {
      throw new UnsupportedFunctionalityError({
        functionality: "Detached ArrayBuffer file data is unsupported.",
      });
    }
    return `data:${mediaType};base64,${base64FromBytes(bytes)}`;
  }

  if (typeof data === "object" && data !== null) {
    const toString = (data as { toString?: unknown }).toString;
    if (typeof toString === "function" && toString !== Object.prototype.toString) {
      const encoded: unknown = toString.call(data, "base64");
      if (typeof encoded === "string" && isCanonicalBase64(encoded)) {
        return `data:${mediaType};base64,${encoded}`;
      }
    }
  }

  throw new UnsupportedFunctionalityError({
    functionality:
      "Unsupported file data type. Expected base64 string, Uint8Array, ArrayBuffer, URL, or a buffer-like object returning canonical base64.",
  });
}
