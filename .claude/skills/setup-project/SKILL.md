---
description: "Set up a fresh copy of the project template: asks a few plain questions, fills in the project's name and facts, installs, checks, and offers the first commit and the GitHub steps. Run it once in a new copy. Safe to repeat."
argument-hint: "[check]"
---

# /setup-project: make this copy your project

Run once in a copy of the template. Talk in plain words: the person may not be technical. It is **safe to repeat**: it asks only about what is still missing and never overwrites an answer already filled in. With the argument `check` it changes nothing and only reports what is left.

What the person typed: `$ARGUMENTS`.

## 1. Look

1. Make sure this is a copy meant to become a project: `TEMPLATE.md` is in the folder. If the person seems to be in the template itself (the folder they keep for copying), say so and ask before changing anything.
2. Find what is still empty: `grep -rnE '\{\{[A-Z_]+\}\}' . --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.build --exclude-dir=setup-project --exclude=TEMPLATE.md`. Read `TEMPLATE.md` for what each placeholder means.
3. Check the tools: `node -v` (24.2 or newer), `pnpm -v` (if missing: `corepack enable`), `git --version`. Say what is missing.

## 2. Ask

At most **two short rounds** of questions, plain words, each with a suggested answer the person can just accept. Skip what is already filled.

| Round | Ask | Fills |
|---|---|---|
| 1 | What is the project called? | `{{PROJECT_NAME}}`, and `{{PROJECT_SLUG}}` made from it (lowercase words joined by dashes) |
| 1 | In one or two sentences, what does it do? | `{{PRODUCT_DESCRIPTION}}` |
| 1 | Who uses it? (one noun phrase in the singular, like "shop owner") | `{{TARGET_USER}}` |
| 1 | What language do people see on the screens? | `{{UI_LANGUAGE}}` |
| 2 | What else is running on this computer that must never be touched? (suggest: nothing that we know of) | `{{OTHER_SYSTEMS}}` |
| 2 | At what address will it run on your computer? (suggest a free local port) | `{{DEV_URL}}` |
| 2 | Keep the default stack (TypeScript, Node 24, pnpm, Vitest, Biome)? Is there already a command that runs the app or the browser tests? | the stack decision in `docs/decisions.md`; the `dev` and `e2e` scripts |

Never ask for a secret.

## 3. Fill in

1. If the first line of `README.md` is still `# Agentic SDLC template`, replace the file with a copy of `.claude/skills/setup-project/README.project.tmpl`: the project's own front page. Never overwrite any other `README.md`.
2. Replace every placeholder everywhere the search of step 1.2 finds it, now including `README.md`. Leave `TEMPLATE.md` and this skill as they are: they explain the placeholders.
3. Rename the package: `name` in `package.json` from `project-template` to the slug.
   The `LICENSE` file covers the template (MIT). Keep it, set `license` in `package.json` to `UNLICENSED` (not open source), and tell the person they can choose a license for their own code later; never choose one for them.
4. A different stack: record it in `docs/decisions.md` and change the stack lines in `CLAUDE.md`. Changing the tooling itself is a `/build` request, not part of this command.
5. Commands: if the person gave a real `dev` or `e2e` command, put it in `package.json` and describe it under "This project's way to run" in `.claude/skills/dev/SKILL.md`. Otherwise leave them as they are: they print "not set up yet".

## 4. Install and check

1. If this folder is not a git repository (`git rev-parse --is-inside-work-tree` fails), offer `git init -b main`. It comes before the install, because the install switches on the push guard.
2. `pnpm install`, then `pnpm check`. If it fails, show the few lines that matter and fix only what this setup changed.
3. Run the search of step 1.2 again: it must print nothing.
4. Offer the first commit, `chore: start <name> from the project template`. This first commit is made on `main`, because nothing exists yet; after it, `main` changes only through pull requests. A repo made with **Use this template** already has one commit, the template's own (`git rev-list --count HEAD` prints 1): make this commit on top of it in the same way. With more commits than that, do not commit on `main`: tell the person, and offer a `build/setup` branch for a pull request.

## 5. GitHub

Offer the steps of `docs/runbooks/github-setup.md`. They are the person's clicks and the person's first push: write them out in your message, and never push to `main` yourself. Without GitHub, `/build` still works but ends with a local branch instead of a pull request.

## 6. Report

In plain words, at most 12 lines: what you filled in, the result of `pnpm check`, what the person still has to do, and what to type next: `/build define the product`. Say once that a Linear board is optional and can be connected later, with the guide `scripts/devflow/README.md`. Never ask for a key.
