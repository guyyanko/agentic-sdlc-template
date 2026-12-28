// The GraphQL texts behind claim, doc and project: the changes, the look-ups that say whether one
// arrived, and the reads made just before. Look-ups use list filters, which are empty for a record
// that is not there instead of failing.

export const READ_FOR_CLAIM = `query ReadForClaim($id: String!, $after: String) {
  issue(id: $id) {
    id
    identifier
    trashed
    archivedAt
    state { name type }
    assignee { id displayName }
    labels(first: 100, after: $after) {
      nodes { id name parent { name } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export const CLAIM_ISSUE = `mutation ClaimIssue($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success issue { id identifier } }
}`;

export const CONFIRM_CLAIM = `query ConfirmClaim($id: String!) {
  issue(id: $id) {
    assignee { id displayName }
    state { id }
    labels(first: 250) { nodes { id } }
  }
}`;

// ---------- documents ----------

export const DOCUMENTS = `query WorkDocuments($filter: DocumentFilter, $after: String) {
  documents(first: 50, after: $after, filter: $filter) {
    nodes { id title content }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const READ_DOCUMENT = `query WorkReadDocument($id: String!) {
  document(id: $id) { id title content }
}`;

export const FIND_DOCUMENT = `query WorkFindDocument($id: ID!) {
  documents(first: 1, includeArchived: true, filter: { id: { eq: $id } }) {
    nodes { id title content }
  }
}`;

export const DOCUMENT_CREATE = `mutation WorkDocumentCreate($input: DocumentCreateInput!) {
  documentCreate(input: $input) { success document { id content } }
}`;

export const DOCUMENT_UPDATE = `mutation WorkDocumentUpdate($id: String!, $input: DocumentUpdateInput!) {
  documentUpdate(id: $id, input: $input) { success document { id content } }
}`;

// ---------- projects ----------

export const PROJECT_NAMES = `query WorkProjectNames($filter: ProjectFilter, $after: String) {
  projects(first: 250, after: $after, filter: $filter) {
    nodes { id name }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const PROJECT_STATUS_OF = `query WorkProjectStatusOf($id: String!) {
  project(id: $id) { id status { type } }
}`;

// 250 issues x (1 + 0.1 + state 1.1 + milestone 1.1) = 825.
export const PROJECT_ISSUES = `query WorkProjectIssues($filter: IssueFilter, $after: String) {
  issues(first: 250, after: $after, filter: $filter) {
    nodes { id state { type } projectMilestone { id } }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const MILESTONES_OF = `query WorkMilestonesOf($projectId: ID!, $after: String) {
  projectMilestones(first: 100, after: $after, filter: { project: { id: { eq: $projectId } } }) {
    nodes { id name sortOrder targetDate }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const FIND_PROJECT = `query WorkFindProject($id: ID!) {
  projects(first: 1, includeArchived: true, filter: { id: { eq: $id } }) { nodes { id } }
}`;

export const FIND_PROJECT_UPDATE = `query WorkFindProjectUpdate($id: ID!) {
  projectUpdates(first: 1, includeArchived: true, filter: { id: { eq: $id } }) { nodes { id } }
}`;

export const FIND_MILESTONE = `query WorkFindMilestone($id: ID!) {
  projectMilestones(first: 1, includeArchived: true, filter: { id: { eq: $id } }) { nodes { id } }
}`;

export const PROJECT_CREATE = `mutation WorkProjectCreate($input: ProjectCreateInput!) {
  projectCreate(input: $input) { success project { id } }
}`;

export const PROJECT_UPDATE = `mutation WorkProjectUpdate($id: String!, $input: ProjectUpdateInput!) {
  projectUpdate(id: $id, input: $input) { success project { id } }
}`;

export const PROJECT_UPDATE_CREATE = `mutation WorkProjectUpdateCreate($input: ProjectUpdateCreateInput!) {
  projectUpdateCreate(input: $input) { success projectUpdate { id } }
}`;

export const MILESTONE_CREATE = `mutation WorkMilestoneCreate($input: ProjectMilestoneCreateInput!) {
  projectMilestoneCreate(input: $input) { success projectMilestone { id } }
}`;
