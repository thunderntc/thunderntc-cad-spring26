#!/usr/bin/env node
// PreToolUse guard for the agent crew's git/GitHub workflow.
//
// Rules enforced (see CLAUDE.md):
//   - Work happens on exactly one branch per issue, named pbi/<issue#>-<slug>.
//   - Finished issues become pull requests whose base is `dev`.
//   - Nothing is merged into, pushed to, or committed on dev/test/main
//     without the owner's explicit permission.
//
// "deny" blocks the call outright; "ask" forces a permission prompt so the
// owner can approve or reject it personally.

const { execSync } = require("child_process");

const PROTECTED = ["dev", "test", "main", "master"];
const ISSUE_BRANCH = /^pbi\/(\d+)-[a-z0-9][a-z0-9-]*$/;

let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  let payload;
  try {
    payload = JSON.parse(input);
  } catch {
    process.exit(0);
  }
  const command = payload?.tool_input?.command;
  if (typeof command !== "string") process.exit(0);

  const cwd = payload.cwd || process.cwd();
  const result = checkCommand(command, cwd);
  if (result) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: result.decision,
          permissionDecisionReason: `[git-guard] ${result.reason}`,
        },
      })
    );
  }
  process.exit(0);
});

function git(args, cwd) {
  try {
    return execSync(`git ${args}`, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function currentBranch(cwd) {
  return git("rev-parse --abbrev-ref HEAD", cwd);
}

function isProtected(ref) {
  const name = ref.replace(/^\+/, "").replace(/^refs\/heads\//, "").replace(/^origin\//, "");
  return PROTECTED.includes(name);
}

// Split a command line into simple commands on ; && || | and newlines,
// then tokenize each one, honoring single and double quotes.
function splitCommands(line) {
  const commands = [];
  let tokens = [];
  let token = "";
  let hasToken = false;
  let quote = null;
  const flushToken = () => {
    if (hasToken) tokens.push(token);
    token = "";
    hasToken = false;
  };
  const flushCommand = () => {
    flushToken();
    if (tokens.length) commands.push(tokens);
    tokens = [];
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else token += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      hasToken = true;
    } else if (c === ";" || c === "\n" || c === "|" || c === "&") {
      flushCommand();
    } else if (/\s/.test(c)) {
      flushToken();
    } else {
      token += c;
      hasToken = true;
    }
  }
  flushCommand();
  return commands;
}

function checkCommand(line, cwd) {
  for (const tokens of splitCommands(line)) {
    const result = checkTokens(tokens, cwd);
    if (result) return result;
  }
  return null;
}

function checkTokens(tokens, cwd) {
  // Drop leading env assignments and wrappers like `& git ...` in PowerShell.
  while (tokens.length && (/^\w+=/.test(tokens[0]) || tokens[0] === "&")) tokens.shift();
  const exe = (tokens[0] || "").replace(/\.exe$/i, "").split(/[\\/]/).pop();

  if (exe === "git") {
    // Strip global options such as -C <path> and -c key=value.
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      if (tokens[i] === "-C" || tokens[i] === "-c") i += 2;
      else i += 1;
    }
    return checkGit(tokens[i], tokens.slice(i + 1), cwd);
  }
  if (exe === "gh") return checkGh(tokens.slice(1));
  return null;
}

function checkGit(sub, args, cwd) {
  const branch = currentBranch(cwd);

  switch (sub) {
    case "merge":
      if (isProtected(branch) && !args.includes("--abort")) {
        return ask(`Merging into protected branch '${branch}' requires the owner's explicit permission.`);
      }
      return null;

    case "commit":
      if (isProtected(branch)) {
        return deny(
          `Commits on '${branch}' are not allowed. Switch to the issue branch (pbi/<issue#>-<slug>) and commit there.`
        );
      }
      return null;

    case "cherry-pick":
    case "revert":
    case "am":
      if (isProtected(branch)) {
        return deny(`'git ${sub}' on protected branch '${branch}' is not allowed. Work on the issue branch.`);
      }
      return null;

    case "push":
      return checkPush(args, branch);

    case "checkout":
    case "switch": {
      const flagIndex = args.findIndex((a) => ["-b", "-B", "-c", "-C", "--create", "--force-create"].includes(a));
      if (flagIndex !== -1) return checkNewBranch(args[flagIndex + 1], cwd);
      return null;
    }

    case "branch": {
      if (args.some((a) => /^-(d|D|-delete)$/.test(a))) {
        const target = args.filter((a) => !a.startsWith("-")).find(isProtected);
        if (target) return deny(`Deleting protected branch '${target}' is not allowed.`);
        return null;
      }
      if (args.some((a) => /^-(m|M|-move|c|C|-copy)$/.test(a))) {
        const names = args.filter((a) => !a.startsWith("-"));
        return checkNewBranch(names[names.length - 1], cwd);
      }
      // `git branch <name> [start]` creates a branch; listing/flags-only calls do not.
      const positional = args.filter((a) => !a.startsWith("-"));
      if (positional.length && !args.some((a) => /^-(a|r|l|v|vv|-list|-show-current|-contains|-merged|-no-merged|u|-set-upstream-to|-unset-upstream)$/.test(a))) {
        return checkNewBranch(positional[0], cwd);
      }
      return null;
    }

    case "worktree": {
      const flagIndex = args.findIndex((a) => a === "-b" || a === "-B");
      if (args[0] === "add" && flagIndex !== -1) return checkNewBranch(args[flagIndex + 1], cwd);
      return null;
    }
  }
  return null;
}

function checkNewBranch(name, cwd) {
  if (!name) return null;
  if (name === "dev" || name === "test") {
    return ask(`Creating the long-lived '${name}' branch is a repository setup step and needs the owner's approval.`);
  }
  const match = ISSUE_BRANCH.exec(name);
  if (!match) {
    return deny(
      `Branch '${name}' does not follow the one-branch-per-issue convention. Name it pbi/<issue#>-<short-slug>, e.g. pbi/8-vegetable-lasagna.`
    );
  }
  const issue = match[1];
  const existing = git(`branch -a --list "pbi/${issue}-*" "origin/pbi/${issue}-*" --format=%(refname:short)`, cwd)
    .split(/\r?\n/)
    .map((b) => b.replace(/^origin\//, ""))
    .filter((b) => b && b !== name);
  if (existing.length) {
    return deny(
      `Issue #${issue} already has a branch (${[...new Set(existing)].join(", ")}). One branch per issue: check out the existing branch instead of creating '${name}'.`
    );
  }
  return null;
}

function checkPush(args, branch) {
  const flags = args.filter((a) => a.startsWith("-"));
  const positional = args.filter((a) => !a.startsWith("-"));
  const force = flags.some((f) => /^(-f|--force|--force-with-lease.*|--force-if-includes)$/.test(f));
  const deleting = flags.some((f) => f === "-d" || f === "--delete");

  if (flags.some((f) => f === "--all" || f === "--mirror" || f === "--branches")) {
    return deny("Pushing all branches at once is not allowed; push only the current issue branch.");
  }

  // positional[0] is the remote, the rest are refspecs.
  const refspecs = positional.slice(1);
  const targets = refspecs.length
    ? refspecs.map((spec) => {
        const parts = spec.split(":");
        return parts.length > 1 ? parts[1] : parts[0].replace(/^HEAD$/, branch);
      })
    : [branch];
  const protectedTarget = targets.find(isProtected);

  if (protectedTarget) {
    if (deleting) return deny(`Deleting protected branch '${protectedTarget}' on the remote is not allowed.`);
    if (force) return deny(`Force-pushing to protected branch '${protectedTarget}' is not allowed.`);
    return ask(`Pushing to protected branch '${protectedTarget}' requires the owner's explicit permission.`);
  }
  return null;
}

function checkGh(args) {
  const [group, action] = args;
  const rest = args.slice(2);

  if (group === "pr" && action === "merge") {
    return ask("Merging a pull request requires the owner's explicit permission. The crew never merges on its own.");
  }

  if (group === "pr" && (action === "create" || action === "edit")) {
    const base = optionValue(rest, ["--base", "-B"]);
    if (action === "create" && base !== "dev") {
      return deny("Pull requests must target dev. Re-run with `--base dev`.");
    }
    if (action === "edit" && base && base !== "dev") {
      return deny("Pull requests must target dev; changing the base elsewhere is not allowed.");
    }
    const head = optionValue(rest, ["--head", "-H"]);
    if (head && !ISSUE_BRANCH.test(head.replace(/^[^:]+:/, ""))) {
      return deny(`PR head '${head}' is not an issue branch (pbi/<issue#>-<slug>).`);
    }
    return null;
  }

  if (group === "api") {
    const joined = args.join(" ");
    if (/\/pulls\/\d+\/merge\b|\/merges\b|mergePullRequest|enablePullRequestAutoMerge/i.test(joined)) {
      return ask("Merging through the GitHub API requires the owner's explicit permission.");
    }
    if (/\/git\/refs\/heads\/(dev|test|main|master)\b/.test(joined) && /-X\s*(PATCH|DELETE|POST)|--method\s*(PATCH|DELETE|POST)/i.test(joined)) {
      return deny("Changing protected branch refs through the GitHub API is not allowed.");
    }
  }
  return null;
}

function optionValue(args, names) {
  for (let i = 0; i < args.length; i++) {
    for (const name of names) {
      if (args[i] === name) return args[i + 1];
      if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
    }
  }
  return undefined;
}

function deny(reason) {
  return { decision: "deny", reason };
}

function ask(reason) {
  return { decision: "ask", reason };
}
