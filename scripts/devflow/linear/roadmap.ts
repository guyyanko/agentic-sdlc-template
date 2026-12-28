// The choice behind `next`: which issue to pick up, and why the ones before it are passed over.
// Pure: data in, pick and reasons out.

/** State types of an issue that needs no more work. */
export const FINISHED_TYPES = ["completed", "canceled", "duplicate"];
export const isUnfinished = (stateType: string) => !FINISHED_TYPES.includes(stateType);

export type Label = { name: string; group: string | null };

/** The settings name a label as `Name` or `Group/Name`. */
export function labelIs(label: Label, wanted: string): boolean {
  const want = wanted.toLowerCase();
  if (label.name.toLowerCase() === want) return true;
  return label.group !== null && `${label.group}/${label.name}`.toLowerCase() === want;
}

const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** ACME-9 comes before ACME-10. */
export function byIdentifier(a: string, b: string): number {
  const split = (s: string) => [s.slice(0, s.lastIndexOf("-")), s.slice(s.lastIndexOf("-") + 1)];
  const [teamA = "", numberA] = split(a);
  const [teamB = "", numberB] = split(b);
  return text(teamA, teamB) || Number(numberA) - Number(numberB);
}

export type Project = { id: string; name: string; sortOrder: number };
export type Milestone = { id: string; name: string; sortOrder: number };
export type Candidate = {
  id: string;
  identifier: string;
  title: string;
  sortOrder: number;
  state: { name: string; type: string };
  assignee: { id: string; name: string } | null;
  labels: Label[];
  project: { id: string } | null;
  milestone: { id: string } | null;
};
export type Blocker = { identifier: string; state: { name: string; type: string } };

const byPlace = (a: Project | Milestone, b: Project | Milestone) =>
  a.sortOrder - b.sortOrder || text(a.name, b.name) || text(a.id, b.id);

/** The started projects `next` may look at, in their manual order. */
export function startedInOrder(projects: Project[], ignore: string[]): Project[] {
  const ignored = new Set(ignore.map((name) => name.toLowerCase()));
  return projects.filter((p) => !ignored.has(p.name.toLowerCase())).sort(byPlace);
}

/** The first project, in order, that still has an unfinished issue. */
export function currentProject(ordered: Project[], issues: Candidate[]): Project | null {
  const busy = new Set(issues.filter((i) => isUnfinished(i.state.type)).map((i) => i.project?.id));
  return ordered.find((p) => busy.has(p.id)) ?? null;
}

/** The unfinished issues `next` may pick: those in a milestone with one of the labels. */
export function pickable<T extends Candidate>(issues: T[], wanted: string[]): T[] {
  return issues.filter(
    (i) =>
      isUnfinished(i.state.type) &&
      i.milestone !== null &&
      i.labels.some((label) => wanted.some((name) => labelIs(label, name))),
  );
}

/** For every issue above an open question, at any depth: the questions below it. */
export function questionsBelow(
  questions: { id: string; identifier: string }[],
  parentOf: Map<string, string | null>,
): Map<string, string[]> {
  const below = new Map<string, string[]>();
  for (const question of [...questions].sort((a, b) => byIdentifier(a.identifier, b.identifier))) {
    const seen = new Set([question.id]);
    for (let up = parentOf.get(question.id); up && !seen.has(up); up = parentOf.get(up)) {
      seen.add(up);
      below.set(up, [...(below.get(up) ?? []), question.identifier]);
    }
  }
  return below;
}

export type Rules = {
  /** Every account of the person asking. */
  me: string[];
  /** The names of the states from which an issue may be picked up. */
  openStates: string[];
  /** The labels of the issues that may be picked up. */
  wanted: string[];
};

export function skipReasons(
  issue: Candidate,
  blockers: Blocker[],
  questions: string[],
  rules: Rules,
): string[] {
  const reasons = [...blockers]
    .filter((b) => b.state.type !== "completed")
    .sort((a, b) => byIdentifier(a.identifier, b.identifier))
    .map((b) => `blocked by ${b.identifier} (${b.state.name})`);
  if (questions.length > 0) reasons.push(`waits on ${questions.join(", ")} (needs-you)`);
  if (issue.assignee !== null && !rules.me.includes(issue.assignee.id.toLowerCase())) {
    reasons.push(`assigned to ${issue.assignee.name}`);
  }
  const open = rules.openStates.map((name) => name.toLowerCase());
  if (!open.includes(issue.state.name.toLowerCase())) {
    reasons.push(`state is ${issue.state.name}`);
  }
  return reasons;
}

export type Pick<T> = {
  issue: T;
  milestone: Milestone;
  /** Place of the milestone among the project's milestones, from 1. */
  milestoneNo: number;
  milestones: number;
  /** Place of the issue among the milestone's pickable issues, from 1. */
  place: number;
  of: number;
};

export function choose<T extends Candidate>(input: {
  milestones: Milestone[];
  /** The issues of one project. */
  issues: T[];
  blockers: Map<string, Blocker[]>;
  questions: Map<string, string[]>;
  rules: Rules;
}): { pick: Pick<T> | null; skipped: { identifier: string; reasons: string[] }[] } {
  const { rules } = input;
  const skipped: { identifier: string; reasons: string[] }[] = [];
  const milestones = [...input.milestones].sort(byPlace);
  const candidates = pickable(input.issues, rules.wanted);
  for (const [m, milestone] of milestones.entries()) {
    const here = candidates
      .filter((i) => i.milestone?.id === milestone.id)
      .sort((a, b) => a.sortOrder - b.sortOrder || byIdentifier(a.identifier, b.identifier));
    for (const [n, issue] of here.entries()) {
      const reasons = skipReasons(
        issue,
        input.blockers.get(issue.id) ?? [],
        input.questions.get(issue.id) ?? [],
        rules,
      );
      if (reasons.length === 0) {
        const pick = {
          issue,
          milestone,
          milestoneNo: m + 1,
          milestones: milestones.length,
          place: n + 1,
          of: here.length,
        };
        return { pick, skipped };
      }
      skipped.push({ identifier: issue.identifier, reasons });
    }
  }
  return { pick: null, skipped };
}
