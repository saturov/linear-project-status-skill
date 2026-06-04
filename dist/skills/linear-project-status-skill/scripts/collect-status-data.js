#!/usr/bin/env tsx
/**
 * Collect status data from Read.AI and Linear APIs
 * Returns pre-structured JSON for LLM to generate draft updates
 */
import { GraphQLClient, gql } from 'graphql-request';
import * as fs from 'fs';
import * as path from 'path';
import { homedir } from 'os';
import { exec } from 'child_process';
import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const READAI_CONFIG_DIR = path.join(homedir(), '.read-ai');
const READAI_CREDENTIALS_FILE = path.join(READAI_CONFIG_DIR, 'credentials.json');
// Read.AI OAuth functions
async function registerOAuthClient() {
    console.log('📝 Registering OAuth client with Read.AI...');
    const response = await fetch('https://api.read.ai/oauth/register', {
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
    if (!response.ok) {
        const error = await response.text();
        throw new Error(`Failed to register OAuth client: ${error}`);
    }
    const data = await response.json();
    console.log(`✅ Registered client: ${data.client_id}`);
    return data;
}
function openBrowserForAuth(clientId, clientSecret) {
    const authUrl = `https://api.read.ai/oauth/authorize?client_id=${clientId}&client_secret=${clientSecret}&response_type=code&redirect_uri=https://api.read.ai/oauth/ui`;
    console.log('🌐 Opening browser for authorization...');
    console.log(`   If browser doesn't open, visit: ${authUrl}`);
    const platform = process.platform;
    let cmd;
    if (platform === 'darwin') {
        cmd = `open "${authUrl}"`;
    }
    else if (platform === 'win32') {
        cmd = `start "${authUrl}"`;
    }
    else {
        cmd = `xdg-open "${authUrl}"`;
    }
    try {
        exec(cmd, (error) => {
            if (error) {
                console.error('   Failed to open browser automatically');
            }
        });
    }
    catch (e) {
        console.error('   Failed to open browser automatically');
    }
}
async function waitForAuthCode(clientId, clientSecret) {
    // If stdin isn't a TTY (e.g. running from LLM), don't hang — return null
    if (!process.stdin.isTTY) {
        throw new Error('Non-interactive environment: cannot run OAuth flow automatically. Use READ_AI_TOKEN env var or provide transcript via --transcript-file.');
    }
    const AUTH_TIMEOUT_MS = 5 * 60 * 1000; // 5 min timeout
    console.log('\n⏳ Waiting for authorization...');
    console.log('   After authorizing in the browser, copy the authorization code from the redirect URL');
    console.log('   It will look like: https://api.read.ai/oauth/ui?code=YOUR_CODE_HERE\n');
    const readline = (await import('readline')).default;
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });
    const authCode = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            rl.close();
            reject(new Error('Interactive authorization timed out after 5 minutes'));
        }, AUTH_TIMEOUT_MS);
        rl.question('Authorization code: ', (answer) => {
            clearTimeout(timer);
            rl.close();
            resolve(answer.trim());
        });
    });
    if (!authCode) {
        throw new Error('No authorization code provided');
    }
    console.log('\n🔄 Exchanging code for access token...');
    const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const tokenResponse = await fetch('https://authn.read.ai/oauth2/token', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Authorization': `Basic ${authHeader}`
        },
        body: `grant_type=authorization_code&code=${authCode}&redirect_uri=https://api.read.ai/oauth/ui`
    });
    if (!tokenResponse.ok) {
        const error = await tokenResponse.text();
        throw new Error(`Failed to exchange code: ${error}`);
    }
    return await tokenResponse.json();
}
async function saveCredentialsToDisk(clientId, clientSecret, tokens) {
    if (!fs.existsSync(READAI_CONFIG_DIR)) {
        fs.mkdirSync(READAI_CONFIG_DIR, { recursive: true });
    }
    const credentials = {
        client_id: clientId,
        client_secret: clientSecret,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: Date.now() + (tokens.expires_in * 1000),
        token_type: tokens.token_type
    };
    fs.writeFileSync(READAI_CREDENTIALS_FILE, JSON.stringify(credentials, null, 2));
    console.log('✅ Credentials saved to ~/.read-ai/credentials.json\n');
}
async function refreshAccessToken(credentials) {
    console.log('🔄 Refreshing Read.AI access token...');
    const authHeader = Buffer.from(`${credentials.client_id}:${credentials.client_secret}`).toString('base64');
    try {
        const response = await fetch('https://authn.read.ai/oauth2/token', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Authorization': `Basic ${authHeader}`
            },
            body: `grant_type=refresh_token&refresh_token=${credentials.refresh_token}`
        });
        if (!response.ok) {
            throw new Error('Refresh failed');
        }
        const tokens = await response.json();
        return {
            ...credentials,
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_at: Date.now() + (tokens.expires_in * 1000)
        };
    }
    catch (error) {
        console.error('⚠️  Token refresh failed, reauthorizing...');
        console.log('   This is normal for Read.AI - tokens expire quickly\n');
        openBrowserForAuth(credentials.client_id, credentials.client_secret);
        const tokens = await waitForAuthCode(credentials.client_id, credentials.client_secret);
        await saveCredentialsToDisk(credentials.client_id, credentials.client_secret, tokens);
        return {
            ...credentials,
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_at: Date.now() + (tokens.expires_in * 1000)
        };
    }
}
async function getAccessToken() {
    try {
        // 1. Проверяем READ_AI_TOKEN из переменных окружения (приоритетный способ)
        const envToken = process.env.READ_AI_TOKEN;
        if (envToken) {
            console.error('✅ Using READ_AI_TOKEN from environment');
            return envToken;
        }
        // 2. Пытаемся использовать OAuth credentials из файла
        if (!fs.existsSync(READAI_CREDENTIALS_FILE)) {
            console.error('⚠️  No Read.AI credentials found. Starting OAuth setup...\n');
            const client = await registerOAuthClient();
            openBrowserForAuth(client.client_id, client.client_secret);
            const tokens = await waitForAuthCode(client.client_id, client.client_secret);
            await saveCredentialsToDisk(client.client_id, client.client_secret, tokens);
            return tokens.access_token;
        }
        // 3. Читаем и обновляем credentials из файла
        const credentials = JSON.parse(fs.readFileSync(READAI_CREDENTIALS_FILE, 'utf-8'));
        const now = Date.now();
        const bufferMs = 5 * 60 * 1000; // 5 minute buffer
        if (now + bufferMs >= credentials.expires_at) {
            const refreshed = await refreshAccessToken(credentials);
            fs.writeFileSync(READAI_CREDENTIALS_FILE, JSON.stringify(refreshed, null, 2));
            return refreshed.access_token;
        }
        return credentials.access_token;
    }
    catch (error) {
        console.error('⚠️  Failed to get Read.AI access token:', error.message);
        return null;
    }
}
// Read.AI API
async function fetchReadAIData(meetingId) {
    const token = await getAccessToken();
    if (!token) {
        return null;
    }
    try {
        const response = await fetch(`https://api.read.ai/api/meetings/${meetingId}`, {
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            }
        });
        if (!response.ok) {
            console.error('⚠️  Read.AI API error:', response.status, response.statusText);
            return null;
        }
        const data = await response.json();
        return {
            transcript: data.transcript || null,
            summary: data.summary || null,
            topics: data.topics || [],
            action_items: data.action_items || []
        };
    }
    catch (error) {
        console.error('⚠️  Read.AI API request failed:', error);
        return null;
    }
}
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
            lead {
              id
              name
              displayName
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
    let meetingId = null;
    let teamSlug = null;
    let transcriptFile = null;
    for (let i = 0; i < args.length; i++) {
        if ((args[i] === '--meeting-id' || args[i] === '--meeting') && i + 1 < args.length) {
            meetingId = args[++i];
        }
        else if ((args[i] === '--team' || args[i] === '--team-slug') && i + 1 < args.length) {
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
    return { meetingId, teamSlug, transcriptFile };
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
function processDeadline(milestoneNodes) {
    if (milestoneNodes.length === 0 || !milestoneNodes[0].targetDate) {
        return {
            deadlineText: null,
            deadlineStatus: null,
            daysRemaining: null
        };
    }
    const targetDate = new Date(milestoneNodes[0].targetDate);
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
    const { meetingId, teamSlug, transcriptFile } = parseArgs();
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
    // 2. Fetch meeting data (Read.AI or manual)
    let meetingData = {
        source: 'none',
        transcript: null,
        summary: null,
        topics: [],
        action_items: []
    };
    if (meetingId) {
        const readAiData = await fetchReadAIData(meetingId);
        if (readAiData) {
            meetingData = {
                source: 'readai',
                ...readAiData
            };
        }
    }
    if (transcriptFile && fs.existsSync(transcriptFile)) {
        meetingData.transcript = fs.readFileSync(transcriptFile, 'utf-8');
        meetingData.source = meetingData.source === 'none' ? 'manual' : meetingData.source;
    }
    // 3. Process projects with name mapping
    const nameMapping = loadNameMapping();
    const projectDrafts = projects.map((project, index) => {
        const deadline = processDeadline(project.milestones.nodes);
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
        return {
            globalIndex: index + 1,
            projectId: project.id,
            projectName: project.name,
            projectUrl: project.url,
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
