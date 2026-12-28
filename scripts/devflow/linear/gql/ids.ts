// The GraphQL texts behind ids.ts. Each answer carries the workspace, so a cache from another
// workspace is noticed. The team is picked by its key, never by a cached id.

export const VIEWER = `query IdsViewer {
  organization { id urlKey }
  viewer { id displayName }
}`;

export const ORGANIZATION = `query IdsOrganization {
  organization { id urlKey }
}`;

export const TEAMS = `query IdsTeams($after: String) {
  organization { id urlKey }
  teams(first: 250, after: $after) {
    nodes { id key }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const STATES = `query IdsStates($key: String!, $after: String) {
  organization { id urlKey }
  workflowStates(first: 250, after: $after, filter: { team: { key: { eq: $key } } }) {
    nodes { id name }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const LABELS = `query IdsLabels($after: String) {
  organization { id urlKey }
  issueLabels(first: 250, after: $after) {
    nodes { id name isGroup retiredBy { id } parent { name } team { key } }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const PROJECT_STATUSES = `query IdsProjectStatuses($after: String) {
  organization { id urlKey }
  projectStatuses(first: 250, after: $after) {
    nodes { id name type position }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const PROJECTS = `query IdsProjects($key: String!, $after: String) {
  organization { id urlKey }
  teams(first: 1, filter: { key: { eq: $key } }) {
    nodes {
      projects(first: 250, after: $after) {
        nodes { id name }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

export const MILESTONES = `query IdsMilestones($projectId: ID!, $after: String) {
  organization { id urlKey }
  projectMilestones(first: 250, after: $after, filter: { project: { id: { eq: $projectId } } }) {
    nodes { id name }
    pageInfo { hasNextPage endCursor }
  }
}`;
