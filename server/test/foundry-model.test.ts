import { describe, expect, it, vi } from "vitest";
import { APIError } from "openai";
import type OpenAI from "openai";
import { createFoundryModel, FoundryError, loadFoundryConfig } from "../src/foundry-model.js";

const env = {
  FOUNDRY_ENDPOINT: "https://oai.openai.azure.com/openai/v1",
  FOUNDRY_DEPLOYMENT: "magos",
} as NodeJS.ProcessEnv;

function modelWith(create: (body: Record<string, unknown>) => unknown) {
  const client = { responses: { create: vi.fn(async (body) => create(body)) } } as unknown as OpenAI;
  return { client, model: createFoundryModel(loadFoundryConfig(env)!, client) };
}

describe("loadFoundryConfig", () => {
  it("is optional but must be complete, https and valid", () => {
    expect(loadFoundryConfig({} as NodeJS.ProcessEnv)).toBeUndefined();
    expect(loadFoundryConfig(env)).toMatchObject({
      endpoint: "https://oai.openai.azure.com/openai/v1/",
      deployment: "magos",
      maxRetries: 2,
    });
    expect(loadFoundryConfig(env)).not.toHaveProperty("reasoningEffort");
    expect(() => loadFoundryConfig({ FOUNDRY_ENDPOINT: env.FOUNDRY_ENDPOINT } as NodeJS.ProcessEnv)).toThrow("together");
    expect(() => loadFoundryConfig({ ...env, FOUNDRY_ENDPOINT: "http://evil.example" } as NodeJS.ProcessEnv)).toThrow("https");
    expect(() => loadFoundryConfig({ ...env, FOUNDRY_MAX_RETRIES: "x" } as NodeJS.ProcessEnv)).toThrow("FOUNDRY_MAX_RETRIES");
    expect(() => loadFoundryConfig({ ...env, FOUNDRY_REASONING_EFFORT: "fast" } as NodeJS.ProcessEnv)).toThrow("FOUNDRY_REASONING_EFFORT");
    expect(loadFoundryConfig({ ...env, FOUNDRY_REASONING_EFFORT: "omit" } as NodeJS.ProcessEnv)).not.toHaveProperty("reasoningEffort");
  });
});

describe("createFoundryModel", () => {
  it("sends persona, scene and facts statelessly and returns the text", async () => {
    const { client, model } = modelWith(() => ({ status: "completed", output_text: " Hail. " }));
    await expect(model.narrate({ scene: "Test scene", facts: { a: 1 } })).resolves.toBe("Hail.");
    const body = vi.mocked(client.responses.create).mock.calls[0]![0] as Record<string, unknown>;
    expect(body).toMatchObject({ model: "magos", store: false, input: expect.stringContaining('"a":1') });
    expect(body.instructions).toContain("Magos Cogitator");
    expect(body.instructions).toContain("Test scene");
    expect(body).not.toHaveProperty("reasoning");
  });

  it("supports configurable reasoning effort", async () => {
    const highEnv = { ...env, FOUNDRY_REASONING_EFFORT: "high" } as NodeJS.ProcessEnv;
    const high = modelWith(() => ({ status: "completed", output_text: " Hail. " }));
    const highModel = createFoundryModel(loadFoundryConfig(highEnv)!, high.client);
    await highModel.narrate({ scene: "Test scene", facts: {} });
    const body = vi.mocked(high.client.responses.create).mock.calls[0]![0] as Record<string, unknown>;
    expect(body.reasoning).toEqual({ effort: "high" });
  });

  it("can omit the reasoning parameter", async () => {
    const omitEnv = { ...env, FOUNDRY_REASONING_EFFORT: "omit" } as NodeJS.ProcessEnv;
    const omitted = modelWith(() => ({ status: "completed", output_text: " Hail. " }));
    const omittedModel = createFoundryModel(loadFoundryConfig(omitEnv)!, omitted.client);
    await omittedModel.narrate({ scene: "Test scene", facts: {} });
    const body = vi.mocked(omitted.client.responses.create).mock.calls[0]![0] as Record<string, unknown>;
    expect(body).not.toHaveProperty("reasoning");
  });

  it.each([
    [401, "auth"], [403, "auth"], [429, "throttled"], [408, "timeout"], [404, "unavailable"], [503, "unavailable"],
  ])("maps HTTP %i to %s without leaking provider text", async (status, code) => {
    const { model } = modelWith(() => { throw new APIError(status, { message: "secret-detail" }, "secret-detail", new Headers()); });
    const error = await model.narrate({ scene: "s", facts: {} }).catch((e) => e);
    expect(error).toBeInstanceOf(FoundryError);
    expect(error.code).toBe(code);
    expect(error.message).not.toContain("secret-detail");
  });

  it("rejects empty or incomplete responses and oversized facts", async () => {
    const empty = modelWith(() => ({ status: "completed", output_text: "  " }));
    await expect(empty.model.narrate({ scene: "s", facts: {} })).rejects.toMatchObject({ code: "bad_response" });
    const incomplete = modelWith(() => ({ status: "incomplete", output_text: "partial" }));
    await expect(incomplete.model.narrate({ scene: "s", facts: {} })).rejects.toMatchObject({ code: "bad_response" });
    await expect(empty.model.narrate({ scene: "s", facts: { big: "x".repeat(5000) } })).rejects.toMatchObject({ code: "bad_response" });
    expect(vi.mocked(empty.client.responses.create)).toHaveBeenCalledTimes(1);
  });
});
