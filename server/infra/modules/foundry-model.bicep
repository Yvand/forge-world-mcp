@description('Globally unique custom subdomain (and account) name for the Azure OpenAI resource.')
@minLength(2)
@maxLength(64)
param name string

param location string
param tags object = {}

@description('Principal ID of the identity allowed to call the model.')
param principalId string

@description('Model deployment name that clients pass as the model parameter.')
param deploymentName string

@description('Model name, for example gpt-5.4-mini.')
param modelName string

@description('Model version.')
param modelVersion string

@description('Deployment SKU, for example GlobalStandard, DataZoneStandard or Standard.')
param skuName string

@description('Capacity in thousands of tokens per minute.')
@minValue(1)
param capacity int

// Cognitive Services OpenAI User: inference only, no management or key access.
var openAiUserRoleDefinitionId = '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'

resource account 'Microsoft.CognitiveServices/accounts@2025-06-01' = {
  name: name
  location: location
  tags: tags
  kind: 'OpenAI'
  sku: {
    name: 'S0'
  }
  properties: {
    customSubDomainName: name
    publicNetworkAccess: 'Enabled'
    // Keyless only: callers must use Microsoft Entra ID.
    disableLocalAuth: true
  }
}

resource deployment 'Microsoft.CognitiveServices/accounts/deployments@2025-06-01' = {
  parent: account
  name: deploymentName
  sku: {
    name: skuName
    capacity: capacity
  }
  properties: {
    model: {
      format: 'OpenAI'
      name: modelName
      version: modelVersion
    }
  }
}

resource inferenceAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(account.id, principalId, openAiUserRoleDefinitionId)
  scope: account
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', openAiUserRoleDefinitionId)
    principalId: principalId
    principalType: 'ServicePrincipal'
  }
}

output accountName string = account.name
output endpoint string = 'https://${account.properties.customSubDomainName}.openai.azure.com/openai/v1/'
output deploymentName string = deployment.name
