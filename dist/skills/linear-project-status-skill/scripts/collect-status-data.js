#!/usr/bin/env tsx
/**
 * Collect status data from Linear API
 * Returns pre-structured JSON for LLM to generate draft updates
 *
 * Meeting data (transcript + summary + chapter_summaries + action_items) is
 * obtained separately via Read AI MCP and passed via --meeting-file.
 * Legacy --transcript-file (string-only) is also supported.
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
          identifier
          title
          state {
            name
          }
          assignee {
            displayName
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
    let meetingFile = null;
    let transcriptFile = null; // legacy fallback
    for (let i = 0; i < args.length; i++) {
        if ((args[i] === '--team' || args[i] === '--team-slug') && i + 1 < args.length) {
            teamSlug = args[++i];
        }
        else if (args[i] === '--meeting-file' && i + 1 < args.length) {
            meetingFile = args[++i];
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
    return { teamSlug, meetingFile, transcriptFile };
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
/**
 * Build semantic anchors for LLM to match transcript fragments to projects.
 * Extracts issue identifiers, participant names, and keywords from recent updates.
 */
function buildSemanticAnchors(issues, updateHistory, nameMapping) {
    // 1. Issue identifiers (e.g., FZ-230, EQV-45)
    const issueIdentifiers = [...new Set(issues
            .filter((i) => i.identifier)
            .map((i) => i.identifier))];
    // 2. Participant names from issue assignees (resolved via name-mapping)
    const participantNames = [...new Set(issues
            .filter((i) => i.assignee)
            .map((i) => {
            const displayName = i.assignee.displayName || i.assignee.name;
            if (!displayName)
                return null;
            return resolveDisplayName(displayName, nameMapping);
        })
            .filter(Boolean))];
    // 3. Keywords from recent update history (last 3 updates)
    //    Extract: uppercase words, hyphenated/underscored terms
    const recentUpdates = updateHistory.slice(0, 3);
    const keywordSet = new Set();
    for (const update of recentUpdates) {
        const text = update.body || '';
        // Uppercase words and acronyms (3+ chars, e.g., LLM, YAML, Redis)
        const upperMatches = text.match(/\b[A-ZА-ЯЁІЇЄҐ][A-ZА-ЯЁІЇЄҐ0-9\-_]{1,}\b/g) || [];
        upperMatches.forEach(w => keywordSet.add(w));
        // Hyphenated/underscored technical terms (e.g., golden-dataset, voice-линий)
        const hyphenMatches = text.match(/\b[a-zA-Zа-яА-ЯёЁієїґ0-9]+\-[a-zA-Zа-яА-ЯёЁієїґ0-9]+\b/g) || [];
        hyphenMatches.forEach(w => keywordSet.add(w));
        const underscoreMatches = text.match(/\b[a-zA-Zа-яА-ЯёЁієїґ0-9]+_[a-zA-Zа-яА-ЯёЁієїґ0-9]+\b/g) || [];
        underscoreMatches.forEach(w => keywordSet.add(w));
    }
    const recentUpdateKeywords = [...keywordSet];
    return { issueIdentifiers, participantNames, recentUpdateKeywords };
}
/**
 * Build a compact projectContext — a one-glance summary LLM uses to
 * understand what each project is about, what tasks it has, and what
 * was reported in the last few updates. Helps LLM match transcript
 * fragments to the right project.
 */
function buildProjectContext(projectName, leadFullName, issues, updateHistory) {
    // Active issue titles (limit to 15 to keep payload small)
    const activeIssueTitles = issues
        .filter((i) => i.identifier && i.title)
        .slice(0, 15)
        .map((i) => ({
        identifier: i.identifier,
        title: i.title
    }));
    // Recent update headlines — first ~100 chars of last 3 updates,
    // trimmed to word boundary, with markdown stripped
    const recentUpdateHeadlines = updateHistory.slice(0, 3).map((u) => {
        const text = String(u.body || '')
            .replace(/[*_`#>\[\]\(\)]/g, ' ') // strip markdown
            .replace(/\s+/g, ' ')
            .trim();
        if (text.length <= 100)
            return text;
        const trimmed = text.slice(0, 100);
        const lastSpace = trimmed.lastIndexOf(' ');
        return (lastSpace > 50 ? trimmed.slice(0, lastSpace) : trimmed) + '…';
    });
    return {
        name: projectName,
        leadFullName,
        activeIssueTitles,
        activeIssueCount: issues.length,
        recentUpdateHeadlines
    };
}
/**
 * Parse transcript.turns from Read AI MCP into chronologically-ordered
 * TranscriptLine[]. Read AI returns turns in reverse chronological order
 * (last turn first), so we reverse and assign sequential indices.
 */
function parseStructuredTurns(turns) {
    if (!Array.isArray(turns) || turns.length === 0)
        return null;
    const lines = [];
    // Read AI returns turns from end of meeting to start. Reverse for chronological order.
    const reversed = [...turns].reverse();
    for (const turn of reversed) {
        if (!turn || typeof turn !== 'object')
            continue;
        const text = String(turn.text || '').trim();
        if (!text)
            continue;
        const speaker = String(turn.speaker?.name || 'UNKNOWN_SPEAKER');
        const startMs = Number(turn.start_time_ms) || 0;
        const endMs = Number(turn.end_time_ms) || 0;
        lines.push({
            index: lines.length,
            speaker,
            text,
            startMs,
            endMs
        });
    }
    return lines.length > 0 ? lines : null;
}
/**
 * Fallback: parse a string transcript in the "Name: text\n\nName: text" format
 * produced by Read AI when transcript is requested as a string.
 */
function parseStringTranscript(transcript) {
    // Split on blank lines (turns separated by \n\n)
    const blocks = transcript.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
    if (blocks.length === 0)
        return null;
    // First line of first block: "Name: text"
    // Validate the first block matches the pattern
    const headerMatch = blocks[0].match(/^([A-ZА-ЯЁ][^\n:]{0,80}):\s*(.+)$/s);
    if (!headerMatch)
        return null;
    const lines = [];
    for (const block of blocks) {
        const m = block.match(/^([A-ZА-ЯЁ][^\n:]{0,80}):\s*(.+)$/s);
        if (!m)
            continue;
        const speaker = m[1].trim();
        const text = m[2].trim();
        if (!text)
            continue;
        lines.push({
            index: lines.length,
            speaker,
            text,
            startMs: 0,
            endMs: 0
        });
    }
    return lines.length > 0 ? lines : null;
}
/**
 * Load meeting data from --meeting-file (preferred) or --transcript-file (legacy).
 * Returns parsed structure: transcript string (always), transcriptLines (when possible),
 * plus summary/chapters/actionItems when --meeting-file is used.
 */
function loadMeetingData(meetingFile, transcriptFile) {
    const empty = {
        transcript: null,
        transcriptLines: null,
        summary: null,
        chapters: null,
        actionItems: null
    };
    // Legacy path: --transcript-file (string only)
    if (!meetingFile && transcriptFile && fs.existsSync(transcriptFile)) {
        const transcript = fs.readFileSync(transcriptFile, 'utf-8');
        const transcriptLines = parseStringTranscript(transcript);
        return {
            transcript,
            transcriptLines,
            summary: null,
            chapters: null,
            actionItems: null
        };
    }
    if (!meetingFile || !fs.existsSync(meetingFile)) {
        return empty;
    }
    let raw;
    try {
        raw = JSON.parse(fs.readFileSync(meetingFile, 'utf-8'));
    }
    catch (error) {
        console.error(JSON.stringify({
            error: 'INVALID_MEETING_FILE',
            message: `Failed to parse meeting file as JSON: ${error.message}`
        }));
        process.exit(1);
    }
    // summary
    const summary = typeof raw.summary === 'string' && raw.summary.trim()
        ? raw.summary.trim()
        : null;
    // chapters — array of { title, summary }
    let chapters = null;
    if (Array.isArray(raw.chapters)) {
        const filtered = raw.chapters
            .filter((c) => c && typeof c === 'object')
            .map((c) => ({
            title: String(c.title || '').trim(),
            summary: String(c.summary || '').trim()
        }))
            .filter((c) => c.title || c.summary);
        if (filtered.length > 0)
            chapters = filtered;
    }
    // actionItems — array of strings
    let actionItems = null;
    if (Array.isArray(raw.actionItems)) {
        const filtered = raw.actionItems
            .filter((a) => typeof a === 'string' && a.trim())
            .map((a) => a.trim());
        if (filtered.length > 0)
            actionItems = filtered;
    }
    // transcript — string OR { speakers, turns } object
    let transcript = null;
    let transcriptLines = null;
    if (typeof raw.transcript === 'string') {
        const stringTranscript = raw.transcript;
        transcript = stringTranscript;
        transcriptLines = parseStringTranscript(stringTranscript);
    }
    else if (raw.transcript && typeof raw.transcript === 'object') {
        // Build a string version (legacy consumers might want it) AND parse turns
        const turns = Array.isArray(raw.transcript.turns) ? raw.transcript.turns : [];
        transcriptLines = parseStructuredTurns(turns);
        // Reconstruct string form: "Name: text\n\nName: text..."
        if (transcriptLines) {
            transcript = transcriptLines
                .map(l => `${l.speaker}: ${l.text}`)
                .join('\n\n');
        }
        else {
            transcript = null;
        }
    }
    else if (raw.transcript === null) {
        transcript = null;
    }
    return { transcript, transcriptLines, summary, chapters, actionItems };
}
// ----- Grouping & sorting -----
/**
 * Group projects by initiative and sort deterministically within each group.
 * Returns an ordered array of groups for rendering.
 *
 * Rules:
 * - A project belongs to the group of its FIRST initiative (initiatives[0])
 * - Projects with no initiatives go to the "null" group (rendered last)
 * - Groups are sorted alphabetically by initiative name (null group always last)
 * - Within each group, projects are sorted by: leadSurname ASC, then originalIndex ASC
 * - globalIndex is reassigned as a flat sequential number across all groups
 */
function groupAndSortProjects(projects) {
    const groupMap = new Map();
    for (const project of projects) {
        const initiative = project.initiatives && project.initiatives.length > 0
            ? project.initiatives[0]
            : null;
        const key = initiative ?? '__NO_INITIATIVE__';
        if (!groupMap.has(key)) {
            groupMap.set(key, []);
        }
        groupMap.get(key).push(project);
    }
    // Sort groups: named initiatives alphabetically, null group last
    const sortedGroupKeys = [...groupMap.keys()].sort((a, b) => {
        if (a === '__NO_INITIATIVE__')
            return 1;
        if (b === '__NO_INITIATIVE__')
            return -1;
        return a.localeCompare(b, 'ru');
    });
    // Sort projects within each group and reassign globalIndex
    let nextGlobalIndex = 1;
    const result = [];
    for (const key of sortedGroupKeys) {
        const groupProjects = groupMap.get(key);
        // Stable sort: leadSurname ASC, then original globalIndex ASC
        groupProjects.sort((a, b) => {
            const surnameA = a.leadSurname || '';
            const surnameB = b.leadSurname || '';
            const surnameCmp = surnameA.localeCompare(surnameB, 'ru');
            if (surnameCmp !== 0)
                return surnameCmp;
            return (a.globalIndex || 0) - (b.globalIndex || 0);
        });
        // Reassign globalIndex sequentially
        for (const project of groupProjects) {
            project.globalIndex = nextGlobalIndex++;
        }
        result.push({
            initiative: key === '__NO_INITIATIVE__' ? null : key,
            projects: groupProjects
        });
    }
    return result;
}
// Main
async function main() {
    const { teamSlug, meetingFile, transcriptFile } = parseArgs();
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
    // 2. Load meeting data (transcript + summary + chapters + actionItems)
    const meetingData = loadMeetingData(meetingFile, transcriptFile);
    const hasMeetingData = meetingData.transcript !== null
        || meetingData.transcriptLines !== null
        || meetingData.summary !== null
        || meetingData.chapters !== null
        || meetingData.actionItems !== null;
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
        // Build semantic anchors for transcript-to-project matching
        const semanticAnchors = buildSemanticAnchors(project.issues.nodes, updateHistory, nameMapping);
        // Build compact project context (LLM-facing project summary)
        const projectContext = buildProjectContext(project.name, leadFullName, project.issues.nodes, updateHistory);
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
            updateHistory,
            semanticAnchors,
            projectContext
        };
    });
    // 4. Group and sort projects deterministically
    //    Grouping: by first initiative (or null for "без инициативы")
    //    Sorting within group: by leadSurname ASC, then by globalIndex ASC (stable)
    const grouped = groupAndSortProjects(projectDrafts);
    // 5. Build output
    const output = {
        organization: { urlKey: orgUrlKey },
        team: { name: team.name },
        meeting: {
            source: hasMeetingData ? 'mcp' : 'none',
            transcript: meetingData.transcript,
            transcriptLines: meetingData.transcriptLines,
            summary: meetingData.summary,
            chapters: meetingData.chapters,
            actionItems: meetingData.actionItems
        },
        generatedAt: formatRuDate(today),
        groups: grouped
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
