// `devflow linear next`: the next issue to pick up, with reasons. All of it is read live.
import type { Command, Ctx } from "../../core/context.ts";
import { knownKeys } from "../../core/key.ts";
import { answer, Refusal, UsageError } from "../../core/output.ts";
import { allPages, type LinearClient } from "../client.ts";
import * as gql from "../gql/read.ts";
import { noTeam, printList, readBlockers, readIssues, readQuestions, unfinished } from "../read.ts";
import {
  choose,
  currentProject,
  type Milestone,
  type Project,
  pickable,
  startedInOrder,
} from "../roadmap.ts";
import { sameWorkspace } from "../workspace.ts";
import { connect } from "../write.ts";

type Page<N> = { nodes: N[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };

async function startedProjects(ctx: Ctx, client: LinearClient): Promise<Project[]> {
  const key = ctx.config.linear.team;
  return allPages<Project>(async (after) => {
    const found = await client.query<{ teams: { nodes: unknown[] }; projects: Page<Project> }>(
      gql.STARTED_PROJECTS,
      { key, after },
    );
    if (found.teams.nodes.length === 0) throw noTeam(key);
    return found.projects;
  });
}

const milestonesOf = (client: LinearClient, projectId: string) =>
  allPages<Milestone>(
    async (after) =>
      (
        await client.query<{ projectMilestones: Page<Milestone> }>(gql.PROJECT_MILESTONES, {
          projectId,
          after,
        })
      ).projectMilestones,
  );

async function run(ctx: Ctx, args: string[]): Promise<void> {
  if (args.length > 0) throw new UsageError("next takes no arguments");
  const { me } = ctx.settings;
  if (me.length === 0) {
    throw new Refusal('"me" is empty, so next cannot tell your issues apart; run devflow check');
  }
  const { labels, states, projects } = ctx.config.linear;
  const rules = {
    me,
    openStates: [states.backlog, states.todo],
    wanted: [labels.types.workPackage, labels.types.request],
  };
  const { client, ids } = connect(ctx);
  const { workspace } = ctx.config.linear;
  if (workspace !== undefined) sameWorkspace((await ids.workspace()).urlKey, workspace);

  const ordered = startedInOrder(await startedProjects(ctx, client), projects.ignore);
  const { issues } =
    ordered.length === 0
      ? { issues: [] }
      : await readIssues(ctx, client, {
          ...unfinished,
          project: { id: { in: ordered.map((p) => p.id) } },
        });
  const project = currentProject(ordered, issues);
  if (project === null) {
    ctx.out(
      'NONE no started project has unfinished issues; one that is not started is left out until "linear project start"',
    );
    return;
  }
  const keys = knownKeys(ctx.env, ctx.cwd);
  const own = issues.filter((i) => i.project?.id === project.id);
  const milestones = await milestonesOf(client, project.id);
  const blockers = await readBlockers(
    client,
    pickable(own, rules.wanted).map((i) => i.id),
  );
  const questions = await readQuestions(ctx, client);
  const { pick, skipped } = choose({ milestones, issues: own, blockers, questions, rules });

  if (pick === null) {
    ctx.out(answer(`NONE nothing in project ${project.name} can be picked up`, keys));
  } else {
    const { issue, milestone, milestoneNo, place, of } = pick;
    ctx.out(answer(`NEXT ${issue.identifier} ${issue.title}`, keys));
    ctx.out(
      answer(
        `why: project ${project.name}, milestone ${milestone.name} (${milestoneNo} of ${pick.milestones}), ${place} of ${of} there in manual order`,
        keys,
      ),
    );
  }
  printList(
    ctx,
    skipped.map((s) => answer(`skipped ${s.identifier}: ${s.reasons.join("; ")}`, keys)),
  );
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  next                          the next issue to pick up, with reasons
  example: devflow linear next`,
  run,
};
