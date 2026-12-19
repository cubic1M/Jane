// The real-money switches (spec step 308): the one list that .claude/hooks/deny.mjs, CI's gates
// (core.mjs) and the pin test (src/gates/money-switches.test.ts) all read, and the reading they
// share. A real-money switch keeps real money, a real order, a real account or a real person's
// personalized recommendation off until both founders say so in writing, after what each switch's
// own comment names (a signed partner, counsel, Cameron's words).
//
// No imports, ever, so the hook can always load it: a hook that can't load this list locks
// everything under src/config/ and .github/scripts/gates/ until a founder fixes it. A founder
// changes this file, and a switch a later step needs is added by Cameron, here and in its file.
// Real-money switch names start REAL_ (HUMAN_REVIEW_READY keeps its old name and is listed by name),
// a sandbox switch's name doesn't, and every switch is a code constant, never an env var. A guard
// against a slip, not a wall: the hook stops a session's edit, and CI's flag and the pin test are
// what a founder reads.

export const LIST_FILE = ".github/scripts/gates/money-switches.mjs";

/**
 * Every real-money switch: its name (OWNER.key for a key of an object), the file that declares it,
 * and its value when off, as that file writes it.
 */
export const MONEY_SWITCHES = [
  { name: "REAL_MONEY_MOVEMENT", file: "src/config/real-money.ts", off: "false" },
  { name: "REAL_TRADING", file: "src/config/real-money.ts", off: "false" },
  { name: "REAL_CONNECTORS", file: "src/config/real-money.ts", off: "[]" },
  { name: "HUMAN_REVIEW_READY", file: "src/config/real-money.ts", off: "false" },
  { name: "REAL_ACCOUNT_AGENT_OPT_IN", file: "src/config/real-money.ts", off: "false" },
  { name: "REAL_ACCOUNT_ADVICE", file: "src/config/advice.ts", off: "false" },
  { name: "CONCIERGE_ACTIONS.realAccounts", file: "src/config/concierge.ts", off: "false" },
];

/**
 * Names that look like a switch and aren't one, where they are, and why. A realAccounts parameter or
 * local goes by the function it's in.
 */
export const LOOK_ALIKES = [
  {
    name: "REAL_STEP_CENTS",
    file: "src/config/net-worth-scale.ts",
    why: "the smallest move the net worth chart counts as one ($1): a scale, not money",
  },
  {
    name: "REAL_SOURCE",
    file: "src/config/funds.ts",
    why: "words saying where a real fund's published expense ratio comes from",
  },
  {
    name: "REAL_FUND_FACTS",
    file: "src/config/funds.ts",
    why: "published facts about real funds, shown on real accounts",
  },
  {
    name: "REAL_WORDS",
    file: "src/lib/jane-agent/intents.ts",
    why: "real words one letter from a chat keyword, never read as a typo for it",
  },
  {
    name: "TAX_FORM_MAPPING.realAccounts",
    file: "src/config/prefill-flags.ts",
    why:
      "whether a real account's tax sheet shows form lines: it moves no money (whether to lock it " +
      "like advice.ts, since it waits for a lawyer, is Cameron's call)",
  },
  {
    name: "PREFILL_SHEET.realAccounts",
    file: "src/config/prefill-flags.ts",
    why: "whether a real person sees the fill sheet: it moves no money",
  },
  {
    name: "monthlyNetWorth.realAccounts",
    file: "src/insights/net-worth.ts",
    why: "a parameter: the accounts whose snapshots make the net worth line",
  },
  {
    name: "computeBetaMetrics.realAccounts",
    file: "src/lib/beta-metrics.ts",
    why: "a local: the real people's accounts the beta numbers count",
  },
];

/** The files a session may not change (deny.mjs) and CI flags: each switch's file, and this list. */
export const LOCKED_FILES = [...new Set(MONEY_SWITCHES.map((s) => s.file)), LIST_FILE];

/** A file the scans read as code. */
export const isCodeFile = (file) => /\.[cm]?[jt]sx?$/.test(file);

/** Test code, which the scans leave alone: a test may mock a switch on or set an env var. */
export const isTestCode = (file) =>
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) ||
  /(^|\/)(__mocks__|__fixtures__|__snapshots__)\//.test(file) ||
  /^(src\/test-setup|e2e)\//.test(file);

// --- Reading code -------------------------------------------------------------------------------

const WORD = /[\w$]/;
// After one of these a "/" starts a regex, as it does after an operator; after any other word, a
// number or a closing bracket it divides.
const BEFORE_REGEX = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

/**
 * A file's text two ways, each as long as the text, with its line breaks where they were: `code`
 * with the comments blanked out, and `bare` with the insides of strings, templates and regexes
 * blanked too. Scans read code, not comments: a comment in src/lib/jane-agent/decision.ts breaks
 * "REAL_ACCOUNT_ADVICE" across two lines.
 */
export function splitCode(text) {
  const code = text.split("");
  const bare = text.split("");
  const blank = (list, from, to) => {
    for (let k = from; k < to && k < list.length; k += 1) {
      if (list[k] !== "\n" && list[k] !== "\r") list[k] = " ";
    }
  };
  const braces = []; // for each `${` we're inside: how many { are open in it
  let template = false;
  let divides = false; // whether a "/" here divides rather than starting a regex
  let last = ""; // the last character of code that wasn't a space
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (template) {
      const from = i;
      while (i < text.length && text[i] !== "`" && !(text[i] === "$" && text[i + 1] === "{")) {
        i += text[i] === "\\" ? 2 : 1;
      }
      blank(bare, from, i);
      if (i >= text.length) break;
      template = false;
      if (text[i] === "`") {
        divides = true;
        i += 1;
      } else {
        braces.push(0);
        divides = false;
        i += 2;
      }
      continue;
    }
    if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      const close = text[i + 1] === "/" ? text.indexOf("\n", i) : text.indexOf("*/", i + 2);
      const end = close < 0 ? text.length : text[i + 1] === "/" ? close : close + 2;
      blank(code, i, end);
      blank(bare, i, end);
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      blank(bare, i + 1, j);
      i = text[j] === c ? j + 1 : j;
      divides = true;
      last = c;
      continue;
    }
    if (c === "`") {
      template = true;
      i += 1;
      continue;
    }
    // "</" closes a JSX tag. A regex runs to its closing slash outside a [class], on one line.
    if (c === "/" && !divides && last !== "<") {
      let j = i + 1;
      let inClass = false;
      while (j < text.length && text[j] !== "\n" && (inClass || text[j] !== "/")) {
        if (text[j] === "\\" && text[j + 1] !== "\n") j += 1;
        else if (text[j] === "[") inClass = true;
        else if (text[j] === "]") inClass = false;
        j += 1;
      }
      if (text[j] === "/") {
        blank(bare, i + 1, j);
        i = j + 1;
        while (i < text.length && WORD.test(text[i])) i += 1;
        divides = true;
        last = "/";
        continue;
      }
    }
    if (WORD.test(c)) {
      let j = i + 1;
      while (j < text.length && WORD.test(text[j])) j += 1;
      divides = !BEFORE_REGEX.has(text.slice(i, j));
      last = text[j - 1];
      i = j;
      continue;
    }
    if (c === "{" && braces.length) braces[braces.length - 1] += 1;
    if (c === "}" && braces.length) {
      if (braces[braces.length - 1] === 0) {
        braces.pop();
        template = true;
        i += 1;
        continue;
      }
      braces[braces.length - 1] -= 1;
    }
    if (!/\s/.test(c)) {
      divides = c === ")" || c === "]" || c === "}";
      last = c;
    }
    i += 1;
  }
  return { code: code.join(""), bare: bare.join("") };
}

const OPENS = "([{";
const CLOSES = ")]}";

// Where the first character at or after `i` that isn't a space is.
function nextAt(text, i) {
  let j = i;
  while (j < text.length && /\s/.test(text[j])) j += 1;
  return j;
}

// The first character at or after `i` that isn't a space, or "".
const nextChar = (text, i) => text[nextAt(text, i)] ?? "";

// The last character before `i` that isn't a space, or "".
function charBefore(text, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(text[j])) j -= 1;
  return j >= 0 ? text[j] : "";
}

// Where the bracket opened at `i` closes, or the end of the text.
function closing(bare, i) {
  let depth = 0;
  for (let j = i; j < bare.length; j += 1) {
    if (OPENS.includes(bare[j])) depth += 1;
    else if (CLOSES.includes(bare[j])) {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return bare.length;
}

// A declaration's value, after its "=" (past a type, where < and > are brackets too), and where the
// declaration ends: the ";" or "," after it. `start` is -1 when it has no value.
function initializer(bare, from) {
  let depth = 0;
  let i = from;
  for (; i < bare.length; i += 1) {
    const c = bare[i];
    if (OPENS.includes(c) || c === "<") depth += 1;
    else if (CLOSES.includes(c) || (c === ">" && bare[i - 1] !== "=")) depth -= 1;
    if (depth < 0 || (depth === 0 && (c === ";" || c === ","))) return { start: -1, end: i };
    if (depth === 0 && c === "=" && bare[i + 1] !== "=" && bare[i + 1] !== ">") break;
  }
  if (i >= bare.length) return { start: -1, end: i };
  const start = i + 1;
  depth = 0;
  for (i = start; i < bare.length; i += 1) {
    const c = bare[i];
    if (OPENS.includes(c)) depth += 1;
    else if (CLOSES.includes(c)) depth -= 1;
    if (depth < 0 || (depth === 0 && (c === ";" || c === ","))) break;
  }
  return { start, end: i };
}

// The end of a function's, class's or interface's body: the braces after its parameters that no
// type goes on from ({ … }[] and Promise<{ … }> are types).
function bodyEnd(bare, from) {
  let depth = 0;
  for (let i = from; i < bare.length; i += 1) {
    const c = bare[i];
    if (c === "(" || c === "[") depth += 1;
    else if (c === ")" || c === "]") depth -= 1;
    else if (c === ";" && depth === 0) return i;
    else if (c === "{") {
      const close = closing(bare, i);
      const next = nextChar(bare, close + 1);
      if (depth === 0 && (next === "" || !"[|&>,){".includes(next))) return close + 1;
      i = close;
    }
  }
  return bare.length;
}

const escaped = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Each declaration of `name`: its kind, where it is, and a const's, let's or var's value.
function declarations(bare, name) {
  const pattern = new RegExp(
    `(?<![\\w$.])(const|let|var|function\\*?|class|enum)\\s+${escaped(name)}(?![\\w$])`,
    "g",
  );
  return [...bare.matchAll(pattern)].map((m) => {
    const kind = m[1].replace(/\*/g, "");
    const variable = kind === "const" || kind === "let" || kind === "var";
    return { kind, at: m.index, value: variable ? initializer(bare, m.index + m[0].length) : null };
  });
}

// Where each named declaration starts and ends, so a realAccounts in it can be named for it.
function declarationSpans(bare) {
  const pattern =
    /(?<![\w$.])(const|let|var|type|function\*?|class|interface)\s+([A-Za-z_$][\w$]*)/g;
  return [...bare.matchAll(pattern)].map((m) => {
    const from = m.index + m[0].length;
    const statement = /^(const|let|var|type)$/.test(m[1]);
    const end = statement ? initializer(bare, from).end : bodyEnd(bare, from);
    return { name: m[2], start: m.index, end };
  });
}

// Each realAccounts that code declares (an object's key, quoted or not, a parameter or a local),
// named for the declaration it's in: CONCIERGE_ACTIONS.realAccounts, monthlyNetWorth.realAccounts.
// A read (x.realAccounts, x["realAccounts"], a ternary's branch) declares nothing.
function realAccountsKeys(code, bare) {
  const spans = declarationSpans(bare).filter((s) => s.name !== "realAccounts");
  const found = [];
  for (const m of code.matchAll(/(?<![\w$])realAccounts(?![\w$])/g)) {
    const at = m.index;
    const end = at + m[0].length;
    let declared;
    if (bare.slice(at, end) !== m[0]) {
      // Inside a string: only "realAccounts" itself, as a key.
      const quote = code[at - 1];
      declared =
        (quote === '"' || quote === "'") &&
        code[end] === quote &&
        nextChar(code, end + 1) === ":" &&
        "{,".includes(charBefore(code, at - 1) || ".");
    } else {
      const before = charBefore(code, at) || ";";
      const next = code.slice(nextAt(code, end), nextAt(code, end) + 2);
      const local = /(?<![\w$])(const|let|var)\s+$/.test(code.slice(Math.max(0, at - 12), at));
      // A key or a typed parameter ({ realAccounts: …, (realAccounts?: …), or one with a default.
      const typed = (/^:[^:]?$/.test(next) || next === "?:") && "{,(".includes(before);
      const defaulted = /^=[^=>]?$/.test(next) && "(,".includes(before);
      declared = local || typed || defaulted;
    }
    if (!declared) continue;
    const owner = spans
      .filter((s) => s.start <= at && at < s.end)
      .reduce((inner, s) => (inner && inner.start > s.start ? inner : s), null);
    found.push({ name: owner ? `${owner.name}.realAccounts` : "realAccounts", at });
  }
  return found;
}

// Reads of a REAL_ env var, NEXT_PUBLIC_REAL_X (a value the browser reads) included:
// process.env.REAL_X, env?.REAL_X, import.meta.env.REAL_X, env["REAL_X"], env.get("REAL_X"),
// getEnv("REAL_X"), { REAL_X } = process.env or import.meta.env, and the same through another name
// for either (const e = process.env; e.REAL_X).
const ENV_NAME = String.raw`((?:[A-Z0-9]+_)*REAL_[\w$]*)`;
const QUOTE = "[\"'`]";
const envAt = (env) => [
  new RegExp(String.raw`${env}\s*(?:\?\.|\.)\s*${ENV_NAME}`, "g"),
  new RegExp(String.raw`${env}\s*(?:\?\.)?\s*\[\s*${QUOTE}${ENV_NAME}${QUOTE}`, "g"),
];
const ENV_READS = [
  ...envAt(String.raw`\benv`),
  new RegExp(
    String.raw`(?:\benv\s*\.\s*get|[\w$]*[eE]nv[\w$]*)\s*\(\s*${QUOTE}${ENV_NAME}${QUOTE}`,
    "g",
  ),
];
const destructuredFrom = (env) => new RegExp(String.raw`\{([^{}]*)\}\s*=\s*${env}(?![\w$])`, "g");
const ENV_ITSELF = String.raw`(?:process\s*\.\s*|import\s*\.\s*meta\s*\.\s*)?env`;
const ENV_ALIAS = new RegExp(
  String.raw`(?<![\w$.])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:process|import\s*\.\s*meta)\s*\.\s*env(?![\w$])`,
  "g",
);
const ENV_NAMES_IN = /(?<![\w$])(?:[A-Z0-9]+_)*REAL_[\w$]*/g;

function envReads(code, bare) {
  const inCode = (at) => bare[at] === code[at];
  const aliases = [...code.matchAll(ENV_ALIAS)].filter((m) => inCode(m.index)).map((m) => m[1]);
  const named = aliases.map((alias) => String.raw`(?<![\w$.])${escaped(alias)}`);
  const found = [];
  for (const pattern of [...ENV_READS, ...named.flatMap(envAt)]) {
    for (const m of code.matchAll(pattern)) {
      if (inCode(m.index)) found.push({ name: m[1], at: m.index });
    }
  }
  for (const pattern of [ENV_ITSELF, ...named].map(destructuredFrom)) {
    for (const m of code.matchAll(pattern)) {
      if (!inCode(m.index)) continue;
      for (const name of m[1].match(ENV_NAMES_IN) ?? []) found.push({ name, at: m.index });
    }
  }
  // A read found two ways (through an alias named env) counts once.
  return [...new Map(found.map((f) => [`${f.name}@${f.at}`, f])).values()];
}

// After a switch's name: a cast in brackets ((X as any)), then a member and an assignment, or a call
// that changes it. The cast's type stays in its statement: import { X as y } names no change.
const CHANGED_AFTER = new RegExp(
  String.raw`^(?:\s+as\s+[^)\n;{}=]*)?\s*\)?\s*(?:(?:\.\s*[\w$]+|\[[^\]]*\])+\s*` +
    String.raw`(?:[-+*/%&|^]|\*\*|<<|>>>?|\|\||&&|\?\?)?=(?![=>])` +
    String.raw`|\.\s*(?:push|unshift|splice|pop|shift|fill|sort|reverse|copyWithin)\s*\()`,
);
const CHANGED_BY_CALL = new RegExp(
  String.raw`\b(?:Object\s*\.\s*(?:assign|definePropert(?:y|ies)|setPrototypeOf)|` +
    String.raw`Reflect\s*\.\s*(?:set|defineProperty))\s*\(\s*\(?\s*(?:[\w$]+\s*\.\s*)?$`,
);
const IN_A_TYPE = /\btypeof\s+(?:[\w$]+\s*\.\s*)?$/;

/**
 * Where code changes a switch from outside its file, which its declaration can't show: another
 * value given its name (export { on as REAL_MONEY_MOVEMENT }), an assignment through it
 * ((CONCIERGE_ACTIONS as any).realAccounts = true), a call that changes it
 * ((REAL_CONNECTORS as string[]).push("alpaca")), and Object.assign and its kin on it, through a
 * namespace too (c.CONCIERGE_ACTIONS). Read on code with its strings blanked, around each place the
 * name is: one regex sweeping the whole file is slow on the long runs of space that comments leave.
 */
function changesFromOutside(bare, owner) {
  const found = [];
  for (const m of bare.matchAll(new RegExp(String.raw`\bas\s+${escaped(owner)}(?![\w$])`, "g"))) {
    found.push(m.index);
  }
  for (const m of bare.matchAll(
    new RegExp(String.raw`(?<![\w$])${escaped(owner)}(?![\w$])`, "g"),
  )) {
    const before = bare.slice(Math.max(0, m.index - 80), m.index);
    const after = bare.slice(m.index + owner.length, m.index + owner.length + 400);
    if (IN_A_TYPE.test(before)) continue;
    if (CHANGED_AFTER.test(after) || CHANGED_BY_CALL.test(before)) found.push(m.index);
  }
  return found;
}

const lineAt = (text, at) => text.slice(0, at).split("\n").length;

// Words a file must hold before it's worth reading closely.
const NEEDLES = ["REAL_", "realAccounts", ...MONEY_SWITCHES.map((s) => s.name.split(".")[0])];

// --- What the hook, CI and the pin test ask --------------------------------------------------------

/**
 * What a file says a switch is: "off" when each declaration of it holds its off value, "missing"
 * when the file doesn't declare it (gone, or moved), and "on" for anything else, a value this can't
 * read included.
 */
export function readSwitch(text, sw) {
  if (typeof text !== "string") return { state: "missing", value: null };
  const { code, bare } = splitCode(text);
  const [owner, key] = sw.name.split(".");
  const found = declarations(bare, owner);
  if (found.length === 0) return { state: "missing", value: null };
  const written = (value) => value.replace(/\s+as\s+const\s*$/, "").replace(/\s+/g, "");
  for (const d of found) {
    if (d.kind !== "const" || d.value.start < 0)
      return { state: "on", value: `${d.kind} ${owner}` };
    const value = code.slice(d.value.start, d.value.end).trim();
    if (!key) {
      if (written(value) !== sw.off) return { state: "on", value };
      continue;
    }
    const entry = keyEntry(code, bare, d.value, key);
    if (entry.state) return entry;
    if (written(entry.value) !== sw.off) return { state: "on", value: entry.value };
  }
  return { state: "off", value: sw.off };
}

// The value an object literal gives `key`: { value }, or { state } when the object doesn't say.
function keyEntry(code, bare, range, key) {
  let open = range.start;
  while (open < range.end && /\s/.test(bare[open])) open += 1;
  const whole = code.slice(range.start, range.end).trim();
  if (bare[open] !== "{") return { state: "on", value: whole };
  const close = closing(bare, open);
  // Its entries, split at the commas between them.
  const entries = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open + 1; i < close; i += 1) {
    if (OPENS.includes(bare[i])) depth += 1;
    else if (CLOSES.includes(bare[i])) depth -= 1;
    else if (bare[i] === "," && depth === 0) {
      entries.push([from, i]);
      from = i + 1;
    }
  }
  entries.push([from, close]);
  // A spread or a computed key after the key (or with no key at all) may set it, unread.
  let unread = false;
  let value = null;
  for (const [start, end] of entries) {
    const entry = code.slice(start, end).trim();
    if (entry.startsWith("...") || entry.startsWith("[")) {
      unread = true;
      continue;
    }
    const colon = bare.indexOf(":", start);
    const named = colon >= 0 && colon < end ? code.slice(start, colon) : entry;
    if (named.trim().replace(/^(["'])(.*)\1$/, "$2") !== key) continue;
    // Written twice, or without a value ({ realAccounts } is a variable): this can't read it.
    if (value !== null || named === entry) return { state: "on", value: whole };
    value = code.slice(colon + 1, end).trim();
    unread = false;
  }
  if (unread) return { state: "on", value: whole };
  return value === null ? { state: "missing", value: null } : { value };
}

/** Whether a file's code declares a switch (for a key of an object, the object). */
export function declaresSwitch(text, sw) {
  if (typeof text !== "string") return false;
  return declarations(splitCode(text).bare, sw.name.split(".")[0]).length > 0;
}

// A REAL_ name in code. "REAL_" alone, as in n.startsWith("REAL_"), names nothing.
const REAL_NAME = /(?<![\w$])REAL_[\w$]+/g;

/** The REAL_ names and realAccounts keys a file's code holds, comments aside. */
export function namesIn(text) {
  const { code, bare } = splitCode(text);
  const names = [...code.matchAll(REAL_NAME)].map((m) => m[0]);
  return [...new Set([...names, ...realAccountsKeys(code, bare).map((k) => k.name)])];
}

/**
 * What a file's code holds that the list doesn't allow, comments aside: a REAL_ name neither list
 * names, a realAccounts key that isn't one of this file's switches or look-alikes, and, outside a
 * listed switch's own file, a declaration of it or a change to it (another value given its name,
 * an assignment or a call that changes it).
 */
export function unlistedIn(file, text) {
  if (!NEEDLES.some((needle) => text.includes(needle))) return [];
  const { code, bare } = splitCode(text);
  const listed = [...MONEY_SWITCHES, ...LOOK_ALIKES];
  const names = new Set(listed.map((s) => s.name));
  const here = new Set(listed.filter((s) => s.file === file).map((s) => s.name));
  const found = [];
  const add = (name, at, what) => found.push({ name, line: lineAt(text, at), what });
  for (const m of code.matchAll(REAL_NAME)) {
    if (!names.has(m[0])) add(m[0], m.index, "is in neither list of switches and look-alikes");
  }
  for (const key of realAccountsKeys(code, bare)) {
    if (!here.has(key.name)) add(key.name, key.at, "is in neither list for this file");
  }
  for (const sw of MONEY_SWITCHES) {
    if (sw.file === file) continue;
    const owner = sw.name.split(".")[0];
    for (const d of declarations(bare, owner))
      add(owner, d.at, `is declared here, not in ${sw.file}`);
    for (const at of changesFromOutside(bare, owner)) {
      add(owner, at, `is changed or renamed here, outside ${sw.file}`);
    }
  }
  return found;
}

/** Each REAL_ env var a file's code reads, comments aside: switches are never env vars. */
export function envReadsIn(text) {
  if (!text.includes("REAL_")) return [];
  const { code, bare } = splitCode(text);
  return envReads(code, bare)
    .sort((a, b) => a.at - b.at)
    .map(({ name, at }) => ({ name, line: lineAt(text, at) }));
}
