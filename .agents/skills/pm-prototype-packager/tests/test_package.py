from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

import importlib.util


SCRIPT = Path(__file__).parents[1] / "scripts" / "package.py"
SPEC = importlib.util.spec_from_file_location("prototype_package", SCRIPT)
package = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(package)


class PackageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = self.root / "source"
        self.source.mkdir()
        self.profile_path = self.root / "profile.json"
        self.output = self.root / "bundle.zip"

    def tearDown(self) -> None:
        self.temp.cleanup()

    def write(self, rel: str, content: str = "fixture") -> None:
        path = self.source / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    def profile(self, kind: str, include: list[str], required: list[str], entry: str, **extra: object) -> None:
        data = {
            "schema_version": 1,
            "kind": kind,
            "name": "Fictional fixture",
            "output": "deliveries/fixture.zip",
            "include": include,
            "required": required,
            "entry": entry,
            **extra,
        }
        self.profile_path.write_text(json.dumps(data), encoding="utf-8")

    def build_and_verify(self) -> None:
        package.build(self.source, self.profile_path, self.output)
        package.verify(self.output)

    def write_resigned_archive(self, path: Path, payload: dict[str, bytes]) -> None:
        payload = {"README.md": b"Fictional fixture", **payload}
        files = {name: package._sha(content) for name, content in sorted(payload.items())}
        manifest = {
            "schema_version": 1,
            "kind": "backend-requirements",
            "name": "Fictional fixture",
            "entry": "contract.md",
            "required": ["contract.md"],
            "pages": [],
            "files": files,
        }
        manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
        sums = "".join(f"{digest}  {name}\n" for name, digest in sorted(files.items())).encode("utf-8")
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, content in payload.items():
                archive.writestr(name, content)
            archive.writestr("manifest.json", manifest_bytes)
            archive.writestr("SHA256SUMS", sums)

    def test_builds_all_three_delivery_kinds_with_allowlist(self) -> None:
        scenarios = [
            ("static-preview", {"index.html": '<script src="app.js"></script><link rel="stylesheet" href="app.css">', "app.js": "ok", "app.css": "body{}"}, ["index.html", "app.js", "app.css"], "index.html", {"pages": ["index.html"]}),
            ("frontend-source", {"package.json": '{"scripts":{}}', "src/main.js": "ok"}, ["package.json", "src/main.js"], "src/main.js", {}),
            ("backend-requirements", {"API.md": "fictional contract"}, ["API.md"], "API.md", {}),
        ]
        for kind, files, required, entry, extra in scenarios:
            with self.subTest(kind=kind):
                for name, content in files.items():
                    self.write(name, content)
                self.profile(kind, required, required, entry, **extra)
                output = self.root / f"{kind}.zip"
                package.build(self.source, self.profile_path, output)
                package.verify(output)
                with zipfile.ZipFile(output) as archive:
                    readme = archive.read("README.md").decode("utf-8")
                    self.assertIn("README.md", archive.namelist())
                    self.assertIn("manifest.json", archive.namelist())
                    self.assertIn("SHA256SUMS", archive.namelist())
                    self.assertNotIn("unlisted.txt", archive.namelist())
                    self.assertIn(b"file contents are not scanned", archive.read("README.md"))
                    self.assertNotIn("python package.py --verify", readme)
                    self.assertIn("not included in this ZIP by default", readme)
                    self.assertIn("<path-to-PM-product-workflow>", readme)
                    if kind == "static-preview":
                        self.assertIn(b"cannot prove arbitrary JavaScript", archive.read("README.md"))
                        self.assertIn("open the declared entry in the target browser", readme)
                    elif kind == "frontend-source":
                        self.assertIn("directory containing `package.json`", readme)
                        self.assertNotIn("docs/ADD_PAGE.md", readme)
                    else:
                        self.assertIn("read the requirements at the declared entry", readme)
                for name in files:
                    (self.source / name).unlink()

    def test_verify_reads_each_archive_member_once_for_all_delivery_kinds(self) -> None:
        scenarios = [
            (
                "static-preview",
                {
                    "index.html": '<script src="app.js"></script><link rel="stylesheet" href="app.css">'
                    '<a href="attachments/delivery.bin" download>附件</a>',
                    "app.js": "window.fixture = true;",
                    "app.css": "body { color: black; }",
                },
                "index.html",
                {"pages": ["index.html"]},
            ),
            (
                "frontend-source",
                {"package.json": '{"scripts":{}}', "src/main.js": "window.fixture = true;"},
                "src/main.js",
                {},
            ),
            (
                "backend-requirements",
                {"contract.md": "# Fictional requirements\n[附件](attachments/delivery.bin)"},
                "contract.md",
                {},
            ),
        ]
        for kind, files, entry, extra in scenarios:
            with self.subTest(kind=kind):
                for name, content in files.items():
                    self.write(name, content)
                attachment = "attachments/delivery.bin"
                self.write(attachment, "original attachment")
                included = [*files, attachment]
                self.profile(kind, included, included, entry, **extra)
                output = self.root / f"{kind}-read-count.zip"
                package.build(self.source, self.profile_path, output)

                read_counts: dict[str, int] = {}
                original_read = zipfile.ZipFile.read

                def counted_read(
                    archive: zipfile.ZipFile,
                    name: str | zipfile.ZipInfo,
                    *args: object,
                    **kwargs: object,
                ) -> bytes:
                    member = name.filename if isinstance(name, zipfile.ZipInfo) else str(name)
                    read_counts[member] = read_counts.get(member, 0) + 1
                    return original_read(archive, name, *args, **kwargs)

                with (
                    patch.object(zipfile.ZipFile, "read", new=counted_read),
                    patch.object(package, "_audit_markdown", wraps=package._audit_markdown) as audit,
                ):
                    package.verify(output)
                self.assertEqual(audit.call_args.args[0][attachment], b"")
                with zipfile.ZipFile(output) as archive:
                    expected_counts = {name: 1 for name in archive.namelist()}
                self.assertEqual(read_counts, expected_counts)

    def test_frontend_readme_mentions_optional_page_guide_only_when_included(self) -> None:
        self.write("package.json", '{"scripts":{}}')
        self.write("docs/ADD_PAGE.md", "Fictional page guide")
        self.profile("frontend-source", ["package.json", "docs/ADD_PAGE.md"], ["package.json"], "package.json")
        self.build_and_verify()
        with zipfile.ZipFile(self.output) as archive:
            readme = archive.read("README.md").decode("utf-8")
        self.assertIn("docs/ADD_PAGE.md", readme)

    def test_frontend_readme_without_package_json_does_not_assume_node_or_npm(self) -> None:
        self.write("index.html", "<main>Fictional static source</main>")
        self.write("styles.css", "main { color: black; }")
        self.profile("frontend-source", ["index.html", "styles.css"], ["index.html"], "index.html")
        self.build_and_verify()
        with zipfile.ZipFile(self.output) as archive:
            readme = archive.read("README.md").decode("utf-8")
        self.assertIn("read the declared entry above", readme)
        self.assertIn("does not specify Node.js or npm", readme)
        self.assertNotIn("directory containing `package.json`", readme)
        self.assertNotIn("install dependencies", readme)

    def test_rejects_missing_required_file(self) -> None:
        self.write("index.html", "ok")
        self.profile("frontend-source", ["index.html", "missing.json"], ["missing.json"], "index.html")
        with self.assertRaisesRegex(package.PackageError, "SOURCE-05"):
            package.build(self.source, self.profile_path, self.output)

    def test_missing_paths_fail_before_reading_payload_or_creating_output(self) -> None:
        self.write("assets/payload.bin", "payload must not be read")
        self.write("index.html", "<h1>Tg Studio</h1>")
        self.write("omitted.html", "existing but not allowlisted")
        scenarios = (
            (["index.html", "missing.md"], "index.html", []),
            (["index.html"], "missing.md", []),
            (["index.html"], "index.html", ["missing.md"]),
            (["index.html"], "index.html", ["omitted.html"]),
        )
        for required, entry, pages in scenarios:
            with self.subTest(required=required, entry=entry, pages=pages):
                self.profile(
                    "static-preview", ["assets", "index.html", "missing.md"],
                    required, entry, pages=pages,
                )
                output = self.root / "not-created" / "bundle.zip"
                with patch.object(Path, "read_bytes") as read_payload:
                    with self.assertRaises(package.PackageError) as caught:
                        package.build(self.source, self.profile_path, output)
                self.assertTrue(str(caught.exception).startswith("SOURCE-05"))
                self.assertIn(pages[0] if pages else "missing.md", str(caught.exception))
                read_payload.assert_not_called()
                self.assertFalse(output.parent.exists())

    def test_complete_sources_are_read_once_and_read_failure_keeps_diagnostic(self) -> None:
        self.write("contract.md", "# Tg Studio")
        self.write("assets/note.txt", "supporting note")
        self.profile(
            "backend-requirements", ["assets", "contract.md"],
            ["contract.md"], "contract.md",
        )
        profile = package._load_profile(self.profile_path)
        original_read_bytes = Path.read_bytes
        read_paths: list[Path] = []

        def counted_read_bytes(path: Path) -> bytes:
            read_paths.append(path)
            return original_read_bytes(path)

        with patch.object(Path, "read_bytes", new=counted_read_bytes):
            files = package._collect_files(self.source, profile)
        self.assertEqual(files, {"assets/note.txt": b"supporting note", "contract.md": b"# Tg Studio"})
        self.assertCountEqual(read_paths, [self.source / name for name in files])

        with patch.object(Path, "read_bytes", side_effect=PermissionError("private detail")):
            with self.assertRaises(package.PackageError) as caught:
                package.build(self.source, self.profile_path, self.output)
        self.assertTrue(str(caught.exception).startswith("SOURCE-04 unable to read allowlisted file"))
        self.assertIn('archive_name="assets/note.txt"', str(caught.exception))
        self.assertIn("error_type=PermissionError", str(caught.exception))
        self.assertNotIn("private detail", str(caught.exception))
        self.assertFalse(self.output.exists())

    def test_cli_identifies_unreadable_file_without_disclosing_os_error_detail(self) -> None:
        self.write("contract.md", "# Tg Studio")
        relative = "notes/迭代 草稿.md"
        self.write(relative, "Review note")
        self.profile("backend-requirements", ["contract.md", "notes"], ["contract.md"], "contract.md")
        source_root = self.source.resolve()
        unreadable = source_root / relative
        output = self.root / "delivery" / "bundle.zip"
        read_bytes = Path.read_bytes
        for exception in (PermissionError, OSError):
            with self.subTest(exception=exception.__name__):
                reads: list[Path] = []

                def fail_selected_file(path: Path) -> bytes:
                    actual_file = path.resolve()
                    reads.append(actual_file)
                    if actual_file == unreadable:
                        raise exception(f"internal-only-error-detail: {unreadable}")
                    return read_bytes(path)

                stderr = io.StringIO()
                with patch.object(Path, "read_bytes", new=fail_selected_file):
                    with redirect_stderr(stderr):
                        result = package.main([
                            "--source", str(self.source), "--profile", str(self.profile_path),
                            "--output", str(output),
                        ])
                diagnostic = stderr.getvalue()
                self.assertEqual(result, 2)
                self.assertTrue(diagnostic.startswith("SOURCE-04 unable to read allowlisted file"))
                self.assertIn(f"archive_name={json.dumps(relative, ensure_ascii=True)}", diagnostic)
                self.assertIn(f"error_type={exception.__name__}", diagnostic)
                self.assertNotIn(str(self.root), diagnostic)
                self.assertNotIn(str(self.root.resolve()), diagnostic)
                self.assertNotIn("internal-only-error-detail", diagnostic)
                self.assertNotIn("Traceback", diagnostic)
                self.assertEqual(reads, [source_root / "contract.md", unreadable])
                self.assertFalse(output.parent.exists())

    def test_cli_reports_multiple_missing_required_paths_and_does_not_create_zip(self) -> None:
        self.write("index.html", "fictional source content")
        self.profile(
            "frontend-source",
            ["index.html", "missing-a.json", "missing-b.json"],
            ["missing-a.json", "missing-b.json"],
            "index.html",
        )
        stderr = io.StringIO()
        with redirect_stderr(stderr):
            exit_code = package.main([
                "--source", str(self.source),
                "--profile", str(self.profile_path),
                "--output", str(self.output),
            ])
        message = stderr.getvalue().strip()
        self.assertEqual(exit_code, 2)
        self.assertTrue(
            message.startswith(
                "SOURCE-05 required file, entry, or page is missing from allowlisted files"
            )
        )
        self.assertIn('missing_count=2; missing_paths=["missing-a.json", "missing-b.json"]', message)
        self.assertFalse(self.output.exists())

    def test_missing_required_entry_and_pages_are_deduplicated_and_sorted(self) -> None:
        self.write("index.html", "ok")
        profile = {
            "include": ["index.html"],
            "required": ["z-missing.md", "a-missing.md"],
            "entry": "z-missing.md",
            "pages": ["a-missing.md", "b-missing.md", "z-missing.md"],
        }
        with self.assertRaises(package.PackageError) as caught:
            package._collect_files(self.source, profile)
        self.assertEqual(
            str(caught.exception),
            "SOURCE-05 required file, entry, or page is missing from allowlisted files "
            '(missing_count=3; missing_paths=["a-missing.md", "b-missing.md", "z-missing.md"])',
        )

    def test_missing_paths_are_limited_and_control_characters_are_json_escaped(self) -> None:
        self.write("index.html", "fictional payload that must not be printed")
        missing_paths = [f"path-{index:02}.md" for index in range(21)] + ["line\nbreak.md"]
        profile = {
            "include": ["index.html"],
            "required": missing_paths,
            "entry": "index.html",
            "pages": [],
        }
        with self.assertRaises(package.PackageError) as caught:
            package._collect_files(self.source, profile)
        message = str(caught.exception)
        self.assertIn("missing_count=22; missing_paths=", message)
        self.assertIn(r'"line\nbreak.md"', message)
        self.assertIn("omitted_count=2", message)
        self.assertEqual(message.count('", "'), 19)
        self.assertNotIn(str(self.source), message)
        self.assertNotIn("fictional payload", message)

    def test_cli_reports_uncovered_profile_paths_and_does_not_create_output_parent(self) -> None:
        output = self.root / "not-created" / "nested" / "bundle.zip"
        self.profile(
            "frontend-source",
            ["src"],
            ["z-missing.md", "src-copy/a-missing.md"],
            "z-missing.md",
        )
        stderr = io.StringIO()
        with patch.object(package, "_collect_files", wraps=package._collect_files) as collect_files:
            with redirect_stderr(stderr):
                exit_code = package.main([
                    "--source", str(self.source),
                    "--profile", str(self.profile_path),
                    "--output", str(output),
                ])
        message = stderr.getvalue().strip()
        self.assertEqual(exit_code, 2)
        collect_files.assert_not_called()
        self.assertIn(
            'PROFILE-09 required files and entry must be covered by include '
            '(uncovered_count=2; uncovered_paths=["src-copy/a-missing.md", "z-missing.md"])',
            message,
        )
        self.assertNotIn(str(self.source), message)
        self.assertFalse(output.parent.exists())
        self.assertFalse(os.path.lexists(output))

    def test_profile_uncovered_paths_are_limited_and_json_escaped(self) -> None:
        uncovered = [f"path-{index:02}.md" for index in range(21)] + ["line\nbreak.md"]
        self.profile("frontend-source", ["src"], uncovered, "path-20.md")
        with self.assertRaises(package.PackageError) as caught:
            package._load_profile(self.profile_path)
        message = str(caught.exception)
        self.assertIn("uncovered_count=22; uncovered_paths=", message)
        self.assertIn(r'"line\nbreak.md"', message)
        self.assertIn("omitted_count=2", message)
        self.assertNotIn(str(self.source), message)

    def test_markdown_with_bom_keeps_fence_scope_and_original_file(self) -> None:
        document = self.source / "handoff.md"
        notes = "~~~md\n[Example](draft-link.md)\n~~~\n# Handoff\n"
        document.write_bytes(notes.encode("utf-8-sig"))
        self.profile("backend-requirements", ["handoff.md"], ["handoff.md"], "handoff.md")
        self.build_and_verify()
        with zipfile.ZipFile(self.output) as archive:
            self.assertEqual(archive.read("handoff.md"), notes.encode("utf-8-sig"))

        document.write_text("~~~md\nExample\n~~~\n[Decision](decision.md)\n", encoding="utf-8-sig")
        rejected = self.root / "missing-decision.zip"
        with self.assertRaisesRegex(package.PackageError, r"MARKDOWN-01.*handoff\.md:4"):
            package.build(self.source, self.profile_path, rejected)
        self.assertFalse(rejected.exists())

    def test_markdown_relative_links_resolve_inside_package(self) -> None:
        self.write("docs/guide.md", """[trial](./ADD%5FTRIAL.md#step)\n\n[external](https://example.invalid/missing.md)\n\n[section](#local)\n\n```md\n[example](missing.md)\n```\n""")
        self.write("docs/ADD_TRIAL.md", "fictional trial")
        self.profile("frontend-source", ["docs"], ["docs/guide.md"], "docs/guide.md")
        self.build_and_verify()

    def test_fence_like_lines_with_info_do_not_expose_examples_or_hide_following_links(self) -> None:
        for fence in ("````", "~~~~"):
            with self.subTest(fence=fence):
                snippet = f"# Handoff\n\n{fence}markdown\n{fence}example\n[example](missing-example.md)\n{fence}\n"
                self.write("docs/guide.md", snippet + "[recipient](present.md)\n")
                self.write("docs/present.md", "actual handoff text")
                self.profile("backend-requirements", ["docs"], ["docs/guide.md"], "docs/guide.md")
                output = self.root / f"guide-{fence[0]}.zip"
                package.build(self.source, self.profile_path, output)
                package.verify(output)
                self.write("docs/guide.md", snippet + "[recipient](missing.md)\n")
                rejected = self.root / f"rejected-{fence[0]}.zip"
                with self.assertRaisesRegex(package.PackageError, "MARKDOWN-01.*docs/guide.md:7"):
                    package.build(self.source, self.profile_path, rejected)
                self.assertFalse(rejected.exists())

    def test_escaped_backtick_does_not_hide_a_following_relative_link(self) -> None:
        self.write("docs/guide.md", r"Literal \` [recipient](missing.md) and `example`.")
        self.profile("backend-requirements", ["docs"], ["docs/guide.md"], "docs/guide.md")
        with self.assertRaisesRegex(package.PackageError, "MARKDOWN-01.*docs/guide.md:1"):
            package.build(self.source, self.profile_path, self.output)

    def test_inline_markdown_target_preserves_balanced_and_escaped_parentheses(self) -> None:
        self.write("docs/guide.md", """[review](note(2).md "Review (2)")
[nested](review((final)).md#decision)
[escaped](note\\(2\\).md)
[angle](<review (2).md> 'Review note')
""")
        for name in ("note(2).md", "review((final)).md", "review (2).md"):
            self.write(f"docs/{name}", "handoff content")
        self.profile("backend-requirements", ["docs"], ["docs/guide.md"], "docs/guide.md")
        self.build_and_verify()
        self.write("docs/guide.md", "## Handoff\n[missing](review(3).md)\n")
        with self.assertRaisesRegex(package.PackageError, "MARKDOWN-01.*docs/guide.md:2"):
            package.build(self.source, self.profile_path, self.root / "rejected.zip")
        self.assertFalse((self.root / "rejected.zip").exists())

    def test_reference_markdown_links_resolve_with_normalized_labels_and_titles(self) -> None:
        self.write("docs/guide.md", """[setup][  INSTALL   Steps ]\n\n[space path][]\n\n[INSTALL steps]: <setup.md> \"Setup guide\"\n[space path]: <path with spaces.md> 'A title'\n""")
        self.write("docs/setup.md", "setup")
        self.write("docs/path with spaces.md", "spaces")
        self.profile("frontend-source", ["docs"], ["docs/guide.md"], "docs/guide.md")
        self.build_and_verify()

    def test_markdown_directory_links_follow_extractable_parent_paths(self) -> None:
        self.write("docs/guide.md", "[folder](review%20notes/)\n\n[package root](../)\n")
        self.write("docs/review notes/record.md", "review evidence")
        (self.source / "docs" / "empty").mkdir()
        self.profile("backend-requirements", ["docs"], ["docs/guide.md"], "docs/guide.md")
        self.build_and_verify()
        with zipfile.ZipFile(self.output) as archive:
            self.assertFalse(any(entry.is_dir() for entry in archive.infolist()))
            extracted = self.root / "recipient"
            archive.extractall(extracted)
        self.assertTrue((extracted / "docs" / "review notes").is_dir())
        for target in ("review%20notes/record.md/", "empty/"):
            with self.subTest(target=target):
                self.write("docs/guide.md", f"[folder]({target})\n")
                with self.assertRaisesRegex(package.PackageError, "MARKDOWN-01.*docs/guide.md:1"):
                    package.build(self.source, self.profile_path, self.root / "rejected.zip")
                self.assertFalse((self.root / "rejected.zip").exists())

    def test_rejects_missing_reference_markdown_target_during_build(self) -> None:
        self.write("docs/guide.md", "[setup][steps]\n\n[steps]: missing.md\n")
        self.profile("frontend-source", ["docs"], ["docs/guide.md"], "docs/guide.md")
        with self.assertRaisesRegex(package.PackageError, "MARKDOWN-01.*docs/guide.md:1"):
            package.build(self.source, self.profile_path, self.output)

    def test_rejects_reference_markdown_target_escaping_bundle(self) -> None:
        self.write("docs/guide.md", "[setup][]\n\n[setup]: ../../../outside.md\n")
        self.profile("frontend-source", ["docs"], ["docs/guide.md"], "docs/guide.md")
        with self.assertRaisesRegex(package.PackageError, "MARKDOWN-02.*docs/guide.md:1"):
            package.build(self.source, self.profile_path, self.output)

    def test_markdown_standalone_comments_keep_draft_links_out_of_the_audit(self) -> None:
        notes = "# Handoff\n\n<!-- old [draft](removed.md) -->\n<!--\n~~~\n[older](retired.md)\n-->\n"
        self.write("contract.md", notes)
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        self.build_and_verify()

        self.write("contract.md", notes + "\nOpen [current](current.md).\n")
        with self.assertRaisesRegex(package.PackageError, r"MARKDOWN-01.*contract\.md:9"):
            package.build(self.source, self.profile_path, self.root / "missing-current.zip")

    def test_markdown_shortcut_reference_requires_its_attachment(self) -> None:
        self.write("contract.md", "Read [ APPENDIX ] before signing.\n\n[Appendix]: attachment.md\n")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        with self.assertRaisesRegex(package.PackageError, r"MARKDOWN-01.*contract\.md:1"):
            package.build(self.source, self.profile_path, self.output)

        self.write("attachment.md", "Confirmation conditions")
        self.profile(
            "backend-requirements", ["contract.md", "attachment.md"], ["contract.md"], "contract.md",
        )
        self.build_and_verify()

    def test_md_shortcut_skips_inline_link_titles_and_escaped_brackets(self) -> None:
        self.write("contract.md", r'''
Use [Appendix](real.md "[Label]") and \[Label].
Use the empty inline [Label]() or an example code span `[Appendix]`.

[Appendix]: unused-example.md
[Label]: unused-label.md
''')
        self.write("real.md", "Review notes")
        self.profile("backend-requirements", ["contract.md", "real.md"], ["contract.md"], "contract.md")
        self.build_and_verify()

    def test_ignores_unused_reference_definitions_and_non_links_in_code(self) -> None:
        self.write("docs/guide.md", """An ordinary [bracketed] word.\n\n`[example][code]`\n\n```md\n[other][sample]\n[sample]: missing-in-fence.md\n```\n\n[unused]: absent.md\n[code]: missing-inline-code.md\n""")
        self.profile("frontend-source", ["docs"], ["docs/guide.md"], "docs/guide.md")
        self.build_and_verify()

    def test_reference_external_and_fragment_targets_are_skipped(self) -> None:
        self.write("docs/guide.md", """[external][url]\n[section][anchor]\n[placeholder](https://[example.invalid]/guide)\n\n[url]: https://example.invalid/missing.md \"Remote\"\n[anchor]: #section\n""")
        self.profile("frontend-source", ["docs"], ["docs/guide.md"], "docs/guide.md")
        self.build_and_verify()

    def test_standalone_verify_rejects_resigned_missing_reference_link(self) -> None:
        self.write("docs/guide.md", "[setup][steps]\n\n[steps]: present.md\n")
        self.write("docs/present.md", "present")
        self.profile("backend-requirements", ["docs"], ["docs/guide.md"], "docs/guide.md")
        self.build_and_verify()

        forged = self.root / "resigned-reference-link.zip"
        with zipfile.ZipFile(self.output) as original:
            items = {name: original.read(name) for name in original.namelist()}
        items["docs/guide.md"] = b"[setup][steps]\n\n[steps]: missing.md\n"
        manifest = json.loads(items["manifest.json"])
        manifest["files"]["docs/guide.md"] = package._sha(items["docs/guide.md"])
        items["manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
        items["SHA256SUMS"] = "".join(
            f"{digest}  {name}\n" for name, digest in sorted(manifest["files"].items())
        ).encode("utf-8")
        with zipfile.ZipFile(forged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, data in items.items():
                archive.writestr(name, data)
        with self.assertRaisesRegex(package.PackageError, "MARKDOWN-01.*docs/guide.md:1"):
            package.verify(forged)

    def test_rejects_missing_markdown_relative_link_during_build(self) -> None:
        self.write("docs/guide.md", "[trial](ADD_PAGE_TRIAL.md)")
        self.profile("frontend-source", ["docs"], ["docs/guide.md"], "docs/guide.md")
        with self.assertRaisesRegex(package.PackageError, "MARKDOWN-01.*docs/guide.md:1"):
            package.build(self.source, self.profile_path, self.output)

    def test_rejects_markdown_relative_link_escaping_bundle(self) -> None:
        self.write("docs/guide.md", "[outside](../../../outside.md)")
        self.profile("frontend-source", ["docs"], ["docs/guide.md"], "docs/guide.md")
        with self.assertRaisesRegex(package.PackageError, "MARKDOWN-02.*docs/guide.md:1"):
            package.build(self.source, self.profile_path, self.output)

    def test_standalone_verify_rejects_missing_markdown_link(self) -> None:
        payload = {
            "README.md": b"Fictional package\n",
            "entry.md": b"Fictional entry\n",
            "docs/guide.md": b"[missing](missing.md)\n",
        }
        manifest = {
            "schema_version": 1,
            "kind": "backend-requirements",
            "entry": "entry.md",
            "required": ["entry.md"],
            "pages": [],
            "files": {name: package._sha(content) for name, content in payload.items()},
        }
        sums = "".join(f"{digest}  {name}\n" for name, digest in sorted(manifest["files"].items())).encode()
        with zipfile.ZipFile(self.output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, content in payload.items():
                archive.writestr(name, content)
            archive.writestr("manifest.json", json.dumps(manifest).encode())
            archive.writestr("SHA256SUMS", sums)
        with self.assertRaisesRegex(package.PackageError, "MARKDOWN-01.*docs/guide.md:1"):
            package.verify(self.output)

    def test_static_preview_audits_htm_resources_and_accepts_legacy_entry(self) -> None:
        self.write("index.html", '<iframe src="detail.HTM"></iframe>')
        self.write("detail.HTM", '<h1>Detail</h1><img src="icon.svg">')
        self.profile("static-preview", ["index.html", "detail.HTM"], ["index.html"], "index.html")
        with self.assertRaisesRegex(package.PackageError, r'ASSET-03.*detail\.HTM.*icon\.svg'):
            package.build(self.source, self.profile_path, self.output)

        self.write("icon.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile(
            "static-preview", ["index.html", "detail.HTM", "icon.svg"], ["detail.HTM"],
            "detail.HTM", pages=["detail.HTM", "index.html"],
        )
        self.build_and_verify()

    def test_rejects_missing_static_asset(self) -> None:
        page = "pages/index.html"
        image = "assets/card icon.svg"
        self.write(page, '<img src="../assets/card%20icon.svg?sample=ignored#icon">')
        self.profile("static-preview", [page], [page], page, pages=[page])
        with self.assertRaises(package.PackageError) as caught:
            package.build(self.source, self.profile_path, self.output)
        self.assertEqual(
            str(caught.exception),
            'ASSET-03 static preview has an unresolved local resource reference '
            '(referencing_file="pages/index.html", missing_target="assets/card icon.svg")',
        )
        self.assertFalse(self.output.exists())

        self.write(image, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile("static-preview", [page, image], [page], page, pages=[page])
        self.build_and_verify()

    def test_static_css_comments_do_not_hide_or_create_runtime_references(self) -> None:
        self.write("index.html", """
<link rel="stylesheet" href="theme.css">
<style>/* background: url(old-inline.svg) */</style>
<h1 style="/* background: url(old-attribute.svg) */ color: navy">Preview</h1>
""")
        self.write("theme.css", """
/* @import "retired.css"; background: url(retired.svg) */
h1 { --marker: "/* literal */"; background-image: url(marker.svg); }
""")
        self.write("marker.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile(
            "static-preview", ["index.html", "theme.css", "marker.svg"], ["index.html"],
            "index.html", pages=["index.html"],
        )
        self.build_and_verify()
        self.write("theme.css", 'h1 { --marker: "/*"; background-image: url(missing.svg); }')
        candidate = self.root / "rejected.zip"
        with self.assertRaisesRegex(package.PackageError, 'ASSET-03.*missing_target="missing.svg"'):
            package.build(self.source, self.profile_path, candidate)
        self.assertFalse(candidate.exists())

    def test_css_text_can_show_resource_syntax_without_loading_it(self) -> None:
        self.write("index.html", '<link rel="stylesheet" href="theme.css"><h1>Preview</h1>')
        css = """
@import "actual.css";
h1::after { content: "Example: url(sample.svg)"; }
h1::before { content: 'Example: @import "sample.css"'; }
h1 { background-image: url("actual.svg"); }
"""
        self.write("theme.css", css)
        self.write("actual.css", "h1 { color: navy; }")
        self.write("actual.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile(
            "static-preview", ["index.html", "theme.css", "actual.css", "actual.svg"],
            ["index.html"], "index.html",
        )
        self.build_and_verify()
        for name in ["actual.css", "actual.svg"]:
            with self.subTest(name=name):
                self.write("theme.css", css.replace(name, "missing-" + name))
                with self.assertRaisesRegex(package.PackageError, "ASSET-03.*missing-" + name):
                    package.build(self.source, self.profile_path, self.root / "rejected.zip")

    def test_static_preview_checks_quoted_image_set_options(self) -> None:
        self.write("index.html", '<link rel="stylesheet" href="theme.css">')
        self.write("theme.css", r'''
h1::after { content: "image-set('sample.svg' 1x)"; }
h1 { background-image: image-set("card\ 1x.svg" type("image/svg+xml") 1x, url(card-2x.svg) 2x); }
''')
        self.write("card-2x.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile("static-preview", ["index.html", "theme.css", "card-2x.svg"], ["index.html"], "index.html")
        with self.assertRaisesRegex(package.PackageError, r"ASSET-03.*card 1x\.svg"):
            package.build(self.source, self.profile_path, self.output)
        self.write("card 1x.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile(
            "static-preview", ["index.html", "theme.css", "card 1x.svg", "card-2x.svg"],
            ["index.html"], "index.html",
        )
        self.build_and_verify()

    def test_css_url_keeps_escaped_spaces_parentheses_and_import_names(self) -> None:
        self.write("index.html", '<link rel="stylesheet" href="theme.css">')
        self.write("theme.css", r'''
@import "part\20 notes.css";
h1 { background-image: url(brand\ mark.svg), url(icon\(blue\).svg); }
''')
        self.write("part notes.css", "h1 { color: navy; }")
        for name in ("brand mark.svg", "icon(blue).svg"):
            self.write(name, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile(
            "static-preview", ["index.html", "theme.css", "part notes.css", "brand mark.svg", "icon(blue).svg"],
            ["index.html"], "index.html", pages=["index.html"],
        )
        self.build_and_verify()
        self.write("theme.css", r"h1 { background-image: url(missing\ mark.svg); }")
        with self.assertRaisesRegex(package.PackageError, 'ASSET-03.*missing_target="missing mark.svg"'):
            package.build(self.source, self.profile_path, self.root / "rejected.zip")

    def test_srcset_preserves_commas_in_urls_and_checks_other_candidates(self) -> None:
        gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
        self.write("index.html", f'<img srcset="{gif} 1x, marker,2x.svg 2x">')
        self.write("marker,2x.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile(
            "static-preview", ["index.html", "marker,2x.svg"], ["index.html"],
            "index.html", pages=["index.html"],
        )
        self.build_and_verify()
        self.write("index.html", f'<img srcset="{gif} 1x, missing.svg 2x">')
        with self.assertRaisesRegex(package.PackageError, 'ASSET-03.*missing_target="missing.svg"'):
            package.build(self.source, self.profile_path, self.root / "rejected.zip")
        self.assertEqual(list(package._srcset_urls("one.svg, two.svg")), ["one.svg", "two.svg"])

    def test_static_preview_checks_relative_navigation_and_download_targets(self) -> None:
        self.write("pages/index.html", """
<a href="detail.html?tab=history#task">Open detail</a>
<a href="../notes/export.txt" download>Get notes</a>
<a href="../notes/">Browse notes</a>
<a href="?tab=history">Same page</a>
<a href="#record">Same section</a>
<a href="https://example.invalid/reference">Public documentation</a>
<a href="mailto:review@example.invalid">Contact</a>
""")
        self.write("pages/detail.html", "<h1 id=task>Detail</h1>")
        self.write("notes/export.txt", "local download")
        self.profile("static-preview", ["pages", "notes"], ["pages/index.html"], "pages/index.html")
        self.build_and_verify()
        for href in ("detail-missing.html", "../notes/export.txt/"):
            with self.subTest(href=href):
                self.write("pages/index.html", f'<a href="{href}">Open</a>')
                rejected = self.root / "rejected.zip"
                with self.assertRaisesRegex(package.PackageError, "ASSET-03.*pages/index.html"):
                    package.build(self.source, self.profile_path, rejected)
                self.assertFalse(rejected.exists())

    def test_inline_svg_resource_links_support_the_legacy_xlink_attribute(self) -> None:
        self.write("index.html", """
<svg width="40" height="40">
  <image xlink:href="marker.svg" width="40" height="40"></image>
  <image href="marker.svg" xlink:href="unused.svg"></image>
  <use xlink:href="#local"></use>
  <filter id="local"><feImage xlink:href="marker.svg"></feImage></filter>
</svg>
""")
        self.write("marker.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile("static-preview", ["index.html", "marker.svg"], ["index.html"], "index.html")
        self.build_and_verify()
        for tag in ("image", "use", "feImage"):
            with self.subTest(tag=tag):
                self.write("index.html", f'<svg><{tag} xlink:href="missing.svg"></{tag}></svg>')
                with self.assertRaisesRegex(package.PackageError, 'ASSET-03.*missing_target="missing.svg"'):
                    package.build(self.source, self.profile_path, self.root / "rejected.zip")

    def test_static_preview_checks_local_html_form_targets_using_document_base(self) -> None:
        self.write("index.html", """
<base href="views/">
<form action="receipt.html">
  <button>Receipt</button>
  <button formaction="review%2EHTM?tab=notes">Review</button>
  <input type="submit" formaction="copy.html" value="Copy">
  <button type="button" formaction="unused.html">Open dialog</button>
  <button formmethod="dialog" formaction="unused.html">Close dialog</button>
</form>
<dialog><form method="dialog" action="unused.html">
  <button formaction="unused.html">Close</button>
</form></dialog>
<form action="#ready"></form>
""")
        for page in ("receipt.html", "review.HTM", "copy.html"):
            self.write(f"views/{page}", "<h1>Prototype result</h1>")
        self.profile("static-preview", ["index.html", "views"], ["index.html"], "index.html")
        self.build_and_verify()
        for element in (
            '<form action="missing.html"><button>Receipt</button></form>',
            '<form action="receipt.html"><button formaction="missing.html">Review</button></form>',
            '<form action="receipt.html"><input type="submit" formaction="missing.html"></form>',
        ):
            with self.subTest(element=element):
                self.write("index.html", '<base href="views/">' + element)
                rejected = self.root / "rejected.zip"
                with self.assertRaisesRegex(
                    package.PackageError,
                    'ASSET-03.*referencing_file="index.html", missing_target="views/missing.html"',
                ):
                    package.build(self.source, self.profile_path, rejected)
                self.assertFalse(rejected.exists())

    def test_static_resource_path_cannot_end_in_a_directory_delimiter(self) -> None:
        self.write("index.html", '<img src="marker.svg" alt="Marker">')
        self.write("marker.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile("static-preview", ["index.html", "marker.svg"], ["index.html"], "index.html")
        self.build_and_verify()
        for html in ('<img src="marker.svg/" alt="Marker">', '<style>h1 { background: url(marker.svg/.); }</style>'):
            with self.subTest(html=html):
                self.write("index.html", html)
                rejected = self.root / "rejected.zip"
                with self.assertRaisesRegex(
                    package.PackageError, 'ASSET-03.*missing_target="marker.svg", expects_directory=true',
                ):
                    package.build(self.source, self.profile_path, rejected)
                self.assertFalse(rejected.exists())

    def test_missing_asset_diagnostic_omits_encoded_absolute_paths(self) -> None:
        for reference in ("%2Fexample%2Fprivate-image.svg", "X%3A%5Cexample%5Cprivate-image.svg"):
            with self.subTest(reference=reference):
                with self.assertRaises(package.PackageError) as caught:
                    package._resolve_reference("pages/index.html", reference, {})
                self.assertEqual(
                    str(caught.exception),
                    'ASSET-03 static preview has an unresolved local resource reference '
                    '(referencing_file="pages/index.html")',
                )

    def test_build_reports_distinct_missing_references_before_writing_a_zip(self) -> None:
        index = '<a href="pages/detail.html">Detail</a><img src="logo.svg"><img src="logo.svg">'
        self.write("index.html", index)
        self.write("pages/detail.html", '<link rel="stylesheet" href="../theme.css"><script src="detail.js"></script>')
        self.write("theme.css", 'main { background: url(texture.svg); }')
        files = ["index.html", "pages/detail.html", "theme.css"]
        self.profile("static-preview", files, ["index.html"], "index.html", pages=files[:2])

        with self.assertRaises(package.PackageError) as caught:
            package.build(self.source, self.profile_path, self.output)
        diagnostic = str(caught.exception)
        self.assertEqual(diagnostic.count("ASSET-03"), 3)
        self.assertEqual(diagnostic.count('missing_target="logo.svg"'), 1)
        self.assertIn('referencing_file="pages/detail.html", missing_target="pages/detail.js"', diagnostic)
        self.assertIn('referencing_file="theme.css", missing_target="texture.svg"', diagnostic)
        self.assertFalse(self.output.exists())

        self.write("index.html", index + "".join(f'<img src="icon-{i}.svg">' for i in range(22)))
        with self.assertRaises(package.PackageError) as capped:
            package.build(self.source, self.profile_path, self.output)
        self.assertEqual(str(capped.exception).count("missing_target="), 20)
        self.assertIn("omitted_count=5", str(capped.exception))

        self.write("index.html", index + '<script src="https://example.invalid/app.js"></script>')
        with self.assertRaisesRegex(package.PackageError, 'ASSET-01.*referencing_file="index.html"'):
            package.build(self.source, self.profile_path, self.output)
        self.assertFalse(self.output.exists())

    def test_rejects_missing_object_data_and_video_poster(self) -> None:
        cases = [
            ('<object data="missing.pdf"></object>', "object data"),
            ('<video poster="missing.png"></video>', "video poster"),
        ]
        for index, (html, label) in enumerate(cases):
            with self.subTest(reference=label):
                entry = f"index-{index}.html"
                self.write(entry, html)
                self.profile("static-preview", [entry], [entry], entry, pages=[entry])
                with self.assertRaisesRegex(package.PackageError, "ASSET-03"):
                    package.build(self.source, self.profile_path, self.output)

    def test_rejects_remote_and_absolute_object_data_and_video_poster(self) -> None:
        references = [
            '<object data="https://example.invalid/file.pdf"></object>',
            '<object data="/files/file.pdf"></object>',
            '<video poster="https://example.invalid/poster.png"></video>',
            '<video poster="/images/poster.png"></video>',
        ]
        for index, html in enumerate(references):
            with self.subTest(html=html):
                entry = f"index-{index}.html"
                self.write(entry, html)
                self.profile("static-preview", [entry], [entry], entry, pages=[entry])
                with self.assertRaisesRegex(package.PackageError, "ASSET-01"):
                    package.build(self.source, self.profile_path, self.output)

    def test_allows_local_object_data_and_video_poster_resources(self) -> None:
        data_uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/hXcAAAAASUVORK5CYII="
        self.write("index.html", f'<object data="docs/guide.pdf"></object><video poster="images/poster.png"></video><video poster="{data_uri}"></video>')
        self.write("docs/guide.pdf", "Fictional embedded guide")
        self.write("images/poster.png", "Fictional poster image")
        self.profile("static-preview", ["index.html", "docs/guide.pdf", "images/poster.png"], ["index.html"], "index.html", pages=["index.html"])
        self.build_and_verify()

    def test_static_preview_follows_relative_html_base_for_pages_and_assets(self) -> None:
        self.write("index.html", """
<template><base href="inactive/"></template>
<base href="./parts/"><base href="unused/">
<link rel="stylesheet" href="styles/theme.css">
<style>body { background-image: url(icon.svg); }</style>
<a href="detail.html">Open</a><img src="icon.svg">
""")
        self.write("parts/styles/theme.css", "html { background-image: url('../icon.svg'); }")
        self.write("parts/icon.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.write("parts/detail.html", "<h1>Detail</h1>")
        include = ["index.html", "parts/styles/theme.css", "parts/icon.svg", "parts/detail.html"]
        self.profile("static-preview", include, ["index.html"], "index.html")
        self.build_and_verify()

        self.profile("static-preview", include[:-1], ["index.html"], "index.html")
        with self.assertRaisesRegex(package.PackageError, r"ASSET-03.*parts/detail\.html"):
            package.build(self.source, self.profile_path, self.root / "missing-detail.zip")

    def test_navigation_with_a_file_base_checks_the_target_even_for_fragments(self) -> None:
        self.write("index.html", '<base href="parts/detail.html"><a href="#facts">Open</a>')
        self.profile("static-preview", ["index.html"], ["index.html"], "index.html")
        with self.assertRaisesRegex(package.PackageError, r"ASSET-03.*parts/detail\.html"):
            package.build(self.source, self.profile_path, self.output)
        self.write("parts/detail.html", '<h1 id="facts">Detail</h1>')
        self.profile("static-preview", ["index.html", "parts/detail.html"], ["index.html"], "index.html")
        self.build_and_verify()

    def test_static_preview_requires_a_local_base_url(self) -> None:
        self.profile("static-preview", ["index.html"], ["index.html"], "index.html")
        for value in ["https://example.invalid/parts/", "/parts/", "../parts/"]:
            with self.subTest(value=value):
                self.write("index.html", f'<base href="{value}"><img src="icon.svg">')
                with self.assertRaisesRegex(package.PackageError, r"ASSET-0[12]"):
                    package.build(self.source, self.profile_path, self.output)

    def test_checks_the_first_duplicate_html_attribute_like_the_browser(self) -> None:
        self.write("index.html", '<img alt="Preview" src="active.svg" src="other.svg">')
        self.write("other.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile("static-preview", ["index.html", "other.svg"], ["index.html"], "index.html")
        with self.assertRaisesRegex(package.PackageError, r'ASSET-03.*active\.svg'):
            package.build(self.source, self.profile_path, self.output)
        self.assertFalse(self.output.exists())

        self.write("active.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        self.profile("static-preview", ["index.html", "active.svg"], ["index.html"], "index.html")
        self.build_and_verify()

    def test_rejects_remote_runtime_resource(self) -> None:
        self.write("index.html", '<script src="https://example.invalid/app.js"></script>')
        self.profile("static-preview", ["index.html"], ["index.html"], "index.html", pages=["index.html"])
        with self.assertRaisesRegex(package.PackageError, "ASSET-01"):
            package.build(self.source, self.profile_path, self.output)

    def test_malformed_external_runtime_reference_reports_input_file(self) -> None:
        self.write("index.html", '<img src="https://[example.invalid]/asset.svg">')
        self.profile("static-preview", ["index.html"], ["index.html"], "index.html", pages=["index.html"])
        stderr = io.StringIO()
        with redirect_stderr(stderr):
            status = package.main(["--source", str(self.source), "--profile", str(self.profile_path)])
        self.assertEqual(status, 2)
        self.assertIn('ASSET-01 static preview contains an invalid external runtime reference (referencing_file="index.html")', stderr.getvalue())
        self.assertNotIn("example.invalid", stderr.getvalue())
        self.assertFalse((self.root / "deliveries" / "fixture.zip").exists())

    def test_static_failure_names_the_member_without_echoing_its_contents(self) -> None:
        entry = "index.html"
        page = "pages/详情 预览.html"
        script = "assets/交互.js"
        style = "assets/主题.css"
        safe = {
            entry: b"<h1>Home</h1>",
            page: '<script src="../assets/交互.js"></script>'.encode("utf-8"),
            script: b"window.fixture = true;",
            style: b"body { color: black; }",
        }
        self.profile("static-preview", list(safe), [entry], entry, pages=[entry, page])
        source_cases = [
            ("ASSET-01", style, b'body { background: url("https://example.invalid/private-marker"); }'),
            ("ASSET-02", page, b'<base href="../../private-marker/"><h1>Detail</h1>'),
            ("ASSET-04", page, b"\xff"),
            ("ASSET-05", style, b"\xff"),
            ("ASSET-07", script, b"export const private_marker = true;"),
            ("ASSET-07", page, b'<script type="module">window.private_marker = true;</script>'),
            ("ASSET-08", script, b'fetch("private-marker");'),
            ("ASSET-08", page, b'<script>fetch("private-marker");</script>'),
            ("ASSET-09", script, b"\xff"),
            ("ASSET-10", style, b'@import "data:text/css,private-marker";'),
        ]
        for code, target, data in source_cases:
            with self.subTest(code=code, target=target):
                for name, original in safe.items():
                    path = self.source / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(data if name == target else original)
                stderr = io.StringIO()
                with redirect_stderr(stderr):
                    status = package.main([
                        "--source", str(self.source), "--profile", str(self.profile_path),
                        "--output", str(self.output),
                    ])
                self.assertEqual(status, 2)
                diagnostic = stderr.getvalue()
                self.assertTrue(diagnostic.startswith(code + " "))
                self.assertIn(f"referencing_file={json.dumps(target, ensure_ascii=True)}", diagnostic)
                self.assertNotIn("private-marker", diagnostic)
                self.assertNotIn("private_marker", diagnostic)
                self.assertNotIn("example.invalid", diagnostic)
                self.assertNotIn(str(self.root), diagnostic)
                self.assertFalse(self.output.exists())

    def test_rejects_executable_data_uri_contexts_during_build(self) -> None:
        cases = [
            ("script", '<script src="data:text/javascript,fetch(1)"></script>', None),
            ("iframe", '<iframe src="data:text/html,%3Cscript%3Efetch(1)%3C/script%3E"></iframe>', None),
            ("srcdoc", '<iframe srcdoc="&lt;script&gt;fetch(1)&lt;/script&gt;"></iframe>', None),
            ("object", '<object data="data:text/html,%3Cscript%3Efetch(1)%3C/script%3E"></object>', None),
            ("embed", '<embed src="data:text/html,%3Cscript%3Efetch(1)%3C/script%3E">', None),
            ("stylesheet-link", '<link rel="stylesheet" href="data:text/css,body%7Bcolor:red%7D">', None),
            ("modulepreload-link", '<link rel="modulepreload" href="data:text/javascript,fetch(1)">', None),
            ("css-import", '<link rel="stylesheet" href="style.css">', '@import url("data:text/css,body%7Bcolor:red%7D");'),
        ]
        for index, (label, html, css) in enumerate(cases):
            with self.subTest(context=label):
                entry = f"index-{index}.html"
                included = [entry]
                self.write(entry, html)
                if css is not None:
                    stylesheet = f"style-{index}.css"
                    self.write(entry, html.replace('href="style.css"', f'href="{stylesheet}"'))
                    self.write(stylesheet, css)
                    included.append(stylesheet)
                self.profile("static-preview", included, [entry], entry, pages=[entry])
                with self.assertRaisesRegex(package.PackageError, "ASSET-10"):
                    package.build(self.source, self.profile_path, self.output)

    def test_allows_non_executable_embedded_raster_images(self) -> None:
        data_uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/hXcAAAAASUVORK5CYII="
        self.write("index.html", f'<img alt="fictional pixel" src="{data_uri}"><div class="pixel"></div>')
        self.write("style.css", f'.pixel {{ background-image: url("{data_uri}"); }}')
        self.profile("static-preview", ["index.html", "style.css"], ["index.html"], "index.html", pages=["index.html"])
        self.build_and_verify()

    def test_verify_reaudits_executable_data_uri_in_resigned_static_archive(self) -> None:
        self.write("index.html", '<main>Fictional preview</main>')
        self.profile("static-preview", ["index.html"], ["index.html"], "index.html", pages=["index.html"])
        self.build_and_verify()
        forged = self.root / "resigned-active-data.zip"
        with zipfile.ZipFile(self.output) as original:
            payload = {name: original.read(name) for name in original.namelist() if name not in {"manifest.json", "SHA256SUMS"}}
        payload["index.html"] = b'<script src="data:text/javascript,fetch(1)"></script>'
        manifest = {
            "schema_version": 1,
            "kind": "static-preview",
            "name": "Fictional fixture",
            "entry": "index.html",
            "required": ["index.html"],
            "pages": ["index.html"],
            "files": {name: package._sha(data) for name, data in sorted(payload.items())},
        }
        manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
        sums = "".join(f"{digest}  {name}\n" for name, digest in sorted(manifest["files"].items())).encode("utf-8")
        with zipfile.ZipFile(forged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, data in payload.items():
                archive.writestr(name, data)
            archive.writestr("manifest.json", manifest_bytes)
            archive.writestr("SHA256SUMS", sums)
        with self.assertRaisesRegex(package.PackageError, 'ASSET-10.*referencing_file="index.html"'):
            package.verify(forged)

    def test_verify_reaudits_missing_object_data_and_video_poster_in_resigned_archive(self) -> None:
        self.write("index.html", '<main>Fictional preview</main>')
        self.profile("static-preview", ["index.html"], ["index.html"], "index.html", pages=["index.html"])
        self.build_and_verify()
        with zipfile.ZipFile(self.output) as original:
            base_payload = {
                name: original.read(name)
                for name in original.namelist()
                if name not in {"manifest.json", "SHA256SUMS"}
            }

        cases = [
            ("resigned-missing-object-data.zip", b'<object data="missing.pdf"></object>'),
            ("resigned-missing-video-poster.zip", b'<video poster="missing.png"></video>'),
        ]
        for filename, html in cases:
            with self.subTest(archive=filename):
                payload = dict(base_payload)
                payload["index.html"] = html
                manifest = {
                    "schema_version": 1,
                    "kind": "static-preview",
                    "name": "Fictional fixture",
                    "entry": "index.html",
                    "required": ["index.html"],
                    "pages": ["index.html"],
                    "files": {name: package._sha(data) for name, data in sorted(payload.items())},
                }
                manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
                sums = "".join(
                    f"{digest}  {name}\n" for name, digest in sorted(manifest["files"].items())
                ).encode("utf-8")
                forged = self.root / filename
                with zipfile.ZipFile(forged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                    for name, content in payload.items():
                        archive.writestr(name, content)
                    archive.writestr("manifest.json", manifest_bytes)
                    archive.writestr("SHA256SUMS", sums)
                with self.assertRaisesRegex(package.PackageError, "ASSET-03"):
                    package.verify(forged)

    def test_rejects_missing_inline_css_asset(self) -> None:
        self.write("index.html", '<div style="background:url(./missing.png)"></div>')
        self.profile("static-preview", ["index.html"], ["index.html"], "index.html", pages=["index.html"])
        with self.assertRaisesRegex(package.PackageError, "ASSET-03"):
            package.build(self.source, self.profile_path, self.output)

    def test_rejects_missing_css_import(self) -> None:
        self.write("index.html", '<link rel="stylesheet" href="app.css">')
        self.write("app.css", '@import "missing.css";')
        self.profile("static-preview", ["index.html", "app.css"], ["index.html"], "index.html", pages=["index.html"])
        with self.assertRaisesRegex(package.PackageError, "ASSET-03"):
            package.build(self.source, self.profile_path, self.output)

    def test_rejects_remote_css_import(self) -> None:
        self.write("index.html", '<link rel="stylesheet" href="app.css">')
        self.write("app.css", '@import url("https://example.invalid/theme.css");')
        self.profile("static-preview", ["index.html", "app.css"], ["index.html"], "index.html", pages=["index.html"])
        with self.assertRaisesRegex(package.PackageError, "ASSET-01"):
            package.build(self.source, self.profile_path, self.output)

    def test_static_preview_keeps_embedded_json_as_data(self) -> None:
        embedded = (
            '<script type="application/json" id="data">{"help":"Example fetch()"}</script>'
            '<script type="application/ld+json">{"description":"Example import()"}</script>'
        )
        self.write("index.html", embedded + '<script>document.title = "Preview";</script>')
        self.profile("static-preview", ["index.html"], ["index.html"], "index.html")
        self.build_and_verify()

        self.write("index.html", embedded + '<script>fetch("details.json");</script>')
        with self.assertRaisesRegex(package.PackageError, "ASSET-08"):
            package.build(self.source, self.profile_path, self.root / "network.zip")

    def test_static_preview_checks_module_imports_after_a_javascript_bom(self) -> None:
        self.write("index.html", '<h1>Preview</h1><script src="main.js"></script>')
        self.write("prepare.js", 'document.body.classList.add("prepared");')
        self.write("main.js", '\ufeffimport "./prepare.js";')
        self.profile(
            "static-preview", ["index.html", "main.js", "prepare.js"], ["index.html"], "index.html",
        )
        with self.assertRaisesRegex(package.PackageError, "ASSET-07"):
            package.build(self.source, self.profile_path, self.output)
        self.assertFalse(self.output.exists())

        self.write("index.html", '<script>\ufeffimport "./prepare.js";</script>')
        with self.assertRaisesRegex(package.PackageError, "ASSET-07"):
            package.build(self.source, self.profile_path, self.output)

        self.write("index.html", '<h1>Preview</h1><script src="main.js"></script>')
        script = '\ufeffdocument.querySelector("h1").textContent = "Loaded";'
        self.write("main.js", script)
        self.build_and_verify()
        with zipfile.ZipFile(self.output) as archive:
            self.assertEqual(archive.read("main.js"), script.encode("utf-8"))

    def test_rejects_module_script_and_javascript_imports(self) -> None:
        cases = [
            ('<script type="module" src="app.js"></script>', "window.fixture = true;", "ASSET-07"),
            ('<script src="app.js"></script>', "import './feature.js';", "ASSET-07"),
            ('<script src="app.js"></script>', "import('./feature.js');", "ASSET-07"),
            ('<script src="app.js"></script>', 'export const title = "Preview";', "ASSET-07"),
            ('<script src="app.js"></script>', 'export default function show() {}', "ASSET-07"),
            ('<script src="app.js"></script>', 'const title = "Preview";\nexport{title};', "ASSET-07"),
        ]
        for html, script, expected in cases:
            with self.subTest(html=html, script=script):
                self.write("index.html", html)
                self.write("app.js", script)
                self.write("feature.js", "window.fixture = true;")
                self.profile("static-preview", ["index.html", "app.js", "feature.js"], ["index.html"], "index.html", pages=["index.html"])
                with self.assertRaisesRegex(package.PackageError, expected):
                    package.build(self.source, self.profile_path, self.output)
                for rel in ("index.html", "app.js", "feature.js"):
                    (self.source / rel).unlink()

    def test_static_preview_allows_module_syntax_in_help_text(self) -> None:
        self.write("index.html", '<script src="app.js"></script>')
        self.write("app.js", 'document.title = "Example: export const title";')
        self.profile("static-preview", ["index.html", "app.js"], ["index.html"], "index.html")
        self.build_and_verify()

    def test_rejects_common_javascript_network_apis(self) -> None:
        for api in ("fetch('/data')", "new XMLHttpRequest()", "new WebSocket('ws://example.invalid')", "axios.get('/data')"):
            with self.subTest(api=api):
                self.write("index.html", '<script src="app.js"></script>')
                self.write("app.js", f"{api};")
                self.profile("static-preview", ["index.html", "app.js"], ["index.html"], "index.html", pages=["index.html"])
                with self.assertRaisesRegex(package.PackageError, "ASSET-08"):
                    package.build(self.source, self.profile_path, self.output)
                (self.source / "index.html").unlink()
                (self.source / "app.js").unlink()

    def test_rejects_forbidden_directory(self) -> None:
        self.write("src/node_modules/package/index.js")
        self.profile("frontend-source", ["src"], ["src/node_modules/package/index.js"], "src/node_modules/package/index.js")
        with self.assertRaisesRegex(package.PackageError, "PROFILE-02"):
            package.build(self.source, self.profile_path, self.output)

    def test_rejects_traversal_profile(self) -> None:
        self.profile("frontend-source", ["../secret.txt"], ["../secret.txt"], "../secret.txt")
        with self.assertRaisesRegex(package.PackageError, "PROFILE-01"):
            package.build(self.source, self.profile_path, self.output)

    def test_rejects_ascii_space_or_period_at_end_of_path_components(self) -> None:
        cases = (
            "folder./file.txt",
            "folder /file.txt",
            "folder/file.",
            "folder/file ",
        )
        self.output.write_bytes(b"previous candidate")
        for rel in cases:
            with self.subTest(rel=rel):
                self.profile("frontend-source", [rel], [rel], rel)
                with self.assertRaisesRegex(package.PackageError, "PROFILE-01"):
                    package.build(self.source, self.profile_path, self.output)
                self.assertEqual(self.output.read_bytes(), b"previous candidate")

    def test_rejects_ascii_trailing_character_in_required_profile_path(self) -> None:
        self.write("contract.md")
        self.profile("backend-requirements", ["contract.md"], ["contract.md."], "contract.md")
        with self.assertRaisesRegex(package.PackageError, "PROFILE-01"):
            package.build(self.source, self.profile_path, self.output)

    def test_accepts_normal_unicode_dotfiles_internal_spaces_and_nested_paths(self) -> None:
        self.write("contract.md")
        self.write("docs/README.md", "fictional nested readme")
        self.write("docs/.private/中文 文件/guide.v1.md", "fictional nested guide")
        self.profile(
            "backend-requirements",
            ["contract.md", "docs"],
            ["contract.md"],
            "contract.md",
        )
        self.build_and_verify()

    def test_build_rejects_file_parent_conflicts_without_publishing_output(self) -> None:
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        collisions = (
            {"contract.md": b"fictional", "slot": b"file", "slot/child.txt": b"child"},
            {"contract.md": b"fictional", "slot/child.txt": b"child", "slot": b"file"},
            {"contract.md": b"fictional", "Slot": b"file", "slot/child.txt": b"child"},
            {"contract.md": b"fictional", "README.md/child.txt": b"metadata conflict"},
        )
        for index, files in enumerate(collisions):
            with self.subTest(paths=tuple(files)):
                output = self.root / f"conflict-{index}.zip"
                with patch.object(package, "_collect_files", return_value=files):
                    with self.assertRaisesRegex(package.PackageError, "SOURCE-03"):
                        package.build(self.source, self.profile_path, output)
                self.assertFalse(os.path.lexists(output))
                self.assertEqual(list(self.root.glob(f".{output.name}.*.tmp")), [])

    def test_collect_reports_duplicate_and_reserved_paths_before_reading_conflict_payload(self) -> None:
        self.write("contract.md", "fictional contract")
        self.write("slot/child.txt", "fictional child payload")
        self.profile(
            "backend-requirements",
            ["slot", "slot/child.txt", "contract.md"],
            ["contract.md"],
            "contract.md",
        )
        original_read_bytes = Path.read_bytes
        source_root = self.source.resolve()
        read_paths: list[Path] = []

        def counted_read_bytes(path: Path) -> bytes:
            read_paths.append(path.resolve())
            return original_read_bytes(path)

        with patch.object(Path, "read_bytes", new=counted_read_bytes):
            with self.assertRaises(package.PackageError) as caught:
                package.build(self.source, self.profile_path, self.output)
        self.assertIn(
            'SOURCE-03 duplicate or reserved archive path (archive_name="slot/child.txt"; reason=duplicate)',
            str(caught.exception),
        )
        self.assertNotIn(str(self.source), str(caught.exception))
        self.assertNotIn("fictional child payload", str(caught.exception))
        self.assertEqual(read_paths.count(source_root / "slot/child.txt"), 1)
        self.assertFalse(os.path.lexists(self.output))

        self.write("README.md", "fictional reserved metadata")
        self.profile("backend-requirements", ["README.md", "contract.md"], ["contract.md"], "contract.md")
        read_paths.clear()
        with patch.object(Path, "read_bytes", new=counted_read_bytes):
            with self.assertRaises(package.PackageError) as caught:
                package.build(self.source, self.profile_path, self.output)
        self.assertIn(
            'SOURCE-03 duplicate or reserved archive path (archive_name="README.md"; reason=reserved)',
            str(caught.exception),
        )
        self.assertNotIn(str(self.source), str(caught.exception))
        self.assertNotIn("fictional reserved metadata", str(caught.exception))
        self.assertNotIn(source_root / "README.md", read_paths)
        self.assertFalse(os.path.lexists(self.output))

    def test_verify_rejects_signed_file_parent_conflicts_in_any_order(self) -> None:
        cases = (
            {"contract.md": b"fictional", "slot": b"file", "slot/child.txt": b"child"},
            {"contract.md": b"fictional", "slot/child.txt": b"child", "slot": b"file"},
            {"contract.md": b"fictional", "Slot": b"file", "slot/child.txt": b"child"},
            {"contract.md": b"fictional", "README.md/child.txt": b"metadata conflict"},
        )
        for index, payload in enumerate(cases):
            with self.subTest(paths=tuple(payload)):
                forged = self.root / f"file-parent-conflict-{index}.zip"
                self.write_resigned_archive(forged, payload)
                with self.assertRaisesRegex(package.PackageError, "VERIFY-01"):
                    package.verify(forged)

    def test_verify_rejects_signed_paths_with_trailing_ascii_space_or_period(self) -> None:
        cases = (
            {"contract.md": b"fictional", "notes/readme": b"base", "notes/readme.": b"dot alias"},
            {"contract.md": b"fictional", "notes/readme": b"base", "notes/readme ": b"space alias"},
            {"contract.md": b"fictional", "folder./child.txt": b"dot parent"},
            {"contract.md": b"fictional", "folder /child.txt": b"space parent"},
        )
        for index, payload in enumerate(cases):
            with self.subTest(paths=tuple(payload)):
                forged = self.root / f"trailing-path-component-{index}.zip"
                self.write_resigned_archive(forged, payload)
                with self.assertRaisesRegex(package.PackageError, "PROFILE-01"):
                    package.verify(forged)

    def test_rejects_non_string_profile_kind(self) -> None:
        for kind in ({"unexpected": "object"}, ["static-preview"]):
            with self.subTest(kind=kind):
                self.profile(kind, ["index.html"], ["index.html"], "index.html")
                with self.assertRaisesRegex(package.PackageError, "PROFILE-05"):
                    package._load_profile(self.profile_path)

    def test_rejects_symlink_source(self) -> None:
        self.write("real.txt")
        try:
            (self.source / "alias.txt").symlink_to(self.source / "real.txt")
        except OSError as exc:
            self.skipTest(f"symlink creation is unavailable: {type(exc).__name__}")
        self.profile("frontend-source", ["alias.txt"], ["alias.txt"], "alias.txt")
        with self.assertRaisesRegex(package.PackageError, "SOURCE-01"):
            package.build(self.source, self.profile_path, self.output)

    def test_rejects_output_inside_source(self) -> None:
        self.write("index.html")
        self.profile("frontend-source", ["index.html"], ["index.html"], "index.html")
        with self.assertRaisesRegex(package.PackageError, "PATH-03"):
            package.build(self.source, self.profile_path, self.source / "bundle.zip")

    def test_verify_detects_tampered_payload(self) -> None:
        entry = "docs/交付 说明.md"
        attachment = "attachments/交付件.bin"
        self.write(entry, "[交付附件](../attachments/交付件.bin)")
        self.write(attachment, "original attachment")
        self.write("checks.md", "unrelated")
        self.profile("backend-requirements", [entry, attachment, "checks.md"], [entry], entry)
        self.build_and_verify()
        for changed_path in (entry, attachment):
            with self.subTest(changed=changed_path):
                tampered = self.root / "tampered.zip"
                with zipfile.ZipFile(self.output) as original, zipfile.ZipFile(tampered, "w") as changed:
                    for name in original.namelist():
                        data = b"changed" if name == changed_path else original.read(name)
                        changed.writestr(name, data)
                stderr = io.StringIO()
                with redirect_stderr(stderr):
                    self.assertEqual(package.main(["--verify", str(tampered)]), 2)
                self.assertIn("VERIFY-07 file hash does not match manifest", stderr.getvalue())
                self.assertIn(f"archive_name={json.dumps(changed_path)}", stderr.getvalue())
                self.assertNotIn(str(self.root), stderr.getvalue())
                self.assertNotIn("checks.md", stderr.getvalue())

    def test_verify_rejects_special_files_and_dos_directories(self) -> None:
        self.write("note.txt", "unchanged fictional payload")
        self.profile("backend-requirements", ["note.txt"], ["note.txt"], "note.txt")
        self.build_and_verify()

        cases = [
            ("symlink", 3, 0o120777 << 16),
            ("fifo", 3, 0o010600 << 16),
            ("character-device", 3, 0o020600 << 16),
            ("dos-directory", 0, 0x10),
        ]
        for label, create_system, external_attr in cases:
            with self.subTest(entry_type=label):
                tampered = self.root / f"{label}.zip"
                with zipfile.ZipFile(self.output) as original, zipfile.ZipFile(tampered, "w") as changed:
                    for source_info in original.infolist():
                        info = zipfile.ZipInfo(source_info.filename, source_info.date_time)
                        info.compress_type = source_info.compress_type
                        info.create_system = source_info.create_system
                        info.external_attr = source_info.external_attr
                        if source_info.filename == "note.txt":
                            info.create_system = create_system
                            info.external_attr = external_attr
                        changed.writestr(info, original.read(source_info.filename))
                with self.assertRaisesRegex(package.PackageError, "VERIFY-02"):
                    package.verify(tampered)

    def test_verify_accepts_regular_files_without_unix_type_bits(self) -> None:
        self.write("note.txt", "unchanged fictional payload")
        self.profile("backend-requirements", ["note.txt"], ["note.txt"], "note.txt")
        self.build_and_verify()
        compatible = self.root / "no-unix-type.zip"
        with zipfile.ZipFile(self.output) as original, zipfile.ZipFile(compatible, "w") as changed:
            for source_info in original.infolist():
                info = zipfile.ZipInfo(source_info.filename, source_info.date_time)
                info.compress_type = source_info.compress_type
                info.create_system = source_info.create_system
                info.external_attr = source_info.external_attr
                if source_info.filename == "note.txt":
                    info.create_system = 3
                    info.external_attr = 0o644 << 16
                changed.writestr(info, original.read(source_info.filename))
        package.verify(compatible)

    def test_verify_reaudits_resigned_static_archive(self) -> None:
        self.write("index.html", '<script src="app.js"></script>')
        self.write("app.js", "window.fixture = true;")
        self.profile("static-preview", ["index.html", "app.js"], ["index.html"], "index.html", pages=["index.html"])
        self.build_and_verify()
        forged = self.root / "resigned.zip"
        with zipfile.ZipFile(self.output) as original:
            payload = {name: original.read(name) for name in original.namelist() if name not in {"manifest.json", "SHA256SUMS"}}
        payload["index.html"] = b'<script src="missing.js"></script><img src="missing.svg">'
        manifest = {
            "schema_version": 1,
            "kind": "static-preview",
            "name": "Fictional fixture",
            "entry": "index.html",
            "required": ["index.html"],
            "pages": ["index.html"],
            "files": {name: package._sha(data) for name, data in sorted(payload.items())},
        }
        manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
        sums = "".join(f"{digest}  {name}\n" for name, digest in sorted(manifest["files"].items())).encode("utf-8")
        with zipfile.ZipFile(forged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, data in payload.items():
                archive.writestr(name, data)
            archive.writestr("manifest.json", manifest_bytes)
            archive.writestr("SHA256SUMS", sums)
        with self.assertRaises(package.PackageError) as caught:
            package.verify(forged)
        self.assertEqual(str(caught.exception).count("ASSET-03"), 2)
        self.assertIn('referencing_file="index.html", missing_target="missing.js"', str(caught.exception))
        self.assertIn('referencing_file="index.html", missing_target="missing.svg"', str(caught.exception))

    def test_verify_rejects_manifest_entry_missing_from_generic_package(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        self.build_and_verify()
        forged = self.root / "missing-entry.zip"
        with zipfile.ZipFile(self.output) as original:
            items = {name: original.read(name) for name in original.namelist()}
        manifest = json.loads(items["manifest.json"])
        manifest["entry"] = "not-in-archive.md"
        manifest["required"].append("not-in-archive.md")
        items["manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
        with zipfile.ZipFile(forged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, data in items.items():
                archive.writestr(name, data)
        with self.assertRaisesRegex(package.PackageError, "VERIFY-10"):
            package.verify(forged)

    def test_verify_rejects_missing_generic_required_path(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        self.build_and_verify()
        forged = self.root / "missing-required.zip"
        with zipfile.ZipFile(self.output) as original:
            items = {name: original.read(name) for name in original.namelist()}
        manifest = json.loads(items["manifest.json"])
        manifest["required"].append("missing-attachment.md")
        items["manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
        with zipfile.ZipFile(forged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, data in items.items():
                archive.writestr(name, data)
        with self.assertRaisesRegex(package.PackageError, "VERIFY-12"):
            package.verify(forged)

    def test_verify_rejects_unsupported_manifest_schema(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        self.build_and_verify()
        forged = self.root / "unsupported-schema.zip"
        with zipfile.ZipFile(self.output) as original:
            items = {name: original.read(name) for name in original.namelist()}
        manifest = json.loads(items["manifest.json"])
        manifest["schema_version"] = 2
        items["manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
        with zipfile.ZipFile(forged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, data in items.items():
                archive.writestr(name, data)
        with self.assertRaisesRegex(package.PackageError, "VERIFY-04"):
            package.verify(forged)

    def test_verify_rejects_non_string_manifest_kind(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        self.build_and_verify()
        with zipfile.ZipFile(self.output) as original:
            base_items = {name: original.read(name) for name in original.namelist()}

        for index, kind in enumerate(({"unexpected": "object"}, ["backend-requirements"])):
            with self.subTest(kind=kind):
                items = dict(base_items)
                manifest = json.loads(items["manifest.json"])
                manifest["kind"] = kind
                items["manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
                forged = self.root / f"non-string-manifest-kind-{index}.zip"
                with zipfile.ZipFile(forged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                    for name, data in items.items():
                        archive.writestr(name, data)
                with self.assertRaisesRegex(package.PackageError, "VERIFY-04"):
                    package.verify(forged)

    def test_rejects_sensitive_allowlisted_filenames(self) -> None:
        for rel in (".env.local", "private.pem", "client.p12", "service-account.json"):
            with self.subTest(rel=rel):
                self.write(rel, "fictional test content")
                self.profile("frontend-source", [rel], [rel], rel)
                with self.assertRaisesRegex(package.PackageError, "SOURCE-06"):
                    package.build(self.source, self.profile_path, self.output)
                (self.source / rel).unlink()

    def test_output_parent_file_fails_before_reading_payload(self) -> None:
        self.write("contract.md", "Tg Studio packaging input")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        parent = self.root / "output-location"
        parent.write_bytes(b"keep-existing-file")
        read_bytes = Path.read_bytes
        for output in (parent / "bundle.zip", parent / "missing" / "bundle.zip"):
            with self.subTest(output=output):
                stderr = io.StringIO()
                with patch.object(Path, "read_bytes", autospec=True, side_effect=read_bytes) as reads:
                    with redirect_stderr(stderr):
                        result = package.main([
                            "--source", str(self.source), "--profile", str(self.profile_path),
                            "--output", str(output),
                        ])
                self.assertEqual(result, 2)
                self.assertIn("OUTPUT-01 output parent is not a directory", stderr.getvalue())
                reads.assert_not_called()
                self.assertEqual(parent.read_bytes(), b"keep-existing-file")
                self.assertFalse(output.exists())

    def test_output_directory_creation_error_is_reported(self) -> None:
        self.write("contract.md", "Tg Studio packaging input")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        output = self.root / "new-output" / "bundle.zip"
        output_directory = output.parent.resolve()
        mkdir = Path.mkdir

        def deny_output_directory(path: Path, *args: object, **kwargs: object) -> None:
            if path.resolve() == output_directory:
                raise PermissionError("controlled output directory denial")
            mkdir(path, *args, **kwargs)

        stderr = io.StringIO()
        with patch.object(Path, "mkdir", autospec=True, side_effect=deny_output_directory):
            with redirect_stderr(stderr):
                result = package.main([
                    "--source", str(self.source), "--profile", str(self.profile_path),
                    "--output", str(output),
                ])
        self.assertEqual(result, 2)
        self.assertIn("OUTPUT-01 unable to create output directory", stderr.getvalue())
        self.assertFalse(output.parent.exists())
        self.assertEqual(list(self.root.rglob("*.tmp")), [])

    def test_build_creates_missing_output_directories(self) -> None:
        self.write("contract.md", "Tg Studio packaging input")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        output = self.root / "new-output" / "nested" / "bundle.zip"
        package.build(self.source, self.profile_path, output)
        package.verify(output)
        self.assertTrue(output.is_file())

    def test_existing_output_is_preserved_and_new_name_can_be_built(self) -> None:
        self.write("contract.md", "version one")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        package.build(self.source, self.profile_path, self.output)
        version_one = self.output.read_bytes()

        self.write("contract.md", "version two")
        with self.assertRaisesRegex(package.PackageError, "OUTPUT-02.*new output name"):
            package.build(self.source, self.profile_path, self.output)
        self.assertEqual(self.output.read_bytes(), version_one)
        package.verify(self.output)

        new_output = self.root / "bundle-v2.zip"
        package.build(self.source, self.profile_path, new_output)
        package.verify(new_output)
        self.assertNotEqual(new_output.read_bytes(), version_one)

    def test_existing_output_directory_is_rejected_unchanged(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        self.output.mkdir()
        marker = self.output / "keep.txt"
        marker.write_bytes(b"existing directory content")
        with self.assertRaisesRegex(package.PackageError, "OUTPUT-02.*new output name"):
            package.build(self.source, self.profile_path, self.output)
        self.assertEqual(marker.read_bytes(), b"existing directory content")
        self.assertEqual(list(self.root.glob(f".{self.output.name}.*.tmp")), [])

    def test_existing_output_symlinks_are_rejected_without_following_them(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        for name, dangling in (("valid-link.zip", False), ("dangling-link.zip", True)):
            with self.subTest(name=name):
                link = self.root / name
                target = self.root / f"{name}.target"
                if not dangling:
                    target.write_bytes(b"symlink target bytes")
                try:
                    link.symlink_to(target.name)
                except OSError as exc:
                    self.skipTest(
                        f"output symlink creation is unavailable ({type(exc).__name__}); "
                        "Linux CI exercises this case"
                    )
                link_text = os.readlink(link)
                with self.assertRaisesRegex(package.PackageError, "OUTPUT-02.*new output name"):
                    package.build(self.source, self.profile_path, link)
                self.assertTrue(link.is_symlink())
                self.assertEqual(os.readlink(link), link_text)
                if dangling:
                    self.assertFalse(target.exists())
                else:
                    self.assertEqual(target.read_bytes(), b"symlink target bytes")
                self.assertEqual(list(self.root.glob(f".{link.name}.*.tmp")), [])

    def test_target_created_after_verify_is_preserved_and_temp_is_removed(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        real_verify = package.verify
        competing_bytes = b"concurrent output owner"

        def verify_then_create_target(archive_path: Path) -> None:
            real_verify(archive_path)
            self.output.write_bytes(competing_bytes)

        with patch.object(package, "verify", side_effect=verify_then_create_target):
            with self.assertRaisesRegex(package.PackageError, "OUTPUT-02.*new output name"):
                package.build(self.source, self.profile_path, self.output)
        self.assertEqual(self.output.read_bytes(), competing_bytes)
        self.assertEqual(list(self.root.glob(f".{self.output.name}.*.tmp")), [])

    def test_failed_verify_does_not_publish_or_leave_temp(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        with patch.object(package, "verify", side_effect=package.PackageError("VERIFY-TEST expected failure")):
            with self.assertRaisesRegex(package.PackageError, "VERIFY-TEST"):
                package.build(self.source, self.profile_path, self.output)
        self.assertFalse(os.path.lexists(self.output))
        self.assertEqual(list(self.root.glob(f".{self.output.name}.*.tmp")), [])

    def test_cli_build_and_standalone_verify(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        with patch.object(package, "verify", wraps=package.verify) as verify:
            self.assertEqual(package.main([
                "--source", str(self.source), "--profile", str(self.profile_path), "--output", str(self.output),
            ]), 0)
            verify.assert_called_once()
            self.assertEqual(verify.call_args.args[0].suffix, ".tmp")
        self.assertEqual(package.main(["--verify", str(self.output)]), 0)

    def test_cli_build_reports_the_published_output_when_profile_changes_after_verify(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        verify = package.verify

        def verify_then_update_profile(archive_path: Path) -> None:
            verify(archive_path)
            data = json.loads(self.profile_path.read_text(encoding="utf-8"))
            data["output"] = "deliveries/next.zip"
            self.profile_path.write_text(json.dumps(data), encoding="utf-8")

        with patch.object(package, "verify", side_effect=verify_then_update_profile):
            self.assertEqual(package.main(["--source", str(self.source), "--profile", str(self.profile_path)]), 0)
        published = self.root / "deliveries" / "fixture.zip"
        self.assertEqual(package.main(["--verify", str(published)]), 0)
        self.assertFalse((published.parent / "next.zip").exists())

    def test_independent_verify_lists_missing_metadata_without_changing_zip(self) -> None:
        with zipfile.ZipFile(self.output, "w") as archive:
            archive.writestr("README.md", "Original delivery notes")
            archive.writestr("contract.md", "Review contract")
        original = self.output.read_bytes()
        stderr = io.StringIO()
        with redirect_stderr(stderr):
            self.assertEqual(package.main(["--verify", str(self.output)]), 2)
        self.assertIn(
            'VERIFY-03 archive metadata is incomplete (missing_metadata=["SHA256SUMS", "manifest.json"])',
            stderr.getvalue(),
        )
        self.assertNotIn(str(self.output), stderr.getvalue())
        self.assertNotIn("contract.md", stderr.getvalue())
        self.assertEqual(self.output.read_bytes(), original)

    def test_cli_accepts_utf8_bom_and_locates_malformed_profile(self) -> None:
        self.write("contract.md", "handoff")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        profile = self.profile_path.read_text(encoding="utf-8")
        self.profile_path.write_text(profile, encoding="utf-8-sig")
        args = ["--source", str(self.source), "--profile", str(self.profile_path)]
        self.assertEqual(package.main(args), 0)
        self.assertEqual(package.main(["--verify", str(self.root / "deliveries" / "fixture.zip")]), 0)

        self.profile_path.write_text('{\n  "schema_version": 1\n  "kind": "backend-requirements"\n}', encoding="utf-8")
        stderr = io.StringIO()
        with redirect_stderr(stderr):
            self.assertEqual(package.main(args + ["--output", str(self.output)]), 2)
        self.assertIn("PROFILE-03 unable to read profile (JSONDecodeError; line=3; column=3)", stderr.getvalue())
        self.assertNotIn(str(self.root), stderr.getvalue())
        self.assertNotIn("backend-requirements", stderr.getvalue())
        self.assertFalse(self.output.exists())

    def test_cli_rejects_repeated_include_that_would_omit_a_delivery_file(self) -> None:
        self.write("entry.md", "Review notes")
        self.write("handoff.md", "Original handoff record")
        self.profile("backend-requirements", ["entry.md", "handoff.md"], ["entry.md"], "entry.md")
        initial = self.profile_path.read_text(encoding="utf-8")
        duplicated = initial.rstrip().removesuffix("}") + ', "include": ["entry.md"]}'
        self.profile_path.write_text(duplicated, encoding="utf-8")
        args = ["--source", str(self.source), "--profile", str(self.profile_path), "--output", str(self.output)]
        stderr = io.StringIO()
        with redirect_stderr(stderr):
            self.assertEqual(package.main(args), 2)
        self.assertIn("PROFILE-13 duplicate JSON field (field=include)", stderr.getvalue())
        self.assertNotIn("handoff.md", stderr.getvalue())
        self.assertFalse(self.output.exists())

        self.profile_path.write_text(initial, encoding="utf-8")
        self.assertEqual(package.main(args), 0)
        self.assertEqual(package.main(["--verify", str(self.output)]), 0)
        with zipfile.ZipFile(self.output) as published:
            self.assertIn("handoff.md", published.namelist())

    def test_profile_output_is_used_when_cli_override_is_omitted(self) -> None:
        self.write("contract.md", "fictional")
        self.profile("backend-requirements", ["contract.md"], ["contract.md"], "contract.md")
        args = ["--source", str(self.source), "--profile", str(self.profile_path)]
        self.assertEqual(package.main(args), 0)
        output = self.root / "deliveries" / "fixture.zip"
        self.assertTrue(output.is_file())
        original_bytes = output.read_bytes()
        self.assertEqual(package.main(args), 2)
        self.assertEqual(output.read_bytes(), original_bytes)

    def test_rejects_profile_paths_not_covered_by_include(self) -> None:
        self.write("index.html")
        self.profile("frontend-source", ["index.html"], ["index.html"], "outside/main.js")
        with self.assertRaisesRegex(package.PackageError, "PROFILE-09"):
            package.build(self.source, self.profile_path, self.output)

    def test_rejects_root_directory_allowlist(self) -> None:
        self.profile("frontend-source", ["."], ["index.html"], "index.html")
        with self.assertRaisesRegex(package.PackageError, "PROFILE-01"):
            package.build(self.source, self.profile_path, self.output)


if __name__ == "__main__":
    unittest.main()
