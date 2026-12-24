# Example pilot acceptance (fictional local demo)
This is a draft, not execution output. No secrets or external services.
- Scope: toy TypeScript project with two independent modules and test script; add validation to module A and formatting to module B.
- Plan: one worker per module in distinct worktree; test engineer checks aggregate; independent critic reviews.
- Acceptance: module A rejects malformed values, module B preserves expected output, test script returns 0, source diff confined to listed modules/tests, no remote pushes, no orphan workers.
- Test interruption by cancelling mid-task, resume with explicit new user intent; no duplicate task commits; verify state journal/corrupt-tail recovery in fixture.
- Real run only with user's configured model and budget. Record session IDs sanitized, versions, exit code, commit, reviewer and artifact hashes.
