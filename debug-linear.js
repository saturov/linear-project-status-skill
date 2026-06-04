import { GraphQLClient, gql } from 'graphql-request';

const apiKey = process.env.LINEAR_API_KEY;
if (!apiKey) {
  console.log('LINEAR_API_KEY not set');
  process.exit(1);
}

const client = new GraphQLClient('https://api.linear.app/graphql', {
  headers: { Authorization: apiKey }
});

// Test 1: Find team
const findTeamQuery = gql`
  query FindTeam($teamFilter: TeamFilter) {
    organization {
      urlKey
    }
    teams(filter: $teamFilter) {
      nodes {
        id
        name
      }
    }
  }
`;

const teamFilter = {
  or: [
    { name: { eq: 'Agent' } },
    { key: { eq: 'AGENT' } },
  ],
};

try {
  const teamSearchData = await client.request(findTeamQuery, { teamFilter });
  console.log('✓ Find team query succeeded');
  console.log('  Organization:', teamSearchData.organization?.urlKey);
  console.log('  Teams found:', teamSearchData.teams?.nodes?.length || 0);

  if (!teamSearchData.teams?.nodes?.length) {
    console.log('✗ No teams found');
    process.exit(0);
  }

  const team = teamSearchData.teams.nodes[0];
  console.log(`  Team: ${team.name} (ID: ${team.id})`);

  // Test 2: Fetch projects
  const projectsQuery = gql`
    query GetProjects($teamId: ID!) {
      projects(
        filter: {
          accessibleTeams: { id: { eq: $teamId } }
          state: { eq: "started" }
        }
      ) {
        nodes {
          id
          name
          slugId
          url
          lead {
            id
            name
            displayName
          }
        }
      }
    }
  `;

  const projectsData = await client.request(projectsQuery, { teamId: team.id });
  console.log('✓ Projects query succeeds');
  console.log('  projects:', projectsData.projects ? 'exists' : 'MISSING');
  console.log('  projects.nodes:', projectsData.projects?.nodes ? `${projectsData.projects.nodes.length} projects` : 'MISSING');

  if (projectsData.projects?.nodes?.length) {
    console.log('  Sample project:', projectsData.projects.nodes[0]);
  }

} catch (error) {
  console.log('✗ Error:', error.message);
  console.log('Full error:', JSON.stringify(error, null, 2));
}
