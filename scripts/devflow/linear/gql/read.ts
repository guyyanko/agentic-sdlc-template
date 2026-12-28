// The GraphQL texts that read issues. Each comment works out the most points one page can cost,
// by Linear's rule: 0.1 a field, 1 an object, a connection its `first` times what it holds.
// The limit is 10,000 a query.

// One label: 1 + name 0.1 + parent (1 + 0.1) = 2.2. One issue: itself 1, eight fields 0.8,
// state 1.3, assignee 1.2, parent 1.2, project 1.2, milestone 1.2, labels 20 x 2.2 = 44 and
// their pageInfo 1.2: under 54.
const ISSUE_FIELDS = `
  id identifier title description sortOrder updatedAt archivedAt trashed
  state { name type position }
  assignee { id displayName }
  labels(first: 20) { nodes { name parent { name } } pageInfo { hasNextPage endCursor } }
  parent { id identifier }
  project { id name }
  projectMilestone { id name }`;

// 100 issues x 54 = 5,400, and under 10 for the workspace, the team and the pageInfo.
export const ISSUES = `query ReadIssues($key: String!, $filter: IssueFilter, $after: String, $includeArchived: Boolean, $orderBy: PaginationOrderBy) {
  organization { id }
  teams(first: 1, filter: { key: { eq: $key } }) { nodes { id } }
  issues(first: 100, after: $after, filter: $filter, includeArchived: $includeArchived, orderBy: $orderBy) {
    nodes { ${ISSUE_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`;

// One issue and its web address: under 55.
export const ISSUE = `query ReadIssue($id: String!) {
  issue(id: $id) { url ${ISSUE_FIELDS} }
}`;

// 100 labels x 2.2 = 220.
export const ISSUE_LABELS = `query ReadIssueLabels($id: String!, $after: String) {
  issue(id: $id) {
    labels(first: 100, after: $after) { nodes { name parent { name } } pageInfo { hasNextPage endCursor } }
  }
}`;

// One relation: 1 + type 0.1 + issue (1 + identifier 0.1 + state 1.2) = 3.4. One issue: 1 + 0.1 +
// 20 x 3.4 + pageInfo 1.2 = 71. 50 issues = 3,550.
export const BLOCKERS = `query ReadBlockers($filter: IssueFilter, $after: String) {
  issues(first: 50, after: $after, filter: $filter, includeArchived: true) {
    nodes {
      id
      inverseRelations(first: 20) {
        nodes { type issue { identifier state { name type } } }
        pageInfo { hasNextPage endCursor }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

// 100 relations x 3.4 = 340.
export const BLOCKERS_PAGE = `query ReadBlockersPage($id: String!, $after: String) {
  issue(id: $id) {
    inverseRelations(first: 100, after: $after) {
      nodes { type issue { identifier state { name type } } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

// 50 comments x (1 + 3 fields 0.3 + user 1.1) = 120.
export const COMMENTS = `query ReadComments($id: String!, $after: String) {
  issue(id: $id) {
    comments(first: 50, after: $after) {
      nodes { id body createdAt user { displayName } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

// 250 issues x (1 + 0.2 + parent 1.1) = 575.
export const PARENTS = `query ReadParents($filter: IssueFilter, $after: String, $includeArchived: Boolean) {
  issues(first: 250, after: $after, filter: $filter, includeArchived: $includeArchived) {
    nodes { id identifier parent { id } }
    pageInfo { hasNextPage endCursor }
  }
}`;

// 250 labels x (1 + 2 fields 0.2 + parent 1.1) = 575.
export const LABELS = `query ReadLabels($after: String) {
  issueLabels(first: 250, after: $after) {
    nodes { id name isGroup parent { name } }
    pageInfo { hasNextPage endCursor }
  }
}`;

// 50 projects x 1.3 = 65, and under 5 for the team and the pageInfo.
export const STARTED_PROJECTS = `query ReadStartedProjects($key: String!, $after: String) {
  teams(first: 1, filter: { key: { eq: $key } }) { nodes { id } }
  projects(first: 50, after: $after, filter: { status: { type: { eq: "started" } }, accessibleTeams: { some: { key: { eq: $key } } } }) {
    nodes { id name sortOrder }
    pageInfo { hasNextPage endCursor }
  }
}`;

// 100 milestones x 1.3 = 130.
export const PROJECT_MILESTONES = `query ReadProjectMilestones($projectId: ID!, $after: String) {
  projectMilestones(first: 100, after: $after, filter: { project: { id: { eq: $projectId } } }) {
    nodes { id name sortOrder }
    pageInfo { hasNextPage endCursor }
  }
}`;
