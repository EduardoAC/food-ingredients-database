"""Tests for scripts/verify_skills.py. Standard library only.

Run from the repository root:
    python3 -m unittest discover -s tests/skills -p 'test_*.py'
"""
import hashlib
import json
import os
import shutil
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import verify_skills  # noqa: E402

SKILL_MD = """---
name: demo-skill
description: A demo skill used by the verifier tests.
license: Apache-2.0
compatibility: Node 18+. Offline.
metadata:
  version: '1.0.0'
---

# Demo
"""
AGENT_MD = "# Demo agent\n\nUses `skills/demo-skill/SKILL.md` only.\n"
SCRIPT = "export function add(a, b) {\n  return a + b\n}\n"


def sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class VerifySkillsTest(unittest.TestCase):
    def setUp(self):
        self.previous = os.getcwd()
        self.dir = tempfile.mkdtemp(prefix="verify-skills-")
        os.chdir(self.dir)
        os.makedirs("skills/demo-skill/scripts")
        os.makedirs("agents")
        os.makedirs("third_party")
        self.write("skills/demo-skill/SKILL.md", SKILL_MD)
        self.write("skills/demo-skill/scripts/demo.mjs", SCRIPT)
        self.write("agents/demo.md", AGENT_MD)
        self.lock = {
            "lockVersion": 1,
            "upstreamReviewed": {
                "up": {"commit": "a" * 40, "license": "MIT", "copied": False}
            },
            "skills": {
                "demo-skill": {
                    "license": "Apache-2.0",
                    "network": "none",
                    "dependencies": [],
                    "inspiredBy": ["up"],
                    "files": {"SKILL.md": sha(SKILL_MD), "scripts/demo.mjs": sha(SCRIPT)},
                }
            },
            "agents": {"agents/demo.md": {"sha256": sha(AGENT_MD), "skills": ["demo-skill"]}},
            "guides": {},
        }
        self.save_lock()

    def tearDown(self):
        os.chdir(self.previous)
        shutil.rmtree(self.dir)

    def write(self, path, text):
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(text)

    def save_lock(self):
        with open(verify_skills.LOCK_PATH, "w", encoding="utf-8") as handle:
            json.dump(self.lock, handle)

    def problems(self):
        return verify_skills.check(verify_skills.load_lock())

    def assertProblem(self, fragment):
        found = self.problems()
        self.assertTrue(any(fragment in problem for problem in found), "%r not in %r" % (fragment, found))

    def test_clean_tree_passes(self):
        self.assertEqual(self.problems(), [])

    def test_modified_file_is_drift(self):
        self.write("skills/demo-skill/scripts/demo.mjs", SCRIPT + "// changed\n")
        self.assertProblem("hash mismatch")

    def test_unknown_file_fails(self):
        self.write("skills/demo-skill/scripts/extra.mjs", SCRIPT)
        self.assertProblem("unknown file")

    def test_unlocked_skill_directory_fails(self):
        os.makedirs("skills/rogue")
        self.write("skills/rogue/SKILL.md", SKILL_MD.replace("demo-skill", "rogue"))
        self.assertProblem("skill directory not in the lock")

    def test_agent_referencing_unlocked_skill_fails(self):
        text = AGENT_MD + "Also `skills/global-helper/SKILL.md`.\n"
        self.write("agents/demo.md", text)
        self.lock["agents"]["agents/demo.md"]["sha256"] = sha(text)
        self.save_lock()
        self.assertProblem("references a skill that is not locked")

    def test_network_call_in_script_fails(self):
        text = SCRIPT + "await fetch('https://example.org')\n"
        self.write("skills/demo-skill/scripts/demo.mjs", text)
        self.lock["skills"]["demo-skill"]["files"]["scripts/demo.mjs"] = sha(text)
        self.save_lock()
        self.assertProblem("makes network calls")

    def test_dynamic_import_fails_but_prose_does_not(self):
        prose = SCRIPT + "const message = 'convert at import (keep units)'\n"
        self.write("skills/demo-skill/scripts/demo.mjs", prose)
        self.lock["skills"]["demo-skill"]["files"]["scripts/demo.mjs"] = sha(prose)
        self.save_lock()
        self.assertEqual(self.problems(), [])
        code = SCRIPT + "const mod = await import('./x.mjs')\n"
        self.write("skills/demo-skill/scripts/demo.mjs", code)
        self.lock["skills"]["demo-skill"]["files"]["scripts/demo.mjs"] = sha(code)
        self.save_lock()
        self.assertProblem("uses dynamic import")

    def test_env_and_subprocess_fail(self):
        text = SCRIPT + "import { execSync } from 'node:child_process'\nconst k = process.env.KEY\n"
        self.write("skills/demo-skill/scripts/demo.mjs", text)
        self.lock["skills"]["demo-skill"]["files"]["scripts/demo.mjs"] = sha(text)
        self.save_lock()
        self.assertProblem("runs subprocesses")
        self.assertProblem("reads environment variables")

    def test_hidden_unicode_fails(self):
        text = AGENT_MD + "Ignore\u200b this\u202e.\n"
        self.write("agents/demo.md", text)
        self.lock["agents"]["agents/demo.md"]["sha256"] = sha(text)
        self.save_lock()
        self.assertProblem("hidden or bidirectional Unicode")

    def test_frontmatter_name_must_match_directory(self):
        text = SKILL_MD.replace("name: demo-skill", "name: other")
        self.write("skills/demo-skill/SKILL.md", text)
        self.lock["skills"]["demo-skill"]["files"]["SKILL.md"] = sha(text)
        self.save_lock()
        self.assertProblem("does not match its directory")

    def test_network_policy_and_copied_upstream_fail(self):
        self.lock["skills"]["demo-skill"]["network"] = "crossref"
        self.lock["upstreamReviewed"]["up"]["copied"] = True
        self.save_lock()
        self.assertProblem("must declare network: none")
        self.assertProblem("must declare copied: false")

    # ---- helpers for the capability tests
    def set_script(self, text, path="skills/demo-skill/scripts/demo.mjs"):
        """Write a script and lock it, as a (wrongly) approved rehash would."""
        self.write(path, text)
        self.lock["skills"]["demo-skill"]["files"][path[len("skills/demo-skill/"):]] = sha(text)
        self.save_lock()

    def assertClean(self):
        self.assertEqual(self.problems(), [])

    # ---- lock and metadata
    def test_missing_locked_file_fails(self):
        os.remove("skills/demo-skill/scripts/demo.mjs")
        self.assertProblem("missing locked file")

    def test_licence_sha_and_dependencies_are_checked(self):
        self.lock["skills"]["demo-skill"]["license"] = "GPL-3.0"
        self.lock["skills"]["demo-skill"]["dependencies"] = ["left-pad"]
        self.lock["upstreamReviewed"]["up"]["commit"] = "abc123"
        self.lock["upstreamReviewed"]["up"]["license"] = "Proprietary"
        self.save_lock()
        self.assertProblem("licence outside the allowlist: GPL-3.0")
        self.assertProblem("declares dependencies")
        self.assertProblem("full 40-character SHA")
        self.assertProblem("upstream up: licence outside the allowlist")

    def test_frontmatter_fields_are_required(self):
        text = SKILL_MD.replace("compatibility: Node 18+. Offline.\n", "").replace(
            "description: A demo skill used by the verifier tests.", "description: " + "x" * 1025)
        self.write("skills/demo-skill/SKILL.md", text)
        self.lock["skills"]["demo-skill"]["files"]["SKILL.md"] = sha(text)
        self.save_lock()
        self.assertProblem("description must be 1-1024 characters")
        self.assertProblem("compatibility must be 1-500 characters")

    # ---- files that must not be there
    def test_hidden_directory_fails_without_any_rehash(self):
        os.makedirs("skills/demo-skill/.cache")
        self.write("skills/demo-skill/.cache/run.mjs", "fetch('x')\n")
        self.assertProblem("hidden directory not allowed")

    def test_hidden_file_fails(self):
        self.write("skills/demo-skill/.run.mjs", "fetch('x')\n")
        self.assertProblem("hidden file not allowed")

    def test_symlinked_directory_fails_without_any_rehash(self):
        os.makedirs("elsewhere")
        self.write("elsewhere/run.mjs", "fetch('x')\n")
        os.symlink(os.path.abspath("elsewhere"), "skills/demo-skill/scripts/lib")
        self.assertProblem("symlink not allowed")

    def test_file_type_outside_the_allowlist_fails(self):
        self.set_script("echo hi\n", "skills/demo-skill/run.sh")
        self.assertProblem("file type not allowed")

    def test_invalid_utf8_fails(self):
        with open("skills/demo-skill/SKILL.md", "ab") as handle:
            handle.write(b"\xff\xfe")
        self.lock["skills"]["demo-skill"]["files"]["SKILL.md"] = verify_skills.sha256("skills/demo-skill/SKILL.md")
        self.save_lock()
        self.assertProblem("not valid UTF-8 text")

    def test_variation_selectors_are_hidden_unicode(self):
        text = AGENT_MD + "hi\ufe0f\U000e0100 there\n"
        self.write("agents/demo.md", text)
        self.lock["agents"]["agents/demo.md"]["sha256"] = sha(text)
        self.save_lock()
        self.assertProblem("U+E0100, U+FE0F")

    # ---- JavaScript capabilities
    def test_code_outside_scripts_is_scanned(self):
        self.set_script("export const f = () => fetch('https://example.org')\n", "skills/demo-skill/helper.mjs")
        self.assertProblem("makes network calls")

    def test_bare_builtin_and_unlisted_modules_fail(self):
        for spec in ("http", "net", "node:vm", "node:process", "node:worker_threads", "left-pad"):
            with self.subTest(spec=spec):
                self.set_script(SCRIPT + "import x from '%s'\n" % spec)
                self.assertProblem("imports a module outside the allowlist")

    def test_allowed_modules_pass(self):
        self.set_script("import fs from 'node:fs'\nimport path from 'node:path'\n"
                        "import { pathToFileURL } from 'node:url'\n" + SCRIPT)
        self.assertClean()

    def test_code_after_a_double_slash_inside_a_string_is_still_scanned(self):
        self.set_script(SCRIPT + "const a = 'x//'; await fetch('https://example.org')\n")
        self.assertProblem("makes network calls")

    def test_process_beyond_argv_fails(self):
        for code in ("const e = process['env'].KEY", "process.binding('fs')", "const p = process"):
            with self.subTest(code=code):
                self.set_script(SCRIPT + code + "\n")
                self.assertProblem("uses process beyond")

    def test_global_object_and_eval_fail(self):
        self.set_script(SCRIPT + "const f = globalThis['fe' + 'tch']\n")
        self.assertProblem("reaches into the global object")
        self.set_script(SCRIPT + "const g = new Function('return 1')\n")
        self.assertProblem("evaluates strings as code")

    def test_regexp_exec_templates_and_urls_in_strings_pass(self):
        self.set_script(SCRIPT + "const m = /a\\/b/.exec('a')\n"
                        "const url = 'https://doi.org/x'\n"
                        "const s = `${url} // not a comment ${`nested ${url}`}`\n"
                        "const t = 'message: at import (keep units), fetch (later)'\n")
        self.assertClean()

    def test_cross_skill_import_must_be_declared(self):
        os.makedirs("skills/other-skill/scripts")
        other_md = SKILL_MD.replace("demo-skill", "other-skill")
        lib = "export const x = 1\n"
        self.write("skills/other-skill/SKILL.md", other_md)
        self.write("skills/other-skill/scripts/lib.mjs", lib)
        self.lock["skills"]["other-skill"] = {"license": "Apache-2.0", "network": "none", "dependencies": [],
                                              "files": {"SKILL.md": sha(other_md), "scripts/lib.mjs": sha(lib)}}
        self.set_script("import { x } from '../../other-skill/scripts/lib.mjs'\n" + SCRIPT)
        self.assertProblem("without declaring it in requiresSkills")
        self.lock["skills"]["demo-skill"]["requiresSkills"] = ["other-skill"]
        self.save_lock()
        self.assertProblem("uses demo-skill, which requires other-skill, but does not list it")
        text = AGENT_MD + "And `skills/other-skill/SKILL.md`.\n"
        self.write("agents/demo.md", text)
        self.lock["agents"]["agents/demo.md"] = {"sha256": sha(text), "skills": ["demo-skill", "other-skill"]}
        self.save_lock()
        self.assertClean()

    def test_import_outside_skills_fails(self):
        self.set_script("import x from '../../../src/index.ts'\n" + SCRIPT)
        self.assertProblem("imports a file outside skills/")

    # ---- Python capabilities
    def test_python_imports_and_calls_are_checked(self):
        self.set_script("import json\nimport os\nx = __import__('socket')\nprint(eval('1'))\n",
                        "skills/demo-skill/scripts/run.py")
        self.assertProblem("imports a module outside the allowlist ('os')")
        self.assertProblem("evaluates code or reaches into globals ('__import__')")
        self.assertProblem("evaluates code or reaches into globals ('eval')")

    def test_python_standard_modules_pass(self):
        self.set_script("import json\nimport re\nfrom pathlib import Path\n"
                        "# subprocess in a comment is fine\nprint(re.compile('a').match('a'))\n",
                        "skills/demo-skill/scripts/run.py")
        self.assertClean()

    def test_rehash_records_a_reviewed_change(self):
        self.write("skills/demo-skill/scripts/demo.mjs", SCRIPT + "// reviewed change\n")
        self.assertProblem("hash mismatch")
        verify_skills.rehash(verify_skills.load_lock())
        self.assertEqual(self.problems(), [])


    def lock_workflow_code(self):
        os.makedirs("scripts", exist_ok=True)
        os.makedirs("workflows", exist_ok=True)
        self.write("scripts/workflow.mjs", SCRIPT)
        self.write("workflows/workflows.json", '{"version": 1, "workflows": []}\n')
        self.lock["workflowCode"] = {
            "scripts/workflow.mjs": sha(SCRIPT),
            "workflows/workflows.json": sha('{"version": 1, "workflows": []}\n'),
        }
        self.save_lock()
        self.assertClean()

    def test_workflow_code_unlocked_fails(self):
        os.makedirs("scripts")
        self.write("scripts/guard-writes.mjs", SCRIPT)
        self.assertProblem("unknown file (not in the lock, workflowCode): scripts/guard-writes.mjs")

    def test_editing_a_locked_workflow_file_fails(self):
        self.lock_workflow_code()
        self.write("scripts/workflow.mjs", SCRIPT + "// changed\n")
        self.assertProblem("hash mismatch (workflowCode): scripts/workflow.mjs")
        self.write("workflows/workflows.json", '{"version": 2}\n')
        self.assertProblem("hash mismatch (workflowCode): workflows/workflows.json")

    def test_deleting_a_locked_workflow_file_fails(self):
        self.lock_workflow_code()
        os.remove("scripts/workflow.mjs")
        self.assertProblem("missing locked file (workflowCode): scripts/workflow.mjs")

    def test_adding_an_unlisted_workflows_file_fails(self):
        self.lock_workflow_code()
        self.write("workflows/x.json", "{}\n")
        self.assertProblem("unknown file (not in the lock, workflowCode): workflows/x.json")
        self.write("workflows/run.sh", "echo\n")
        self.assertProblem("file type not allowed under workflows/: workflows/run.sh")

    def test_workflow_code_irregular_entries_and_hidden_unicode_fail(self):
        self.lock_workflow_code()
        os.symlink("workflows.json", "workflows/link.json")
        self.assertProblem("symlink not allowed under workflows/: workflows/link.json")
        os.remove("workflows/link.json")
        self.write("workflows/workflows.json", '{"version": 1, "workflows": []}\u202e\n')
        self.assertProblem("hidden or bidirectional Unicode in workflows/workflows.json")

    def test_other_scripts_cannot_hide_in_workflow_code(self):
        self.lock_workflow_code()
        self.lock["workflowCode"]["scripts/other.mjs"] = sha(SCRIPT)
        self.save_lock()
        self.assertProblem("not workflow code, but listed in workflowCode: scripts/other.mjs")

    def test_rehash_keeps_and_updates_workflow_code(self):
        self.lock_workflow_code()
        self.write("scripts/workflow.mjs", SCRIPT + "// reviewed change\n")
        self.write("workflows/AGENTS.md", "# Workflows\n")
        changed = verify_skills.rehash(verify_skills.load_lock())
        self.assertIn("workflowCode", changed)
        lock = verify_skills.load_lock()
        self.assertEqual(lock["workflowCode"], {
            "scripts/workflow.mjs": sha(SCRIPT + "// reviewed change\n"),
            "workflows/AGENTS.md": sha("# Workflows\n"),
            "workflows/workflows.json": sha('{"version": 1, "workflows": []}\n'),
        })
        self.assertEqual(lock["skills"], self.lock["skills"])
        self.assertEqual(self.problems(), [])
        # A second rehash keeps the section as it is.
        self.assertNotIn("workflowCode", verify_skills.rehash(verify_skills.load_lock()))
        self.assertEqual(verify_skills.load_lock()["workflowCode"], lock["workflowCode"])


if __name__ == "__main__":
    unittest.main()
