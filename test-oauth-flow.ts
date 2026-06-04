#!/usr/bin/env tsx
// Test full OAuth flow with Read.AI

import { exec } from 'child_process';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { homedir } from 'os';
import { createInterface } from 'readline';

console.log('=== Read.AI OAuth Flow Test ===\n');

// Step 1: Register OAuth client
console.log('1. Registering OAuth client...');
const registerResponse = await fetch('https://api.read.ai/oauth/register', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    client_name: 'Linear Project Status Skill',
    redirect_uris: ['https://api.read.ai/oauth/ui'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope: 'openid email offline_access profile meeting:read mcp:execute',
    token_endpoint_auth_method: 'client_secret_basic'
  })
});

if (!registerResponse.ok) {
  console.error('❌ Failed to register client');
  process.exit(1);
}

const client = await registerResponse.json();
console.log(`✅ Client registered: ${client.client_id}\n`);

// Step 2: Generate authorization URL
const authUrl = new URL('https://api.read.ai/oauth/authorize');
authUrl.searchParams.set('client_id', client.client_id);
authUrl.searchParams.set('client_secret', client.client_secret);
authUrl.searchParams.set('response_type', 'code');
authUrl.searchParams.set('redirect_uri', 'https://api.read.ai/oauth/ui');

console.log('2. Authorization URL:');
console.log(`   ${authUrl.toString()}\n`);

// Step 3: Open browser and wait for user
console.log('3. Opening browser for authorization...');
exec(`open "${authUrl.toString()}"`);

console.log('   Please complete the OAuth flow in your browser.');
console.log('   You will be redirected to: https://api.read.ai/oauth/ui\n');

const readline = createInterface({
  input: process.stdin,
  output: process.stdout
});

const code = await new Promise<string>((resolve) => {
  readline.question('   Enter the authorization code from the redirect URL: ', (answer) => {
    readline.close();
    resolve(answer.trim());
  });
});

console.log(`\n   Code received: ${code.substring(0, 10)}...`);

// Step 4: Exchange code for access_token
console.log('\n4. Exchanging code for access_token...');
const tokenResponse = await fetch('https://authn.read.ai/oauth2/token', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Authorization': `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64')}`
  },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    code: code,
    redirect_uri: 'https://api.read.ai/oauth/ui'
  })
});

if (!tokenResponse.ok) {
  console.error('❌ Failed to exchange code:', tokenResponse.status);
  console.error(await tokenResponse.text());
  process.exit(1);
}

const tokenData = await tokenResponse.json();
console.log('✅ Access token received');

// Step 5: Save credentials
const credentialsPath = `${homedir()}/.read-ai/credentials.json`;
const credentials = {
  client_id: client.client_id,
  client_secret: client.client_secret,
  access_token: tokenData.access_token,
  refresh_token: tokenData.refresh_token,
  expires_in: tokenData.expires_in,
  token_type: tokenData.token_type
};

if (!existsSync(`${homedir()}/.read-ai`)) {
  const { mkdirSync } = await import('fs');
  mkdirSync(`${homedir()}/.read-ai`, { recursive: true });
}

writeFileSync(credentialsPath, JSON.stringify(credentials, null, 2));
console.log(`✅ Credentials saved to ${credentialsPath}\n`);

// Step 6: Test MCP with access_token
console.log('5. Testing MCP with access_token...');
const mcpResponse = await fetch('https://api.read.ai/mcp', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${tokenData.access_token}`
  },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 'test-1',
    method: 'tools/list',
    params: {}
  })
});

if (mcpResponse.ok) {
  const mcpData = await mcpResponse.json();
  console.log('✅ MCP tools/list response:');
  console.log(JSON.stringify(mcpData, null, 2));
} else {
  console.error('❌ MCP request failed:', mcpResponse.status);
  console.error(await mcpResponse.text());
}

console.log('\n=== Done ===');
