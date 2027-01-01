#!/usr/bin/env python3
"""Integrity check for the project's agents and skills.

Fails (exit 1) when:
  - a file under skills/ or agents/ is not in third_party/skills.lock.json ("unknown file")
  - a locked file is missing, or its SHA-256 no longer matches ("drift")
  - skills/ or agents/ holds a symlink, a hidden file or directory, a file type outside the
    allowlist, or a file that is not valid UTF-8 text
  - an agent references a skill that is not locked, the agent's skill list in the lock does
    not match what the agent file references, or the agent uses a skill without the skills
    it requires (requiresSkills in the lock)
  - a SKILL.md has no valid frontmatter (name = directory, description 1-1024 chars,
    compatibility 1-500 chars, license and metadata present)
  - a skill or agent file contains hidden or bidirectional Unicode characters
  - the workflow code (workflowCode in the lock: scripts/workflow.mjs, route-change.mjs,
    check-workflows.mjs, guard-writes.mjs and every file under workflows/) is missing,
    changed, unlisted, irregular or holds hidden Unicode
  - a skill script imports anything outside the allowlist, or uses a forbidden capability:
    network, subprocesses, eval, environment variables, the global object, or installs
    (project policy: skills run offline and self-contained)
  - an upstream review entry is malformed, copied text is declared, or a licence is not on
    the allowlist

The hash lock, and the human review of its diff, is the primary control. The capability scan
is pattern based defence in depth: it catches mistakes and obvious tricks, not every way to
hide behaviour, so a reviewer still reads every changed script before --rehash.

It never changes a file unless you pass --rehash, which rewrites the hashes in the lock for a
change a human has reviewed. CI and hooks never pass --rehash; the lock diff is what the
reviewer approves.

Standard library only; Python 3.8+. Run from the repository root:
    python3 scripts/verify_skills.py            # check
    python3 scripts/verify_skills.py --rehash   # after a reviewed change, then review the diff
"""
import ast
import hashlib
import io
import json
import os
import re
import sys
import tokenize
import unicodedata

LOCK_PATH = os.path.join("third_party", "skills.lock.json")
SKILLS_DIR = "skills"
AGENTS_DIR = "agents"
WORKFLOWS_DIR = "workflows"
# The workflow code is locked in its own section (workflowCode), never in guides: rehash
# rebuilds guides from AGENTS.md files only and would drop anything else there.
WORKFLOW_CODE_FILES = (
    "scripts/workflow.mjs",
    "scripts/route-change.mjs",
    "scripts/check-workflows.mjs",
    "scripts/guard-writes.mjs",
)
WORKFLOW_SUFFIXES = {".json", ".md"}
ALLOWED_LICENSES = {"Apache-2.0", "MIT", "BSD-3-Clause", "CC-BY-4.0"}
SKILL_NAME = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
SHA = re.compile(r"^[0-9a-f]{40}$")
SKILL_REF = re.compile(r"skills/([a-z0-9-]+)/SKILL\.md")
# Folder guides are documentation, not skills or agents; they are locked like everything else.
GUIDE_FILES = {"AGENTS.md"}
# Operating-system clutter that is never locked and never read by anything.
IGNORED_FILES = {".DS_Store"}
JS_SUFFIXES = {".mjs", ".js", ".cjs"}
PY_SUFFIXES = {".py"}
ALLOWED_SUFFIXES = {
    SKILLS_DIR: {".md", ".json", ".txt", ".csv"} | JS_SUFFIXES | PY_SUFFIXES,
    AGENTS_DIR: {".md"},
}

HIDDEN = {0x00AD, 0x034F, 0x061C, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x180E, 0x200B, 0x200C,
          0x200D, 0x200E, 0x200F, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2800, 0x3164,
          0xFEFF, 0xFFA0}
HIDDEN_RANGES = [(0x202A, 0x202E), (0x2066, 0x2069), (0xFE00, 0xFE0F), (0xE0000, 0xE007F),
                 (0xE0100, 0xE01EF)]

# Imports a skill script may use. Relative imports must stay inside skills/.
JS_ALLOWED_MODULES = {"node:fs", "node:path", "node:url"}
PY_ALLOWED_MODULES = {"argparse", "collections", "csv", "dataclasses", "datetime", "decimal",
                      "enum", "fractions", "functools", "hashlib", "itertools", "json", "math",
                      "pathlib", "re", "statistics", "string", "sys", "textwrap", "typing",
                      "unicodedata"}
# The only parts of Node's `process` a skill script needs.
JS_PROCESS_MEMBERS = {"argv", "exitCode", "exit", "stdout", "stderr", "cwd"}

INSTALLS = (r"\b(pip3?|npm|npx|pnpm|yarn|uv|bun|brew|apt(-get)?)\s+(install|add|i)\b|\bcurl\b|\bwget\b",
            "installs or downloads")
# JavaScript, checked on code with comments removed and strings intact (module names, commands).
JS_FORBIDDEN_WITH_STRINGS = [
    (r"\bchild_process\b", "runs subprocesses"),
    INSTALLS,
]
# JavaScript, checked on code with comments removed and string contents blanked, so prose in a
# message can't trigger them and a string can't hide code.
JS_FORBIDDEN_CODE = [
    (r"\bexecSync\b|\bspawnSync?\b|\bexecFile(Sync)?\b|\bfork\s*\(", "runs subprocesses"),
    (r"\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b", "makes network calls"),
    (r"\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(", "evaluates strings as code"),
    (r"\brequire\s*\(|\bcreateRequire\b", "loads modules with require"),
    (r"\bprocess\s*(\.\s*env\b|\[)", "reads environment variables"),
    (r"\bglobalThis\b|\bglobal\s*[.\[]", "reaches into the global object"),
    (r"\bWebAssembly\b|\bnew\s+Worker\b", "runs code outside the script"),
    (r"\bimport\s*\(", "uses dynamic import"),
]
# Python, checked on code with comments removed. The ast checks below do the precise work.
PY_FORBIDDEN = [
    (r"\bsubprocess\b|\bos\.system\b|\bos\.popen\b", "runs subprocesses"),
    (r"\bos\.environ\b|\bgetenv\s*\(", "reads environment variables"),
    (r"\b(urllib|requests|httpx|aiohttp|socket)\b", "uses a network library"),
    INSTALLS,
]
PY_FORBIDDEN_NAMES = {"eval", "exec", "compile", "__import__", "breakpoint", "globals", "vars"}
PY_FORBIDDEN_ATTRIBUTES = {"system", "popen", "environ", "getenv", "putenv", "fork", "execv",
                           "execve", "spawnv", "__import__", "import_module"}


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def relative(path):
    return os.path.relpath(path).replace(os.sep, "/")


def walk(root):
    """Every regular file under root, plus every entry that must not be there at all.

    Symlinks and hidden entries are reported, never followed or hashed: a symlinked directory
    or a dot-directory would otherwise hold files nobody locked or scanned.
    """
    files, irregular = [], []
    if os.path.islink(root):
        return files, [(relative(root), "symlink")]
    if not os.path.isdir(root):
        return files, irregular
    for directory, dirs, names in os.walk(root, followlinks=False):
        kept = []
        for name in sorted(dirs):
            full = os.path.join(directory, name)
            if os.path.islink(full):
                irregular.append((relative(full), "symlink"))
            elif name.startswith("."):
                irregular.append((relative(full), "hidden directory"))
            else:
                kept.append(name)
        dirs[:] = kept
        for name in sorted(names):
            full = os.path.join(directory, name)
            if name in IGNORED_FILES:
                continue
            if os.path.islink(full):
                irregular.append((relative(full), "symlink"))
            elif name.startswith("."):
                irregular.append((relative(full), "hidden file"))
            elif not os.path.isfile(full):
                irregular.append((relative(full), "not a regular file"))
            else:
                files.append(relative(full))
    return files, irregular


def list_files(root):
    return walk(root)[0]


def is_hidden(char):
    code = ord(char)
    if code in HIDDEN or any(low <= code <= high for low, high in HIDDEN_RANGES):
        return True
    return unicodedata.category(char) == "Cf"


def read_text(path):
    """The file as text, or None when it is not valid UTF-8."""
    with open(path, "rb") as handle:
        data = handle.read()
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def hidden_characters(text):
    for number, line in enumerate(text.split("\n"), 1):
        bad = sorted({"U+%04X" % ord(c) for c in line if is_hidden(c)})
        if bad:
            yield number, bad


REGEX_PREFIX_WORDS = {"return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
                      "throw", "case", "do", "else", "yield", "await"}
REGEX_PREFIX_CHARS = "(,=:[!&|?{};+-*%<>~^"


def scan_js(src):
    """Read JavaScript the way a tokenizer would, without a parser.

    Returns (code, blank), both the same length as src: `code` has comments replaced by
    spaces; `blank` also has the contents of strings, template literals and regular
    expressions replaced by spaces. Comments are only recognised outside strings and regular
    expressions, so `'a//'; fetch(u)` keeps its fetch.
    """
    code, blank = list(src), list(src)
    n, i = len(src), 0
    stack = []  # "T": inside template text; an int: brace depth that returns to the template
    depth = 0
    prev, word = "", ""

    def wipe(start, end, keep_code):
        for k in range(start, min(end, n)):
            if src[k] != "\n":
                blank[k] = " "
                if not keep_code:
                    code[k] = " "

    while i < n:
        if stack and stack[-1] == "T":
            j = i
            while j < n and src[j] != "`" and not src.startswith("${", j):
                j += 2 if src[j] == "\\" else 1
            wipe(i, j, True)
            if j >= n:
                break
            if src[j] == "`":
                stack.pop()
                prev, word, i = "a", "", j + 1
            else:
                stack.append(depth)
                depth += 1
                prev, word, i = "{", "", j + 2
            continue
        c = src[i]
        if src.startswith("//", i):
            j = src.find("\n", i)
            j = n if j < 0 else j
            wipe(i, j, False)
            i = j
            continue
        if src.startswith("/*", i):
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            wipe(i, j, False)
            i = j
            continue
        if c in "'\"":
            j = i + 1
            while j < n and src[j] != c and src[j] != "\n":
                j += 2 if src[j] == "\\" else 1
            wipe(i + 1, j, True)
            prev, word, i = "a", "", min(j + 1, n)
            continue
        if c == "`":
            stack.append("T")
            i += 1
            continue
        if c == "/":
            if prev == "" or prev in REGEX_PREFIX_CHARS or word in REGEX_PREFIX_WORDS:
                j, in_class = i + 1, False
                while j < n and src[j] != "\n":
                    ch = src[j]
                    if ch == "\\":
                        j += 2
                        continue
                    if ch == "[":
                        in_class = True
                    elif ch == "]":
                        in_class = False
                    elif ch == "/" and not in_class:
                        break
                    j += 1
                wipe(i + 1, j, True)
                j += 1
                while j < n and (src[j].isalnum() or src[j] in "_$"):
                    j += 1
                prev, word, i = "a", "", j
                continue
            prev, word, i = "/", "", i + 1
            continue
        if c.isalnum() or c in "_$":
            j = i
            while j < n and (src[j].isalnum() or src[j] in "_$"):
                j += 1
            prev, word, i = "a", src[i:j], j
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if stack and stack[-1] != "T" and stack[-1] == depth:
                stack.pop()
                i += 1
                continue
        if not c.isspace():
            prev, word = c, ""
        i += 1
    return "".join(code), "".join(blank)


STATIC_IMPORT = re.compile(r"\bimport\s*(?:[\w$*{}\s,]+?\s*\bfrom\s*)?(['\"])")
EXPORT_FROM = re.compile(r"\bexport\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['\"])")


def js_specifiers(code, blank):
    """Module specifiers of static imports and re-exports, and a count of unread ones."""
    found = []
    for pattern in (STATIC_IMPORT, EXPORT_FROM):
        for match in pattern.finditer(blank):
            start = match.end()
            end = blank.find(match.group(1), start)
            if end >= 0:
                found.append(code[start:end])
    keywords = len(re.findall(r"\bimport\b(?!\s*[.(])", blank))
    keywords += len(re.findall(r"\bexport\b[^;\n]*\bfrom\s*['\"]", blank))
    return found, keywords - len(found)


def skill_of(path):
    parts = path.split("/")
    return parts[1] if len(parts) > 2 and parts[0] == SKILLS_DIR else None


def check_js(path, text, lock):
    code, blank = scan_js(text)
    for pattern, reason in JS_FORBIDDEN_WITH_STRINGS:
        match = re.search(pattern, code)
        if match:
            yield reason, match.group(0)
    for pattern, reason in JS_FORBIDDEN_CODE:
        match = re.search(pattern, blank)
        if match:
            yield reason, match.group(0)
    for match in re.finditer(r"\bprocess\b", blank):
        member = re.match(r"\s*\.\s*([\w$]+)", blank[match.end():])
        if not member or member.group(1) not in JS_PROCESS_MEMBERS:
            yield "uses process beyond argv, exit code, cwd and stdio", blank[match.start():match.end() + 12].strip()
    specifiers, unread = js_specifiers(code, blank)
    if unread > 0:
        yield "has an import or export the verifier cannot read", "import"
    own = skill_of(path)
    required = set(lock.get("skills", {}).get(own, {}).get("requiresSkills", []))
    for spec in specifiers:
        if spec in JS_ALLOWED_MODULES:
            continue
        if not spec.startswith(("./", "../")):
            yield "imports a module outside the allowlist", spec
            continue
        target = os.path.normpath(os.path.join(os.path.dirname(path), spec)).replace(os.sep, "/")
        other = skill_of(target)
        if other is None or not target.startswith(SKILLS_DIR + "/"):
            yield "imports a file outside skills/", spec
        elif not os.path.isfile(target):
            yield "imports a file that does not exist", spec
        elif other != own and other not in required:
            yield "imports skill %s without declaring it in requiresSkills" % other, spec


def strip_py_comments(text):
    lines = text.splitlines(keepends=True)
    starts = [0]
    for line in lines:
        starts.append(starts[-1] + len(line))
    out = list(text)
    try:
        for token in tokenize.generate_tokens(io.StringIO(text).readline):
            if token.type == tokenize.COMMENT:
                (row, col), (_, end_col) = token.start, token.end
                for k in range(starts[row - 1] + col, starts[row - 1] + end_col):
                    out[k] = " "
    except (tokenize.TokenError, IndentationError, SyntaxError):
        pass
    return "".join(out)


def check_py(path, text):
    code = strip_py_comments(text)
    for pattern, reason in PY_FORBIDDEN:
        match = re.search(pattern, code)
        if match:
            yield reason, match.group(0)
    try:
        tree = ast.parse(text, filename=path)
    except SyntaxError as error:
        yield "cannot be parsed", str(error)
        return
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.split(".")[0] not in PY_ALLOWED_MODULES:
                    yield "imports a module outside the allowlist", alias.name
        elif isinstance(node, ast.ImportFrom):
            if node.level or not node.module:
                yield "uses a relative import", "." * node.level + (node.module or "")
            elif node.module.split(".")[0] not in PY_ALLOWED_MODULES:
                yield "imports a module outside the allowlist", node.module
        elif isinstance(node, ast.Name) and node.id in PY_FORBIDDEN_NAMES:
            yield "evaluates code or reaches into globals", node.id
        elif isinstance(node, ast.Attribute) and node.attr in PY_FORBIDDEN_ATTRIBUTES:
            yield "runs subprocesses or reads the environment", node.attr


def forbidden_uses(path, text, lock):
    suffix = os.path.splitext(path)[1]
    if suffix in JS_SUFFIXES:
        return list(check_js(path, text, lock))
    if suffix in PY_SUFFIXES:
        return list(check_py(path, text))
    return []


def parse_frontmatter(path):
    text = read_text(path)
    if text is None:
        return None
    match = re.match(r"^---\n([\s\S]*?)\n---\n", text)
    if not match:
        return None
    fields = {}
    for line in match.group(1).splitlines():
        top = re.match(r"^([a-z][a-z0-9-]*):\s*(.*)$", line)
        if top:
            value = top.group(2).strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            fields[top.group(1)] = value
    return fields


def agent_skill_refs(path):
    text = read_text(path)
    return sorted(set(SKILL_REF.findall(text))) if text is not None else []


def load_lock():
    with open(LOCK_PATH, encoding="utf-8") as handle:
        return json.load(handle)


def workflow_code_files():
    """The workflow code on disk: the listed scripts that exist, and every regular file under
    workflows/, plus the irregular entries under workflows/."""
    files, irregular = walk(WORKFLOWS_DIR)
    listed = [path for path in WORKFLOW_CODE_FILES if os.path.lexists(path)]
    return sorted(set(files) | set(listed)), irregular


def check_workflow_code(lock):
    problems = []
    locked = lock.get("workflowCode", {})
    present, irregular = workflow_code_files()
    for path, kind in irregular:
        problems.append("%s not allowed under %s/: %s" % (kind, WORKFLOWS_DIR, path))
    for path in present:
        if path.startswith(WORKFLOWS_DIR + "/") and os.path.splitext(path)[1] not in WORKFLOW_SUFFIXES:
            problems.append("file type not allowed under %s/: %s" % (WORKFLOWS_DIR, path))
    for path in sorted(locked):
        if path not in WORKFLOW_CODE_FILES and not path.startswith(WORKFLOWS_DIR + "/"):
            problems.append("not workflow code, but listed in workflowCode: %s" % path)
    for path in sorted(set(present) - set(locked)):
        problems.append("unknown file (not in the lock, workflowCode): %s" % path)
    for path, digest in sorted(locked.items()):
        if not os.path.isfile(path) or os.path.islink(path):
            problems.append("missing locked file (workflowCode): %s" % path)
        elif sha256(path) != digest:
            problems.append("hash mismatch (workflowCode): %s" % path)
    for path in present:
        if os.path.islink(path) or not os.path.isfile(path):
            continue
        text = read_text(path)
        if text is None:
            problems.append("not valid UTF-8 text: %s" % path)
            continue
        for number, bad in hidden_characters(text):
            problems.append("hidden or bidirectional Unicode in %s:%d (%s)" % (path, number, ", ".join(bad)))
    return problems


def check(lock):
    problems = []
    locked = {}
    skills = lock.get("skills", {})
    for name, skill in skills.items():
        for path, digest in skill.get("files", {}).items():
            locked["%s/%s/%s" % (SKILLS_DIR, name, path)] = (digest, "skill %s" % name)
    for path, agent in lock.get("agents", {}).items():
        locked[path] = (agent.get("sha256"), "agent")
    for path, digest in lock.get("guides", {}).items():
        locked[path] = (digest, "guide")

    present = set()
    for root in (SKILLS_DIR, AGENTS_DIR):
        files, irregular = walk(root)
        present |= set(files)
        for path, kind in irregular:
            problems.append("%s not allowed under %s/: %s" % (kind, root, path))
        for path in files:
            if os.path.splitext(path)[1] not in ALLOWED_SUFFIXES[root]:
                problems.append("file type not allowed under %s/: %s" % (root, path))
    for path in sorted(present - set(locked)):
        problems.append("unknown file (not in the lock): %s" % path)
    for path, (digest, owner) in sorted(locked.items()):
        if not os.path.isfile(path) or os.path.islink(path):
            problems.append("missing locked file (%s): %s" % (owner, path))
        elif sha256(path) != digest:
            problems.append("hash mismatch (%s): %s" % (owner, path))

    for directory in sorted(os.listdir(SKILLS_DIR)) if os.path.isdir(SKILLS_DIR) else []:
        full = os.path.join(SKILLS_DIR, directory)
        if os.path.isdir(full) and not os.path.islink(full) and directory not in skills:
            problems.append("skill directory not in the lock: %s" % full)

    for name, skill in sorted(skills.items()):
        skill_md = "%s/%s/SKILL.md" % (SKILLS_DIR, name)
        if not SKILL_NAME.match(name) or len(name) > 64:
            problems.append("invalid skill name: %s" % name)
        if not os.path.isfile(skill_md):
            problems.append("skill has no SKILL.md: %s" % name)
            continue
        fields = parse_frontmatter(skill_md)
        if fields is None:
            problems.append("SKILL.md has no frontmatter: %s" % skill_md)
        else:
            if fields.get("name") != name:
                problems.append("SKILL.md name %r does not match its directory %r" % (fields.get("name"), name))
            description = fields.get("description", "")
            if not 1 <= len(description) <= 1024:
                problems.append("SKILL.md description must be 1-1024 characters: %s" % skill_md)
            compatibility = fields.get("compatibility", "")
            if not 1 <= len(compatibility) <= 500:
                problems.append("SKILL.md compatibility must be 1-500 characters: %s" % skill_md)
            for key in ("license", "metadata"):
                if key not in fields:
                    problems.append("SKILL.md has no %s field: %s" % (key, skill_md))
        if skill.get("network") != "none":
            problems.append("skill %s must declare network: none (project policy)" % name)
        if skill.get("dependencies"):
            problems.append("skill %s declares dependencies; pin and review them first: %s" % (name, skill["dependencies"]))
        if skill.get("license") not in ALLOWED_LICENSES:
            problems.append("skill %s has a licence outside the allowlist: %s" % (name, skill.get("license")))
        for ref in skill.get("inspiredBy", []):
            if ref not in lock.get("upstreamReviewed", {}):
                problems.append("skill %s cites an upstream review that is not recorded: %s" % (name, ref))
        for required in skill.get("requiresSkills", []):
            if required not in skills or required == name:
                problems.append("skill %s requires a skill that is not locked: %s" % (name, required))

    for key, entry in sorted(lock.get("upstreamReviewed", {}).items()):
        if not SHA.match(str(entry.get("commit", ""))):
            problems.append("upstream %s: commit must be a full 40-character SHA" % key)
        if entry.get("license") not in ALLOWED_LICENSES:
            problems.append("upstream %s: licence outside the allowlist: %s" % (key, entry.get("license")))
        if entry.get("copied") is not False:
            problems.append("upstream %s: must declare copied: false (inspiration only)" % key)

    for path in sorted(p for p in present if p.startswith(AGENTS_DIR + "/") and p.endswith(".md")):
        if os.path.basename(path) in GUIDE_FILES:
            continue
        refs = agent_skill_refs(path)
        for ref in refs:
            if ref not in skills:
                problems.append("agent %s references a skill that is not locked: %s" % (path, ref))
            for required in skills.get(ref, {}).get("requiresSkills", []):
                if required not in refs:
                    problems.append("agent %s uses %s, which requires %s, but does not list it" % (path, ref, required))
        declared = sorted(lock.get("agents", {}).get(path, {}).get("skills", []))
        if path in lock.get("agents", {}) and declared != refs:
            problems.append("agent %s: lock lists skills %s but the file references %s" % (path, declared, refs))

    for path in sorted(present):
        text = read_text(path)
        if text is None:
            problems.append("not valid UTF-8 text: %s" % path)
            continue
        for number, bad in hidden_characters(text):
            problems.append("hidden or bidirectional Unicode in %s:%d (%s)" % (path, number, ", ".join(bad)))
        if path.startswith(SKILLS_DIR + "/"):
            for reason, snippet in forbidden_uses(path, text, lock):
                problems.append("forbidden in skill script %s: %s (%r)" % (path, reason, snippet))
    problems.extend(check_workflow_code(lock))
    return problems


def rehash(lock):
    changed = []
    for name, skill in lock.get("skills", {}).items():
        files = {}
        for path in list_files("%s/%s" % (SKILLS_DIR, name)):
            files[path[len("%s/%s/" % (SKILLS_DIR, name)):]] = sha256(path)
        if files != skill.get("files"):
            changed.append("skills/%s" % name)
        skill["files"] = files
    agents = {}
    guides = {}
    for path in list_files(AGENTS_DIR) + list_files(SKILLS_DIR):
        if os.path.basename(path) in GUIDE_FILES and (path.startswith(AGENTS_DIR + "/") or path == "%s/AGENTS.md" % SKILLS_DIR):
            guides[path] = sha256(path)
    for path in list_files(AGENTS_DIR):
        if path.endswith(".md") and os.path.basename(path) not in GUIDE_FILES:
            previous = lock.get("agents", {}).get(path, {})
            agents[path] = {"sha256": sha256(path), "skills": agent_skill_refs(path)}
            if previous != agents[path]:
                changed.append(path)
    if guides != lock.get("guides"):
        changed.append("guides")
    workflow_code = {}
    for path in workflow_code_files()[0]:
        if os.path.isfile(path) and not os.path.islink(path):
            workflow_code[path] = sha256(path)
    if workflow_code != lock.get("workflowCode"):
        changed.append("workflowCode")
    lock["agents"] = agents
    lock["guides"] = guides
    lock["workflowCode"] = workflow_code
    with open(LOCK_PATH, "w", encoding="utf-8") as handle:
        json.dump(lock, handle, indent=2, ensure_ascii=False)
        handle.write("\n")
    return changed


def main(argv):
    if not os.path.isfile(LOCK_PATH):
        print("verify_skills: %s not found; run from the repository root." % LOCK_PATH)
        return 2
    lock = load_lock()
    if "--rehash" in argv:
        changed = rehash(lock)
        print("verify_skills: rehashed. Review the lock diff before committing. Changed: %s" % (", ".join(changed) or "nothing"))
        lock = load_lock()
    problems = check(lock)
    if problems:
        print("verify_skills: FAIL (%d problem%s)" % (len(problems), "" if len(problems) == 1 else "s"))
        for problem in problems:
            print("  - " + problem)
        return 1
    skills = len(lock.get("skills", {}))
    agents = len(lock.get("agents", {}))
    print("verify_skills: OK (%d skills, %d agents, all hashes match, no forbidden capabilities)" % (skills, agents))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
