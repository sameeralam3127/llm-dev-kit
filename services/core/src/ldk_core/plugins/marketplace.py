"""Offline-first plugin marketplace registry, verification, and installer.

By default, registry indexes are loaded strictly from local JSON files and
wheels are installed with ``pip install --no-index --no-deps`` so sovereign
deployments never make outbound network calls. Remote HTTPS registries require
both ``sovereign_mode=False`` and ``allow_remote=True``.
"""

from __future__ import annotations

import csv
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any, Literal
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import urlopen

import jsonschema
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from ldk_core.plugins.manifest import MANIFEST_FILENAME, Permission, PluginKind, PluginManifest
from ldk_core.plugins.signing import SignatureError, SignatureVerifier, verify_plugin_bundle

_SEMVER = (
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)
_DIST_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_NORMALIZE_NAME_RE = re.compile(r"[-_.]+")
_MAX_INDEX_BYTES = 5 * 1024 * 1024
_MAX_MANIFEST_BYTES = 256 * 1024
_DEFAULT_INSTALL_TIMEOUT = 120.0
_DEFAULT_REMOTE_TIMEOUT = 15.0
_SYMLINK_MODE = 0o120000


class MarketplaceError(ValueError):
    """A registry index, wheel path, permission check, or install operation failed."""


class RegistryEntry(BaseModel):
    """One signed plugin wheel entry inside a marketplace registry index."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    schema_version: Literal[1] = 1
    name: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,62}$")
    kind: PluginKind
    version: str = Field(pattern=_SEMVER)
    description: str = Field(min_length=1, max_length=500)
    permissions: list[Permission] = Field(default_factory=list)
    wheel: str = Field(min_length=1)
    sha256: str | None = None
    signature: str | None = None
    signature_scheme: Literal["ed25519", "cosign"] | None = None
    signer_key_id: str | None = None
    config_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object"})

    @field_validator("config_schema")
    @classmethod
    def _schema_describes_an_object(cls, schema: dict[str, Any]) -> dict[str, Any]:
        """Reject a config schema that is not a valid JSON Schema for an object."""
        try:
            jsonschema.Draft202012Validator.check_schema(schema)
        except jsonschema.SchemaError as exc:
            raise ValueError(f"config_schema is not valid JSON Schema: {exc.message}") from None
        if schema.get("type") != "object":
            raise ValueError('config_schema must have "type": "object"')
        return schema


class RegistryIndex(BaseModel):
    """Validated contents of a plugin marketplace registry index JSON file."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    schema_version: Literal[1] = 1
    generated_at: str = Field(min_length=1)
    signer_key_id: str | None = None
    entries: list[RegistryEntry] = Field(default_factory=list)


def _normalize_dist_name(name: str) -> str:
    """Normalize a Python distribution name per PEP 503."""
    return _NORMALIZE_NAME_RE.sub("_", name).lower()


def _parse_index_bytes(raw: bytes, *, source: str) -> RegistryIndex:
    """Decode and validate registry index JSON bytes."""
    if len(raw) > _MAX_INDEX_BYTES:
        raise MarketplaceError(
            f"Registry index '{source}' exceeds maximum allowed size ({_MAX_INDEX_BYTES} bytes)."
        )
    try:
        decoded = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise MarketplaceError(
            f"Registry index '{source}' is not valid UTF-8 JSON: {exc}"
        ) from None
    if not isinstance(decoded, dict):
        raise MarketplaceError(f"Registry index '{source}' must be a JSON object.")
    try:
        return RegistryIndex.model_validate(decoded)
    except ValidationError as exc:
        problems = "\n".join(
            f"  - {'.'.join(str(p) for p in err['loc']) or '<root>'}: {err['msg']}"
            for err in exc.errors(include_url=False)
        )
        raise MarketplaceError(f"Invalid registry index ({source}):\n{problems}") from None


def load_registry_index(
    source: str | Path,
    *,
    sovereign_mode: bool = True,
    allow_remote: bool = False,
) -> RegistryIndex:
    """Load and validate a :class:`RegistryIndex` from disk or HTTPS.

    Remote URLs (``http://`` or ``https://``) are rejected whenever
    ``sovereign_mode=True`` or ``allow_remote=False``. Even when remote access
    is explicitly enabled, plain ``http://`` is always rejected.

    Raises:
        MarketplaceError: If remote access is disallowed, the URL is not HTTPS,
            or the index cannot be read or validated.
    """
    if isinstance(source, str):
        parsed = urlsplit(source)
        scheme = parsed.scheme.lower()
        if scheme in {"http", "https"}:
            if sovereign_mode:
                raise MarketplaceError(
                    "Remote registry indexes are blocked while sovereign_mode is enabled."
                )
            if not allow_remote:
                raise MarketplaceError(
                    "Remote registry indexes require allow_remote=True."
                )
            if scheme != "https":
                raise MarketplaceError("Remote registry URLs must use HTTPS.")
            try:
                with urlopen(source, timeout=_DEFAULT_REMOTE_TIMEOUT) as response:  # noqa: S310
                    raw = response.read(_MAX_INDEX_BYTES + 1)
            except (URLError, OSError) as exc:
                raise MarketplaceError(
                    f"Failed to fetch remote registry index '{source}': {exc}"
                ) from exc
            return _parse_index_bytes(raw, source=source)

    index_path = Path(source)
    if not index_path.is_file():
        raise MarketplaceError(f"Registry index file not found: {index_path}")
    try:
        with index_path.open("rb") as handle:
            raw = handle.read(_MAX_INDEX_BYTES + 1)
    except OSError as exc:
        raise MarketplaceError(f"Unable to read registry index '{index_path}': {exc}") from exc
    return _parse_index_bytes(raw, source=str(index_path))


def safe_wheel_path(registry_dir: Path, wheel_rel: str) -> Path:
    """Resolve a wheel path strictly inside ``registry_dir``.

    Rejects absolute paths, ``..`` traversal segments, backslashes, symlinks
    that escape ``registry_dir``, and non-``.whl`` files.

    Raises:
        MarketplaceError: If ``wheel_rel`` fails any safety check.
    """
    if not wheel_rel or "\x00" in wheel_rel or "\\" in wheel_rel:
        raise MarketplaceError(f"Invalid wheel path: {wheel_rel!r}")
    rel = PurePosixPath(wheel_rel)
    if rel.is_absolute() or Path(wheel_rel).is_absolute():
        raise MarketplaceError(f"Wheel path must be relative: {wheel_rel!r}")
    if ".." in rel.parts:
        raise MarketplaceError(f"Wheel path must not contain traversal segments: {wheel_rel!r}")
    if rel.suffix != ".whl":
        raise MarketplaceError(f"Wheel path must end with '.whl': {wheel_rel!r}")

    base = registry_dir.resolve()
    candidate = (base / rel).resolve()
    if not candidate.is_relative_to(base) or candidate == base:
        raise MarketplaceError(f"Wheel path escapes registry directory: {wheel_rel!r}")
    return candidate


def extract_manifest_from_wheel(wheel_path: Path, *, max_bytes: int = _MAX_MANIFEST_BYTES) -> bytes:
    """Safely read ``llm-dev-kit-plugin.json`` from a wheel archive.

    Enforces a single manifest entry, rejects path traversal and symlinks, and
    caps the decompressed read size.

    Raises:
        MarketplaceError: If the archive is unreadable or contains a missing,
            duplicate, unsafe, or oversized manifest.
    """
    try:
        with zipfile.ZipFile(wheel_path, "r") as archive:
            matches: list[zipfile.ZipInfo] = []
            for info in archive.infolist():
                member = PurePosixPath(info.filename)
                if "\\" in info.filename or member.is_absolute() or ".." in member.parts:
                    if member.name == MANIFEST_FILENAME:
                        raise MarketplaceError(
                            f"Unsafe manifest path in wheel '{wheel_path.name}': {info.filename!r}"
                        )
                    continue
                if member.name == MANIFEST_FILENAME:
                    matches.append(info)

            if not matches:
                raise MarketplaceError(
                    f"Wheel '{wheel_path.name}' does not contain {MANIFEST_FILENAME}."
                )
            if len(matches) > 1:
                raise MarketplaceError(
                    f"Wheel '{wheel_path.name}' contains multiple {MANIFEST_FILENAME} entries."
                )

            target = matches[0]
            file_type = (target.external_attr >> 16) & 0o170000
            if file_type == _SYMLINK_MODE:
                raise MarketplaceError(
                    f"Manifest entry in wheel '{wheel_path.name}' must not be a symlink."
                )
            if target.file_size > max_bytes:
                raise MarketplaceError(
                    f"Manifest in wheel '{wheel_path.name}' exceeds {max_bytes} bytes."
                )
            with archive.open(target, "r") as handle:
                data = handle.read(max_bytes + 1)
    except (OSError, zipfile.BadZipFile, zipfile.LargeZipFile) as exc:
        raise MarketplaceError(f"Unable to read wheel '{wheel_path}': {exc}") from exc

    if len(data) > max_bytes:
        raise MarketplaceError(
            f"Manifest in wheel '{wheel_path.name}' exceeds {max_bytes} bytes."
        )
    return data


def install_wheel(wheel_path: Path, target_dir: Path) -> None:
    """Install a local wheel offline into ``target_dir`` without dependency fetches.

    Prefers ``python -m pip install --no-index --no-deps --upgrade --target``
    and falls back to ``uv pip install --no-index --offline --no-deps`` when
    running inside a ``uv``-managed virtual environment without ``pip``.

    Raises:
        MarketplaceError: If ``wheel_path`` does not exist, no offline
            installer is available, or the installer exits non-zero.
    """
    if not wheel_path.is_file():
        raise MarketplaceError(f"Wheel file not found: {wheel_path}")
    target_dir.mkdir(parents=True, exist_ok=True)
    if importlib.util.find_spec("pip") is not None:
        installer_name = "pip install"
        cmd = [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--no-index",
            "--no-deps",
            "--upgrade",
            "--target",
            str(target_dir),
            str(wheel_path),
        ]
    elif (uv_bin := shutil.which("uv")) is not None:
        installer_name = "uv pip install"
        cmd = [
            uv_bin,
            "pip",
            "install",
            "--no-index",
            "--offline",
            "--no-deps",
            "--upgrade",
            "--python",
            sys.executable,
            "--target",
            str(target_dir),
            str(wheel_path),
        ]
    else:
        raise MarketplaceError(
            "Neither 'pip' nor 'uv' is available to install wheels offline."
        )
    try:
        result = subprocess.run(  # noqa: S603 - explicit argv list, shell=False
            cmd,
            check=False,
            capture_output=True,
            text=True,
            timeout=_DEFAULT_INSTALL_TIMEOUT,
            shell=False,
        )
    except FileNotFoundError as exc:
        raise MarketplaceError(f"Installer executable not found: {cmd[0]}") from exc
    except subprocess.TimeoutExpired as exc:
        raise MarketplaceError(
            f"Offline wheel install timed out after {_DEFAULT_INSTALL_TIMEOUT}s."
        ) from exc
    except OSError as exc:
        raise MarketplaceError(f"Failed to run {installer_name}: {exc}") from exc

    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()[:500]
        message = f"{installer_name} failed (exit {result.returncode})"
        if detail:
            message = f"{message}: {detail}"
        raise MarketplaceError(message)


def _find_dist_info(dist_name: str, base_dir: Path) -> Path:
    """Locate the single ``*.dist-info`` directory matching ``dist_name``."""
    target_norm = _normalize_dist_name(dist_name)
    matches: list[Path] = []
    for child in base_dir.iterdir():
        if not child.name.endswith(".dist-info") or not child.is_dir():
            continue
        stem = child.name.removesuffix(".dist-info")
        pkg_part = stem.split("-", 1)[0]
        if _normalize_dist_name(pkg_part) == target_norm:
            resolved = child.resolve()
            if not resolved.is_relative_to(base_dir) or resolved == base_dir:
                raise MarketplaceError(f"dist-info directory escapes target dir: {child.name}")
            matches.append(resolved)

    if not matches:
        raise MarketplaceError(f"Installed plugin distribution not found: '{dist_name}'.")
    if len(matches) > 1:
        raise MarketplaceError(
            f"Multiple installed distributions match '{dist_name}': "
            + ", ".join(m.name for m in matches)
        )
    return matches[0]


def uninstall_plugin(dist_name: str, target_dir: Path) -> list[str]:
    """Uninstall a plugin distribution from ``target_dir`` using its ``RECORD``.

    Only resolved paths strictly inside ``target_dir`` are ever deleted; path
    traversal entries in ``RECORD`` are ignored and never removed.

    Returns:
        List of removed paths relative to ``target_dir`` (POSIX format).

    Raises:
        MarketplaceError: If ``dist_name`` is invalid or not installed.
    """
    if not _DIST_NAME_RE.fullmatch(dist_name):
        raise MarketplaceError(f"Invalid distribution name: {dist_name!r}")

    base = target_dir.resolve()
    if not base.is_dir():
        raise MarketplaceError(f"Target plugin directory not found: {target_dir}")

    dist_info = _find_dist_info(dist_name, base)
    record_path = (dist_info / "RECORD").resolve()
    if not record_path.is_relative_to(base) or not record_path.is_file():
        raise MarketplaceError(f"RECORD file missing or unsafe for '{dist_name}'.")

    removed: list[str] = []
    candidate_dirs: set[Path] = set()
    try:
        with record_path.open("r", encoding="utf-8", newline="") as handle:
            reader = csv.reader(handle)
            entries = [row[0] for row in reader if row and row[0]]
    except (OSError, UnicodeDecodeError) as exc:
        raise MarketplaceError(f"Unable to read RECORD for '{dist_name}': {exc}") from exc

    for raw_rel in entries:
        if "\x00" in raw_rel or "\\" in raw_rel:
            continue
        rel = PurePosixPath(raw_rel)
        if rel.is_absolute() or Path(raw_rel).is_absolute() or ".." in rel.parts:
            continue
        candidate_raw = base / rel
        resolved = candidate_raw.resolve(strict=False)
        if not resolved.is_relative_to(base) or resolved == base:
            continue
        if candidate_raw.is_symlink():
            if not candidate_raw.parent.resolve().is_relative_to(base):
                continue
            candidate_raw.unlink()
            removed.append(candidate_raw.relative_to(base).as_posix())
            candidate_dirs.add(candidate_raw.parent.resolve())
        elif resolved.is_file():
            resolved.unlink()
            removed.append(resolved.relative_to(base).as_posix())
            candidate_dirs.add(resolved.parent)

    # Clean up empty directories strictly inside target_dir (deepest first).
    candidate_dirs.add(dist_info)
    all_dirs: set[Path] = set()
    for directory in candidate_dirs:
        current = directory
        while current.is_relative_to(base) and current != base:
            all_dirs.add(current)
            current = current.parent

    for directory in sorted(all_dirs, key=lambda p: len(p.parts), reverse=True):
        if directory.is_dir():
            try:
                directory.rmdir()
            except OSError:
                continue

    return removed


def verify_and_install(
    entry: RegistryEntry,
    *,
    registry_dir: Path,
    target_dir: Path,
    verifier: SignatureVerifier,
    approved_permissions: frozenset[Permission],
) -> PluginManifest:
    """Verify a registry entry's signature, permissions, and manifest, then install.

    Raises:
        MarketplaceError: If the entry is unsigned, requests unapproved
            permissions, uses an unsafe wheel path, disagrees with its embedded
            manifest, or fails installation.
        SignatureError: If the signer key/scheme mismatches, the SHA-256 digest
            fails, or signature verification fails.
    """
    if not entry.signature or not entry.signature.strip():
        raise MarketplaceError(f"Registry entry '{entry.name}' is unsigned.")
    if not entry.sha256 or not entry.sha256.strip():
        raise MarketplaceError(f"Registry entry '{entry.name}' is missing a SHA-256 digest.")
    if entry.signature_scheme is not None and entry.signature_scheme != verifier.scheme:
        raise SignatureError(
            f"Signature scheme mismatch for '{entry.name}': "
            f"entry declares '{entry.signature_scheme}', verifier uses '{verifier.scheme}'."
        )
    if entry.signer_key_id is not None and entry.signer_key_id != verifier.key_id:
        raise SignatureError(
            f"Signer key mismatch for '{entry.name}': "
            f"entry declares '{entry.signer_key_id}', verifier trusts '{verifier.key_id}'."
        )

    entry_permissions = frozenset(entry.permissions)
    unapproved = entry_permissions - approved_permissions
    if unapproved:
        names = ", ".join(sorted(p.value for p in unapproved))
        raise MarketplaceError(
            f"Plugin '{entry.name}' requests unapproved permission(s): {names}."
        )

    wheel_path = safe_wheel_path(registry_dir, entry.wheel)
    if not wheel_path.is_file():
        raise MarketplaceError(f"Wheel file not found: {wheel_path}")

    manifest_bytes = extract_manifest_from_wheel(wheel_path)
    manifest = verify_plugin_bundle(
        manifest_bytes=manifest_bytes,
        artifact_path=wheel_path,
        signature_b64=entry.signature,
        expected_sha256=entry.sha256,
        verifier=verifier,
    )

    if (
        manifest.name != entry.name
        or manifest.kind != entry.kind
        or manifest.version != entry.version
    ):
        raise MarketplaceError(
            f"Registry entry '{entry.name}' ({entry.kind.value} {entry.version}) does not "
            f"match wheel manifest '{manifest.name}' ({manifest.kind.value} {manifest.version})."
        )

    manifest_unapproved = manifest.permissions - approved_permissions
    if manifest_unapproved:
        names = ", ".join(sorted(p.value for p in manifest_unapproved))
        raise MarketplaceError(
            f"Plugin manifest '{manifest.name}' requests unapproved permission(s): {names}."
        )
    if manifest.permissions != entry_permissions:
        raise MarketplaceError(
            f"Permissions in registry entry '{entry.name}' do not match wheel manifest."
        )

    install_wheel(wheel_path, target_dir)
    return manifest
