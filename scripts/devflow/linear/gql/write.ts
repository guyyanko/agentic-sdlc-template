// The GraphQL texts behind the writes: the changes themselves, the look-ups that say whether one
// arrived, and the reads made just before.

export const ISSUE_CREATE = `mutation WriteIssueCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { id identifier } }
}`;

export const ISSUE_UPDATE = `mutation WriteIssueUpdate($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success issue { id identifier description } }
}`;

export const COMMENT_CREATE = `mutation WriteCommentCreate($input: CommentCreateInput!) {
  commentCreate(input: $input) { success comment { id issue { identifier } } }
}`;

export const RELATION_CREATE = `mutation WriteRelationCreate($input: IssueRelationCreateInput!) {
  issueRelationCreate(input: $input) { success issueRelation { id } }
}`;

export const FIND_ISSUE = `query WriteFindIssue($id: ID!) {
  issues(first: 1, includeArchived: true, filter: { id: { eq: $id } }) { nodes { id identifier } }
}`;

export const FIND_COMMENT = `query WriteFindComment($id: ID!) {
  comments(first: 1, includeArchived: true, filter: { id: { eq: $id } }) {
    nodes { id issue { identifier } }
  }
}`;

export const BLOCKERS = `query WriteBlockers($id: String!, $blocker: String!, $after: String) {
  blocker: issue(id: $blocker) { id identifier trashed archivedAt }
  issue(id: $id) {
    id
    identifier
    trashed
    archivedAt
    inverseRelations(first: 250, after: $after) {
      nodes { id type issue { id identifier } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export const TOP_ORDER = `query WriteTopOrder($teamId: ID!) {
  issues(
    first: 1
    filter: { team: { id: { eq: $teamId } } }
    sort: [{ manual: { order: Descending } }]
  ) {
    nodes { sortOrder }
  }
}`;

/** What an update may have changed, to see whether it did. */
export const LOOK_ISSUE = `query WriteLookIssue($id: String!) {
  issue(id: $id) {
    identifier
    description
    state { id }
    assignee { id }
    labels(first: 250) { nodes { id } }
  }
}`;

export const READ_ISSUE = `query WriteReadIssue($id: String!) {
  issue(id: $id) {
    id identifier description trashed archivedAt
    state { id name }
    assignee { id displayName }
  }
}`;

/** A document before it is replaced: its text, and whether its issue is deleted. */
export const READ_DOCUMENT = `query WriteReadDocument($id: String!) {
  document(id: $id) { id title content issue { identifier trashed } }
}`;
