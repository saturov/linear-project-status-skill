#!/usr/bin/env tsx
/**
 * Collect status data from Linear API
 * Returns pre-structured JSON for LLM to generate draft updates
 *
 * Transcript is obtained separately via Read AI MCP and passed via --transcript-file
 */
import { GraphQLClient, gql } from 'graphql-request';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Linear API
async function fetchLinearData(teamSlug) {
    const apiKey = process.env.LINEAR_API_KEY;
    if (!apiKey) {
        console.error(JSON.stringify({
            error: 'LINEAR_API_KEY_NOT_SET',
            message: 'Linear API key not found in environment'
        }));
        process.exit(1);
    }
    const client = new GraphQLClient('https://api.linear.app/graphql', {
        headers: { Authorization: apiKey }
    });
    // Step 1: Find team
    const teamFilter = {
        or: [
            { name: { eq: teamSlug } },
            { key: { eq: teamSlug.toUpperCase() } }
        ]
    };
    const findTeamQuery = gql `
    query FindTeam($teamFilter: TeamFilter) {
      teams(filter: $teamFilter) {
        nodes {
          id
          name
          organization {
            urlKey
          }
        }
      }
    }
  `;
    const teamSearchData = await client.request(findTeamQuery, { teamFilter });
    const team = teamSearchData.teams.nodes[0];
    if (!team) {
        console.error(JSON.stringify({
            error: 'TEAM_NOT_FOUND',
            message: `Team "${teamSlug}" not found`
        }));
        process.exit(1);
    }
    // Step 2: Get all projects (filter by state locally since GraphQL filter doesn't work properly)
    const projectsQuery = gql `
    query GetProjects($teamId: String!) {
      team(id: $teamId) {
        projects(first: 50) {
          nodes {
            id
            name
            slugId
            url
            state
            targetDate
            startDate
            lead {
              id
              name
              displayName
            }
            initiatives {
              nodes {
                id
                name
              }
            }
          }
        }
      }
    }
  `;
    const projectsData = await client.request(projectsQuery, { teamId: team.id });
    const allProjects = projectsData.team?.projects?.nodes || [];
    const projects = allProjects.filter((p) => p.state === 'started');
    if (projects.length === 0) {
        return { team, projects: [], orgUrlKey: team.organization.urlKey };
    }
    const projectIds = projects.map((p) => p.id);
    // Step 3: Get milestones
    const milestonesQuery = gql `
    query GetMilestones($projectIds: [ID!]!) {
      projectMilestones(filter: { project: { id: { in: $projectIds } } }) {
        nodes {
          id
          targetDate
          project {
            id
          }
        }
      }
    }
  `;
    let milestonesData = { projectMilestones: { nodes: [] } };
    try {
        milestonesData = await client.request(milestonesQuery, { projectIds });
    }
    catch (error) {
        console.error('Failed to fetch milestones:', error.message);
    }
    const milestoneMap = new Map();
    for (const milestone of milestonesData.projectMilestones?.nodes || []) {
        const projectId = milestone.project.id;
        if (!milestoneMap.has(projectId)) {
            milestoneMap.set(projectId, []);
        }
        milestoneMap.get(projectId).push(milestone);
    }
    // Step 4: Get issues
    const issuesQuery = gql `
    query GetIssues($projectIds: [ID!]!) {
      issues(filter: { project: { id: { in: $projectIds } } }) {
        nodes {
          id
          state {
            name
          }
          project {
            id
          }
        }
      }
    }
  `;
    let issuesData = { issues: { nodes: [] } };
    try {
        issuesData = await client.request(issuesQuery, { projectIds });
    }
    catch (error) {
        console.error('Failed to fetch issues:', error.message);
    }
    const issuesMap = new Map();
    for (const issue of issuesData.issues?.nodes || []) {
        const projectId = issue.project.id;
        if (!issuesMap.has(projectId)) {
            issuesMap.set(projectId, []);
        }
        issuesMap.get(projectId).push(issue);
    }
    // Step 5: Get project updates
    const updatesQuery = gql `
    query GetUpdates($projectIds: [ID!]!) {
      projectUpdates(filter: { project: { id: { in: $projectIds } } }) {
        nodes {
          id
          body
          health
          createdAt
          project {
            id
          }
        }
      }
    }
  `;
    let updatesData = { projectUpdates: { nodes: [] } };
    try {
        updatesData = await client.request(updatesQuery, { projectIds });
    }
    catch (error) {
        console.error('Failed to fetch updates:', error.message);
    }
    const updatesMap = new Map();
    for (const update of updatesData.projectUpdates?.nodes || []) {
        const projectId = update.project.id;
        if (!updatesMap.has(projectId)) {
            updatesMap.set(projectId, []);
        }
        updatesMap.get(projectId).push(update);
    }
    // Combine data
    const combinedProjects = projects.map((p) => ({
        ...p,
        milestones: { nodes: milestoneMap.get(p.id) || [] },
        issues: { nodes: issuesMap.get(p.id) || [] },
        projectUpdates: { nodes: updatesMap.get(p.id) || [] }
    }));
    return { team, projects: combinedProjects, orgUrlKey: team.organization.urlKey };
}
// CLI args parsing
function parseArgs() {
    const args = process.argv.slice(2);
    let teamSlug = null;
    let transcriptFile = null;
    for (let i = 0; i < args.length; i++) {
        if ((args[i] === '--team' || args[i] === '--team-slug') && i + 1 < args.length) {
            teamSlug = args[++i];
        }
        else if (args[i] === '--transcript-file' && i + 1 < args.length) {
            transcriptFile = args[++i];
        }
    }
    if (!teamSlug) {
        console.error(JSON.stringify({
            error: 'INVALID_ARGS',
            message: 'Required: --team <team name or key>'
        }));
        process.exit(1);
    }
    return { teamSlug, transcriptFile };
}
// Russian date formatting
const RU_MONTHS = [
    'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
];
function formatRuDate(date) {
    return `${date.getDate()} ${RU_MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}
function loadNameMapping() {
    // Try multiple paths: compiled dist/ first, then source dir
    const candidates = [
        path.join(__dirname, '../config/name-mapping.json'), // dist/skills/.../config/
        path.join(__dirname, '../../config/name-mapping.json'), // dist/skills/.../config/ (alt)
        path.join(__dirname, '../../../skills/linear-project-status-skill/config/name-mapping.json'), // from dist to source
        // Walk up to find repo root by looking for package.json
        (() => {
            let dir = __dirname;
            for (let i = 0; i < 10; i++) {
                dir = path.dirname(dir);
                if (fs.existsSync(path.join(dir, 'package.json'))) {
                    const p = path.join(dir, 'skills/linear-project-status-skill/config/name-mapping.json');
                    if (fs.existsSync(p))
                        return p;
                }
            }
            return null;
        })(),
    ].filter(Boolean);
    for (const configPath of candidates) {
        try {
            if (fs.existsSync(configPath)) {
                return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
            }
        }
        catch {
            // try next
        }
    }
    return {};
}
function resolveDisplayName(displayName, mapping) {
    const key = displayName.toLowerCase();
    const mapped = mapping[key] ?? mapping[displayName];
    if (!mapped || mapped.toLowerCase() === key)
        return displayName;
    return mapped;
}
function extractSurname(fullName) {
    const parts = fullName.trim().split(/\s+/);
    const last = parts[parts.length - 1] || parts[0] || '';
    return last.toUpperCase();
}
// Processing functions
function processDeadline(milestoneNodes, projectTargetDate) {
    // Use project.targetDate as fallback if no milestones
    let targetDateStr = projectTargetDate;
    if (milestoneNodes.length > 0 && milestoneNodes[0].targetDate) {
        targetDateStr = milestoneNodes[0].targetDate;
    }
    if (!targetDateStr) {
        return {
            deadlineText: null,
            deadlineStatus: null,
            daysRemaining: null
        };
    }
    const targetDate = new Date(targetDateStr);
    const today = new Date();
    const diffTime = targetDate.getTime() - today.getTime();
    const daysRemaining = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    let deadlineStatus;
    let deadlineText;
    if (daysRemaining < 0) {
        deadlineStatus = 'overdue';
        const daysOverdue = Math.abs(daysRemaining);
        deadlineText = `просрочен на ${daysOverdue} ${daysOverdue === 1 ? 'день' : daysOverdue < 5 ? 'дня' : 'дней'} (дедлайн ${targetDate.getDate()} ${RU_MONTHS[targetDate.getMonth()]})`;
    }
    else if (daysRemaining <= 7) {
        deadlineStatus = 'upcoming';
        deadlineText = `осталось ${daysRemaining} ${daysRemaining === 1 ? 'день' : daysRemaining < 5 ? 'дня' : 'дней'} (дедлайн ${targetDate.getDate()} ${RU_MONTHS[targetDate.getMonth()]})`;
    }
    else {
        deadlineStatus = 'on-time';
        deadlineText = `${targetDate.getDate()} ${RU_MONTHS[targetDate.getMonth()]}`;
    }
    return { deadlineText, deadlineStatus, daysRemaining };
}
function processIssuesByState(issues) {
    const byState = {};
    issues.forEach(issue => {
        const stateName = issue.state.name;
        byState[stateName] = (byState[stateName] || 0) + 1;
    });
    return {
        issuesByState: byState,
        totalActiveIssues: issues.length
    };
}
function processUpdateHistory(updates, today) {
    return updates.map(update => {
        const createdAt = new Date(update.createdAt);
        const daysAgo = Math.floor((today.getTime() - createdAt.getTime()) / (1000 * 60 * 60 * 24));
        return {
            body: update.body,
            health: update.health,
            createdAt: update.createdAt,
            daysAgo
        };
    });
}
// Main
async function main() {
    const { teamSlug, transcriptFile } = parseArgs();
    const today = new Date();
    // 1. Fetch Linear data
    const linearData = await fetchLinearData(teamSlug);
    if (!linearData || !linearData.team) {
        console.error(JSON.stringify({
            error: 'NO_TEAM_FOUND',
            message: 'Team not found'
        }));
        process.exit(1);
    }
    const team = linearData.team;
    const orgUrlKey = linearData.orgUrlKey;
    const projects = linearData.projects;
    if (!projects || projects.length === 0) {
        console.error(JSON.stringify({
            error: 'NO_ACTIVE_PROJECTS',
            message: 'No active projects found for this team'
        }));
        process.exit(1);
    }
    // 2. Load transcript from file (obtained via Read AI MCP by LLM)
    let meetingData = {
        source: 'mcp',
        transcript: null,
    };
    if (transcriptFile && fs.existsSync(transcriptFile)) {
        meetingData.transcript = fs.readFileSync(transcriptFile, 'utf-8');
        meetingData.source = 'mcp';
    }
    // 3. Process projects with name mapping
    const nameMapping = loadNameMapping();
    const projectDrafts = projects.map((project, index) => {
        const deadline = processDeadline(project.milestones.nodes, project.targetDate || null);
        const issues = processIssuesByState(project.issues.nodes);
        const updateHistory = processUpdateHistory(project.projectUpdates.nodes, today);
        const previousHealth = updateHistory.length > 0 ? updateHistory[0].health : null;
        const displayName = project.lead?.displayName || null;
        let leadName = null;
        let leadFullName = null;
        let leadSurname = null;
        if (displayName) {
            leadName = displayName;
            // Резолвим displayName в полное имя через name-mapping
            leadFullName = resolveDisplayName(displayName, nameMapping);
            // Извлекаем фамилию из полной формы (последнее слово, uppercase)
            const nameParts = leadFullName.split(' ');
            leadSurname = nameParts[nameParts.length - 1].toUpperCase();
        }
        // Extract initiatives
        const initiatives = project.initiatives?.nodes?.map((i) => i.name) || [];
        return {
            globalIndex: index + 1,
            projectId: project.id,
            projectName: project.name,
            projectUrl: project.url,
            targetDate: project.targetDate || null,
            startDate: project.startDate || null,
            initiatives,
            leadName,
            leadFullName,
            leadSurname,
            ...deadline,
            ...issues,
            previousHealth,
            updateHistory
        };
    });
    // 4. Build output
    const output = {
        organization: { urlKey: orgUrlKey },
        team: { name: team.name },
        meeting: meetingData,
        generatedAt: formatRuDate(today),
        projects: projectDrafts
    };
    console.log(JSON.stringify(output, null, 2));
}
main().catch(error => {
    console.error(JSON.stringify({
        error: 'UNEXPECTED_ERROR',
        message: error.message || 'Unexpected error occurred'
    }));
    process.exit(1);
});
