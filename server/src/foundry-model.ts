import OpenAI, { APIConnectionTimeoutError, APIError } from "openai";
import { DefaultAzureCredential, getBearerTokenProvider } from "@azure/identity";
import { MAGOS_COGITATOR_INSTRUCTIONS } from "./magos-persona.js";

export type FoundryErrorCode =
  | "not_configured"
  | "auth"
  | "throttled"
  | "timeout"
  | "unavailable"
  | "bad_response";

const SAFE_MESSAGES: Record<FoundryErrorCode, string> = {
  not_configured: "The Magos Cogitator model is not configured on this server.",
  auth: "The Magos Cogitator model rejected the server's managed identity.",
  throttled: "The Magos Cogitator model is throttled. Try again shortly.",
  timeout: "The Magos Cogitator model did not answer in time.",
  unavailable: "The Magos Cogitator model is unavailable.",
  bad_response: "The Magos Cogitator model returned no usable answer.",
};

/** Sanitized failure: the message never contains prompts, outputs or provider details. */
export class FoundryError extends Error {
  constructor(readonly code: FoundryErrorCode) {
    super(SAFE_MESSAGES[code]);
    this.name = "FoundryError";
  }
}

export interface NarrationRequest {
  /** Per-tool scene instruction, see magos-persona.ts. */
  scene: string;
  /** Allowlisted, non-sensitive facts. Never pass identities, claims or tokens. */
  facts: Record<string, unknown>;
}

/** Everything tools know about the model. Independent of MCP. */
export interface ModelClient {
  narrate(request: NarrationRequest): Promise<string>;
}

export interface FoundryConfig {
  endpoint: string;
  deployment: string;
  tokenScope: string;
  managedIdentityClientId?: string;
  timeoutMs: number;
  maxRetries: number;
  maxOutputTokens: number;
  reasoningEffort?: FoundryReasoningEffort;
}

export type FoundryReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

const MAX_FACTS_CHARS = 4000;

const REASONING_EFFORTS: readonly FoundryReasoningEffort[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number, min = 1): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) throw new Error(`Invalid ${name} value.`);
  return value;
}

/** Returns undefined when no endpoint/deployment is set; throws on invalid values. */
export function loadFoundryConfig(env: NodeJS.ProcessEnv = process.env): FoundryConfig | undefined {
  const endpoint = env.FOUNDRY_ENDPOINT?.trim();
  const deployment = env.FOUNDRY_DEPLOYMENT?.trim();
  if (!endpoint && !deployment) return undefined;
  if (!endpoint || !deployment) {
    throw new Error("FOUNDRY_ENDPOINT and FOUNDRY_DEPLOYMENT must be set together.");
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("FOUNDRY_ENDPOINT must be a valid URL.");
  }
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(isLocal && url.protocol === "http:")) {
    throw new Error("FOUNDRY_ENDPOINT must use https.");
  }
  const reasoningEffortValue = env.FOUNDRY_REASONING_EFFORT?.trim().toLowerCase();
  if (reasoningEffortValue === "omit") {
    // Leave the field out; some models do not support the Responses API reasoning parameter.
  } else if (reasoningEffortValue && !REASONING_EFFORTS.includes(reasoningEffortValue as FoundryReasoningEffort)) {
    throw new Error(
      `Invalid FOUNDRY_REASONING_EFFORT value. Use omit or one of: ${REASONING_EFFORTS.join(", ")}.`,
    );
  }
  return {
    endpoint: endpoint.replace(/\/+$/, "") + "/",
    deployment,
    tokenScope: env.FOUNDRY_TOKEN_SCOPE?.trim() || "https://cognitiveservices.azure.com/.default",
    managedIdentityClientId: env.AZURE_CLIENT_ID?.trim() || undefined,
    timeoutMs: positiveInt(env, "FOUNDRY_TIMEOUT_MS", 30_000, 1000),
    maxRetries: positiveInt(env, "FOUNDRY_MAX_RETRIES", 2, 0),
    maxOutputTokens: positiveInt(env, "FOUNDRY_MAX_OUTPUT_TOKENS", 600, 100),
    ...(!reasoningEffortValue
      ? {}
      : reasoningEffortValue === "omit"
        ? {}
        : { reasoningEffort: reasoningEffortValue as FoundryReasoningEffort }),
  };
}

function toFoundryError(error: unknown): FoundryError {
  if (error instanceof FoundryError) return error;
  if (error instanceof APIConnectionTimeoutError) return new FoundryError("timeout");
  if (error instanceof APIError) {
    const status = error.status;
    if (status === 401 || status === 403) return new FoundryError("auth");
    if (status === 429) return new FoundryError("throttled");
    if (status === 408) return new FoundryError("timeout");
  }
  // Credential failures (no identity, token endpoint down) surface as non-API errors.
  if (error instanceof Error && error.name.includes("Credential")) return new FoundryError("auth");
  return new FoundryError("unavailable");
}

/** Model client used when Foundry is not configured; only inference-backed tools fail. */
export const unconfiguredModel: ModelClient = {
  async narrate() {
    throw new FoundryError("not_configured");
  },
};

/**
 * Creates a process-shared Foundry client. It authenticates with the server's own
 * managed identity (or the developer's Azure CLI login locally), never with a caller token.
 * Retries (429/5xx/connection errors, honoring Retry-After) are done only by the SDK.
 */
export function createFoundryModel(config: FoundryConfig, client?: OpenAI): ModelClient {
  const openai =
    client ??
    new OpenAI({
      baseURL: config.endpoint,
      apiKey: getBearerTokenProvider(
        new DefaultAzureCredential({ managedIdentityClientId: config.managedIdentityClientId }),
        config.tokenScope,
      ),
      timeout: config.timeoutMs,
      maxRetries: config.maxRetries,
    });

  return {
    async narrate({ scene, facts }) {
      const serialized = JSON.stringify(facts);
      if (serialized.length > MAX_FACTS_CHARS) throw new FoundryError("bad_response");
      try {
        const response = await openai.responses.create({
          model: config.deployment,
          instructions: `${MAGOS_COGITATOR_INSTRUCTIONS}\n\nScene: ${scene}`,
          input: `<facts>\n${serialized}\n</facts>`,
          max_output_tokens: config.maxOutputTokens,
          ...(config.reasoningEffort
            ? { reasoning: { effort: config.reasoningEffort } }
            : {}),
          store: false,
        });
        const text = response.status === "completed" ? response.output_text?.trim() : "";
        if (!text) throw new FoundryError("bad_response");
        return text;
      } catch (error) {
        throw toFoundryError(error);
      }
    },
  };
}
