import { describe, expect, it, beforeAll, afterAll } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  jwtVerify,
} from "jose";
import { createApp } from "../src/app.js";
import type { JwtVerifier } from "../src/auth.js";
import { loadConfig } from "../src/config.js";
import { FoundryError, type ModelClient, type NarrationRequest } from "../src/foundry-model.js";

const config = loadConfig({
  ENTRA_TENANT_ID: "tenant-id",
  ENTRA_AUDIENCE: "client-id",
  MCP_REQUIRED_SCOPE: "mcp.invoke",
  PUBLIC_BASE_URL: "http://mcp.test",
} as NodeJS.ProcessEnv);

const modelCalls: NarrationRequest[] = [];
let modelFailure: FoundryError | undefined;
const mockModel: ModelClient = {
  async narrate(request) {
    modelCalls.push(request);
    if (modelFailure) throw modelFailure;
    return `Praise the Omnissiah. ${JSON.stringify(request.facts)}`;
  },
};

let httpServer: Server;
let testVerify: JwtVerifier;
let baseUrl: string;
let sign: (claims: Record<string, unknown>) => Promise<string>;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwks = createLocalJWKSet({
    keys: [{ ...(await exportJWK(publicKey)), alg: "RS256", kid: "test-key" }],
  });

  sign = (claims) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(config.issuer)
      .setAudience(config.audiences[0]!)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

  const verify: JwtVerifier = testVerify = async (token) => {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: config.issuer,
      audience: config.audiences,
      algorithms: ["RS256"],
    });
    return payload;
  };

  httpServer = createApp(config, verify, mockModel).listen(0, "127.0.0.1");
  await new Promise((resolve) => httpServer.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => httpServer.close(resolve));
});

async function mcpRequest(body: unknown, token?: string): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

const initializeRequest = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  },
};

function toolCall(name: string, args: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

describe("unauthenticated access", () => {
  it("rejects requests without a token and advertises the resource metadata", async () => {
    const response = await mcpRequest(initializeRequest);
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain('error="invalid_request"');
    expect(challenge).toContain(
      'resource_metadata="http://mcp.test/.well-known/oauth-protected-resource"',
    );
  });

  it("rejects a garbage token with 401 invalid_token", async () => {
    const response = await mcpRequest(initializeRequest, "not-a-jwt");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'error="invalid_token"',
    );
  });

  it("rejects a role-bearing token missing mcp.invoke with 403", async () => {
    const token = await sign({ sub: "sub-1", roles: ["Magos"] });
    const response = await mcpRequest(toolCall("activate_waaagh_defense_protocol"), token);
    expect(response.status).toBe(403);
    const challenge = response.headers.get("www-authenticate");
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="mcp.invoke"');
  });
});

describe("public endpoints", () => {
  it("serves health without a token", async () => {
    const response = await fetch(`${baseUrl}/healthz`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: "ok",
      server: "Forge World Sacred Cogitator",
    });
  });

  it("serves protected-resource metadata", async () => {
    const response = await fetch(
      `${baseUrl}/.well-known/oauth-protected-resource`,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      resource: "http://mcp.test",
      scopes_supported: ["client-id/mcp.invoke"],
    });
  });

  it("rejects GET on the MCP endpoint", async () => {
    const response = await fetch(`${baseUrl}/mcp`);
    expect(response.status).toBe(405);
  });

  it("returns a JSON-RPC parse error for malformed authenticated bodies", async () => {
    const token = await sign({ sub: "sub-1", scp: "mcp.invoke" });
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: "{not json",
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: -32700 },
    });
  });
});

describe("authenticated stateless MCP", () => {
  it("initializes and returns safe identity claims from whoami", async () => {
    const token = await sign({
      sub: "sub-1",
      oid: "oid-1",
      tid: "tenant-id",
      azp: "client-id",
      preferred_username: "user@contoso.com",
      name: "Test User",
      scp: "mcp.invoke",
      roles: ["Tech-Adept", "unknown"],
    });

    const initResponse = await mcpRequest(initializeRequest, token);
    expect(initResponse.status).toBe(200);
    await expect(initResponse.json()).resolves.toMatchObject({
      result: { serverInfo: { name: "Forge World Sacred Cogitator" } },
    });

    const callResponse = await mcpRequest(toolCall("whoami"), token);
    const called = (await callResponse.json()) as {
      result: { structuredContent: Record<string, unknown> };
    };
    expect(called.result.structuredContent).toMatchObject({
      subject: "sub-1",
      objectId: "oid-1",
      tenantId: "tenant-id",
      clientId: "client-id",
      username: "user@contoso.com",
      scopes: ["mcp.invoke"],
      roles: ["Tech-Adept"],
    });
  });

  const diagnostics = ["echo", "whoami"];
  const mining: string[] = [
    "inspect_mining_operation", "list_servitors", "inspect_servitor",
    "scan_asteroid_field", "assign_servitor", "calculate_production_forecast",
    "consult_machine_spirit", "servitor_performance_review", "forge_world_daily_litany",
  ];
  const magos: string[] = [
    "execute_heretek_servitor", "activate_waaagh_defense_protocol",
    "convene_heresy_tribunal", "inquisitorial_audit",
  ];

  it.each<{ roles: unknown; allowed: string[]; denied: string[] }>([
    { roles: undefined, allowed: [], denied: [...mining, ...magos] },
    { roles: "Magos", allowed: [], denied: [...mining, ...magos] },
    { roles: ["Magos", 1], allowed: [], denied: [...mining, ...magos] },
    { roles: ["magos"], allowed: [], denied: [...mining, ...magos] },
    { roles: ["Tech-Adept"], allowed: mining, denied: magos },
    { roles: ["Magos"], allowed: [...mining, ...magos], denied: [] },
  ])("filters discovery and direct calls for roles $roles", async ({ roles, allowed, denied }) => {
    const token = await sign({ sub: "sub-1", scp: "mcp.invoke", roles });
    const listed = await mcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }, token);
    const { result } = await listed.json() as { result: { tools: { name: string }[] } };
    expect(result.tools.map(({ name }) => name).sort()).toEqual([...diagnostics, ...allowed].sort());
    const call = (name: string, args?: Record<string, unknown>) =>
      mcpRequest(toolCall(name, args), token).then((response) => response.json());
    modelCalls.length = 0;
    await expect(call("echo", { message: "hello" })).resolves.toMatchObject({
      result: { content: [{ text: "sub-1: hello" }] },
    });
    for (const name of denied) {
      await expect(call(name)).resolves.toMatchObject({
        result: { isError: true, content: [{ text: expect.stringContaining(`Tool ${name} not found`) }] },
      });
    }
    expect(modelCalls).toHaveLength(0);
    for (const name of denied) await call(name, { servitorId: "S-01" });
    expect(modelCalls).toHaveLength(0);
    if (allowed.includes("assign_servitor")) {
      const text = (r: unknown) => (r as { result: { content: { text: string }[] } }).result.content[0]!.text;
      const forecast = text(await call("calculate_production_forecast", { fieldId: "A-01", shifts: 3 }));
      expect(forecast).toContain('"totalTonnes":36');
      expect(forecast).toContain("Fictional Forge World lab output.");
      expect(modelCalls.at(-1)?.facts).toMatchObject({ totalTonnes: 36, shifts: 3 });
      expect(text(await call("assign_servitor", { servitorId: "S-01", fieldId: "A-01" })))
        .toContain("Rust Halo");
      expect(modelCalls.at(-1)?.facts).toMatchObject({ saved: false });
    }
    if (allowed.includes("convene_heresy_tribunal")) {
      await call("activate_waaagh_defense_protocol");
      await call("convene_heresy_tribunal", { servitorId: "S-03" });
      expect(modelCalls.at(-1)?.facts).toMatchObject({ servitor: { id: "S-03" }, saved: false });
    }
  });
});

describe("model-narrated tools", () => {
  const callAs = async (name: string, args: Record<string, unknown>) => {
    const token = await sign({ sub: "sub-secret", scp: "mcp.invoke", roles: ["Magos"], name: "Secret Name" });
    const response = await mcpRequest(toolCall(name, args), token);
    return (await response.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  };

  it("sends only allowlisted facts, never identity or tokens", async () => {
    modelCalls.length = 0;
    await callAs("consult_machine_spirit", { targetId: "S-02" });
    const sent = JSON.stringify(modelCalls);
    expect(modelCalls).toHaveLength(1);
    expect(sent).toContain("Click");
    expect(sent).not.toMatch(/sub-secret|Secret Name|Bearer|eyJ/);
  });

  it("rejects invalid input locally without calling the model", async () => {
    modelCalls.length = 0;
    for (const [name, args] of [
      ["inspect_servitor", { servitorId: "nope" }],
      ["scan_asteroid_field", { fieldId: "nope" }],
      ["assign_servitor", { servitorId: "S-03", fieldId: "A-01" }],
      ["execute_heretek_servitor", { servitorId: "S-01" }],
      ["consult_machine_spirit", { targetId: "nope" }],
    ] as const) {
      const { result } = await callAs(name, args);
      expect(result.isError).toBe(true);
    }
    expect(modelCalls).toHaveLength(0);
  });

  it("returns a sanitized tool error when inference fails", async () => {
    modelFailure = new FoundryError("throttled");
    try {
      const { result } = await callAs("list_servitors", {});
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toBe("The Magos Cogitator model is throttled. Try again shortly.");
    } finally {
      modelFailure = undefined;
    }
  });

  it("keeps whoami and echo working when Foundry is not configured", async () => {
    const server = createApp(config, testVerify).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const token = await sign({ sub: "sub-1", scp: "mcp.invoke", roles: ["Magos"] });
    const call = (name: string, args: Record<string, unknown>) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
        body: JSON.stringify(toolCall(name, args)),
      }).then((r) => r.json() as Promise<{ result: { isError?: boolean; content: { text: string }[] } }>);
    try {
      expect((await call("echo", { message: "hi" })).result.content[0]!.text).toBe("sub-1: hi");
      const failed = await call("list_servitors", {});
      expect(failed.result.isError).toBe(true);
      expect(failed.result.content[0]!.text).toContain("not configured");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
