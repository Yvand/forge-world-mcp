import { createApp } from "./app.js";
import { createEntraVerifier } from "./auth.js";
import { loadConfig } from "./config.js";
import { createFoundryModel, loadFoundryConfig, unconfiguredModel } from "./foundry-model.js";

function main(): void {
  const config = loadConfig();
  const foundry = loadFoundryConfig();
  const model = foundry ? createFoundryModel(foundry) : unconfiguredModel;
  const app = createApp(config, createEntraVerifier(config), model);

  app.listen(config.port, config.host, () => {
    console.log(
      `MCP server listening on http://${config.host}:${config.port}/mcp`,
    );
    console.log(`Expected issuer:   ${config.issuer}`);
    console.log(`Expected audience: ${config.audiences.join(", ")}`);
    console.log(`Required scope:    ${config.requiredScope}`);
    console.log(`Foundry model:     ${foundry ? foundry.deployment : "not configured"}`);
  });
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
