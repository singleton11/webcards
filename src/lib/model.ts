import { z } from "zod";
import {
  modelResultSchema,
  TranslationError,
  type TranslationInput,
  type TranslationResult,
} from "./contracts";
import { PROMPT_VERSION, TRANSLATION_PROMPT } from "./translation-prompt";
export type ModelConfig = {
  baseURL: string;
  apiKey: string;
  model: string;
  deadlineMs?: number;
};
export type ModelUsage = {
  inputTokens: number;
  outputTokens: number;
  calls: number;
  latencyMs: number;
};
const MAX_RESPONSE_BYTES = 128_000;
export async function boundedText(response: Response) {
  if (!response.body) throw new Error("Empty model response");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "",
    size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_RESPONSE_BYTES)
        throw new Error("Oversized model response");
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export const ANTHROPIC_VERSION = "2023-06-01";
/** Structured outputs reject length and count constraints; zod validates them after parsing. */
export function apiSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(apiSchema);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (
      ["$schema", "minLength", "maxLength", "minItems", "maxItems"].includes(
        key,
      )
    )
      continue;
    if (key === "type" && Array.isArray(item))
      out.anyOf = item.map((type) => ({ type }));
    else out[key] = apiSchema(item);
  }
  return out;
}
export function messagesRequest(
  config: ModelConfig,
  signal: AbortSignal,
  system: string,
  user: string,
  maxTokens: number,
  schema: unknown,
): [string, RequestInit] {
  return [
    config.baseURL.replace(/\/$/, "") + "/messages",
    {
      method: "POST",
      signal,
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": config.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: user }],
        output_config: {
          effort: "low",
          format: { type: "json_schema", schema: apiSchema(schema) },
        },
      }),
    },
  ];
}
export const RETRYABLE_STATUS = [429, 500, 502, 503, 504, 529];
export function parseResponse(body: string): {
  text: string;
  inputTokens: number;
  outputTokens: number;
} {
  const response = z
    .object({
      type: z.literal("message"),
      stop_reason: z.literal("end_turn"),
      content: z.array(
        z.object({ type: z.string(), text: z.string().optional() }),
      ),
      usage: z.object({
        input_tokens: z.number().int().nonnegative(),
        output_tokens: z.number().int().nonnegative(),
      }),
    })
    .parse(JSON.parse(body));
  return {
    text: response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join(""),
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  };
}
export async function translate(
  input: TranslationInput,
  config: ModelConfig,
  fetcher: typeof fetch = fetch,
): Promise<{ result: TranslationResult; usage: ModelUsage }> {
  if (!config.apiKey)
    throw new TranslationError(
      "model_not_configured",
      503,
      "Translation is not connected yet. Your text has not been sent.",
    );
  const started = Date.now();
  const signal = AbortSignal.timeout(config.deadlineMs ?? 20_000);
  let calls = 0,
    inputTokens = 0,
    outputTokens = 0;
  const schema = z.toJSONSchema(modelResultSchema);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      calls++;
      const response = await fetcher(
        ...messagesRequest(
          config,
          signal,
          TRANSLATION_PROMPT,
          JSON.stringify({
            source: input.source,
            target: input.target,
            text: input.text,
            context: input.context,
          }),
          4000,
          schema,
        ),
      );
      if (!response.ok) {
        await response.body?.cancel();
        if (RETRYABLE_STATUS.includes(response.status) && attempt === 0)
          continue;
        throw new TranslationError(
          "model_unavailable",
          502,
          "The translation service is unavailable. Your text is still here; try again later.",
        );
      }
      const parsed = parseResponse(await boundedText(response));
      inputTokens += parsed.inputTokens;
      outputTokens += parsed.outputTokens;
      const result = modelResultSchema.parse(JSON.parse(parsed.text));
      return {
        result: {
          ...result,
          source: input.source,
          target: input.target,
          model: config.model,
          promptVersion: PROMPT_VERSION,
        },
        usage: {
          calls,
          inputTokens,
          outputTokens,
          latencyMs: Date.now() - started,
        },
      };
    } catch (error) {
      if (signal.aborted)
        throw new TranslationError(
          "model_timeout",
          504,
          "Translation took too long. Your text is still here; you can retry.",
        );
      if (error instanceof TranslationError) throw error;
      if (attempt === 1)
        throw new TranslationError(
          "invalid_model_response",
          502,
          "No reliable translation was returned. Your text has not been saved.",
        );
    }
  }
  throw new TranslationError(
    "model_unavailable",
    502,
    "Translation is unavailable.",
  );
}
