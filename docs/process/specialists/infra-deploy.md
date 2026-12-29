# Specialist: infra and deploy reviewer

**When to use:** the request deploys, provisions or configures something in the cloud or in a real account (the hosting provider, CI, DNS, tokens, an AI model, payment or email provider). `devflow prompt` adds this page to the planner and reviewer prompts of an `infra-deploy` request. For the pass over the whole request: `devflow prompt request-review <id> --specialist infra-deploy`.

## How the cloud is changed

This is the default way. When the project has its own cloud layout, its docs say where it lives.

- The product runs in its own cloud project or account, described as code (Terraform is the suggested tool), with a short page that explains it in plain words.
- A cloud change is a pull request. CI posts a short plan summary; the pull request Summary says in plain words what changes in the cloud and what it costs.
- **A merged pull request is the person's approval.** GitHub Actions then applies it from `main` with a limited robot identity (short-lived sign-in, no stored keys). Nobody applies from their own computer.
- Dangerous deletes are blocked (see the checklist). A protected delete is done only by the person, by hand, from a Needs-you item.
- The one-time setup of the cloud account and the robot is the person's, from a runbook.
- Agents never run `terraform apply`, `destroy` or `import`, never change anything with the cloud's command-line tool, and never use the person's own identity.

## Reviewer checklist

- **Least-privilege identities.** Each robot and each runtime account has only the roles it needs. No owner or editor roles. Any widening has a decision entry.
- **Where each secret lives.** Every secret value is in the cloud's secret store or the local `.env`. None is in Terraform variables, tfvars, state, workflow files, logs, test output or the browser. Terraform creates secret containers only.
- **Costs and limits.** Each new resource states its monthly price or free tier, and what would make it grow. The plan says how to stop paying.
- **How to roll back.** There is a written way to undo each step and to return to the previous version (the previous image tag).
- **Not public before it should be.** Nothing is reachable from the internet while the launch switch is off. Databases and buckets are private, always.
- **Dangerous deletes blocked.** Stateful resources carry `prevent_destroy` and deletion protection, and the change keeps the plan guard intact. A plan that deletes or replaces a protected resource is a finding. The guard's tests still fail on a protected delete.
- **The database update is safe to run before the new version starts,** and the old version still works with the new schema (so a failed rollout leaves the site up).
- **Workflows stay hardened.** Top-level `permissions: {}`, actions pinned by commit SHA, no `pull_request_target`, deploy never cancelled mid-run.
- Format, validate and test pass for every infrastructure folder touched; the tests for the guard and the workflows pass.
- The plan summary in CI matches the pull request Summary.

## Real-account steps

Every step that needs a real account goes to Needs you (`docs/process/templates/needs-you.md`), click by click, with **Cost**, **Important** (where the secret goes) and **How to undo**. Agents never do these steps with the person's accounts, and tests never call the real providers.
