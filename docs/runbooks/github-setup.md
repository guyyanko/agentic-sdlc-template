# Put the project on GitHub and protect `main` (one time)

## Summary

- Done once, at the very first push of this repository to GitHub. About 30 minutes.
- You check the history for secrets, create a private repository, push once, and then switch on the settings that make sure only a checked pull request can change `main`.
- Do this before anything else happens on GitHub. Until step 4 is done, anyone with access (or a Claude signed in as them) could push straight to `main`.
- Cost: the protection rules on a **private** repository need a paid GitHub plan (**GitHub Pro** for a personal account or **GitHub Team** for an organisation, about 4 US dollars per person a month). Prices change; check https://github.com/pricing. Everything else here is free.
- Without the paid plan GitHub lets you write the rules but does **not enforce** them. Then the only guard on `main` is the push guard on your computer, which is easy to switch off by accident (`git push --no-verify`). Treat the paid plan as required.

Words used here: a *repository* is the project's folder on GitHub. A *pull request* is a proposed change. A *check* is an automatic test GitHub runs on every pull request. A *ruleset* is GitHub's list of rules for a branch.

Replace `OWNER` below with your GitHub user name or your organisation's name.

## Step 1. Check the history for secrets (5 minutes, free)

Once something is on GitHub it is hard to take back. First make sure no key, token or password was ever committed. In a terminal, in the repository folder:

```bash
git log --all --name-only --pretty=format: | sort -u | grep -iE '(^|/)\.env|\.pem$|key|secret|token|credential'
```

It lists every committed file whose name suggests a secret. An example file with names and no values is fine. It only looks at names, so also ask Claude: "check the whole history for secrets before the first push, without printing any value". If something is found: **stop, do not push.** A real key must be changed at the service it belongs to first; then the history is cleaned before anything is pushed.

Undo: nothing to undo; it only reads.

## Step 2. Create the private repository (5 minutes, free)

1. Open https://github.com and sign in.
2. Click **+** at the top right, then **New repository**.
3. **Owner**: you or your organisation. **Repository name**: `{{PROJECT_SLUG}}`.
4. Choose **Private**.
5. Leave everything under "Initialize this repository" **off**: no README, no .gitignore, no licence. The repository must be empty.
6. Click **Create repository**.

Undo: the repository, **Settings**, **General**, at the bottom **Delete this repository**.

## Step 3. Push once (5 minutes, free)

The push guard on your computer blocks every push to `main`. This first push is the one time it is allowed, because `main` does not exist on GitHub yet. Do it in your own terminal, not through Claude (Claude is not allowed to push to `main`).

```bash
git branch --show-current          # must print: main
git status --short                 # must print nothing (everything is committed)
git remote add origin https://github.com/OWNER/{{PROJECT_SLUG}}.git
ALLOW_MAIN_PUSH=1 git push -u origin main
```

The guard prints a warning about `ALLOW_MAIN_PUSH=1`. That is expected this one time. **Never use it again** except in a real emergency.

Undo: delete the repository (step 2 undo) and start again.

## Step 4. Protect `main` with a ruleset (10 minutes; needs the paid plan)

GitHub, the repository, **Settings**, in the left menu **Rules**, **Rulesets**, **New ruleset**, **New branch ruleset**:

1. **Ruleset name**: `main`. **Enforcement status**: **Active**.
2. **Bypass list**: leave it empty. Nobody skips the rules, also not you.
3. **Target branches**: **Add target**, **Include default branch**.
4. Under **Rules**, tick:
   - **Restrict deletions**.
   - **Require a pull request before merging**. Open its options: **Required approvals**: `0` (the agents' review is the review). Under **Allowed merge methods** leave only **Squash**.
   - **Require status checks to pass**. Open its options and tick **Require branches to be up to date before merging**. Then **Add checks** and add each name in the list below. Where it asks for a source, pick **GitHub Actions**.
   - **Block force pushes**.
5. Click **Create**.

### The required checks

- `check` (from `.github/workflows/ci.yml`): lint, typecheck and unit tests.

When the project adds jobs (database tests, browser tests), add their names here and in the ruleset.

If **Add checks** does not offer a name: the names show up after the checks have run once on a pull request. Create the ruleset with the other rules now, let the first pull request run, then edit the ruleset and add the check. Until then, look at the checks yourself before you merge.

If the page shows a banner that the rules "won't be enforced" on a private repository: the paid plan is missing (see the Summary).

Undo: **Settings**, **Rules**, **Rulesets**, the ruleset `main`: set **Enforcement status** to **Disabled**, or delete it.

## Step 5. Squash merging only, and tidy branches (2 minutes, free)

**Settings**, **General**, scroll to **Pull Requests**:

1. Untick **Allow merge commits**.
2. Keep **Allow squash merging** ticked. Under it, choose **Default to pull request title and description**: the pull request's title becomes the commit on `main`.
3. Untick **Allow rebase merging**.
4. Tick **Always suggest updating pull request branches**.
5. Tick **Automatically delete head branches**.

Each box saves itself.

Undo: tick or untick the same boxes.

## Step 6. Keep GitHub's robots on a short leash (2 minutes, free)

**Settings**, **Actions**, **General**, scroll to **Workflow permissions**:

1. Choose **Read repository contents and packages permissions**.
2. Untick **Allow GitHub Actions to create and approve pull requests**.
3. Click **Save**.

This is the default for every workflow. A job that needs more asks for it in its workflow file.

Undo: choose **Read and write permissions** and **Save**.

## Step 7. Security alerts on (2 minutes, free)

**Settings**, in the left menu **Advanced Security** (on some accounts it is called **Code security**):

1. **Dependency graph**: **Enable**, if it is not on already.
2. **Dependabot alerts**: **Enable**.
3. **Dependabot security updates**: **Enable**.

The weekly update pull requests come from `.github/dependabot.yml` on their own.

Undo: **Disable** on the same lines.

## From now on

- Merge only when every check is green. Never merge "to fix it later".
- A red `main` comes first: fix it before anything else is merged.
- A pull request that waited long must be brought up to date with `main` before it can merge. Tell Claude `/build refresh <id>`.
- When Claude merges at your request, it gives GitHub the exact commit that was checked ([protocol.md](../process/protocol.md) section 9, step 4).

## About GitHub Actions minutes

A private repository gets a monthly allowance of free minutes for the checks. Every pull request runs them, and so does every merge. Usage: your picture (or the organisation), **Settings**, **Billing and plans**, **Usage**.
