// The made-up workspace the fake Linear holds: plain arrays that a test may change at will.

export type World = {
  workspace: { id: string; name: string; urlKey: string };
  /** The account the key belongs to. */
  viewerId: string;
  /** Every account of the person who runs the tool. */
  me: string[];
  /** The fake's clock: each write moves it one second. */
  now: string;
  users: { id: string; name: string; displayName: string; email: string; active: boolean }[];
  teams: { id: string; key: string; name: string }[];
  states: { id: string; teamId: string; name: string; type: string; position: number }[];
  labels: {
    id: string;
    name: string;
    color: string;
    description: string | null;
    teamId: string | null;
    parentId: string | null;
    isGroup: boolean;
    /** A retired label cannot be newly applied. */
    retired: boolean;
    /** Who retired it; Linear gives null also when nobody was recorded or the account is gone. */
    retiredById: string | null;
    createdAt: string;
  }[];
  projectStatuses: { id: string; name: string; type: string; position: number }[];
  projects: {
    id: string;
    name: string;
    description: string;
    content: string | null;
    statusId: string;
    teamIds: string[];
    sortOrder: number;
    startDate: string | null;
    targetDate: string | null;
    createdAt: string;
    updatedAt: string;
    completedAt: string | null;
    archivedAt: string | null;
  }[];
  milestones: {
    id: string;
    projectId: string;
    name: string;
    description: string | null;
    sortOrder: number;
    targetDate: string | null;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
  }[];
  issues: {
    id: string;
    teamId: string;
    number: number;
    title: string;
    description: string | null;
    priority: number;
    estimate: number | null;
    sortOrder: number;
    stateId: string;
    assigneeId: string | null;
    creatorId: string;
    labelIds: string[];
    parentId: string | null;
    projectId: string | null;
    projectMilestoneId: string | null;
    createdAt: string;
    updatedAt: string;
    startedAt: string | null;
    completedAt: string | null;
    canceledAt: string | null;
    archivedAt: string | null;
    /** In Linear's trash; such an issue is archived too. */
    trashed: boolean;
  }[];
  /** `issueId` blocks (or relates to) `relatedIssueId`. */
  relations: {
    id: string;
    type: string;
    issueId: string;
    relatedIssueId: string;
    createdAt: string;
    updatedAt: string;
  }[];
  comments: {
    id: string;
    body: string;
    issueId: string;
    parentId: string | null;
    userId: string;
    createdAt: string;
    updatedAt: string;
  }[];
  documents: {
    id: string;
    title: string;
    content: string;
    projectId: string | null;
    issueId: string | null;
    creatorId: string;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
  }[];
  projectUpdates: {
    id: string;
    projectId: string;
    body: string;
    health: string;
    userId: string;
    createdAt: string;
    updatedAt: string;
  }[];
  /** Whether a comment or a relation moves an issue's `updatedAt`. Linear does not say. */
  behaviour: { commentBumps: boolean; relationBumps: boolean };
};

/** An invented UUID (version 4 shape): the same kind and number always give the same one. */
export function uid(kind: number, n: number): string {
  return `00000000-0000-4000-8${String(kind).padStart(3, "0")}-${String(n).padStart(12, "0")}`;
}

const day = (n: number) => `2026-01-${String(n).padStart(2, "0")}T09:00:00.000Z`;

export function acmeWorld(): World {
  const team = uid(1, 1);
  const user = { ada: uid(2, 1), ada2: uid(2, 2), grace: uid(2, 3) };
  const state = (n: number) => uid(3, n);
  const [backlog, todo, inProgress, inReview, done, canceled] = [1, 2, 3, 4, 5, 6].map(state);
  const labelNames = [
    "request",
    "work-package",
    "needs-you",
    "task",
    "feat",
    "bug-fix",
    "small",
    "medium",
    "large",
    "web",
    "db",
  ];
  const label = (name: string) => uid(4, labelNames.indexOf(name) + 1);
  const [harbor, lagoon] = [uid(6, 1), uid(6, 2)];
  const [m0, m1, m2] = [uid(7, 1), uid(7, 2), uid(7, 3)];

  const issue = (
    number: number,
    sortOrder: number,
    change: Partial<World["issues"][number]> = {},
  ): World["issues"][number] => ({
    id: uid(8, number),
    teamId: team,
    number,
    title: `Made-up work ${number}`,
    description: null,
    priority: 0,
    estimate: null,
    sortOrder,
    stateId: todo as string,
    assigneeId: null,
    creatorId: user.ada,
    labelIds: [label("work-package")],
    parentId: null,
    projectId: harbor as string,
    projectMilestoneId: m1 as string,
    createdAt: day(5),
    updatedAt: day(5),
    startedAt: null,
    completedAt: null,
    canceledAt: null,
    archivedAt: null,
    trashed: false,
    ...change,
  });
  const finished = { stateId: done, completedAt: day(4), projectMilestoneId: m0 };

  return {
    workspace: { id: uid(0, 1), name: "Acme", urlKey: "acme" },
    viewerId: user.ada,
    me: [user.ada, user.ada2],
    now: "2026-01-10T00:00:00.000Z",
    users: [
      ["ada", user.ada],
      ["ada-second", user.ada2],
      ["grace", user.grace],
    ].map(([name, id]) => ({
      id: id as string,
      name: name as string,
      displayName: name as string,
      email: `${name}@example.com`,
      active: true,
    })),
    teams: [{ id: team, key: "ACME", name: "Acme" }],
    states: (
      [
        [backlog, "Backlog", "backlog"],
        [todo, "Todo", "unstarted"],
        [inProgress, "In Progress", "started"],
        [inReview, "In Review", "started"],
        [done, "Done", "completed"],
        [canceled, "Canceled", "canceled"],
      ] as const
    ).map(([id, name, type], position) => ({
      id: id as string,
      teamId: team,
      name,
      type,
      position,
    })),
    labels: labelNames.map((name) => ({
      id: label(name),
      name,
      color: "#888888",
      description: null,
      teamId: team,
      parentId: null,
      isGroup: false,
      retired: false,
      retiredById: null,
      createdAt: day(1),
    })),
    projectStatuses: (
      [
        ["Backlog", "backlog"],
        ["Planned", "planned"],
        ["In Progress", "started"],
        ["Completed", "completed"],
        ["Canceled", "canceled"],
      ] as const
    ).map(([name, type], position) => ({ id: uid(5, position + 1), name, type, position })),
    projects: [
      { id: harbor as string, name: "Harbor", statusId: uid(5, 3), sortOrder: 20 },
      { id: lagoon as string, name: "Lagoon", statusId: uid(5, 2), sortOrder: 10 },
    ].map((p) => ({
      ...p,
      description: "",
      content: null,
      teamIds: [team],
      startDate: null,
      targetDate: null,
      createdAt: day(2),
      updatedAt: day(2),
      completedAt: null,
      archivedAt: null,
    })),
    // Made in another order than they are sorted in, so a reader has to sort them itself.
    milestones: [
      { id: m2 as string, name: "M2", sortOrder: 30, createdAt: day(3) },
      { id: m0 as string, name: "M0", sortOrder: 10, createdAt: day(2) },
      { id: m1 as string, name: "M1", sortOrder: 20, createdAt: day(1) },
    ].map((m) => ({
      ...m,
      projectId: harbor as string,
      description: null,
      targetDate: null,
      updatedAt: m.createdAt,
      archivedAt: null,
    })),
    issues: [
      issue(1, 1, finished),
      issue(2, 2, finished),
      // The blocker of ACME-10, in no milestone.
      issue(3, 500, {
        stateId: inProgress,
        assigneeId: user.grace,
        startedAt: day(6),
        projectMilestoneId: null,
      }),
      issue(10, 100),
      issue(11, 110),
      issue(12, 120, { assigneeId: user.grace }),
      issue(13, 130, { stateId: inProgress, assigneeId: user.ada, startedAt: day(6) }),
      issue(14, 140),
      issue(15, 150, { assigneeId: user.ada2 }),
      issue(16, 5, { projectMilestoneId: m2 as string }),
      // The open question under ACME-11.
      issue(20, 3, {
        parentId: uid(8, 11),
        labelIds: [label("needs-you")],
        projectMilestoneId: null,
      }),
    ],
    relations: [
      {
        id: uid(9, 1),
        type: "blocks",
        issueId: uid(8, 3),
        relatedIssueId: uid(8, 10),
        createdAt: day(5),
        updatedAt: day(5),
      },
    ],
    comments: [],
    documents: [],
    projectUpdates: [],
    behaviour: { commentBumps: false, relationBumps: false },
  };
}
