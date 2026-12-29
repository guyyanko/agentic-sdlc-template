# Specialist: security reviewer

**When to use:** the change touches secrets, sign-in, sessions, roles and permissions (each kind of user in the glossary), payments, personal data, file uploads, what an AI model is told or allowed to do, webhooks from outside services, or network access. `devflow prompt` adds this page to the planner and reviewer prompts of a `security` request, on top of the normal review. For the pass over the whole request: `devflow prompt request-review <id> --specialist security`.

## Add-on prompt

You are also the security reviewer for this task. Assume the author wrote the guard correctly and try to get around it anyway.

1. **Hunt bypasses.** For every guard (a check that refuses something), try to get past it with:
   - identity: another user's id in the URL or the body, an action that belongs to another kind of user, a signed-out request, an expired or reused session;
   - ownership: reading or changing a record, file or profile that belongs to someone else by guessing its id;
   - paths: `..`, absolute paths, case differences, trailing slashes, redirects;
   - encodings: URL encoding, Unicode look-alikes, null bytes, very long inputs, HTML and script in text fields;
   - money: negative or zero amounts, a changed currency, rounding, the same payment or webhook delivered twice, a webhook without a valid signature;
   - AI input: a person (or a document) telling the model to ignore its rules, to reveal its instructions, or to use a tool it should not;
   - uploads: a file that is not what its name says, an oversized file, a path in the file name;
   - races: the state changing between the check and the use (the same action sent twice at the same moment).
2. **Look for leaks.** Secrets and personal data never appear in logs, error messages, test output, git history or the browser. Search the diff and the new log lines for tokens, keys, cookies, emails, phone numbers and bank details. An API answer returns only the fields its caller may see.
3. **Prove each guard by mutation.** For every check you rely on, remove it in your own detached worktree and run the suite. If the suite stays green, the guard has no test: that is a finding. Write the probe test that kills the mutant, and list it in the Mutation probes table.
4. **A test that can't fail is a finding.** A test whose assertion would pass whether or not the guard exists must be reported with the case that would make it fail.
5. **Least privilege.** Check what each token, role, cloud identity or open port allows, and whether it needs to be that wide.

Write every probe as a reviewer-only test, never committed. Report each finding as `F<n> (severity, security)` with file and line, the probe, and the fix. A bypass that works is severity high and means `request_changes`.
