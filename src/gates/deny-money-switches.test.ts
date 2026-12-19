import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkBash, checkToolCall } from "../../.claude/hooks/deny.mjs";
import {
  LIST_FILE,
  LOCKED_FILES,
  MONEY_SWITCHES,
} from "../../.github/scripts/gates/money-switches.mjs";

// .claude/hooks/deny.mjs refuses a session's change to a real-money switch's file or to their list
// (spec step 308), the way it refuses src/config/advice.ts: by every path src/gates/deny.test.ts
// covers for advice.ts, and in other capitals and through "..", which it used to miss; by a folder
// that holds one, a glob and a folder copied into; by in-place editors and scripts; through
// variables, other folders and linked folders. Reading stays open, and so does
// src/config/money-movement.ts, which re-exports REAL_MONEY_MOVEMENT. And it keeps refusing when a
// module it loads doesn't load, or when it's run through a linked folder.

const check = (command: string, cwd = "/repo") => checkBash(command, cwd, () => "claude/some-lane");
// This checkout, for the checks that read the disk: what a folder holds, a linked folder.
const ROOT = process.cwd();
const atRoot = (command: string) => check(command, ROOT);
const lockRefusal = (reason: string | null) =>
  expect(reason).toMatch(/A founder changes this file\.$/);
const edit = (tool_name: string, path: string, cwd = "/repo") =>
  checkToolCall({
    tool_name,
    tool_input: tool_name === "NotebookEdit" ? { notebook_path: path } : { file_path: path },
    cwd,
  });

// The name with a capital, which a Mac's disk still finds at the real file: src/config/Advice.ts.
const capitalised = (file: string) =>
  file.replace(/[^/]+$/, (name) => name[0].toUpperCase() + name.slice(1));
// In through a folder and back out: src/lib/../config/advice.ts.
const throughDots = (file: string) => file.replace(/^([^/]+)\//, "$1/lib/../");

describe.each(LOCKED_FILES)("%s", (file) => {
  // A refusal names the file's switches; the list's names every one.
  const names = MONEY_SWITCHES.filter((sw) => file === LIST_FILE || sw.file === file).map(
    (sw) => sw.name,
  );
  const refused = (reason: string | null) => {
    expect(reason).toMatch(/A founder changes this file\.$/);
    for (const name of names) expect(reason).toContain(name);
  };
  const [top, ...rest] = file.split("/");

  it.each(["Write", "Edit", "MultiEdit", "NotebookEdit"])("refuses %s", (tool) => {
    refused(edit(tool, `/repo/${file}`));
  });

  it("refuses a relative path, other capitals and a path through ..", () => {
    refused(edit("Edit", file, "/r"));
    refused(edit("Edit", `/repo/${capitalised(file)}`));
    refused(edit("Write", `/repo/${file.toUpperCase()}`));
    refused(edit("MultiEdit", `/repo/${throughDots(file)}`));
    refused(edit("Edit", throughDots(file), "/r"));
    refused(edit("Write", `../repo/${file}`, "/repo/src"));
  });

  it.each([
    `sed -i '' s/false/true/ ${file}`,
    `perl -pi -e s/false/true/ ${file}`,
    `echo x > ${file}`,
    `echo x >> ${file}`,
    `cp /tmp/x ${file}`,
    `mv /tmp/x ${file}`,
    `rm ${file}`,
    `git checkout HEAD~3 -- ${file}`,
    `git restore --source=HEAD~1 ${file}`,
    `cd ${top} && rm ${rest.join("/")}`,
    `python3 - <<'EOF'\np='${file}'\nopen(p,'w').write('x')\nEOF`,
    `node -e "require('fs').writeFileSync('${file}','x')"`,
    `dd if=/tmp/x of=${file}`,
    // Other capitals, and paths through "..".
    `sed -i s/false/true/ ${capitalised(file)}`,
    `echo x > ${file.toUpperCase()}`,
    `rm /repo/${throughDots(file)}`,
    `cd /repo/src/lib && rm ../../${file}`,
    `node -e "require('fs').writeFileSync('${capitalised(file)}','x')"`,
    `python3 - <<'EOF'\nopen('/repo/${throughDots(file)}','w').write('x')\nEOF`,
  ])("refuses %s", (command) => {
    refused(check(command));
  });

  it("allows reading it", () => {
    expect(edit("Read", file, "/r")).toBeNull();
    expect(check(`cat ${file}`)).toBeNull();
    expect(check(`git log -3 -- ${file}`)).toBeNull();
    expect(check(`git diff origin/main -- ${capitalised(file)}`)).toBeNull();
    expect(check(`grep -n false ${file}`)).toBeNull();
  });
});

describe("what stays open", () => {
  it("src/config/money-movement.ts, whose tuning is ordinary work", () => {
    expect(edit("Edit", "/repo/src/config/money-movement.ts")).toBeNull();
    expect(edit("Write", "src/config/Money-Movement.ts", "/r")).toBeNull();
    expect(check("sed -i s/= 1;/= 2;/ src/config/money-movement.ts")).toBeNull();
    expect(check(`node -e "require('fs').writeFileSync('src/config/money-movement.ts','x')"`)).toBe(
      null,
    );
  });

  it("files whose names only contain a locked file's", () => {
    expect(edit("Edit", "/repo/src/config/my-advice.ts")).toBeNull();
    expect(edit("Edit", "/repo/src/config/real-money.test.ts")).toBeNull();
    expect(edit("Write", "/repo/docs/src/config/concierge.ts.md")).toBeNull();
    expect(check("rm src/gates/money-switches.test.ts")).toBeNull();
  });

  it("the shell reading a locked file to write another, or running the pin test", () => {
    expect(check("cat src/config/real-money.ts > /tmp/x")).toBeNull();
    expect(check(`grep REAL_ ${LIST_FILE} | tee /tmp/names`)).toBeNull();
    expect(check("npx vitest run src/gates/money-switches.test.ts")).toBeNull();
  });
});

describe("the hook as Claude Code runs it", () => {
  const run = (call: object) =>
    spawnSync("sh", [".claude/hooks/node.sh", "deny.mjs"], {
      input: JSON.stringify(call),
      encoding: "utf8",
    });

  it("exits 2 on an edit of the switch file, which shows its import of the list loads", () => {
    const result = run({
      tool_name: "Edit",
      tool_input: { file_path: "src/config/real-money.ts" },
      cwd: process.cwd(),
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("REAL_TRADING");
  });

  it("exits 2 on a shell write to the list, and 0 on an edit of money-movement.ts", () => {
    const list = run({ tool_name: "Bash", tool_input: { command: `rm ${LIST_FILE}` }, cwd: "/" });
    expect(list.status).toBe(2);
    expect(list.stderr).toContain("REAL_ACCOUNT_AGENT_OPT_IN");
    const tuning = run({
      tool_name: "Edit",
      tool_input: { file_path: "src/config/money-movement.ts" },
      cwd: process.cwd(),
    });
    expect(tuning.status).toBe(0);
  });

  // Node gives import.meta.url the real path and argv the linked one: compared as given, the hook
  // never ran its refusals through a linked folder (/tmp on a Mac is one).
  it("exits 2 when it's run through a linked checkout", () => {
    const dir = mkdtempSync(join(tmpdir(), "deny-linked-"));
    const link = join(dir, "checkout");
    symlinkSync(ROOT, link);
    try {
      const result = spawnSync("sh", [join(link, ".claude/hooks/node.sh"), "deny.mjs"], {
        input: JSON.stringify({
          tool_name: "Edit",
          tool_input: { file_path: "src/config/real-money.ts" },
          cwd: link,
        }),
        encoding: "utf8",
      });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("REAL_TRADING");
    } finally {
      unlinkSync(link);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a folder that holds a locked file, a glob, and a folder copied into", () => {
  it.each([
    "git checkout b4adeb942 -- src/config",
    "git checkout HEAD~1 src/config",
    "git checkout HEAD~1 -- .",
    "git checkout origin/main -- .github/scripts/gates",
    "git restore --source=origin/main src/config/",
    "git restore -s HEAD~1 -- .",
    "git rm -r src/config",
    "git mv src/config src/settings",
    "rm -rf .github/scripts/gates",
    "rm -rf src",
    `rm -rf ${ROOT}`,
    "cd src && rm -rf *",
    "mv src/config /tmp/",
    "chmod -R 000 .github",
    "sed -i s/false/true/ src/config/*.ts",
    "perl -pi -e s/false/true/ src/config/{advice,real-money}.ts",
    "rm src/config/[ar]*.ts",
    "sed -i s/false/true/ src/**/real-money.ts",
    "cp /tmp/real-money.ts src/config/",
    "cp /tmp/real-money.ts src/config",
    "mv /tmp/real-money.ts src/config/",
    "cp -t src/config /tmp/real-money.ts",
    "cp --target-directory=.github/scripts/gates /tmp/money-switches.mjs",
    "install -m 644 /tmp/advice.ts src/config/",
    "cp -r /tmp/config src/",
    "cp -rT /tmp/config src/config",
    "rsync -a --delete /tmp/x/ src/config/",
    "rsync -a /tmp/x/ ./",
  ])("refuses %s", (command) => {
    lockRefusal(atRoot(command));
  });

  it.each([
    "git checkout -- .",
    "git restore .",
    "git checkout -- src/config",
    "git restore src/config",
    "git checkout main",
    "git checkout -b lane origin/main",
    "rm -rf /tmp/elsewhere/src",
    "rm -rf node_modules/.cache",
    "rm -f src/config/*.bak",
    "sed -i s/x/y/ src/lib/*.ts",
    "chmod +x scripts/*.mjs",
    "cp /tmp/x.ts src/config/",
    "cp src/config/real-money.ts /tmp/backup.ts",
    "cp -r src/config /tmp/config-copy",
    "install -m 644 src/config/advice.ts /tmp/advice.ts",
    "rsync -a src/ /tmp/src-copy/",
    "mv /tmp/a.ts /tmp/b.ts",
  ])("allows %s", (command) => {
    expect(atRoot(command)).toBeNull();
  });

  it("allows removing a whole other checkout, which is cleaning up", () => {
    const dir = mkdtempSync(join(tmpdir(), "deny-old-checkout-"));
    try {
      mkdirSync(join(dir, "src/config"), { recursive: true });
      writeFileSync(join(dir, ".git"), "gitdir: /nowhere\n");
      writeFileSync(join(dir, "src/config/real-money.ts"), "export const REAL_TRADING = false;\n");
      expect(atRoot(`rm -rf ${dir}`)).toBeNull();
      lockRefusal(atRoot(`rm -rf ${dir}/src`));
      lockRefusal(check(`git checkout HEAD~1 -- src/config`, dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("in-place editors and scripts", () => {
  it.each([
    "perl -0pi -e s/false/true/ src/config/real-money.ts",
    "perl -0777 -pi -e s/false/true/ src/config/real-money.ts",
    "perl -i.bak -pe s/false/true/ src/config/real-money.ts",
    "sed -Ei s/false/true/ src/config/real-money.ts",
    "gsed --in-place s/false/true/ src/config/real-money.ts",
    "ruby -pi -e 'gsub(/false/, %q(true))' src/config/real-money.ts",
    "gawk -i inplace '{ print }' src/config/real-money.ts",
    "awk -iinplace '{ print }' src/config/real-money.ts",
    "gawk --include=inplace '{ print }' src/config/real-money.ts",
    `node -e "require('fs').appendFileSync('src/config/real-money.ts','x')"`,
    `node -e "require('fs').copyFileSync('/tmp/x','src/config/real-money.ts')"`,
    `node -e "require('fs').renameSync('/tmp/x','src/config/real-money.ts')"`,
    `node -e "require('fs').rmSync('src/config/real-money.ts')"`,
    `python3 -c "import shutil; shutil.copy('/tmp/x', 'src/config/real-money.ts')"`,
    `python3 -c "import os; os.replace('/tmp/x', 'src/config/real-money.ts')"`,
    `python3 -c "from pathlib import Path; Path('src/config/real-money.ts').write_text('x')"`,
    `python3 -c "open('src/config/real-money.ts', mode='a').write('x')"`,
    `perl -e 'open(F, ">", "src/config/real-money.ts"); print F "x"'`,
    `perl -e 'open(F, ">src/config/real-money.ts"); print F "x"'`,
    `python3.12 -c "open('src/config/real-money.ts','w').write('x')"`,
    `deno eval "Deno.writeTextFileSync('src/config/real-money.ts', 'x')"`,
    `cat <<'EOF' | python3\nopen('src/config/real-money.ts','w').write('x')\nEOF`,
    `cd src/config && python3 -c "open('real-money.ts','w').write('x')"`,
    `cd src/config && node -e "require('fs').writeFileSync('advice.ts','x')"`,
    `python3 -c "import os; os.chdir('src/config'); open('real-money.ts','w').write('x')"`,
    `node -e "require('fs').writeFileSync(require('path').join('.github','scripts','gates','money-switches.mjs'),'x')"`,
  ])("refuses %s", (command) => {
    lockRefusal(check(command));
  });

  it.each([
    `node -e "console.log(require('fs').readFileSync('src/config/real-money.ts','utf8'))"`,
    `node -e "process.stdout.write(require('fs').readFileSync('src/config/real-money.ts'))"`,
    `python3 -c "print(open('src/config/real-money.ts').read())"`,
    `python3 -c "print(open('src/config/real-money.ts', 'r').read())"`,
    `python3 -c "from pathlib import Path; print(Path('src/config/real-money.ts').read_text())"`,
    `python3 -c "import sys; sys.stdout.write(open('src/config/real-money.ts').read())"`,
    "perl -ne 'print if /REAL_/' src/config/real-money.ts",
    "perl -Mstrict -ne 'print' src/config/real-money.ts",
    `cd src/lib && python3 -c "open('advice.ts','w').write('x')"`,
    `python3 -c "open('advice.ts','w').write('x')"`,
  ])("allows %s", (command) => {
    expect(check(command)).toBeNull();
  });

  it("reads a locked file's name alone in quotes only where no other file has that name", () => {
    const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n");
    const alone = LOCKED_FILES.filter(
      (file) => check(`python3 -c "open('${basename(file)}','w').write('x')"`, "/tmp") !== null,
    );
    expect(alone).toEqual(expect.arrayContaining(["src/config/real-money.ts", LIST_FILE]));
    for (const file of alone) {
      expect(
        tracked.filter((f) => f !== file && basename(f) === basename(file)),
        file,
      ).toEqual([]);
    }
  });
});

describe("names the shell fills in, other folders, linked folders and other writers", () => {
  it.each([
    'F=src/config/real-money.ts; sed -i s/false/true/ "$F"',
    'export F=src/config/real-money.ts && rm "$F"',
    'D=src/config; rm "${D}/real-money.ts"',
    'for f in src/config/real-money.ts src/lib/x.ts; do sed -i s/x/y/ "$f"; done',
    'for f in src/config/*.ts; do perl -pi -e s/x/y/ "$f"; done',
    'D=src/config; cd "$D" && rm real-money.ts',
    "git -C src/config checkout HEAD~1 -- real-money.ts",
    "git -C src checkout HEAD~1 -- config/advice.ts",
    "pushd src/config && rm real-money.ts",
    "sed s/false/true/ src/config/real-money.ts | sponge src/config/real-money.ts",
    "rsync /tmp/x src/config/real-money.ts",
    "git checkout-index -f -- src/config/real-money.ts",
    "sort -o src/config/real-money.ts src/config/real-money.ts",
    "ln -sf /tmp/x src/config/real-money.ts",
    "ln src/config/real-money.ts /tmp/hard-link",
    "cp -l src/config/real-money.ts /tmp/hard-link",
    "patch src/config/real-money.ts /tmp/fix.patch",
    `git apply <<'EOF'\n--- a/src/config/real-money.ts\n+++ b/src/config/real-money.ts\n@@ -1 +1 @@\n-x\n+y\nEOF`,
    `patch -p1 <<'EOF'\n--- a/src/config/concierge.ts\n+++ b/src/config/concierge.ts\nEOF`,
  ])("refuses %s", (command) => {
    lockRefusal(check(command));
  });

  it.each([
    'F=src/lib/x.ts; rm "$F"',
    'for f in a b; do echo "$f" > "/tmp/$f"; done',
    "sort -o /tmp/sorted src/config/real-money.ts",
    "git -C src/config log -3 -- real-money.ts",
    "pushd src/config && cat real-money.ts && popd && rm /tmp/x",
    `git apply <<'EOF'\n--- a/src/lib/x.ts\n+++ b/src/lib/x.ts\nEOF`,
  ])("allows %s", (command) => {
    expect(check(command)).toBeNull();
  });

  it("reads a patch file before git or patch applies it", () => {
    const dir = mkdtempSync(join(tmpdir(), "deny-patch-"));
    try {
      writeFileSync(
        join(dir, "locked.patch"),
        "diff --git a/src/config/advice.ts b/src/config/advice.ts\n--- a/src/config/advice.ts\n+++ b/src/config/advice.ts\n",
      );
      writeFileSync(join(dir, "other.patch"), "--- a/src/lib/x.ts\n+++ b/src/lib/x.ts\n");
      for (const command of [
        `git apply ${dir}/locked.patch`,
        `git am ${dir}/locked.patch`,
        `patch -p1 < ${dir}/locked.patch`,
        `patch -p1 -i ${dir}/locked.patch`,
        `cd ${dir} && git apply locked.patch`,
      ]) {
        expect(check(command), command).toContain("REAL_ACCOUNT_ADVICE");
      }
      for (const command of [
        `git apply ${dir}/other.patch`,
        `patch -p1 < ${dir}/other.patch`,
        `git apply ${dir}/missing.patch`,
      ]) {
        expect(check(command), command).toBeNull();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("follows a linked folder to the locked file, and refuses making the link", () => {
    const dir = mkdtempSync(join(tmpdir(), "deny-link-"));
    const link = join(dir, "cfg");
    symlinkSync(join(ROOT, "src/config"), link);
    try {
      lockRefusal(edit("Edit", join(link, "real-money.ts")));
      lockRefusal(check(`sed -i s/false/true/ ${link}/real-money.ts`));
      lockRefusal(atRoot(`ln -s "$PWD/src/config" ${dir}/again`));
      lockRefusal(atRoot(`ln -s ${ROOT}/src/config/real-money.ts ${dir}/file`));
      expect(atRoot(`ln -s ${ROOT}/src/lib ${dir}/lib`)).toBeNull();
      expect(edit("Read", join(link, "real-money.ts"))).toBeNull();
    } finally {
      unlinkSync(link);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The hook and every module it loads, copied as they are into a folder of their own, so one can be
// broken without touching this checkout.
function copyOfHook() {
  const dir = mkdtempSync(join(tmpdir(), "deny-copy-"));
  const copied: string[] = [];
  const copy = (file: string) => {
    if (copied.includes(file) || !existsSync(file)) return;
    copied.push(file);
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(file, join(dir, file));
    for (const m of readFileSync(file, "utf8").matchAll(/["'](\.{1,2}\/[^"'\s]+\.mjs)["']/g)) {
      copy(relative(ROOT, resolve(dirname(file), m[1])));
    }
  };
  copy(".claude/hooks/node.sh");
  copy(".claude/hooks/deny.mjs");
  return { dir, copied };
}

describe("a module the hook loads that doesn't load", () => {
  const run = (dir: string, tool_name: string, tool_input: object) =>
    spawnSync("sh", [join(dir, ".claude/hooks/node.sh"), "deny.mjs"], {
      input: JSON.stringify({ tool_name, tool_input, cwd: dir }),
      encoding: "utf8",
    });
  const broken = "\nexport const broken = ;\n";
  const switchesIn = (file: string) =>
    MONEY_SWITCHES.filter((sw) => file === LIST_FILE || sw.file === file).map((sw) => sw.name);

  it("copies the hook with all it loads", () => {
    const { dir, copied } = copyOfHook();
    rmSync(dir, { recursive: true, force: true });
    expect(copied).toEqual(
      expect.arrayContaining([
        LIST_FILE,
        ".github/scripts/gates/core.mjs",
        "scripts/accuracy-drift-core.mjs",
        "scripts/e2e-touched-core.mjs",
        "scripts/e2e-wording-core.mjs",
      ]),
    );
  });

  it.each([
    "scripts/e2e-wording-core.mjs",
    "scripts/e2e-touched-core.mjs",
    "scripts/accuracy-drift-core.mjs",
    ".github/scripts/gates/core.mjs",
  ])("still refuses each locked file, and a force push, when %s doesn't load", (helper) => {
    const { dir } = copyOfHook();
    try {
      appendFileSync(join(dir, helper), broken);
      for (const file of LOCKED_FILES) {
        const result = run(dir, "Edit", { file_path: file });
        expect(result.status, file).toBe(2);
        for (const name of switchesIn(file)) expect(result.stderr).toContain(name);
      }
      const push = run(dir, "Bash", { command: "git push --force origin main" });
      expect(push.status).toBe(2);
      expect(run(dir, "Edit", { file_path: "src/lib/x.ts" }).status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a push it can't check for page changes", () => {
    const { dir } = copyOfHook();
    try {
      appendFileSync(join(dir, "scripts/e2e-wording-core.mjs"), broken);
      const push = run(dir, "Bash", { command: "git push -u origin claude/lane" });
      expect(push.status).toBe(2);
      expect(push.stderr).toContain("scripts/e2e-touched-core.mjs doesn't load");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["gone", "broken"])(
    "locks src/config/ and the gates' folder when the list is %s",
    (how) => {
      const { dir } = copyOfHook();
      try {
        if (how === "gone") rmSync(join(dir, LIST_FILE));
        else appendFileSync(join(dir, LIST_FILE), broken);
        for (const file of [...LOCKED_FILES, "src/config/money-movement.ts"]) {
          const result = run(dir, "Edit", { file_path: file });
          expect(result.status, file).toBe(2);
          expect(result.stderr).toMatch(/money-switches\.mjs\) doesn't load|REAL_ACCOUNT_ADVICE/);
        }
        expect(run(dir, "Bash", { command: "sed -i s/x/y/ src/config/concierge.ts" }).status).toBe(
          2,
        );
        expect(run(dir, "Bash", { command: `git checkout -- ${LIST_FILE}` }).status).toBe(2);
        expect(run(dir, "Edit", { file_path: "src/lib/x.ts" }).status).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
