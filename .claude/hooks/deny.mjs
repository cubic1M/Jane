// PreToolUse hook: stops the moves a session must never make. Exit 2 refuses the tool call and
// shows the reason to the session. These are guardrails against a slip, not a wall (a script can
// still do any of this); CI's gates are the real control. Rules tested in src/gates/deny.test.ts,
// src/gates/deny-money-switches.test.ts (the real-money switches' files) and
// src/gates/deny-shell-forms.test.ts (the shell forms a command can sit in).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The modules this hook reads are loaded so that one that doesn't load can't turn it off: a static
// import that fails exits 1, which Claude Code doesn't count as a refusal, so every rule would go at
// once, without a word. Without one, the rule that needs it fails closed (LOCKS, checkPagesTested)
// or, being only a warning, says nothing (driftWarning).
const list = await import("../../.github/scripts/gates/money-switches.mjs").catch(() => null);
const drift = await import("../../scripts/accuracy-drift-core.mjs").catch(() => null);
const e2e = await import("../../scripts/e2e-touched-core.mjs").catch(() => null);

const MAIN = new Set(["main", "master", "refs/heads/main", "refs/heads/master"]);

// Each heredoc's opening line and text. The text is data, never the command's own words; what reads
// it is checked on its own (checkHeredocs).
function splitHeredocs(command) {
  const kept = [];
  const docs = [];
  let open = null;
  for (const line of command.split("\n")) {
    if (open) {
      if (line.replace(/^\t+/, "") === open.end) {
        docs.push({ line: open.line, body: open.body.join("\n") });
        open = null;
      } else open.body.push(line);
      continue;
    }
    kept.push(line);
    const found = /(?<!<)<<-?\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][\w.-]*))/.exec(line);
    if (found) open = { line, end: found[1] ?? found[2] ?? found[3], body: [] };
  }
  if (open) docs.push({ line: open.line, body: open.body.join("\n") });
  return { text: kept.join("\n"), docs };
}

const stripHeredocs = (command) => splitHeredocs(command).text;

// Where the substitution starting at `from` ends: its closing backtick or matching parenthesis.
function substitutionEnd(command, from) {
  if (command[from] === "`") {
    const close = command.indexOf("`", from + 1);
    return close < 0 ? command.length - 1 : close;
  }
  let depth = 0;
  for (let i = from + 1; i < command.length; i += 1) {
    if (command[i] === "(") depth += 1;
    if (command[i] === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return command.length - 1;
}

/** Words of a shell command, split at ; && || | & and newlines, with quoted text kept whole. */
export function parseCommands(input) {
  const command = stripHeredocs(input);
  const commands = [];
  // Substitutions, which run too: each is read as commands of its own.
  const inner = [];
  let words = [];
  let word = "";
  let started = false;
  const endWord = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  // The substitution at `i` is read on its own, and the word it sits in goes on.
  const substitution = (i) => {
    const end = substitutionEnd(command, i);
    inner.push(...parseCommands(command.slice(i + (command[i] === "`" ? 1 : 2), end)));
    word += command.slice(i, end + 1);
    return end;
  };
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      word += command.slice(i + 1, close < 0 ? undefined : close);
      started = true;
      i = close < 0 ? command.length : close;
    } else if (c === '"') {
      started = true;
      for (i += 1; i < command.length && command[i] !== '"'; i += 1) {
        if (command[i] === "\\" && i + 1 < command.length) i += 1;
        else if (command[i] === "`" || (command[i] === "$" && command[i + 1] === "(")) {
          i = substitution(i);
          continue;
        }
        word += command[i];
      }
    } else if (c === "\\" && i + 1 < command.length) {
      if (command[i + 1] !== "\n") word += command[i + 1];
      started = started || command[i + 1] !== "\n";
      i += 1;
    } else if (c === "#" && !started) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i += 1;
    } else if (c === "|" && command[i - 1] === ">") {
      // >| overwrites a file: a redirection, not a pipe.
    } else if (c === ";" || c === "\n" || c === "|" || c === "&" || c === "(" || c === ")") {
      // 2>&1 and >&2 are redirections, not the end of a command.
      if (c === "&" && (command[i - 1] === ">" || command[i + 1] === ">")) {
        word += c;
        started = true;
      } else endCommand();
    } else if (c === "`" || (c === "$" && command[i + 1] === "(")) {
      i = substitution(i);
      started = true;
    } else if (c === ">" || c === "<") {
      endWord();
      words.push(c);
    } else if (c === " " || c === "\t") {
      endWord();
    } else {
      word += c;
      started = true;
    }
  }
  endCommand();
  return [...commands, ...inner];
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(["command", "exec", "nohup", "time", "sudo", "env", "nice", "builtin"]);
const DURATION_WRAPPERS = new Set(["timeout", "gtimeout"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
// Words that open a compound command: what follows them is a command (for x; do rm f; done).
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{"]);
// A wrapper's options that take a value: `env -u NAME cmd` runs cmd, not NAME.
const TAKES_VALUE = {
  env: /^(-u|--unset|-C|--chdir)$/,
  exec: /^-a$/,
  nice: /^(-n|--adjustment)$/,
  sudo: /^-[ugphCDrtTU]$/,
  time: /^(-f|--format|-o|--output)$/,
};
// env -S 'cmd args' runs the words of its value.
const ENV_SPLIT = /^(?:-S|--split-string)(?:=(.*))?$|^-S(.+)$/s;

const isArrow = (word) => word === ">" || word === "<";
// Whether a redirection starts at `i`: an arrow, or the fd before one (2>, &>).
const startsRedirect = (words, i) =>
  isArrow(words[i]) || (/^(\d+|&)$/.test(words[i] ?? "") && isArrow(words[i + 1]));
// Where the redirection starting at `i` ends: past its fd, its arrows (>>, <>) and its target
// (`>& f` has two words).
function redirectEnd(words, i) {
  let j = isArrow(words[i]) ? i : i + 1;
  while (isArrow(words[j])) j += 1;
  if (words[j] === "&") j += 1;
  return j + 1;
}

// A command's words without its redirections (`2>/dev/null`, `> f`, `<<EOF`): its arguments.
function withoutRedirects(words) {
  const kept = [];
  let i = 0;
  while (i < words.length) {
    if (startsRedirect(words, i)) i = redirectEnd(words, i);
    else {
      kept.push(words[i]);
      i += 1;
    }
  }
  return kept;
}

// What a command redirects its output to (">") or reads its input from ("<"), wherever the
// redirection sits. >> and <> write too; <<, <<< and an fd (2>&1, >&-) name no file.
function redirected(words, way) {
  const targets = [];
  for (let i = 0; i < words.length - 1; i += 1) {
    if (words[i] !== way || isArrow(words[i + 1]) || (way === "<" && words[i - 1] === "<"))
      continue;
    let target = words[i + 1];
    if (way === ">" && target === "&") target = words[i + 2] ?? "";
    else if (way === ">" && target.startsWith("&")) {
      if (/^&(\d+|-)$/.test(target)) continue;
      target = target.slice(1);
    }
    if (target) targets.push(target);
  }
  return targets;
}

/**
 * The words of the command itself: past assignments, the keywords that open a compound command,
 * wrappers (with their options and the values those take) and timeouts. A redirection before the
 * command (`> f cmd`, `2>/dev/null git push`) moves after it, where it reads the same.
 */
function realWords(words) {
  let rest = words;
  let wrapper = null;
  const moved = [];
  for (;;) {
    const [first] = rest;
    if (first === undefined) break;
    if (ASSIGNMENT.test(first) || KEYWORDS.has(first)) rest = rest.slice(1);
    else if (startsRedirect(rest, 0)) {
      const end = redirectEnd(rest, 0);
      moved.push(...rest.slice(0, end));
      rest = rest.slice(end);
    } else if (WRAPPERS.has(basename(first))) {
      wrapper = basename(first);
      rest = rest.slice(1);
    } else if (DURATION_WRAPPERS.has(basename(first))) {
      // `timeout 5 git push`: its flags, then how long, then the command.
      rest = rest.slice(1);
      while (rest.length && rest[0].startsWith("-")) {
        rest = rest.slice(/^-[ks]$|^--(kill-after|signal)$/.test(rest[0]) ? 2 : 1);
      }
      rest = rest.slice(1);
      wrapper = null;
    } else if (first.startsWith("-") && rest !== words) {
      const split = wrapper === "env" ? ENV_SPLIT.exec(first) : null;
      if (split) {
        const attached = split[1] ?? split[2];
        const value = attached ?? rest[1] ?? "";
        rest = [
          ...value.split(/\s+/).filter(Boolean),
          ...rest.slice(attached === undefined ? 2 : 1),
        ];
      } else rest = rest.slice(TAKES_VALUE[wrapper]?.test(first) ? 2 : 1);
    } else break;
  }
  return [...rest, ...moved];
}

// A word's spellings once the variables set earlier in the command are filled in ($F, ${F}, $PWD,
// $(pwd)); one this doesn't know stays as written. A for loop's list gives a spelling for each.
const VARIABLE = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)|\$\(\s*pwd\s*\)|`\s*pwd\s*`/g;
function expand(word, vars) {
  let spellings = [word];
  for (const m of word.matchAll(VARIABLE)) {
    const values = vars?.get(m[1] ?? m[2] ?? "PWD");
    if (!values?.length) continue;
    spellings = spellings.flatMap((s) => values.map((v) => s.replace(m[0], () => v))).slice(0, 16);
  }
  return spellings;
}

// Variables a command sets for the words after it: NAME=value (alone, or after export, local,
// declare, readonly or typeset), and a for loop's list.
function remember(raw, vars) {
  let words = raw;
  while (words.length && KEYWORDS.has(words[0])) words = words.slice(1);
  if (["export", "local", "declare", "readonly", "typeset"].includes(words[0])) {
    words = words.slice(1).filter((w) => !w.startsWith("-"));
  }
  if (words[0] === "for" && words[2] === "in" && /^[A-Za-z_]\w*$/.test(words[1] ?? "")) {
    vars.set(
      words[1],
      withoutRedirects(words.slice(3)).flatMap((w) => expand(w, vars)),
    );
    return;
  }
  for (const word of words) {
    const set = /^([A-Za-z_]\w*)=(.*)$/s.exec(word);
    if (!set) break;
    vars.set(set[1], expand(set[2], vars));
  }
}

const home = (path) => (path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path);

function currentBranch(cwd) {
  try {
    return execFileSync("git", ["-C", cwd, "branch", "--show-current"], {
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  } catch {
    return "";
  }
}

const FORCE_ADVICE =
  "Rebase, then push your own branch with --force-with-lease=<branch>:<its remote sha> " +
  "(git ls-remote origin <branch> gives the sha).";

function checkPush(args, cwd, branchOf) {
  const positional = [];
  let forced = false;
  let lease = null;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--force" || a === "--force-if-includes") forced = true;
    else if (a === "--force-with-lease") lease = "bare";
    else if (a.startsWith("--force-with-lease=")) lease = a.includes(":") ? "pinned" : "bare";
    else if (/^-[a-zA-Z]+$/.test(a)) {
      if (a.includes("f")) forced = true;
      if (a.includes("o")) i += 1;
    } else if (a === "--repo" || a === "--receive-pack" || a === "--push-option") i += 1;
    else if (!a.startsWith("-") && a !== ">" && a !== "<" && !/^\d?&?\d?$/.test(a)) {
      positional.push(a);
    } else if (a === ">" || a === "<") i += 1;
  }
  const refspecs = positional.slice(1);
  if (forced || refspecs.some((r) => r.startsWith("+"))) {
    return `force pushes are off. ${FORCE_ADVICE}`;
  }
  if (lease === "bare") {
    return (
      "--force-with-lease without a sha checks a tracking ref any session may have moved " +
      `(all worktrees share one .git). ${FORCE_ADVICE}`
    );
  }
  const targets = refspecs.map((r) => (r.includes(":") ? r.slice(r.indexOf(":") + 1) : r));
  const head = branchOf(cwd);
  const toMain =
    targets.some((t) => MAIN.has(t)) ||
    (MAIN.has(head) && (targets.length === 0 || targets.includes("HEAD")));
  return toMain ? "no pushes to main. Open a pull request from a branch." : null;
}

// A branch that changes a page, pushed before npm run e2e:touched passed on its last commit: a PR
// runs only the @critical specs, so a page change that broke another spec reddened main instead
// (#2161, #2166, 11-20). Steps aside when git can't say (no origin/main, not a repository), and
// refuses when its rule doesn't load, since it can't tell.
function checkPagesTested(cwd) {
  if (!e2e) {
    return (
      "scripts/e2e-touched-core.mjs doesn't load, so this hook can't tell whether the branch " +
      "changes what a page shows. Fix it, then push."
    );
  }
  try {
    const git = (...a) =>
      execFileSync("git", ["-C", cwd, ...a], {
        encoding: "utf8",
        stdio: "pipe",
        timeout: 4000,
      }).trim();
    const base = git("merge-base", "origin/main", "HEAD");
    const changedPaths = git("diff", "--name-only", base, "HEAD").split("\n").filter(Boolean);
    let passedOn = null;
    try {
      passedOn = readFileSync(resolve(cwd, git("rev-parse", "--git-path", e2e.PASS_FILE)), "utf8");
    } catch {
      // No pass yet.
    }
    const pages = e2e.pushNeedsE2e({ changedPaths, head: git("rev-parse", "HEAD"), passedOn });
    if (pages.length === 0) return null;
    const named = pages.slice(0, 3).join(", ") + (pages.length > 3 ? ", …" : "");
    return (
      `this branch changes what pages show (${named}) and npm run e2e:touched hasn't passed on its ` +
      "last commit. Run it (E2E_DATABASE_URL on a scratch database), then push."
    );
  } catch {
    return null;
  }
}

// git's own options before its subcommand, and the folder its paths are read from (-C).
function gitParts(args, cwd, vars) {
  let here = cwd;
  let rest = args;
  while (rest.length && rest[0].startsWith("-")) {
    if (rest[0] === "-C") {
      here = resolve(here, home(expand(rest[1] ?? ".", vars)[0]));
      rest = rest.slice(2);
    } else if (/^(-c|--git-dir|--work-tree|--namespace)$/.test(rest[0])) rest = rest.slice(2);
    else rest = rest.slice(1);
  }
  return { here, sub: rest[0], subArgs: rest.slice(1) };
}

function checkGit(args, cwd, branchOf) {
  const { here, sub, subArgs } = gitParts(args, cwd);
  if (sub !== "push") return null;
  return checkPush(subArgs, here, branchOf) ?? checkPagesTested(here);
}

function checkGh(args) {
  const words = args.filter((a) => a !== ">" && a !== "<");
  const [one, two] = words;
  if (one === "pr" && two === "update-branch") {
    return (
      "gh pr update-branch makes an unattributed commit that blocks merging. " +
      "Rebase or merge origin/main locally and push your own commit."
    );
  }
  if (one === "pr" && two === "merge" && words.includes("--admin")) {
    return "gh pr merge --admin goes around the checks. Let the required checks pass.";
  }
  if (one === "api" && words.some((w) => /\/update-branch\b/.test(w))) {
    return "the update-branch API makes an unattributed commit that blocks merging.";
  }
  if (one === "pr" && two === "review" && words.some((w) => /^(--approve|-a)$/.test(w))) {
    return "only a founder approves a PR. Leave it open and tell a founder what needs it.";
  }
  if (one === "api" && words.some((w) => /\/pulls\/[^/]+\/reviews\b/.test(w))) {
    if (words.some((w) => /APPROVE/.test(w))) {
      return "only a founder approves a PR. Leave it open and tell a founder what needs it.";
    }
  }
  if (one === "pr" && two === "checkout") {
    return (
      "a PR's checkout brings its hooks and test config into this session, which then runs them. " +
      "Read it with gh pr diff, or open it in a session of its own."
    );
  }
  if (
    one === "variable" &&
    (two === "set" || two === "delete") &&
    words.includes("FOUNDER_LOGINS")
  ) {
    return "FOUNDER_LOGINS says who may approve a gate, and only a founder changes it.";
  }
  if (one === "api" && words.some((w) => /\/rulesets\b/.test(w))) {
    const method = words[words.findIndex((w) => w === "-X" || w === "--method") + 1];
    const writes = (words.includes("-X") || words.includes("--method")) && method !== "GET";
    if (writes) return "main's ruleset is the founders' to change.";
  }
  return null;
}

const VERCEL_READS = new Set([
  "logs",
  "ls",
  "list",
  "inspect",
  "whoami",
  "usage",
  "--version",
  "-v",
  "--help",
  "-h",
  "help",
  "project",
  "projects",
  "domains",
  "dns",
  "teams",
  "certs",
  "link",
]);

function checkVercel(args) {
  const words = args.filter((a) => a !== ">" && a !== "<");
  const first = words.find((w) => !w.startsWith("-") || VERCEL_READS.has(w));
  if (first === "env") {
    return words.includes("pull")
      ? "vercel env pull writes production secrets to a file. Read names with vercel env ls."
      : null;
  }
  if (first && VERCEL_READS.has(first)) return null;
  return "no hand deploys: the deploy loop ships main's head (and rolls back). A founder can run this in their own terminal.";
}

// A name with a space in it is words, not one of these files ("config/.env handling").
const isEnvFile = (path) => {
  const name = basename(path);
  return /^\.env/.test(name) && name !== ".env.example" && !/\s/.test(name);
};

const ENV_ADVICE =
  "secrets live in .env files and sessions don't read or write them (.env.example is fine). For a " +
  "local server, pass settings on the command line or use the dev-localdb entry in .claude/launch.json.";

const INTERPRETERS = /^(python[\d.]*|node|nodejs|ruby|perl|bun|deno|tsx)$/;
const ENV_IN_CODE = /['"`]([^'"`]*\/)?\.env(?:\.(?!example\b)[\w.]+)?['"`]/;

// Looking at whether the file is there, without reading it.
const ENV_STAT = new Set(["ls", "stat", "test", "["]);
const TEXT_COMMANDS = new Set(["echo", "printf", "gh"]);

function checkEnvWords(name, args) {
  if (ENV_STAT.has(name)) return null;
  if (name === "git" && args.includes("check-ignore")) return null;
  // These print or send words, not files: only where their output goes can be one.
  const onlyRedirects = TEXT_COMMANDS.has(name) || (name === "git" && args[0] === "commit");
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const redirected = args[i - 1] === ">" || args[i - 1] === "<";
    if (onlyRedirects && !redirected) continue;
    if (isEnvFile(arg) || /^\.env\*/.test(basename(arg))) return `${arg}: ${ENV_ADVICE}`;
    const inline = ENV_IN_CODE.exec(arg);
    if (inline && (SHELLS.has(name) || INTERPRETERS.test(name))) {
      return `${inline[0]}: ${ENV_ADVICE}`;
    }
  }
  return null;
}

// --- The real-money switches' files (spec step 308) ---------------------------------------------
// Each switch's file and their list (.github/scripts/gates/money-switches.mjs): src/config/advice.ts,
// src/config/concierge.ts (locked whole: its other values change rarely) and src/config/real-money.ts.
// A founder changes them. src/config/money-movement.ts, which re-exports REAL_MONEY_MOVEMENT, stays
// open for its tuning. If the list doesn't load, everything under the two folders that hold them is
// locked until a founder fixes it.

const ADVICE_REASON =
  "src/config/advice.ts holds REAL_ACCOUNT_ADVICE, which stays false until a licensed partner is " +
  "connected and counsel signs off. A founder changes this file.";
const LIST_BROKEN =
  "the real-money switches' list (.github/scripts/gates/money-switches.mjs) doesn't load, so this " +
  "hook can't tell which files hold them, and everything under src/config/ and " +
  ".github/scripts/gates/ is locked. A founder fixes it.";
const inWords = (names) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const listed =
  Array.isArray(list?.LOCKED_FILES) && Array.isArray(list?.MONEY_SWITCHES) ? list : null;

function lockedReason(file) {
  if (file === "src/config/advice.ts") return ADVICE_REASON;
  if (file === listed.LIST_FILE) {
    return (
      `${file} lists the real-money switches (${inWords(listed.MONEY_SWITCHES.map((s) => s.name))}) ` +
      "that this hook, CI and src/gates/money-switches.test.ts read. A founder changes this file."
    );
  }
  const names = listed.MONEY_SWITCHES.filter((s) => s.file === file).map((s) => s.name);
  return (
    `${file} holds ${inWords(names)}, off until both founders say so in writing (spec step 308). ` +
    "A founder changes this file."
  );
}

// Names another file has, or is likely to, so a script naming one alone in quotes isn't naming the
// locked file (src/lib/concierge.ts).
const SHARED_NAMES = new Set(["advice.ts", "concierge.ts"]);

// What's locked, as lower-case paths from a checkout's root. `under` locks what's inside it too.
const LOCKS = (
  listed
    ? listed.LOCKED_FILES.map((path) => ({ path: String(path), reason: lockedReason(path) }))
    : [
        { path: "src/config/advice.ts", reason: ADVICE_REASON },
        { path: "src/config", under: true, reason: LIST_BROKEN },
        { path: ".github/scripts/gates", under: true, reason: LIST_BROKEN },
      ]
).map((lock) => {
  const path = lock.path.toLowerCase();
  return {
    ...lock,
    path,
    under: Boolean(lock.under),
    folderAndName: path.split("/").slice(-2).join("/"),
    bare: !lock.under && !SHARED_NAMES.has(basename(path)),
  };
});

// A path as the disk has it: the real path of its deepest folder that's there, then the rest as
// given. A folder linked from elsewhere (ln -s "$PWD/src/config" /tmp/cfg) leads back to the lock.
function onDisk(path) {
  const rest = [];
  for (let head = path; ; head = dirname(head)) {
    try {
      return join(realpathSync(head), ...rest);
    } catch {
      if (dirname(head) === head) return path;
      rest.unshift(basename(head));
    }
  }
}

const spellingsOf = (path) => [...new Set([path, onDisk(path)])];

// The lock a path is, or is inside of. Matched in lower case by its end: a Mac's disk finds
// src/config/Advice.ts at the real file, and any checkout's copy counts.
function lockFor(path) {
  for (const spelling of spellingsOf(path)) {
    const lower = spelling.toLowerCase();
    const lock = LOCKS.find(
      (l) => lower.endsWith(`/${l.path}`) || (l.under && lower.includes(`/${l.path}/`)),
    );
    if (lock) return lock;
  }
  return undefined;
}

// The checkout a folder is in: the nearest folder up from it that holds .git (a worktree's is a
// file), or null.
function checkoutRoot(folder) {
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

// The lock a folder holds: a locked file of the checkout the command runs in, or of the checkout
// the folder is in, is inside it (or, for a locked folder, is it). Not a whole other checkout
// (rm -rf ../old-worktree is cleaning up), and not a folder that only shares a name (/tmp/x/src).
function holdsLock(folder, ctx) {
  for (const spelling of spellingsOf(folder)) {
    const lower = spelling.toLowerCase().replace(/\/+$/, "");
    for (const root of new Set([ctx.root, checkoutRoot(spelling)])) {
      if (!root || (root !== ctx.root && root.toLowerCase() === lower)) continue;
      const lock = LOCKS.find((l) =>
        `${join(root, l.path).toLowerCase()}/`.startsWith(`${lower}/`),
      );
      if (lock) return lock;
    }
  }
  return undefined;
}

const GLOB_CHARS = /[*?[{]/;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A shell glob as a regular expression over a path: * and ? within a name, ** across folders (**/
// may stand for none), [...] and {a,b}.
function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    const close = c === "[" ? glob.indexOf("]", i + 2) : c === "{" ? glob.indexOf("}", i) : -1;
    if (c === "*" && glob[i + 1] === "*") {
      out += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else if (c === "[" && close > 0) {
      out += `[${glob
        .slice(i + 1, close)
        .replace(/^!/, "^")
        .replace(/[\\\]]/g, "\\$&")}]`;
      i = close;
    } else if (c === "{" && close > 0 && glob.slice(i, close).includes(",")) {
      const options = glob.slice(i + 1, close).split(",");
      out += `(?:${options.map((o) => globToRegExp(o).source.slice(1, -1)).join("|")})`;
      i = close;
    } else out += escapeRegExp(c);
  }
  return new RegExp(`^${out}$`);
}

// The lock a glob can reach: a locked file it matches below any folder above where it starts or,
// for a command that takes folders, a folder on the way to a locked file of the checkout it's in.
function lockByGlob(path, folders, ctx) {
  const lower = path.toLowerCase();
  const pattern = globToRegExp(lower);
  const start = lower.slice(0, lower.search(GLOB_CHARS));
  const top = start.slice(0, start.lastIndexOf("/")) || "/";
  for (let base = top; ; base = dirname(base)) {
    const lock = LOCKS.find(
      (l) =>
        pattern.test(join(base, l.path)) || (l.under && start.startsWith(`${join(base, l.path)}/`)),
    );
    if (lock) return lock;
    if (dirname(base) === base) break;
  }
  if (!folders) return undefined;
  for (const root of new Set([ctx.root, checkoutRoot(top)])) {
    if (!root) continue;
    for (const lock of LOCKS) {
      const parts = lock.path.split("/");
      for (let k = 0; k < parts.length; k += 1) {
        if (pattern.test(join(root, ...parts.slice(0, k)).toLowerCase())) return lock;
      }
    }
  }
  return undefined;
}

/**
 * The lock a command's argument reaches, or undefined: a locked file or what's in a locked folder, a
 * glob that matches one and, for a command that takes folders, a folder that holds one. Variables
 * set earlier in the command are filled in first. `ctx` is where it runs: { cwd, vars, root }.
 */
function lockOf(arg, ctx, folders = false) {
  for (const spelling of expand(arg, ctx.vars)) {
    const path = resolve(ctx.cwd, home(spelling));
    const lock =
      lockFor(path) ??
      (GLOB_CHARS.test(spelling) ? lockByGlob(path, folders, ctx) : undefined) ??
      (folders ? holdsLock(path, ctx) : undefined);
    if (lock) return lock;
  }
  return undefined;
}

const reasonOf = (names, ctx, folders = false) => {
  for (const name of names) {
    const lock = lockOf(name, ctx, folders);
    if (lock) return lock.reason;
  }
  return null;
};

// The names a command is given: its words that aren't options, and every word after --.
const operands = (args) => {
  const dash = args.indexOf("--");
  const head = dash < 0 ? args : args.slice(0, dash);
  return [...head.filter((a) => !a.startsWith("-")), ...(dash < 0 ? [] : args.slice(dash + 1))];
};

const isFolder = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

// A script that writes a file: write, writeFileSync, write_text, File.write (not stdout.write, which
// prints), appendFile, copyFile, shutil.copy, cp, rename, os.replace, move, mv, unlink, rm, rmtree,
// remove, truncate, symlink, createWriteStream; or an open() for writing (a mode of w, a, x or r+,
// or perl's >, >> and +<) as open's second argument or a pathlib open's first.
const WRITES_A_FILE = new RegExp(
  [
    String.raw`(?<!(?:stdout|stderr|buffer)\.)\bwrite\w*`,
    String.raw`\b(?:appendFile\w*|copy\w*|cp(?:Sync)?|rename\w*|move|mv|unlink\w*|rm\w*|remove(?:Sync)?|truncate\w*|symlink\w*|createWriteStream)\b`,
    String.raw`\bos\.replace\b`,
    String.raw`\bopen\w*\s*\(?(?:[^;\n]*?,)?\s*(?:mode\s*=\s*)?["'](?:\+?>|\+<|(?:[wax]|r\+)[bt+]*["'])`,
  ].join("|"),
);
// A path in quotes, without spaces. Not in backticks: markdown's `src/config/advice.ts` in a file's
// words names nothing.
const QUOTED = /(["'])([^"'\s]+)\1/g;

/**
 * Why a script that writes a file must not run, or null: it names a locked file in quotes by its
 * folder and name in any case ('src/config/advice.ts', "../config/Advice.ts"), from one of the
 * folders it may run in ('real-money.ts' after cd src/config), or by a name no other file has
 * ('real-money.ts', 'money-switches.mjs').
 */
function writesLockedInline(code, dirs) {
  if (!WRITES_A_FILE.test(code)) return null;
  for (const m of code.matchAll(QUOTED)) {
    // perl's two-argument open puts its mode before the name: open(F, ">src/config/advice.ts").
    const named = m[2].replace(/^\+?[<>]{1,2}/, "");
    const lower = named.toLowerCase();
    const lock =
      LOCKS.find(
        (l) =>
          lower === l.folderAndName ||
          lower.endsWith(`/${l.folderAndName}`) ||
          (l.bare && lower === basename(l.path)),
      ) ?? dirs.map((dir) => lockFor(resolve(dir, home(named)))).find(Boolean);
    if (lock) return lock.reason;
  }
  return null;
}

// sed -i, perl -pi (-0pi too, but not -Mstrict), ruby -pi and gawk -i inplace edit what they're
// given.
function editsInPlace(name, args) {
  if (name === "sed" || name === "gsed") {
    return args.some((a) => /^-[a-zA-Z0-9]*i|^--in-place/.test(a));
  }
  if (name === "perl" || name === "ruby") {
    return args.some((a) => /^-(?![MmIxdDCeEVrK])[a-zA-Z0-9]*i/.test(a));
  }
  if (name === "awk" || name === "gawk") {
    return args.some(
      (a, i) =>
        /^(-iinplace|--include=inplace)$/.test(a) ||
        (/^(-i|--include)$/.test(a) && args[i + 1] === "inplace"),
    );
  }
  return false;
}

// cp, install, mv and ln write their destination: -t's folder, or their last name and, when that's
// a folder, each source's name inside it. mv also takes what it's given away, and ln (and cp -l or
// -s) gives it a second name a match by path wouldn't see.
const COPIERS = new Set(["cp", "install", "mv", "ln"]);
function copyWrites(name, args, ctx) {
  const valued = name === "install" ? "tSmog" : "tS";
  let dest = null;
  let into = false;
  let asIs = false;
  let recursive = name === "mv";
  let links = name === "ln";
  const names = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--") {
      names.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const flag = eq < 0 ? a : a.slice(0, eq);
      const value = eq < 0 ? undefined : a.slice(eq + 1);
      if (flag === "--target-directory") {
        dest = value ?? args[i + 1] ?? null;
        if (value === undefined) i += 1;
        into = true;
      } else if (flag === "--no-target-directory") asIs = true;
      else if (flag === "--recursive" || flag === "--archive") recursive = true;
      else if (flag === "--link" || flag === "--symbolic-link") links = true;
      else if (value === undefined && /^--(suffix|mode|owner|group)$/.test(flag)) i += 1;
    } else if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j += 1) {
        const f = a[j];
        if (f === "T") asIs = true;
        else if ("rRa".includes(f)) recursive = true;
        else if (name === "cp" && (f === "l" || f === "s")) links = true;
        if (valued.includes(f)) {
          const value = a.slice(j + 1) || args[i + 1];
          if (!a.slice(j + 1)) i += 1;
          if (f === "t") {
            dest = value ?? null;
            into = true;
          }
          break;
        }
      }
    } else names.push(a);
  }
  if (!into && names.length > 1) dest = names.pop();
  else if (!into && name === "ln" && names.length === 1) {
    dest = ".";
    into = true;
  }
  if (dest === null) return null;
  const first = resolve(ctx.cwd, home(expand(dest, ctx.vars)[0]));
  const folder = into || (!asIs && (dest.endsWith("/") || isFolder(first)));
  const targets = folder ? names.map((source) => join(dest, basename(source))) : [dest];
  const written = reasonOf(targets, ctx, recursive);
  if (written || !(name === "mv" || links)) return written;
  // A link's target may be written from the link's own folder.
  const linkFolder = { ...ctx, cwd: folder ? first : dirname(first) };
  return reasonOf(names, ctx, true) ?? (links ? reasonOf(names, linkFolder, true) : null);
}

// A file's text, for a patch this hook reads before it runs; null when it isn't there or is large.
function readText(file, cwd) {
  try {
    const path = resolve(cwd, home(file));
    return statSync(path).size > 5_000_000 ? null : readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

// The lock a patch changes, from the names on its ---, +++, diff --git, rename and copy lines.
const PATCH_NAMES = /^(?:---|\+\+\+|diff --git|rename (?:from|to)|copy (?:from|to))[ \t]+(.+)$/gm;
function patchLock(text, cwd) {
  for (const m of (text ?? "").matchAll(PATCH_NAMES)) {
    for (const name of m[1].split(/\s+/)) {
      const lock = lockFor(resolve(cwd, name.replace(/^"|"$/g, "")));
      if (lock) return lock;
    }
  }
  return undefined;
}

const patchesWrite = (files, cwd) => {
  for (const file of files) {
    const lock = patchLock(readText(file, cwd), cwd);
    if (lock) return lock.reason;
  }
  return null;
};

// patch writes the file it's given first (or -o's), and reads its patch from -i, a < redirection or
// its second name: a patch that names a locked file is refused too.
function patchWrites(args, raw, ctx) {
  const names = [];
  const outputs = [];
  const inputs = redirected(raw, "<");
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "-o" || a === "--output") {
      outputs.push(args[i + 1] ?? "");
      i += 1;
    } else if (a === "-i" || a === "--input") {
      inputs.push(args[i + 1] ?? "");
      i += 1;
    } else if (a.startsWith("--input=")) inputs.push(a.slice(8));
    else if (a.startsWith("--output=")) outputs.push(a.slice(9));
    else if (/^-i./.test(a)) inputs.push(a.slice(2));
    else if (/^-o./.test(a)) outputs.push(a.slice(2));
    else if (/^-[pdDBrYzFg]$/.test(a)) i += 1;
    else if (!a.startsWith("-")) names.push(a);
  }
  if (names.length > 1) inputs.push(names[1]);
  return (
    reasonOf(outputs.length ? outputs : names.slice(0, 1), ctx) ?? patchesWrite(inputs, ctx.cwd)
  );
}

// The folders git may change with what's locked inside: any for rm and mv; for checkout and
// restore, only from another revision, since `git checkout -- .` and `git restore .` go back to
// the index.
function gitFolders(sub, args) {
  if (sub === "rm" || sub === "mv") return operands(args);
  if (sub === "restore") {
    let source = false;
    const paths = [];
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (a === "-s" || a === "--source") {
        source = true;
        i += 1;
      } else if (/^(-s.|--source=)/.test(a)) source = true;
      else if (a === "--") {
        paths.push(...args.slice(i + 1));
        break;
      } else if (!a.startsWith("-")) paths.push(a);
    }
    return source ? paths : [];
  }
  if (sub === "checkout") {
    const dash = args.indexOf("--");
    const before = (dash < 0 ? args : args.slice(0, dash)).filter((a) => !a.startsWith("-"));
    if (dash >= 0) return before.length ? args.slice(dash + 1) : [];
    return before.length > 1 ? before.slice(1) : [];
  }
  return [];
}

// git's writers. checkout, restore, rm, mv and checkout-index may not name a locked file; checkout
// and restore from another revision, rm and mv may not name a folder that holds one; apply and am
// may not apply a patch that changes one. Paths are read from git's -C folder.
const GIT_WRITERS = new Set(["checkout", "restore", "rm", "mv", "checkout-index"]);
function gitWrites(args, raw, ctx) {
  const { here, sub, subArgs } = gitParts(args, ctx.cwd, ctx.vars);
  const at = { ...ctx, cwd: here, root: checkoutRoot(here) };
  if (sub === "apply" || sub === "am") {
    return patchesWrite([...operands(subArgs), ...redirected(raw, "<")], here);
  }
  if (!GIT_WRITERS.has(sub)) return null;
  return reasonOf(operands(subArgs), at) ?? reasonOf(gitFolders(sub, subArgs), at, true);
}

// sort -o FILE (and --output=FILE): where sort writes.
function sortOutputs(args) {
  const outputs = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "-o" || a === "--output") {
      outputs.push(args[i + 1] ?? "");
      i += 1;
    } else if (a.startsWith("--output=")) outputs.push(a.slice(9));
    else if (/^-o./.test(a)) outputs.push(a.slice(2));
  }
  return outputs;
}

/** Why a command must not run because of what it writes, or null. */
function checkLockedWords(raw, words, ctx) {
  // A redirection, wherever it sits: `> f`, `exec >f`, `cmd >| f`, `cmd >& f`.
  const redirect = reasonOf(redirected(raw, ">"), ctx);
  if (redirect || !words.length) return redirect;
  const name = basename(words[0]);
  const args = withoutRedirects(words.slice(1));
  if (name === "git") return gitWrites(args, raw, ctx);
  if (name === "patch") return patchWrites(args, raw, ctx);
  if (COPIERS.has(name)) return copyWrites(name, args, ctx);
  if (name === "rsync") {
    // Into a folder that holds a locked file, it may overwrite one or (--delete) remove it.
    const names = operands(args);
    return names.length > 1 ? reasonOf(names.slice(-1), ctx, true) : null;
  }
  if (name === "dd") {
    const written = args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3));
    return reasonOf(written, ctx);
  }
  if (name === "sort") return reasonOf(sortOutputs(args), ctx);
  if (name === "rm") return reasonOf(operands(args), ctx, true);
  if (name === "chmod") {
    return reasonOf(
      operands(args),
      ctx,
      args.some((a) => /^-[a-zA-Z]*R|^--recursive$/.test(a)),
    );
  }
  if (["tee", "truncate", "sponge"].includes(name) || editsInPlace(name, args)) {
    return reasonOf(operands(args), ctx);
  }
  if (INTERPRETERS.test(name)) {
    for (const code of args.flatMap((a) => expand(a, ctx.vars))) {
      const reason = writesLockedInline(code, [ctx.cwd]);
      if (reason) return reason;
    }
  }
  return null;
}

// --- Reading a whole command ------------------------------------------------------------------------

const SHELL_C = /^-[a-z]*c[a-z]*$/;

// A shell reads commands from its input unless it's given -c or a script file (-s keeps reading).
const readsCommands = (args) =>
  !args.some((a) => SHELL_C.test(a)) &&
  (operands(args).length === 0 || args.some((a) => /^-[a-z]*s[a-z]*$/.test(a)));

/**
 * A heredoc's text, by what reads it: the command its << belongs to, or one it's piped into on that
 * line. A shell runs it as commands, an interpreter as a script, and git apply, git am and patch
 * apply it. `dirs` are the folders the command may have been in.
 */
function checkHeredocs(command, dirs, branchOf, depth) {
  for (const { line, body } of splitHeredocs(command).docs) {
    const commands = parseCommands(line)
      .map(realWords)
      .filter((w) => w.length);
    const at = commands.findIndex((w) => w.some((x, i) => x === "<" && w[i + 1] === "<"));
    for (const words of at < 0 ? [] : commands.slice(at)) {
      const name = basename(words[0]);
      const args = withoutRedirects(words.slice(1));
      if (SHELLS.has(name) && depth < 3 && readsCommands(args)) {
        for (const dir of dirs) {
          const inner = checkBash(body, dir, branchOf, depth + 1);
          if (inner) return inner;
        }
      }
      if (INTERPRETERS.test(name)) {
        const reason = writesLockedInline(body, dirs);
        if (reason) return reason;
        const env = ENV_IN_CODE.exec(body);
        if (env) return `${env[0]}: ${ENV_ADVICE}`;
      }
      const applies = name === "git" && /^(apply|am)$/.test(gitParts(args, "/").sub ?? "");
      if (name === "patch" || applies) {
        for (const dir of dirs) {
          const lock = patchLock(body, dir);
          if (lock) return lock.reason;
        }
      }
    }
  }
  return null;
}

/** Why a Bash command must not run, or null. `branchOf` reads a folder's branch (a test passes its own). */
export function checkBash(command, cwd, branchOf = currentBranch, depth = 0) {
  let here = cwd;
  const dirs = [cwd];
  const pushed = [];
  // Variables the command sets, for the words after them: a path in one is still that path.
  const vars = new Map([["PWD", [cwd]]]);
  for (const raw of parseCommands(command)) {
    remember(raw, vars);
    const words = realWords(raw);
    if (!words.length) continue;
    const name = basename(words[0]);
    const args = words.slice(1);
    if ((name === "cd" || name === "pushd") && args[0] && !args[0].startsWith("-")) {
      if (name === "pushd") pushed.push(here);
      here = resolve(here, home(expand(args[0], vars)[0]));
      dirs.push(here);
      vars.set("PWD", [here]);
      continue;
    }
    if (name === "popd") {
      here = pushed.pop() ?? here;
      vars.set("PWD", [here]);
      continue;
    }
    if (SHELLS.has(name) && depth < 3) {
      const at = args.findIndex((a) => SHELL_C.test(a));
      const script = at < 0 ? undefined : args.slice(at + 1).find((a) => !a.startsWith("-"));
      if (script) {
        const inner = checkBash(script, here, branchOf, depth + 1);
        if (inner) return inner;
      }
    }
    if (name === "eval" && depth < 3) {
      const inner = checkBash(args.join(" "), here, branchOf, depth + 1);
      if (inner) return inner;
    }
    let reason = null;
    if (name === "git") reason = checkGit(args, here, branchOf);
    else if (name === "gh") reason = checkGh(args);
    else if (name === "vercel") reason = checkVercel(args);
    else if (name === "npx" || name === "bunx") {
      const inner = args.filter((a) => !a.startsWith("-"));
      if (basename(inner[0] ?? "") === "vercel") reason = checkVercel(inner.slice(1));
    } else if (name === "npm" && args[0] === "exec") {
      const inner = args.slice(1).filter((a) => !a.startsWith("-"));
      if (basename(inner[0] ?? "") === "vercel") reason = checkVercel(inner.slice(1));
    }
    reason ??= checkEnvWords(name, args);
    reason ??= checkLockedWords(raw, words, { cwd: here, vars, root: checkoutRoot(here) });
    if (reason) return reason;
  }
  return checkHeredocs(command, dirs, branchOf, depth);
}

// A push of a branch that changes what the accuracy scoreboards read, before npm run
// accuracy:drift ran on its last commit, or after it found a fall: a warning, never a refusal (the
// founder made the baselines a flag, 11-06). Null when there's nothing to say, git can't say or its
// rule doesn't load.
function driftWarning(cwd) {
  if (!drift) return null;
  try {
    const git = (...a) =>
      execFileSync("git", ["-C", cwd, ...a], {
        encoding: "utf8",
        stdio: "pipe",
        timeout: 4000,
      }).trim();
    const base = git("merge-base", "origin/main", "HEAD");
    const changedPaths = git("diff", "--name-only", base, "HEAD").split("\n").filter(Boolean);
    let record = null;
    try {
      record = readFileSync(resolve(cwd, git("rev-parse", "--git-path", drift.DRIFT_FILE)), "utf8");
    } catch {
      // Not run yet.
    }
    return drift.pushDriftWarning({ changedPaths, head: git("rev-parse", "HEAD"), record });
  } catch {
    return null;
  }
}

/** A warning to show before this tool call runs, which doesn't stop it, or null. */
export function warnToolCall(call) {
  const { tool_name: tool, tool_input: input = {}, cwd = process.cwd() } = call;
  if (tool !== "Bash") return null;
  const command = stripHeredocs(input.command ?? "");
  const push = /(?:^|[\s;&|(])git\s+(?:-C\s+(\S+)\s+)?push\b/.exec(command);
  return push ? driftWarning(push[1] ? resolve(cwd, push[1]) : cwd) : null;
}

/** Why this tool call must not run, or null. */
export function checkToolCall(call, branchOf) {
  const { tool_name: tool, tool_input: input = {}, cwd = process.cwd() } = call;
  if (tool === "Bash") return checkBash(input.command ?? "", cwd, branchOf);
  const path = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof path !== "string") return null;
  if (isEnvFile(path)) return `${path}: ${ENV_ADVICE}`;
  const writes =
    tool === "Write" || tool === "Edit" || tool === "MultiEdit" || tool === "NotebookEdit";
  return writes ? (lockFor(resolve(cwd, home(path)))?.reason ?? null) : null;
}

// Run as a script, not imported by a test. Claude Code may run it by a path through a symlinked
// folder (/tmp is one on a Mac), which Node resolves for import.meta.url but not for argv.
const runAsScript = (() => {
  try {
    return (
      Boolean(process.argv[1]) &&
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
})();

if (runAsScript) {
  let reason = null;
  let warning = null;
  try {
    const call = JSON.parse(readFileSync(0, "utf8"));
    reason = checkToolCall(call);
    if (!reason) warning = warnToolCall(call);
  } catch {
    // A hook that can't read its input steps aside rather than stopping a session's work.
  }
  if (reason) {
    process.stderr.write(`Refused by .claude/hooks/deny.mjs: ${reason}\n`);
    process.exit(2);
  }
  if (warning) {
    // Shown, and the push goes on.
    const text = `Warning from .claude/hooks/deny.mjs: ${warning}`;
    process.stdout.write(
      `${JSON.stringify({
        systemMessage: text,
        hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: text },
      })}\n`,
    );
  }
}
