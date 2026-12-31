# Testing

[Project overview](../README.md) | [Local development](local-development.md) | [Azure deployment](azure-deployment.md) | [Troubleshooting and cleanup](operations.md)

There are two distinct kinds of verification:

| Kind | What it checks | Real configuration required? |
| --- | --- | --- |
| Offline code tests | Source behavior with local signing keys and a mocked cleanup CLI (`npm test`) | No Entra tenant, `.env`, running deployment, or Azure subscription |
| Live server tests | A running local or Azure server, its actual configuration, and real Entra tokens | Yes: API registration/scope and a token-acquiring client |

`npm test` does **not** target your local development server or Azure endpoint. After starting or deploying the server, use [MCP Inspector](#3-test-with-mcp-inspector-recommended) for interactive live testing, or the [shell alternative](#alternative-test-with-shell-commands). Both use the same target and token setup.

Just deployed? Go directly to [live verification](#live-verification-local-or-azure). The offline section is for contributors.

## Live verification (local or Azure)

Start [locally](local-development.md) or finish [azd deployment](azure-deployment.md) first. Complete the shared target and token setup below, then choose Inspector or the shell alternative. Use the server **base URL** for the setup, not an endpoint already ending in `/mcp`.

The machine running the test must be able to reach the server. If the Azure Copilot ingress allowlist is enabled, direct requests from an off-list machine are denied before authentication; see [ingress restrictions](operations.md#optional-copilot-ingress-allowlist).

### 1. Select the target and registration values

**Goal:** make every check use the intended server, tenant, and full API scope.

For local use, set these in your test terminal using the values from your registration:

```bash
BASE_URL="http://127.0.0.1:3000"
ENTRA_TENANT_ID="<directory-tenant-id>"
REQUESTED_SCOPE="api://<api-application-client-id>/mcp.invoke"
```

PowerShell:

```powershell
$BASE_URL = "http://127.0.0.1:3000"
$ENTRA_TENANT_ID = "<directory-tenant-id>"
$REQUESTED_SCOPE = "api://<api-application-client-id>/mcp.invoke"
```

For Azure, select the correct environment and read its values. Bash:

```bash
azd env select dev || exit 1
BASE_URL=$(azd env get-value SERVICE_MCP_URI) || exit 1
ENTRA_TENANT_ID=$(azd env get-value ENTRA_TENANT_ID) || exit 1
# Default Application ID URI only; replace for a manual custom URI.
API_APP_ID=$(azd env get-value ENTRA_AUDIENCE) || exit 1
SCOPE_NAME=$(azd env get-value MCP_REQUIRED_SCOPE) || exit 1
REQUESTED_SCOPE="api://$API_APP_ID/$SCOPE_NAME"
```

PowerShell:

```powershell
azd env select dev
if ($LASTEXITCODE -ne 0) { throw "Cannot select azd environment" }
$BASE_URL = azd env get-value SERVICE_MCP_URI
if ($LASTEXITCODE -ne 0) { throw "Cannot read base URL" }
$ENTRA_TENANT_ID = azd env get-value ENTRA_TENANT_ID
if ($LASTEXITCODE -ne 0) { throw "Cannot read tenant ID" }
$API_APP_ID = azd env get-value ENTRA_AUDIENCE
if ($LASTEXITCODE -ne 0) { throw "Cannot read API audience" }
$SCOPE_NAME = azd env get-value MCP_REQUIRED_SCOPE
if ($LASTEXITCODE -ne 0) { throw "Cannot read scope name" }
$REQUESTED_SCOPE = "api://$API_APP_ID/$SCOPE_NAME"
```

The construction above assumes one bare API ID and the default `api://` URI. For a custom identifier URI or multiple configured audiences, use the full scope from the actual API registration; do not concatenate a comma-separated audience list. Azure CLI token acquisition uses Azure CLI's own client ID; no additional client registration is needed.

### 2. Acquire a real delegated API token

**Goal:** obtain an access token issued for this API on behalf of your signed-in user.

Azure CLI must be [authorized for the API scope](entra-app-registrations.md#optional-azure-cli-authorization-for-smoke-tests). Sign in to the token-issuing tenant, then request that scope:

```bash
az login --tenant "$ENTRA_TENANT_ID" || exit 1
TOKEN=$(az account get-access-token --scope "$REQUESTED_SCOPE" --query accessToken -o tsv) || exit 1
test -n "$TOKEN" || { printf 'No access token returned\n' >&2; exit 1; }
```

PowerShell:

```powershell
az login --tenant $ENTRA_TENANT_ID
if ($LASTEXITCODE -ne 0) { throw "Azure CLI login failed" }
$TOKEN = az account get-access-token --scope $REQUESTED_SCOPE --query accessToken -o tsv
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($TOKEN)) {
    throw "Cannot acquire delegated API token"
}
```

If tenant policy blocks Azure CLI, use another authorized OAuth client's supported token flow. Place the resulting **access token** (not an ID token) in the test terminal's `TOKEN` variable. Do not relax audience or scope checks to make the test pass.

Never print tokens, enable shell tracing for these commands, commit them, or paste them into an external decoder. Azure CLI's cache can retain credentials beyond this terminal session; follow your organization's workstation/sign-out policy.

### 3. Test with MCP Inspector (recommended)

**Goal:** interactively connect to the running server, discover tools, and verify calls using your delegated identity.

The steps below use [MCP Inspector](https://github.com/modelcontextprotocol/inspector) **2.21.0**. It requires Node.js `^22.23.4`, `^24.22.1`, or `>=26.12.1`, which is more specific than the server's Node 24+ requirement. `npx` may prompt to download the package. Run Inspector on a trusted machine and keep its UI bound to localhost. Start it in a **second terminal** so the first terminal retains `TOKEN` for the clipboard commands and refreshes.

```bash
npx @modelcontextprotocol/inspector@2.21.0
```

Open the local URL printed by Inspector. In the UI:

1. Add a server with an ID such as `forge-world-mcp`, transport **streamable-http**, and the full endpoint including `/mcp`: `http://127.0.0.1:3000/mcp` locally, or the value of `azd env get-value MCP_ENDPOINT` for Azure. This is not the base URL used above.
2. Open that server's **Server Settings > Custom Headers**, add `Authorization` with value `Bearer <access-token>` from step 2, and save. Use the access token, not an ID token. Copy it privately; never print it to the terminal or paste it into a public site. For example, copy the complete header value using one of these clipboard tools:

   ```bash
   # Linux: choose the clipboard tool available on your desktop.
   printf 'Bearer %s' "$TOKEN" | wl-copy
   # Or: printf 'Bearer %s' "$TOKEN" | xclip -selection clipboard
   # macOS: printf 'Bearer %s' "$TOKEN" | pbcopy
   ```

   PowerShell:

   ```powershell
   Set-Clipboard -Value "Bearer $TOKEN"
   ```

3. Connect, open **Tools**, and list the tools. A valid scoped token always exposes `whoami` and `echo`; mining tools depend on the caller's role.
4. Run `whoami` with `{}` and verify the returned identity, scopes, and recognized roles. Run `echo` with `{"message":"hello"}` and expect `<subject>: hello`. Keep identity results private.
5. To verify role-filtered discovery and model inference, [assign a role](entra-app-registrations.md#assign-mining-roles), acquire a fresh token, replace the header, and reconnect. With **Tech-Adept**, call `inspect_mining_operation` with `{}` and verify `activate_waaagh_defense_protocol` is not listed. With **Magos**, verify both are listed and call each with `{}`. A successful model-narrated call requires [Foundry configuration](operations.md#microsoft-foundry-model); otherwise expect a sanitized error rather than a successful tool result. Simulator commands do not persist changes. Use the [shell alternative](#exercise-authenticated-mcp-requests) to check a direct call to a hidden tool.

Inspector's OAuth flow is not the setup documented here; supplying an Azure CLI token tests the server with that client, not the Copilot client's OAuth integration. Token lifetimes vary: if a token expires, acquire a fresh one, update the header, and reconnect.

**Clean up:** Remove the authorization header from Server Settings and save, disconnect, stop Inspector, and clear the clipboard. Inspector 2.x can save custom headers in plaintext in its local catalog, normally `~/.mcp-inspector/mcp.json`; check and remove any retained credential there, including in backups or synced copies. Do not share that catalog with a token in it. See [Inspector secret storage](https://github.com/modelcontextprotocol/inspector/blob/main/docs/secret-storage.md). Clear the terminal token as described [below](#clean-up-the-terminal-token).

### Alternative: test with shell commands

Use the same target and token from steps 1 and 2. These Bash and PowerShell commands expose HTTP status codes and challenge headers and are useful for negative tests or headless troubleshooting. They print responses for manual inspection; they are not an automated pass/fail suite.

#### Check public endpoints and unauthenticated behavior

**Goal:** confirm the server is running and rejects requests without authentication.

Bash:

```bash
BASE_URL="${BASE_URL%/}"
INITIALIZE='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke-test","version":"1.0"}}}'

curl -sS -i "$BASE_URL/healthz"
curl -sS -i "$BASE_URL/.well-known/oauth-protected-resource"
curl -sS -i "$BASE_URL/mcp"
curl -sS -i -X DELETE "$BASE_URL/mcp"
curl -sS -i -X POST "$BASE_URL/mcp" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d "$INITIALIZE"
```

PowerShell 7+ uses `Invoke-WebRequest -SkipHttpErrorCheck` so expected 401/405 responses remain inspectable:

```powershell
$BASE_URL = $BASE_URL.TrimEnd("/")
$INITIALIZE = @{
    jsonrpc = "2.0"; id = 1; method = "initialize"
    params = @{
        protocolVersion = "2025-06-18"; capabilities = @{}
        clientInfo = @{ name = "smoke-test"; version = "1.0" }
    }
}
Invoke-WebRequest "$BASE_URL/healthz" -SkipHttpErrorCheck
Invoke-WebRequest "$BASE_URL/.well-known/oauth-protected-resource" -SkipHttpErrorCheck
Invoke-WebRequest "$BASE_URL/mcp" -SkipHttpErrorCheck
Invoke-WebRequest "$BASE_URL/mcp" -Method Delete -SkipHttpErrorCheck
$unauthenticated = Invoke-WebRequest "$BASE_URL/mcp" -Method Post `
    -ContentType "application/json" -Headers @{ Accept = "application/json, text/event-stream" } `
    -Body ($INITIALIZE | ConvertTo-Json -Depth 10 -Compress) -SkipHttpErrorCheck
$unauthenticated.StatusCode
$unauthenticated.Headers["WWW-Authenticate"]
$unauthenticated.Content
```

| Request | Expected |
| --- | --- |
| `GET /healthz` | 200; JSON includes `status: "ok"`, server name, version |
| `GET /.well-known/oauth-protected-resource` | 200; `resource` matches the base URL and authority points at the configured tenant |
| `GET` or `DELETE /mcp` | 405; `Allow: POST` |
| `POST /mcp` without token | 401; `WWW-Authenticate` has `invalid_request` and the public metadata URL |

Metadata's current scope-format limitation is described in [OAuth client integration](operations.md#oauth-client-integration); use the registration's full scope for token acquisition.

#### Exercise authenticated MCP requests

**Goal:** confirm both tools run with the validated identity and permission.

Use the same token on **every** request. No session ID is needed.

Bash helper and requests:

```bash
mcp() {
  curl -sS -i -X POST "$BASE_URL/mcp" \
    -H "authorization: Bearer $TOKEN" \
    -H 'content-type: application/json' \
    -H 'accept: application/json, text/event-stream' \
    -d "$1"
}
mcp "$INITIALIZE"
mcp '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
mcp '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"whoami","arguments":{}}}'
mcp '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"echo","arguments":{"message":"hello"}}}'
```

PowerShell helper avoids native JSON argument quoting:

```powershell
function Send-Mcp {
    param([hashtable]$Request)
    $response = Invoke-WebRequest "$BASE_URL/mcp" -Method Post `
        -ContentType "application/json" `
        -Headers @{ Authorization = "Bearer $TOKEN"; Accept = "application/json, text/event-stream" } `
        -Body ($Request | ConvertTo-Json -Depth 10 -Compress) -SkipHttpErrorCheck
    $response.StatusCode
    $response.Content
}
Send-Mcp $INITIALIZE
Send-Mcp @{ jsonrpc = "2.0"; id = 2; method = "tools/list"; params = @{} }
Send-Mcp @{
    jsonrpc = "2.0"; id = 3; method = "tools/call"
    params = @{ name = "whoami"; arguments = @{} }
}
Send-Mcp @{
    jsonrpc = "2.0"; id = 4; method = "tools/call"
    params = @{ name = "echo"; arguments = @{ message = "hello" } }
}
```

On Windows, use `curl.exe` if translating Bash curl examples; `curl` may resolve to a PowerShell alias in older shells, and Bash continuations are not valid PowerShell syntax.

Expect HTTP 200 and a JSON-RPC `result`. `tools/list` always includes `echo` and `whoami` for a valid scoped token, and adds [mining tools](../README.md#tools-and-access) according to the caller's role. `whoami` returns safe identity claims, scopes, and recognized roles in `result.structuredContent`; `echo` returns `<subject>: hello`. Do not post identity results publicly.

To check role enforcement, [assign a role](entra-app-registrations.md#assign-mining-roles), obtain a fresh token, and repeat `tools/list`. With Tech-Adept, call `inspect_mining_operation` with `{}` and verify a direct `activate_waaagh_defense_protocol` call is denied using the helper below. With Magos, verify both are listed and callable. Simulator commands do not persist changes.

```bash
mcp '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"inspect_mining_operation","arguments":{}}}'
mcp '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"activate_waaagh_defense_protocol","arguments":{}}}'
```

```powershell
Send-Mcp @{
    jsonrpc = "2.0"; id = 5; method = "tools/call"
    params = @{ name = "inspect_mining_operation"; arguments = @{} }
}
Send-Mcp @{
    jsonrpc = "2.0"; id = 6; method = "tools/call"
    params = @{ name = "activate_waaagh_defense_protocol"; arguments = @{} }
}
```

For Tech-Adept, the denied call returns a tool result with `isError: true` and `Tool activate_waaagh_defense_protocol not found`, not an HTTP 403. Successful model-narrated calls require [Foundry configuration](operations.md#microsoft-foundry-model); inspect the tool result for errors even if HTTP returns 200.

A malformed or expired token should yield **401 `invalid_token`**. An otherwise valid token for this API that lacks the required delegated scope yields **403 `insufficient_scope`**, with the short required scope in the challenge. Obtaining that latter token may require a separate allowed scope/permission configuration; the offline suite provides a reproducible 403 check without altering your registrations. A Graph token is a wrong-audience 401 test, not a missing-scope 403 test.

### Clean up the terminal token

After either live-testing approach, clear the terminal variable:

```bash
unset TOKEN
```

```powershell
Remove-Variable TOKEN
```

This does not clear Azure CLI's token cache. Use [troubleshooting](operations.md#troubleshooting) for failures and [cleanup](operations.md#cleanup) when finished.

## Offline automated tests

**Goal:** validate source changes without contacting Entra or a deployed server.

From `server/` (`cd server` from the repository root), with Node.js 24+ and npm:

```bash
npm install
npm test
npm run typecheck
npm run build
```

Targeted tests:

```bash
npx vitest run test/auth.test.ts
npx vitest run test/server.test.ts test/hooks.test.ts
npx vitest run test/auth.test.ts -t "authenticate"
```

| File | Coverage |
| --- | --- |
| `test/auth.test.ts` | Bearer header handling, scope enforcement, claim allow-listing, valid/expired/wrong-issuer/wrong-audience/untrusted-key tokens, and configuration |
| `test/server.test.ts` | Own loopback HTTP server with a mock model; public endpoints, 401/403/405 paths, role-filtered discovery and calls, no model call for unauthorized/invalid requests, allowlisted model facts, sanitized inference errors |
| `test/foundry-model.test.ts` | Foundry config validation, request shape, HTTP-status-to-error mapping, empty/incomplete responses |
| `test/hooks.test.ts` | Mocked Azure CLI; owned-object deletion order, ownership mismatches, Deleted items retry, and predown-only wiring |
| `test/copilot-ingress-hook.test.ts` | Matching CIDRs and safe handling of disabled, failed, empty, and invalid feeds; Bash cases require `jq`, and PowerShell cases require `pwsh` |

Offline tests never call Foundry and assert the facts sent to the model, not its prose. A live smoke test (a deployed server with real tokens, an allowed model-narrated call, and a call denied for missing role) is separate and is not performed by the automated suite.

Token tests generate RSA keys and sign tokens locally with `jose`; they do not contact Entra. Hook tests do not delete real objects. Bash must be available for the Bash hook cases; PowerShell cases are included only when `pwsh` is available. On Windows, run the full suite in a compatible Bash-capable environment such as WSL. Type checking includes source and tests; build compiles the production source. There is no dedicated lint script.

## Azure HTTP access logging

Offline tests do not establish that Azure is collecting requests. Run these infrastructure acceptance checks only against an authorized Azure test deployment. See [logging operation and queries](operations.md#http-access-logs-and-source-ips).

1. Before updating an existing environment, inspect its supported diagnostic categories. Get its resource ID from the portal, then run `az monitor diagnostic-settings categories list --resource "<environment-resource-id>"`. Confirm `ContainerAppHTTPLogs`, `ContainerAppConsoleLogs`, and `ContainerAppSystemLogs` are available in the target environment/region. An unavailable category is a prerequisite issue, not a reason to silently omit HTTP logging.
2. Review an ARM what-if for the intended parameters before applying: expect the existing environment/workspace to remain, the logging destination to change, and an environment diagnostic setting to be added. No compute replacement, ingress change, or new role assignment should be caused by logging. Normal deployment hooks and independently enabled features still apply.
3. Provision and finish application deployment if needed; HTTP logging requires no feature flag. From a permitted source, send external `/healthz` and unauthenticated `POST /mcp` requests as in the live checks below. Optionally add a non-secret `x-request-id` header such as `http-logging-check-1` to distinguish a request. Expect 200 and 401 respectively from the application.
4. After ingestion delay, run the operations guide's HTTP query. Confirm method, path, status, duration, request ID, and `XForwardedFor` for those requests. Do not inject a forwarded-IP header to establish a real source IP. Verify console/system entries also reach `ContainerAppConsoleLogs` and `ContainerAppSystemLogs`.
5. If the optional Copilot ingress allowlist is enabled, use an allowed source for successful requests; off-list sources are denied before application authentication. Observe denial logs separately without requiring every denial to appear. Do not disable the allowlist merely to claim access-log success.
6. Reprovision and confirm the same diagnostic setting still enables all three categories without creating duplicates. Send new requests and verify continued collection, distinguishing them by `StartTime` and request ID from older or late-arriving rows.

Report offline compilation/tests separately from any completed live checks. A successful deployment or an empty query alone does not prove HTTP logging and source-IP collection work.
