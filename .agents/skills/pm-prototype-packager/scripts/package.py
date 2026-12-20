#!/usr/bin/env python3
"""Build and verify profile-driven prototype delivery ZIP files.

This stdlib-only utility packages explicitly allowlisted files. It checks the
archive's integrity and, for static previews, verifies local HTML/CSS resource
references. It does not claim browser or runtime acceptance.
"""

from __future__ import annotations

import argparse
import hashlib
import html.parser
import json
import os
import re
import stat
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath
from typing import Iterable
from urllib.parse import unquote, urlsplit


FORBIDDEN_SEGMENTS = {
    ".git", ".hg", ".svn", "node_modules", "dist", "temp", "tmp",
    "__pycache__", ".venv", "venv", ".codex-local",
}
KINDS = {"static-preview", "frontend-source", "backend-requirements"}
HTML_SUFFIXES = {".html", ".htm"}
SCRIPT_SUFFIXES = {".js", ".mjs", ".cjs"}
METADATA_NAMES = {"readme.md", "manifest.json", "sha256sums"}
SENSITIVE_EXACT_NAMES = {
    "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "credentials.json",
    "secret.json", "secrets.json", "token.json", "service-account.json",
}
SENSITIVE_SUFFIXES = {
    ".pem", ".key", ".p12", ".pfx", ".p7b", ".p7c", ".p7s",
    ".crt", ".cer", ".der", ".jks", ".keystore", ".ppk",
}
SCHEMA_VERSION = 1


class PackageError(Exception):
    """Expected input or package validation failure."""


class _UnresolvedLocalReference(PackageError):
    """An unresolved resource that can be reported with other missing resources."""


def _safe_relative(value: object, label: str) -> PurePosixPath:
    if not isinstance(value, str) or not value or "\\" in value or "\x00" in value:
        raise PackageError(f"PROFILE-01 {label}: expected a non-empty relative POSIX path")
    path = PurePosixPath(value)
    if not path.parts or path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        raise PackageError(f"PROFILE-01 {label}: unsafe relative path")
    if any(part.endswith((" ", ".")) for part in path.parts):
        raise PackageError(f"PROFILE-01 {label}: path components cannot end in an ASCII space or period")
    if path.parts and re.match(r"^[A-Za-z]:", path.parts[0]):
        raise PackageError(f"PROFILE-01 {label}: drive-qualified path is not allowed")
    if any(part.casefold() in FORBIDDEN_SEGMENTS for part in path.parts):
        raise PackageError(f"PROFILE-02 {label}: forbidden directory segment")
    return path


def _format_path_list(paths: list[str], label: str) -> str:
    shown = paths[:20]
    detail = (
        f" ({label}_count={len(paths)}; "
        f"{label}_paths={json.dumps(shown, ensure_ascii=True)}"
    )
    if len(paths) > len(shown):
        detail += f"; omitted_count={len(paths) - len(shown)}"
    return detail + ")"


def _unique_profile_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            fields = {
                "schema_version", "kind", "name", "output", "include",
                "required", "entry", "pages", "limitations",
            }
            detail = f" (field={key})" if key in fields else ""
            raise PackageError("PROFILE-13 duplicate JSON field" + detail)
        result[key] = value
    return result


def _covered_by_allowlist(relative: PurePosixPath, included: set[PurePosixPath]) -> bool:
    return relative in included or any(parent in included for parent in relative.parents)


def _load_profile(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=_unique_profile_object)
    except json.JSONDecodeError as exc:
        raise PackageError(
            f"PROFILE-03 unable to read profile (JSONDecodeError; line={exc.lineno}; column={exc.colno})"
        ) from None
    except (OSError, UnicodeError) as exc:
        raise PackageError(f"PROFILE-03 unable to read profile ({type(exc).__name__})") from None
    if not isinstance(data, dict) or data.get("schema_version") != SCHEMA_VERSION:
        raise PackageError("PROFILE-04 unsupported or invalid schema_version")
    if not isinstance(data.get("kind"), str) or data["kind"] not in KINDS:
        raise PackageError("PROFILE-05 kind must be static-preview, frontend-source, or backend-requirements")
    output_path = _safe_relative(data.get("output"), "output")
    if output_path.suffix.casefold() != ".zip":
        raise PackageError("PROFILE-12 output must name a .zip file")
    if not isinstance(data.get("name"), str) or not data["name"].strip():
        raise PackageError("PROFILE-06 name is required")
    parsed_paths: dict[str, list[PurePosixPath]] = {}
    for key in ("include", "required"):
        if not isinstance(data.get(key), list) or not data[key]:
            raise PackageError(f"PROFILE-07 {key} must be a non-empty list")
        parsed = [_safe_relative(item, f"{key}[{index}]") for index, item in enumerate(data[key])]
        parsed_paths[key] = parsed
        folded = [str(item).casefold() for item in parsed]
        if len(set(folded)) != len(folded):
            raise PackageError(f"PROFILE-08 {key} contains duplicate paths")
    entry = _safe_relative(data.get("entry"), "entry")
    required_paths = parsed_paths["required"] + [entry]
    include_paths = set(parsed_paths["include"])
    uncovered = sorted({
        required.as_posix()
        for required in required_paths
        if not _covered_by_allowlist(required, include_paths)
    })
    if uncovered:
        raise PackageError(
            "PROFILE-09 required files and entry must be covered by include"
            + _format_path_list(uncovered, "uncovered")
        )
    if data["kind"] == "static-preview":
        pages = data.get("pages", [])
        if not isinstance(pages, list):
            raise PackageError("PROFILE-10 pages must be a list")
        for index, page in enumerate(pages):
            _safe_relative(page, f"pages[{index}]")
    if "limitations" in data and not isinstance(data["limitations"], str):
        raise PackageError("PROFILE-11 limitations must be text")
    return data


def _walk_entry(root: Path, relative: PurePosixPath) -> Path:
    candidate = root
    for part in relative.parts:
        candidate = candidate / part
        if candidate.is_symlink():
            raise PackageError("SOURCE-01 symbolic links are not allowed")
    try:
        candidate.resolve(strict=False).relative_to(root.resolve(strict=True))
    except (OSError, ValueError):
        raise PackageError("SOURCE-02 path escapes source or does not exist") from None
    return candidate


def _check_sensitive_filename(path: PurePosixPath) -> None:
    name = path.name.casefold()
    if (name == ".env" or name.startswith(".env.") or name in SENSITIVE_EXACT_NAMES
            or PurePosixPath(name).suffix in SENSITIVE_SUFFIXES):
        raise PackageError("SOURCE-06 sensitive filename or credential file type is not allowed")


def _check_file_tree(paths: Iterable[str], error: str) -> None:
    """Reject file paths whose case-insensitive parent is also a file path."""
    folded_paths = {path.casefold() for path in paths}
    for path in folded_paths:
        parts = path.split("/")
        if any("/".join(parts[:index]) in folded_paths for index in range(1, len(parts))):
            raise PackageError(error)


def _collect_files(root: Path, profile: dict) -> dict[str, bytes]:
    included = [_safe_relative(raw, "include") for raw in profile["include"]]
    included_paths = set(included)
    declared = {
        rel.as_posix(): rel
        for raw in profile["required"] + [profile["entry"]] + profile.get("pages", [])
        for rel in [_safe_relative(raw, "required")]
    }
    missing = sorted(
        name for name, rel in declared.items()
        if not _covered_by_allowlist(rel, included_paths)
        or not _walk_entry(root, rel).is_file()
    )
    if missing:
        raise PackageError(
            "SOURCE-05 required file, entry, or page is missing from allowlisted files"
            + _format_path_list(missing, "missing")
        )
    files: dict[str, bytes] = {}
    folded: set[str] = set()
    for rel in included:
        source = _walk_entry(root, rel)
        if not source.exists():
            continue
        candidates = [source] if source.is_file() else sorted(source.rglob("*")) if source.is_dir() else []
        for candidate in candidates:
            if candidate.is_symlink():
                raise PackageError("SOURCE-01 symbolic links are not allowed")
            if not candidate.is_file():
                continue
            relative = PurePosixPath(candidate.relative_to(root).as_posix())
            _safe_relative(relative.as_posix(), "source")
            _check_sensitive_filename(relative)
            archive_name = relative.as_posix()
            case_key = archive_name.casefold()
            if case_key in folded or case_key in METADATA_NAMES:
                reason = "duplicate" if case_key in folded else "reserved"
                raise PackageError(
                    "SOURCE-03 duplicate or reserved archive path "
                    f"(archive_name={json.dumps(archive_name, ensure_ascii=True)}; reason={reason})"
                )
            folded.add(case_key)
            try:
                files[archive_name] = candidate.read_bytes()
            except OSError as exc:
                raise PackageError(
                    "SOURCE-04 unable to read allowlisted file "
                    f"(archive_name={json.dumps(archive_name, ensure_ascii=True)}; "
                    f"error_type={type(exc).__name__})"
                ) from None
    missing = sorted(declared.keys() - files.keys())
    if missing:
        raise PackageError(
            "SOURCE-05 required file, entry, or page is missing from allowlisted files"
            + _format_path_list(missing, "missing")
        )
    return files


def _srcset_urls(value: str) -> Iterable[str]:
    """Collect candidate URLs without interpreting width and density descriptors."""
    whitespace = " \t\r\n\f"
    separators = whitespace + ","
    position = 0
    while position < len(value):
        while position < len(value) and value[position] in separators:
            position += 1
        start = position
        while position < len(value) and value[position] not in whitespace:
            position += 1
        candidate = value[start:position]
        if not candidate:
            break
        # Commas within a URL belong to that URL, including data URI payloads.
        yield candidate.rstrip(",")
        if candidate.endswith(","):
            continue
        in_parentheses = False
        while position < len(value):
            char = value[position]
            position += 1
            if char == "," and not in_parentheses:
                break
            if char == "(":
                in_parentheses = True
            elif char == ")":
                in_parentheses = False


class _ReferenceParser(html.parser.HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.refs: list[tuple[str, str]] = []
        self.base_href: str | None = None
        self.inline_css: list[str] = []
        self.inline_scripts: list[str] = []
        self._template_depth = 0
        self._form_method = ""
        self._inside_style = False
        self._inside_script = False
        self.has_module_script = False
        self.has_executable_data_reference = False

    def _check_active_data_reference(self, value: str | None) -> None:
        if value and value.lstrip().casefold().startswith("data:"):
            self.has_executable_data_reference = True

    def _record_navigation(self, value: str | None, *, form_target: bool = False) -> None:
        if not value or re.match(r"[A-Za-z][A-Za-z0-9+.-]*:|[/\\]", value.lstrip()):
            return
        if form_target:
            # Validate declared HTML results, leaving same-page and runtime handlers alone.
            path = unquote(re.split(r"[?#]", value.strip(), maxsplit=1)[0])
            if PurePosixPath(path).suffix.casefold() not in HTML_SUFFIXES:
                return
        self.refs.append(("navigation", value))

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values: dict[str, str | None] = {}
        for name, value in attrs:
            # HTML parsing in browsers keeps the first duplicate attribute.
            values.setdefault(name, value)
        tag_name = tag.casefold()
        if tag_name == "template":
            self._template_depth += 1
        if tag_name == "base":
            if not self._template_depth and self.base_href is None and "href" in values:
                self.base_href = values["href"] or ""
            return
        if tag_name == "form":
            self._form_method = (values.get("method") or "").casefold()
            if self._form_method != "dialog":
                self._record_navigation(values.get("action"), form_target=True)
        elif (
            tag_name == "button" and (values.get("type") or "submit").casefold() == "submit"
            or tag_name == "input" and (values.get("type") or "").casefold() in {"submit", "image"}
        ):
            method = values.get("formmethod", "" if "form" in values else self._form_method)
            if (method or "").casefold() != "dialog":
                self._record_navigation(values.get("formaction"), form_target=True)
        if values.get("src"):
            self.refs.append(("src", values["src"] or ""))
            if tag_name in {"script", "iframe", "embed"}:
                self._check_active_data_reference(values["src"])
        if values.get("srcset"):
            for url in _srcset_urls(values["srcset"] or ""):
                self.refs.append(("srcset", url))
        if values.get("style"):
            self.inline_css.append(values["style"] or "")
        if tag_name == "object":
            data_reference = values.get("data")
            self._check_active_data_reference(data_reference)
            if data_reference:
                self.refs.append(("data", data_reference))
        if tag_name == "video" and values.get("poster"):
            self.refs.append(("poster", values["poster"] or ""))
        if tag_name == "iframe" and values.get("srcdoc") is not None:
            self.has_executable_data_reference = True
        if tag_name == "style":
            self._inside_style = True
        if tag_name == "script":
            script_type = (values.get("type") or "").split(";", 1)[0].strip().casefold()
            self._inside_script = script_type not in {"application/json", "application/ld+json"}
            if script_type == "module":
                self.has_module_script = True
        href = values.get("href")
        if "href" not in values and tag_name in {"image", "use", "feimage"}:
            href = values.get("xlink:href")
        rel = (values.get("rel") or "").casefold().split()
        preload_as = (values.get("as") or "").casefold()
        active_link = tag_name == "link" and (
            any(item in rel for item in ("stylesheet", "modulepreload", "import"))
            or "preload" in rel and preload_as in {"script", "style", "document", "fetch"}
        )
        if active_link:
            self._check_active_data_reference(href)
        if href:
            if tag_name != "a" or any(item in rel for item in ("stylesheet", "icon", "preload", "modulepreload")):
                self.refs.append(("href", href))
            else:
                self._record_navigation(href)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        if tag.casefold() == "template" and self._template_depth:
            self._template_depth -= 1
        if tag.casefold() == "style":
            self._inside_style = False
        if tag.casefold() == "script":
            self._inside_script = False
        if tag.casefold() == "form":
            self._form_method = ""

    def handle_data(self, data: str) -> None:
        if self._inside_style:
            self.inline_css.append(data)
        if self._inside_script:
            self.inline_scripts.append(data)


def _parent_directories(files: Iterable[str]) -> set[str]:
    return {parent.as_posix() for name in files for parent in PurePosixPath(name).parents}


def _expects_directory(path: str) -> bool:
    return path.rsplit("/", 1)[-1] in ("", ".", "..")


def _asset_error(message: str, filename: str) -> PackageError:
    return PackageError(f"{message} (referencing_file={json.dumps(filename, ensure_ascii=True)})")


def _local_url_path(base_file: str, ref: str) -> str:
    try:
        parts = urlsplit(ref)
    except ValueError:
        raise _asset_error(
            "ASSET-01 static preview contains an invalid external runtime reference", base_file,
        ) from None
    if parts.scheme or parts.netloc or ref.startswith("/") or ref.startswith("\\"):
        raise _asset_error("ASSET-01 static preview contains a remote or absolute runtime reference", base_file)
    return unquote(parts.path).replace("\\", "/")


def _relative_target(directory: PurePosixPath, decoded: str, filename: str) -> PurePosixPath:
    components = list(directory.parts)
    for part in decoded.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            if not components:
                raise _asset_error("ASSET-02 static preview reference escapes bundle root", filename)
            components.pop()
        else:
            components.append(part)
    return PurePosixPath(*components)


def _resolve_reference(
    base_file: str, reference: str, files: dict[str, bytes], *,
    navigation_directories: set[str] | None = None,
    document_base: tuple[PurePosixPath, bool] | None = None,
) -> None:
    ref = reference.strip()
    if not ref or ref.casefold().startswith("data:"):
        return
    decoded = _local_url_path(base_file, ref)
    base, base_is_directory = document_base or (PurePosixPath(base_file), False)
    if decoded:
        directory = base if base_is_directory else base.parent
        target = _relative_target(directory, decoded, base_file).as_posix()
        expects_directory = _expects_directory(decoded)
    elif document_base is not None and navigation_directories is not None:
        target, expects_directory = base.as_posix(), base_is_directory
    else:
        return
    if navigation_directories is not None and target in navigation_directories:
        return
    if target not in files or expects_directory:
        detail = f"referencing_file={json.dumps(base_file, ensure_ascii=True)}"
        # Decoding may expose a rooted path or drive that was hidden from urlsplit.
        if not decoded.startswith("/") and not re.search(r"(?:^|/)[A-Za-z][A-Za-z0-9+.-]*:", target):
            detail += f", missing_target={json.dumps(target, ensure_ascii=True)}"
        if expects_directory:
            detail += ", expects_directory=true"
        raise _UnresolvedLocalReference(
            f"ASSET-03 static preview has an unresolved local resource reference ({detail})"
        )


_CSS_ESCAPE = re.compile(r"\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|\\(\r\n|.)", re.DOTALL)


def _css_url_value(token: str) -> str:
    def unescape(match: re.Match[str]) -> str:
        if match.group(1) is not None:
            code = int(match.group(1), 16)
            if not code or code > 0x10FFFF or 0xD800 <= code <= 0xDFFF:
                return "\ufffd"
            return chr(code)
        escaped = match.group(2)
        return "" if escaped in ("\r\n", "\r", "\n", "\f") else escaped

    if token.startswith(("'", '"')):
        token = token[1:-1]
    return _CSS_ESCAPE.sub(unescape, token)


def _audit_static(files: dict[str, bytes], profile: dict) -> None:
    entry = profile.get("entry")
    if not isinstance(entry, str) or entry not in files:
        raise PackageError("ASSET-06 static-preview entry must be an included HTML file")
    if PurePosixPath(entry).suffix.casefold() not in HTML_SUFFIXES:
        raise _asset_error("ASSET-06 static-preview entry must be an included HTML file", entry)
    pages = profile.get("pages") or [entry]
    navigation_directories = _parent_directories(files)
    missing_references: dict[str, None] = {}
    escape = _CSS_ESCAPE.pattern
    css_string = rf"""(?:"(?:{escape}|[^"\\])*"|'(?:{escape}|[^'\\])*')"""
    css_reference = re.compile(
        rf"""(?P<url_import>@import\s+)?url\(\s*(?P<url>{css_string}|(?:{escape}|[^'"()\\\s])+)\s*\)"""
        rf"""|@import\s+(?!url\()(?P<import_path>{css_string}|(?:{escape}|[^'"()\\\s;])+)"""
        r"""|(?P<image_set>(?<![\w-])(?:-webkit-)?image-set\()"""
        rf"""|{css_string}""",
        re.IGNORECASE | re.DOTALL,
    )
    css_image_option_token = re.compile(rf"{css_string}|{escape}|\s+|.", re.DOTALL)
    css_comment_or_string = re.compile(
        r"""\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(/\*.*?(?:\*/|$))""",
        re.DOTALL,
    )
    js_module = re.compile(
        r"(?m)^\s*import\s+(?!\()|\bimport\s*\(|\bexport\s+[^;\n]*\sfrom\s*['\"]"
        r"|^\s*export(?:\s*[{*]|\s+(?:default|const|let|var|class|function|async)\b)"
    )
    js_network = re.compile(
        r"\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\s*\(|\bEventSource\s*\(|"
        r"\bsendBeacon\s*\(|\bimportScripts\s*\(|\baxios(?:\s*\.\s*\w+)?\s*\(|\b(?:\$|jQuery)\.ajax\s*\(|"
        r"\b(?:SharedWorker|Worker)\s*\(|\bserviceWorker\b",
        re.IGNORECASE,
    )

    def audit_reference(
        filename: str, reference: str, *,
        document_base: tuple[PurePosixPath, bool] | None = None,
        navigation: bool = False,
    ) -> None:
        try:
            _resolve_reference(
                filename, reference, files, document_base=document_base,
                navigation_directories=navigation_directories if navigation else None,
            )
        except _UnresolvedLocalReference as exc:
            missing_references.setdefault(str(exc), None)

    def image_set_paths(text: str, start: int) -> list[str]:
        paths: list[str] = []
        depth = 0
        at_option_start = True
        for match in css_image_option_token.finditer(text, start):
            token = match.group()
            if token.isspace():
                continue
            if token == ")":
                if depth == 0:
                    return paths
                depth -= 1
            elif token == "(":
                depth += 1
            elif depth == 0 and token == ",":
                at_option_start = True
                continue
            elif depth == 0 and at_option_start and len(token) > 1 and token[0] in "'\"":
                paths.append(_css_url_value(token))
            at_option_start = False
        return []

    def audit_css(
        text: str, filename: str, document_base: tuple[PurePosixPath, bool] | None = None,
    ) -> None:
        text = css_comment_or_string.sub(
            lambda match: " " if match.group(1) else match.group(), text,
        )
        for match in css_reference.finditer(text):
            if match.group("image_set"):
                for path in image_set_paths(text, match.end()):
                    audit_reference(filename, path, document_base=document_base)
                continue
            token = match.group("url") or match.group("import_path")
            if token is None:
                continue
            url = _css_url_value(token)
            is_import = match.group("url_import") is not None or match.group("import_path") is not None
            if is_import and url.lstrip().casefold().startswith("data:"):
                raise _asset_error("ASSET-10 static preview contains an executable or importable data URI", filename)
            audit_reference(filename, url, document_base=document_base)

    def audit_js(text: str, filename: str) -> None:
        # ECMAScript treats the UTF-8 BOM character as whitespace.
        text = text.replace("\ufeff", " ")
        if js_module.search(text):
            raise _asset_error("ASSET-07 static preview contains JavaScript module loading", filename)
        if js_network.search(text):
            raise _asset_error("ASSET-08 static preview contains a common network API reference", filename)

    for name, content in files.items():
        suffix = PurePosixPath(name).suffix.casefold()
        if suffix in HTML_SUFFIXES:
            try:
                parser = _ReferenceParser()
                parser.feed(content.decode("utf-8"))
                parser.close()
            except (UnicodeError, ValueError):
                raise _asset_error("ASSET-04 unable to parse UTF-8 HTML resource references", name) from None
            if parser.has_executable_data_reference:
                raise _asset_error("ASSET-10 static preview contains an executable or importable data URI", name)
            if parser.has_module_script:
                raise _asset_error("ASSET-07 static preview contains a module script", name)
            document_base = None
            if parser.base_href:
                decoded = _local_url_path(name, parser.base_href.strip())
                if decoded.startswith("/") or re.match(r"^[A-Za-z]:", decoded):
                    raise _asset_error("ASSET-01 static preview contains a remote or absolute runtime reference", name)
                if decoded:
                    document_base = (
                        _relative_target(PurePosixPath(name).parent, decoded, name),
                        _expects_directory(decoded),
                    )
            for kind, ref in parser.refs:
                audit_reference(name, ref, document_base=document_base, navigation=kind == "navigation")
            for inline_css in parser.inline_css:
                audit_css(inline_css, name, document_base)
            for inline_script in parser.inline_scripts:
                audit_js(inline_script, name)
        elif suffix == ".css":
            try:
                text = content.decode("utf-8")
            except UnicodeError:
                raise _asset_error("ASSET-05 unable to parse UTF-8 CSS resource references", name) from None
            audit_css(text, name)
        elif suffix in SCRIPT_SUFFIXES:
            try:
                text = content.decode("utf-8")
            except UnicodeError:
                raise _asset_error("ASSET-09 unable to parse UTF-8 JavaScript references", name) from None
            audit_js(text, name)
    for page in pages:
        if page not in files:
            raise PackageError("ASSET-06 each static-preview page must be an included HTML file")
        if PurePosixPath(page).suffix.casefold() not in HTML_SUFFIXES:
            raise _asset_error("ASSET-06 each static-preview page must be an included HTML file", page)
    if missing_references:
        messages = list(missing_references)[:20]
        omitted = len(missing_references) - len(messages)
        if omitted:
            messages.append(f"ASSET-03 additional unresolved references (omitted_count={omitted})")
        raise PackageError("\n".join(messages))


_MARKDOWN_INLINE_START = re.compile(r"(\\*)\[[^\]\n]*\]\(\s*")
_MARKDOWN_ANGLE_TARGET = re.compile(r"<([^>\r\n]*)>")
_MARKDOWN_INLINE_END = re.compile(
    r"""(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^)\r\n]*\)))?\s*\)"""
)
_MARKDOWN_REFERENCE_DEFINITION = re.compile(
    r"^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]*)>|(\S+))"
    r"(?:[ \t]+(?:\"[^\"\n]*\"|'[^'\n]*'|\([^\)\n]*\)))?[ \t]*$"
)
_MARKDOWN_REFERENCE_USE = re.compile(r"(\\*)\[([^\]\n]+)\](?:\[([^\]\n]*)\]|(?!\[))")


def _normalize_markdown_label(label: str) -> str:
    return " ".join(label.split()).casefold()


def _inline_markdown_target(text: str, start: int) -> tuple[str, int] | None:
    if text[start:start + 1] == "<":
        angle = _MARKDOWN_ANGLE_TARGET.match(text, start)
        end = _MARKDOWN_INLINE_END.match(text, angle.end()) if angle else None
        if angle and end:
            return angle.group(1), end.end()
        return None

    position = start
    depth = 0
    target: list[str] = []
    while position < len(text):
        char = text[position]
        if char.isspace():
            break
        if char == "\\" and text[position + 1:position + 2] in ("(", ")", "\\"):
            target.append(text[position + 1])
            position += 2
            continue
        if char == "(":
            depth += 1
        elif char == ")":
            if depth == 0:
                break
            depth -= 1
        target.append(char)
        position += 1
    end = _MARKDOWN_INLINE_END.match(text, position)
    if depth or not end:
        return None
    return "".join(target), end.end()


def _strip_markdown_code(text: str) -> str:
    """Blank code and standalone comments while retaining source line numbers."""
    lines: list[str] = []
    fence: str | None = None
    comment = False
    for line in text.splitlines(keepends=True):
        if comment or (fence is None and re.match(r"^ {0,3}<!--", line)):
            comment = "-->" not in line
            lines.append("\n" if line.endswith(("\n", "\r")) else "")
            continue
        match = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line.rstrip("\r\n"))
        if match:
            marker, trailing = match.groups()
            if fence is not None:
                if marker.startswith(fence) and not trailing.strip():
                    fence = None
                lines.append("\n" if line.endswith(("\n", "\r")) else "")
                continue
            if marker.startswith("~") or "`" not in trailing:
                fence = marker
        if fence is not None:
            lines.append("\n" if line.endswith(("\n", "\r")) else "")
            continue

        # Inline code spans are excluded too. Match equal-length backtick runs.
        line = re.sub(r"(?<![\\`])(`+)(?!`).*?(?<!`)\1(?!`)", lambda match: " " * len(match.group(0)), line)
        lines.append(line)
    return "".join(lines)


def _audit_markdown(files: dict[str, bytes]) -> None:
    """Check common inline and used reference-style relative links in Markdown."""
    archive_paths = set(files)
    archive_directories = _parent_directories(files)
    for name, content in files.items():
        if PurePosixPath(name).suffix.casefold() != ".md":
            continue
        try:
            text = _strip_markdown_code(content.decode("utf-8-sig"))
        except UnicodeError:
            raise PackageError(f"MARKDOWN-03 unable to parse UTF-8 Markdown file: {name}") from None

        # Keep the first definition for each normalized label, as Markdown
        # reference labels are case-insensitive and collapse internal spaces.
        definitions: dict[str, str] = {}
        body_lines: list[str] = []
        for line_text in text.splitlines(keepends=True):
            definition = _MARKDOWN_REFERENCE_DEFINITION.match(line_text.rstrip("\r\n"))
            if definition:
                label = _normalize_markdown_label(definition.group(1))
                target = definition.group(2) if definition.group(2) is not None else definition.group(3)
                if label and target and label not in definitions:
                    definitions[label] = target
                body_lines.append("\n" if line_text.endswith(("\n", "\r")) else "")
            else:
                body_lines.append(line_text)
        body = "".join(body_lines)

        def audit_target(target: str, offset: int) -> None:
            try:
                parts = urlsplit(target)
            except ValueError:
                # A malformed URL authority is outside the package-relative audit.
                return
            # External URLs, absolute URLs, and fragment-only links are outside
            # this package-relative audit.
            if parts.scheme or parts.netloc or target.startswith(("/", "\\")) or not parts.path:
                return
            decoded = unquote(parts.path).replace("\\", "/")
            components = list(PurePosixPath(name).parent.parts)
            escaped = False
            for part in decoded.split("/"):
                if part in ("", "."):
                    continue
                if part == "..":
                    if not components:
                        escaped = True
                        break
                    components.pop()
                else:
                    components.append(part)
            line = body.count("\n", 0, offset) + 1
            if escaped:
                raise PackageError(f"MARKDOWN-02 relative link escapes bundle root: {name}:{line}")
            resolved = PurePosixPath(*components).as_posix()
            if resolved not in archive_directories and (_expects_directory(decoded) or resolved not in archive_paths):
                raise PackageError(f"MARKDOWN-01 unresolved relative link in package: {name}:{line}")

        reference_parts: list[str] = []
        inline_end = 0
        for match in _MARKDOWN_INLINE_START.finditer(body):
            if len(match.group(1)) % 2 or match.start() < inline_end:
                continue
            inline = _inline_markdown_target(body, match.end())
            if inline is None:
                continue
            target, end = inline
            audit_target(target, match.start())
            reference_parts.append(body[inline_end:match.start()])
            # Keep source offsets while excluding inline link labels and titles.
            reference_parts.append(re.sub(r"[^\r\n]", " ", body[match.start():end]))
            inline_end = end
        reference_parts.append(body[inline_end:])
        for match in _MARKDOWN_REFERENCE_USE.finditer("".join(reference_parts)):
            if len(match.group(1)) % 2:
                continue
            label = match.group(3) or match.group(2)
            target = definitions.get(_normalize_markdown_label(label))
            if target is not None:
                audit_target(target, match.start())


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _readme(profile: dict, filenames: Iterable[str]) -> bytes:
    filename_set = set(filenames)
    kind = profile["kind"]
    if kind == "static-preview":
        usage = [
            "解压本包后，在目标浏览器打开声明入口。实际页面和交互仍需由接收者在目标环境检查。",
            "Extract this archive and open the declared entry in the target browser. The recipient still needs to check the page and interactions in the target environment.",
        ]
    elif kind == "frontend-source":
        if "package.json" in filename_set:
            usage = [
                "解压本包后，进入包含 `package.json` 的目录；如有项目说明，先阅读，再按实际脚本与说明处理依赖和运行方式。",
                "Extract this archive and open the directory containing `package.json`. Read any included project instructions, then use only the scripts and setup steps actually provided.",
            ]
        else:
            usage = [
                "解压本包后，先阅读上方声明入口和包内项目说明，再按实际内容使用；本包未声明 Node.js 或 npm 安装步骤。",
                "Extract this archive and first read the declared entry above and any included project instructions. Follow the actual contents; this package does not specify Node.js or npm installation steps.",
            ]
        if "docs/ADD_PAGE.md" in filename_set:
            usage.extend([
                "新增页面说明见包内 `docs/ADD_PAGE.md`。",
                "For instructions on adding a page, see `docs/ADD_PAGE.md` in this archive.",
            ])
    else:
        usage = [
            "解压本包后，阅读上方声明入口中的需求材料；未确认事项仍需相关人员评审。",
            "Extract this archive and read the requirements at the declared entry above. Items marked unconfirmed still need review by the relevant people.",
        ]
    lines = [
        f"# {profile['name']}", "",
        f"交付类型 / Delivery kind: `{profile['kind']}`.",
        f"声明入口 / Declared entry: `{profile['entry']}`.", "",
        "本包只包含交付 Profile 选定的文件。生成与完整性检查不等于浏览器运行、工程构建、后端对接或生产验收。",
        "This archive contains only files selected by its package profile. Its creation and integrity checks do not establish browser, runtime, backend, or production acceptance.",
        "脚本会拒绝常见凭据或证书文件名，但不扫描文件内容，不能据此证明包内没有敏感信息。",
        "Common secret and certificate filenames are rejected, but file contents are not scanned and this does not prove that the archive contains no secrets.",
        "", "## 文件清单 / Included files", "",
    ]
    lines.extend(f"- `{name}`" for name in sorted(filename_set))
    lines.extend(["", "## 使用说明 / How to use", "", *usage])
    if profile.get("limitations"):
        lines.extend(["", "## 已知限制 / Limitations", "", profile["limitations"].strip()])
    if profile["kind"] == "static-preview":
        lines.extend([
            "",
            "静态离线检查只覆盖常见 HTML/CSS 资源引用、JavaScript 模块加载和常见网络 API 特征；它不能证明任意 JavaScript 都不会联网，仍须在目标浏览器验收。",
            "Static offline checks cover common HTML/CSS resource references, JavaScript module loading, and common network APIs. They are heuristic and cannot prove arbitrary JavaScript has no network behavior; browser testing is still required.",
        ])
    lines.extend([
        "", "## 可选独立验包 / Optional independent archive verification", "",
        "独立验包脚本属于 PM-product-workflow 仓库，默认不包含在本 ZIP 中。若已取得该仓库，可在仓库外调用脚本并将本包路径作为参数：",
        "The standalone verification script belongs to the PM-product-workflow repository and is not included in this ZIP by default. If you have that repository, call its script from outside this archive and pass this archive's path:",
        "", "`python <path-to-PM-product-workflow>/.agents/skills/pm-prototype-packager/scripts/package.py --verify <path-to-archive.zip>`", "",
    ])
    return "\n".join(lines).encode("utf-8")


def build(source: Path, profile_path: Path, output: Path | None = None) -> None:
    try:
        root = source.resolve(strict=True)
    except OSError:
        raise PackageError("PATH-01 source path is invalid") from None
    if not root.is_dir():
        raise PackageError("PATH-02 source must be a directory")
    profile = _load_profile(profile_path)
    try:
        profile_root = profile_path.resolve(strict=True).parent
        requested_output = output if output is not None else profile_root / profile["output"]
        # Resolve parent aliases while preserving the final name so an existing
        # (including dangling) symlink is treated as the destination itself.
        destination = requested_output.parent.resolve(strict=False) / requested_output.name
    except OSError:
        raise PackageError("PATH-01 profile or output path is invalid") from None
    try:
        destination.relative_to(root)
        raise PackageError("PATH-03 output must be outside the source directory")
    except ValueError:
        pass
    if profile_path.resolve(strict=False) == destination:
        raise PackageError("PATH-04 profile and output paths must differ")
    if os.path.lexists(destination):
        raise PackageError("OUTPUT-02 output already exists; choose a new output name")
    try:
        for parent in (destination.parent, *destination.parent.parents):
            if parent.exists():
                if not parent.is_dir():
                    raise PackageError("OUTPUT-01 output parent is not a directory")
                break
    except OSError:
        raise PackageError("OUTPUT-01 unable to inspect output directory") from None
    files = _collect_files(root, profile)
    if profile["kind"] == "static-preview":
        _audit_static(files, profile)
    readme = _readme(profile, files)
    files["README.md"] = readme
    _audit_markdown(files)
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "kind": profile["kind"],
        "name": profile["name"],
        "entry": profile["entry"],
        "required": sorted(set(profile["required"] + [profile["entry"]])),
        "pages": profile.get("pages", []),
        "files": {name: _sha(content) for name, content in sorted(files.items())},
    }
    manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    sums = "".join(f"{digest}  {name}\n" for name, digest in sorted(manifest["files"].items())).encode("utf-8")
    _check_file_tree(
        [*files, "manifest.json", "SHA256SUMS"],
        "SOURCE-03 source files conflict with an archive parent path",
    )
    try:
        destination.parent.mkdir(parents=True, exist_ok=True)
    except OSError:
        raise PackageError("OUTPUT-01 unable to create output directory") from None
    temporary_path: Path | None = None
    try:
        file_descriptor, temporary_name = tempfile.mkstemp(
            prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent,
        )
        temporary_path = Path(temporary_name)
        os.close(file_descriptor)
        with zipfile.ZipFile(temporary_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name in sorted(files):
                archive.writestr(name, files[name])
            archive.writestr("manifest.json", manifest_bytes)
            archive.writestr("SHA256SUMS", sums)
        del files
        verify(temporary_path)
        if os.name == "nt":
            os.rename(temporary_path, destination)
        else:
            os.link(temporary_path, destination)
    except PackageError:
        raise
    except FileExistsError:
        raise PackageError("OUTPUT-02 output already exists; choose a new output name") from None
    except OSError:
        raise PackageError("OUTPUT-01 unable to write archive") from None
    finally:
        if temporary_path is not None:
            try:
                temporary_path.unlink(missing_ok=True)
            except OSError:
                pass


def verify(archive_path: Path) -> None:
    try:
        with zipfile.ZipFile(archive_path, "r") as archive:
            infos = archive.infolist()
            names = [info.filename for info in infos]
            if len(names) != len(set(name.casefold() for name in names)):
                raise PackageError("VERIFY-01 archive has duplicate or case-colliding paths")
            _check_file_tree(names, "VERIFY-01 archive has a file/parent path conflict")
            if any(_is_directory_or_special_entry(info) for info in infos):
                raise PackageError("VERIFY-02 archive contains directory or non-regular file entries")
            for name in names:
                _safe_relative(name, "archive")
                _check_sensitive_filename(PurePosixPath(name))
            missing_metadata = sorted({"manifest.json", "SHA256SUMS", "README.md"}.difference(names))
            if missing_metadata:
                raise PackageError(
                    "VERIFY-03 archive metadata is incomplete "
                    f"(missing_metadata={json.dumps(missing_metadata)})"
                )
            manifest = json.loads(archive.read("manifest.json").decode("utf-8"))
            expected = manifest.get("files") if isinstance(manifest, dict) else None
            if (not isinstance(expected, dict) or "README.md" not in expected
                    or type(manifest.get("schema_version")) is not int
                    or manifest["schema_version"] != SCHEMA_VERSION
                    or not isinstance(manifest.get("kind"), str) or manifest["kind"] not in KINDS
                    or not isinstance(manifest.get("entry"), str)
                    or not isinstance(manifest.get("required"), list)
                    or not isinstance(manifest.get("pages", []), list)):
                raise PackageError("VERIFY-04 manifest is invalid")
            if set(names) != set(expected) | {"manifest.json", "SHA256SUMS"}:
                raise PackageError("VERIFY-05 archive entries do not match manifest")
            is_static = manifest["kind"] == "static-preview"
            audited_suffixes = {".md"}
            if is_static:
                audited_suffixes |= HTML_SUFFIXES | SCRIPT_SUFFIXES | {".css"}
            normalized: dict[str, str] = {}
            payload: dict[str, bytes] = {}
            for name, digest in expected.items():
                safe = _safe_relative(name, "manifest")
                if safe.as_posix() != name or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
                    raise PackageError("VERIFY-06 manifest contains an unsafe path or invalid digest")
                content = archive.read(name)
                actual = _sha(content)
                if actual != digest:
                    raise PackageError(
                        "VERIFY-07 file hash does not match manifest "
                        f"(archive_name={json.dumps(name, ensure_ascii=True)})"
                    )
                # Other members are still valid link targets after their bytes have been checked.
                payload[name] = content if safe.suffix.casefold() in audited_suffixes else b""
                del content
                normalized[name] = digest
            expected_sums = "".join(f"{digest}  {name}\n" for name, digest in sorted(normalized.items())).encode("utf-8")
            if archive.read("SHA256SUMS") != expected_sums:
                raise PackageError("VERIFY-08 SHA256SUMS does not match manifest")
            _audit_markdown(payload)
            entry = _safe_relative(manifest["entry"], "manifest entry").as_posix()
            required_paths = [_safe_relative(path, "manifest required").as_posix() for path in manifest["required"]]
            if entry not in normalized or entry not in required_paths:
                raise PackageError("VERIFY-10 manifest entry is not a required archive file")
            if len(required_paths) != len(set(path.casefold() for path in required_paths)):
                raise PackageError("VERIFY-11 manifest required paths contain duplicates")
            if any(path not in normalized for path in required_paths):
                raise PackageError("VERIFY-12 manifest required file is missing from archive")
            if is_static:
                for page in manifest.get("pages", []):
                    page_path = _safe_relative(page, "manifest page").as_posix()
                    if page_path not in normalized:
                        raise PackageError("VERIFY-13 manifest page is missing from archive")
                _audit_static(payload, {"entry": manifest["entry"], "pages": manifest.get("pages", [])})
    except PackageError:
        raise
    except (OSError, zipfile.BadZipFile, UnicodeError, json.JSONDecodeError, KeyError, RuntimeError):
        raise PackageError("VERIFY-09 archive is unreadable or malformed") from None


def _is_directory_or_special_entry(info: zipfile.ZipInfo) -> bool:
    """Reject directory and non-regular filesystem entries from ZIP metadata."""
    if info.is_dir() or info.external_attr & 0x10:
        return True

    if info.create_system == 3:
        unix_mode = info.external_attr >> 16
        file_type = stat.S_IFMT(unix_mode)
        return file_type not in (0, stat.S_IFREG)

    return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, help="Source root (build mode)")
    parser.add_argument("--profile", type=Path, help="JSON allowlist profile (build mode)")
    parser.add_argument("--output", type=Path, help="Override profile output path (build mode)")
    parser.add_argument("--verify", type=Path, help="Verify an existing self-contained ZIP")
    args = parser.parse_args(argv)
    try:
        if args.verify is not None:
            if args.source or args.profile or args.output:
                parser.error("--verify cannot be combined with --source, --profile, or --output")
            verify(args.verify)
            print("VERIFY-OK archive integrity verified")
        else:
            if not args.source or not args.profile:
                parser.error("build mode requires --source and --profile")
            build(args.source, args.profile, args.output)
            print("PACKAGE-OK archive built and integrity verified")
        return 0
    except PackageError as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
