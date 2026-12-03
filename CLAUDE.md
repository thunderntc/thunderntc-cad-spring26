# Recipe Share — CAD Spring 2026

Static recipe website: `index.html`, `recipes.html`, `about.html`, `styles.css`. Plain HTML5, CSS3, and vanilla JavaScript only — no frameworks, preprocessors, packages, or build tools. Open the HTML files directly in a browser to test.

## Branching model

- `main` — released site. `test` — staging. `dev` — integration branch for finished issues.
- **One branch per GitHub issue**, named `pbi/<issue#>-<short-kebab-slug>` (e.g. `pbi/8-vegetable-lasagna`), created from `dev`. If the issue already has a branch, reuse it.
- Every finished issue ends as a **pull request into `dev`** that includes `Closes #<issue#>`.
- **Never merge into, push to, or commit on `dev`, `test`, or `main` without the owner's explicit permission.** Merges are the owner's call.

These rules are enforced by `.claude/hooks/git-guard.js` (PreToolUse hook): bad branch names, a second branch for an issue, PRs not based on `dev`, and commits on protected branches are blocked; merges and pushes to protected branches always trigger a permission prompt.

## Agent crew

The main session is the **lead**: it picks the issue, runs the crew in order, and reports back to the owner. Subagents live in `.claude/agents/`.

| Step | Agent | Role |
| --- | --- | --- |
| 1 | `issue-planner` | Reads the issue, creates or reuses its single branch off `dev`, returns a plan and acceptance criteria |
| 2 | `frontend-developer` | Implements the plan on the issue branch and commits |
| 3 | `qa-reviewer` | Reviews `origin/dev...HEAD`; returns PASS or CHANGES NEEDED |
| 4 | `pr-manager` | Pushes the issue branch and opens the PR into `dev` |

Workflow for "work on issue #N":

1. Run `issue-planner` for #N. Confirm any open questions with the owner before coding.
2. Run `frontend-developer` with the plan.
3. Run `qa-reviewer`. If CHANGES NEEDED, send the findings back to `frontend-developer` and re-review (at most a few rounds, then ask the owner).
4. On PASS, run `pr-manager`, then give the owner the PR link. Stop there — do not merge.

Work on one issue at a time unless the owner asks for parallel work; parallel issues each need their own branch (use a git worktree per issue).
