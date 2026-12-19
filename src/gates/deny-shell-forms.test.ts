import { describe, expect, it } from "vitest";
import { checkBash, parseCommands } from "../../.claude/hooks/deny.mjs";

// Shell forms that put a command where .claude/hooks/deny.mjs didn't look (spec step 308's review):
// a redirection before the command, >| and >&, compound commands, a wrapper's options and the values
// they take, an unquoted substitution, a heredoc a shell reads, and -c in a cluster. Each is read
// for every rule, so a write to a real-money switch's file and a force push to main are both
// refused, and the same forms doing ordinary work stay open.

const check = (command: string) => checkBash(command, "/repo", () => "claude/some-lane");
const LOCKED = "src/config/real-money.ts";
const PUSH = "git push --force origin main";

describe("reading a shell command", () => {
  it("keeps >| as a redirection, not a pipe", () => {
    expect(parseCommands("echo x >| f")).toEqual([["echo", "x", ">", "f"]]);
  });

  it("keeps an unquoted substitution in its word, and reads its command on its own", () => {
    expect(parseCommands("rm $(pwd)/f done")).toEqual([["rm", "$(pwd)/f", "done"], ["pwd"]]);
    expect(parseCommands("rm `pwd`/f")).toEqual([["rm", "`pwd`/f"], ["pwd"]]);
  });
});

describe("a write to a locked file", () => {
  it.each([
    `> ${LOCKED}`,
    `> ${LOCKED} printf x`,
    `exec >${LOCKED}`,
    `2>/dev/null > ${LOCKED} echo x`,
    `echo x >| ${LOCKED}`,
    `echo x >& ${LOCKED}`,
    `echo x &>${LOCKED}`,
    `for b in x; do sed -i s/false/true/ ${LOCKED}; done`,
    `if true; then rm ${LOCKED}; fi`,
    `while true; do rm ${LOCKED}; done`,
    `{ rm ${LOCKED}; }`,
    `! rm ${LOCKED}`,
    `f() { rm ${LOCKED}; }`,
    `env -u ANTHROPIC_API_KEY sed -i s/false/true/ ${LOCKED}`,
    `env -u ANTHROPIC_API_KEY node -e "require('fs').writeFileSync('${LOCKED}','x')"`,
    `env -i -C /repo sed -i s/false/true/ ${LOCKED}`,
    `env -S 'sed -i s/false/true/ ${LOCKED}'`,
    `sudo -u root rm ${LOCKED}`,
    `nice -n 5 rm ${LOCKED}`,
    `sed -i s/false/true/ $(git rev-parse --show-toplevel)/${LOCKED}`,
    `sed -i s/false/true/ \`git rev-parse --show-toplevel\`/${LOCKED}`,
    `bash <<'EOF'\nrm ${LOCKED}\nEOF`,
    `sh -s <<EOF\nrm ${LOCKED}\nEOF`,
    `cat <<'EOF' | bash\nrm ${LOCKED}\nEOF`,
    `bash -ce 'rm ${LOCKED}'`,
    `bash -lc 'rm ${LOCKED}'`,
    `sh -euc "rm ${LOCKED}"`,
  ])("refuses %s", (command) => {
    expect(check(command)).toMatch(/REAL_TRADING.*A founder changes this file\.$/);
  });
});

describe("a force push to main", () => {
  it.each([
    `> /tmp/log ${PUSH}`,
    `2>/dev/null ${PUSH}`,
    `for b in x; do ${PUSH}; done`,
    `if true; then ${PUSH}; fi`,
    `{ ${PUSH}; }`,
    `! ${PUSH}`,
    `env -u ANTHROPIC_API_KEY ${PUSH}`,
    `nice -n 5 ${PUSH}`,
    `exec -a x ${PUSH}`,
    `sudo -u root ${PUSH}`,
    `env -S '${PUSH}'`,
    `bash <<'EOF'\n${PUSH}\nEOF`,
    `cat <<'EOF' | sh\n${PUSH}\nEOF`,
    `bash -ce '${PUSH}'`,
  ])("refuses %s", (command) => {
    expect(check(command)).toContain("force pushes are off");
  });
});

describe("the same forms doing ordinary work", () => {
  it.each([
    "env -u ANTHROPIC_API_KEY npx vitest run src/gates",
    "for f in a b; do echo $f; done",
    "if git diff --quiet; then echo same; fi",
    `{ cat ${LOCKED}; } > /tmp/x`,
    "echo x >| /tmp/out",
    "2>/dev/null git status",
    `echo $(git rev-parse --show-toplevel)/${LOCKED}`,
    `bash -c 'echo hi' <<'EOF'\nrm ${LOCKED}\nEOF`,
    `bash run.sh <<'EOF'\nrm ${LOCKED}\nEOF`,
    `cat > notes.sh <<'EOF'\nrm ${LOCKED}\n${PUSH}\nEOF`,
    `cat <<'EOF' | python3\nprint(open('${LOCKED}').read())\nEOF`,
  ])("allows %s", (command) => {
    expect(check(command)).toBeNull();
  });
});
