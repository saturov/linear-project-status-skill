#!/usr/bin/env tsx
/**
 * Publish project updates to Linear via GraphQL API
 * Accepts JSON array of updates: [{projectId, health, body}, ...]
 */

import { GraphQLClient, gql } from 'graphql-request';

// Types
interface Update {
  projectId: string;
  health: 'onTrack' | 'atRisk' | 'offTrack';
  body: string;
}

interface PublishResult {
  projectId: string;
  success: boolean;
  error?: string;
}

interface ScriptError {
  error: string;
  message: string;
}

// CLI args parsing
function parseArgs() {
  const args = process.argv.slice(2);
  let updatesJson: string | null = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--updates' && i + 1 < args.length) {
      updatesJson = args[++i];
    }
  }

  if (!updatesJson) {
    console.error(JSON.stringify({
      error: 'INVALID_ARGS',
      message: 'Required: --updates <json-array>'
    }));
    process.exit(1);
  }

  try {
    const updates = JSON.parse(updatesJson);
    if (!Array.isArray(updates)) {
      console.error(JSON.stringify({
        error: 'INVALID_ARGS',
        message: '--updates must be a JSON array'
      }));
      process.exit(1);
    }
    return updates as Update[];
  } catch (error: any) {
    console.error(JSON.stringify({
      error: 'INVALID_ARGS',
      message: `Failed to parse JSON: ${error.message}`
    }));
    process.exit(1);
  }
}

// Linear API
async function publishUpdate(client: GraphQLClient, update: Update): Promise<PublishResult> {
  const mutation = gql`
    mutation CreateProjectUpdate($projectId: String!, $health: ProjectUpdateHealthType!, $body: String!) {
      projectUpdateCreate(input: { projectId: $projectId, health: $health, body: $body }) {
        success
        projectUpdate {
          id
        }
      }
    }
  `;

  try {
    const result = await client.request(mutation, {
      projectId: update.projectId,
      health: update.health,
      body: update.body
    });

    if (result.projectUpdateCreate?.success) {
      return { projectId: update.projectId, success: true };
    } else {
      return {
        projectId: update.projectId,
        success: false,
        error: 'Update creation failed'
      };
    }
  } catch (error: any) {
    return {
      projectId: update.projectId,
      success: false,
      error: error.message || 'Unknown error'
    };
  }
}

// Main
async function main() {
  const apiKey = process.env.LINEAR_API_KEY;
  if (!apiKey) {
    console.error(JSON.stringify({
      error: 'LINEAR_API_KEY_NOT_SET',
      message: 'Linear API key not found in environment'
    }));
    process.exit(1);
  }

  const updates = parseArgs();
  const client = new GraphQLClient('https://api.linear.app/graphql', {
    headers: { Authorization: apiKey }
  });

  // Publish updates sequentially
  const results: PublishResult[] = [];
  for (const update of updates) {
    const result = await publishUpdate(client, update);
    results.push(result);
  }

  // Output results
  console.log(JSON.stringify(results, null, 2));

  // Exit with error if any update failed
  const hasFailures = results.some(r => !r.success);
  if (hasFailures) {
    process.exit(1);
  }
}

main().catch(error => {
  console.error(JSON.stringify({
    error: 'UNEXPECTED_ERROR',
    message: error.message || 'Unexpected error occurred'
  }));
  process.exit(1);
});
