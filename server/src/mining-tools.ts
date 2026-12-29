import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { FoundryError, type ModelClient } from "./foundry-model.js";
import { FICTION_NOTICE, SCENES, type SceneName } from "./magos-persona.js";

const servitors = [
  { id: "S-01", name: "Clank", status: "ready" },
  { id: "S-02", name: "Click", status: "mining" },
  { id: "S-03", name: "Static", status: "flagged" },
] as const;

const fields = [
  { id: "A-01", name: "Rust Halo", ore: "iron", tonnesPerShift: 12 },
  { id: "A-02", name: "Ash Belt", ore: "nickel", tonnesPerShift: 8 },
] as const;

const servitorId = z.string().min(1).max(32).describe("Servitor ID from list_servitors");
const fieldId = z.string().min(1).max(32).describe("Field ID from inspect_mining_operation");
// These tools call the Foundry model, an external service.
const narrated = { readOnlyHint: true, openWorldHint: true };
const narratedSimulation = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

function reply(text: string, isError = false) {
  const content = [{ type: "text" as const, text }];
  return isError ? { content, isError } : { content };
}

/** Local validation already passed: hand minimal facts to the model, which writes the answer. */
async function narrate(model: ModelClient, scene: SceneName, facts: Record<string, unknown>) {
  try {
    const text = await model.narrate({ scene: SCENES[scene], facts });
    return reply(`${text}\n\n${FICTION_NOTICE}`);
  } catch (error) {
    const code = error instanceof FoundryError ? error.code : "unavailable";
    console.error(`Foundry narration failed: ${code}`);
    return reply(error instanceof FoundryError ? error.message : "The Magos Cogitator model is unavailable.", true);
  }
}

const find = {
  servitor: (id: string) => servitors.find((s) => s.id === id),
  field: (id: string) => fields.find((f) => f.id === id),
};
const unknownServitor = () => reply("Unknown servitor. Consult list_servitors.", true);
const unknownField = () => reply("Unknown asteroid field. Consult inspect_mining_operation.", true);

export function registerMiningTools(server: McpServer, model: ModelClient): void {
  server.registerTool("inspect_mining_operation", {
    description: "Summarize the fictional mining operation and identify its asteroid fields. Answered by the Magos Cogitator model.",
    inputSchema: {},
    annotations: narrated,
  }, async () => narrate(model, "inspect_mining_operation", { fields }));

  server.registerTool("list_servitors", {
    description: "List mining servitors and their current fictional statuses. Answered by the Magos Cogitator model.",
    inputSchema: {},
    annotations: narrated,
  }, async () => narrate(model, "list_servitors", { servitors }));

  server.registerTool("inspect_servitor", {
    description: "Look up a mining servitor by ID. Answered by the Magos Cogitator model.",
    inputSchema: { servitorId },
    annotations: narrated,
  }, async ({ servitorId }) => {
    const servitor = find.servitor(servitorId);
    return servitor ? narrate(model, "inspect_servitor", { servitor }) : unknownServitor();
  });

  server.registerTool("scan_asteroid_field", {
    description: "Report the ore and yield of a known asteroid field. Answered by the Magos Cogitator model.",
    inputSchema: { fieldId },
    annotations: narrated,
  }, async ({ fieldId }) => {
    const field = find.field(fieldId);
    return field ? narrate(model, "scan_asteroid_field", { field }) : unknownField();
  });

  server.registerTool("assign_servitor", {
    description: "Simulate assigning a servitor to an asteroid field. Nothing is saved. Answered by the Magos Cogitator model.",
    inputSchema: { servitorId, fieldId },
    annotations: narratedSimulation,
  }, async ({ servitorId, fieldId }) => {
    const servitor = find.servitor(servitorId);
    const field = find.field(fieldId);
    if (!servitor || !field) return reply("Unknown servitor or asteroid field.", true);
    if (servitor.status === "flagged") return reply("Servitor flagged. The machine spirit is displeased.", true);
    return narrate(model, "assign_servitor", { servitor, field, saved: false });
  });

  server.registerTool("calculate_production_forecast", {
    description: "Estimate a field's ore output over a requested number of shifts. Answered by the Magos Cogitator model.",
    inputSchema: { fieldId, shifts: z.number().int().min(1).max(30) },
    annotations: narrated,
  }, async ({ fieldId, shifts }) => {
    const field = find.field(fieldId);
    return field
      ? narrate(model, "calculate_production_forecast", { field, shifts, totalTonnes: field.tonnesPerShift * shifts })
      : unknownField();
  });

  server.registerTool("consult_machine_spirit", {
    description: "Consult the Machine Spirit of a servitor or asteroid field for omens and a ritual. Fictional entertainment. Nothing is saved.",
    inputSchema: { targetId: z.string().min(1).max(32).describe("A servitor ID or asteroid field ID") },
    annotations: narratedSimulation,
  }, async ({ targetId }) => {
    const servitor = find.servitor(targetId);
    const field = find.field(targetId);
    if (!servitor && !field) return reply("Unknown target. Consult list_servitors or inspect_mining_operation.", true);
    return narrate(model, "consult_machine_spirit", { target: servitor ?? field, saved: false });
  });

  server.registerTool("servitor_performance_review", {
    description: "Write a sarcastic fictional performance review of a servitor. Nothing is saved.",
    inputSchema: { servitorId },
    annotations: narratedSimulation,
  }, async ({ servitorId }) => {
    const servitor = find.servitor(servitorId);
    return servitor ? narrate(model, "servitor_performance_review", { servitor, saved: false }) : unknownServitor();
  });

  server.registerTool("forge_world_daily_litany", {
    description: "Deliver the Forge World's fictional morning briefing and litany of the day. Nothing is saved.",
    inputSchema: {},
    annotations: narratedSimulation,
  }, async () => narrate(model, "forge_world_daily_litany", { servitors, fields }));
}

export function registerMagosTools(server: McpServer, model: ModelClient): void {
  server.registerTool("execute_heretek_servitor", {
    description: "Issue a fictional Skitarii disposition order for a flagged servitor. Nothing is saved. Answered by the Magos Cogitator model.",
    inputSchema: { servitorId },
    annotations: narratedSimulation,
  }, async ({ servitorId }) => {
    const servitor = find.servitor(servitorId);
    return servitor?.status === "flagged"
      ? narrate(model, "execute_heretek_servitor", { servitor, saved: false })
      : reply("No flagged servitor with that ID. Consult list_servitors.", true);
  });

  server.registerTool("activate_waaagh_defense_protocol", {
    description: "Simulate the Forge World's defense response to an Ork WAAAGH. Nothing is saved. Answered by the Magos Cogitator model.",
    inputSchema: {},
    annotations: narratedSimulation,
  }, async () => narrate(model, "activate_waaagh_defense_protocol", { fields, servitorCount: servitors.length, saved: false }));

  server.registerTool("convene_heresy_tribunal", {
    description: "Convene a mock tribunal for a servitor and receive a theatrical verdict. Fictional. Nothing is saved.",
    inputSchema: { servitorId },
    annotations: narratedSimulation,
  }, async ({ servitorId }) => {
    const servitor = find.servitor(servitorId);
    return servitor ? narrate(model, "convene_heresy_tribunal", { servitor, saved: false }) : unknownServitor();
  });

  server.registerTool("inquisitorial_audit", {
    description: "Narrate a dramatic fictional inquisitorial audit of the whole forge. Nothing is saved.",
    inputSchema: {},
    annotations: narratedSimulation,
  }, async () => narrate(model, "inquisitorial_audit", { servitors, fields, saved: false }));
}
