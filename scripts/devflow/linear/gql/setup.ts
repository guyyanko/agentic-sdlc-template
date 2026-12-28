// The GraphQL texts behind `setup`: the states and labels as they are now, and the one change it
// makes, a new label.

export const STATES = `query SetupStates($key: String!, $after: String) {
  organization { urlKey }
  teams(first: 1, filter: { key: { eq: $key } }) {
    nodes {
      id
      states(first: 250, after: $after) {
        nodes { name }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

export const LABELS = `query SetupLabels($after: String) {
  issueLabels(first: 250, after: $after) {
    nodes { id name isGroup retiredBy { id } parent { id name } team { key } }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const LABEL_CREATE = `mutation SetupLabelCreate($input: IssueLabelCreateInput!) {
  issueLabelCreate(input: $input) { success issueLabel { id } }
}`;
