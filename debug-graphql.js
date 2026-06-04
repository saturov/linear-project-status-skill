#!/usr/bin/env node
import { GraphQLClient, gql } from 'graphql-request';

const LINEAR_API_KEY = process.env.LINEAR_API_KEY;
if (!LINEAR_API_KEY) {
  console.log('LINEAR_API_KEY not set');
  process.exit(1);
}

const client = new GraphQLClient('https://api.linear.app/graphql', {
  headers: { Authorization: LINEAR_API_KEY }
});

// Step 1: Find team
const teamFilter = {
  or: [
    { name: { eq: 'Agent' } },
    { key: { eq: 'AGENT' } },
  ],
};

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

const teamSearchData = await client.request(findTeamQuery, { teamFilter });
const team = teamSearchData.teams.nodes[0];
console.log('Team:', team.name, 'ID:', team.id);

// Step 2: Get projects with debug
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
console.log('Raw projectsData:', JSON.stringify(projectsData, null, 2));
console.log('Type of projects:', typeof projectsData.projects);
console.log('Keys of projects:', Object.keys(projectsData.projects));
console.log('projects.nodes exists:', 'nodes' in projectsData.projects);
