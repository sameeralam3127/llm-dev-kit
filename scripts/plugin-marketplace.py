#!/usr/bin/env python3
"""Offline-first CLI for signing, verifying, indexing, and installing plugins.

Examples:
    python scripts/plugin-marketplace.py keygen --private-key ed25519.pem --public-key ed25519.pub
    python scripts/plugin-marketplace.py sign --wheel my_plugin-1.0.0-py3-none-any.whl
        --private-key ed25519.pem
    python scripts/plugin-marketplace.py build-index --wheels-dir ./dist
        --private-key ed25519.pem --out ./dist/index.json
    python scripts/plugin-marketplace.py list --index ./dist/index.json
    python scripts/plugin-marketplace.py install my_plugin --index ./dist/index.json
        --public-key ed25519.pub --plugins-dir ./plugins --approve-permission network
    python scripts/plugin-marketplace.py uninstall my_plugin --plugins-dir ./plugins
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import UTC, datetime
from pathlib import Path

# Allow running the script directly from a repo checkout without editable install.
_CORE_SRC = Path(__file__).resolve().parent.parent / "services" / "core" / "src"
if _CORE_SRC.is_dir() and str(_CORE_SRC) not in sys.path:
    sys.path.insert(0, str(_CORE_SRC))

from ldk_core.plugins.manifest import ManifestError, Permission, parse_manifest  # noqa: E402
from ldk_core.plugins.marketplace import (  # noqa: E402
    MarketplaceError,
    RegistryEntry,
    RegistryIndex,
    extract_manifest_from_wheel,
    load_registry_index,
    uninstall_plugin,
    verify_and_install,
)
from ldk_core.plugins.signing import (  # noqa: E402
    CosignVerifier,
    Ed25519Verifier,
    SignatureError,
    SignatureVerifier,
    canonical_payload,
    generate_ed25519_keypair,
    key_fingerprint,
    sha256_file,
    sign_ed25519,
    verify_plugin_bundle,
)

_DEFAULT_PLUGINS_DIR = Path("./plugins")


def _build_verifier(public_key_path: Path, scheme: str) -> SignatureVerifier:
    if scheme == "ed25519":
        try:
            key_bytes = public_key_path.read_bytes()
        except OSError as exc:
            raise SignatureError(f"Unable to read public key '{public_key_path}': {exc}") from exc
        return Ed25519Verifier(key_bytes)
    if scheme == "cosign":
        return CosignVerifier(public_key_path)
    raise SignatureError(f"Unsupported signature scheme: {scheme}")


def _read_manifest_bytes(wheel_path: Path, manifest_path: Path | None) -> bytes:
    if manifest_path is None:
        return extract_manifest_from_wheel(wheel_path)
    try:
        return manifest_path.read_bytes()
    except OSError as exc:
        raise MarketplaceError(f"Unable to read manifest '{manifest_path}': {exc}") from exc


def _write_private_key(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)


def _cmd_keygen(args: argparse.Namespace) -> int:
    private_pem, public_pem = generate_ed25519_keypair()
    _write_private_key(args.private_key, private_pem)
    args.public_key.parent.mkdir(parents=True, exist_ok=True)
    args.public_key.write_bytes(public_pem)
    print(
        json.dumps(
            {
                "scheme": "ed25519",
                "key_id": key_fingerprint(public_pem),
                "private_key": str(args.private_key),
                "public_key": str(args.public_key),
            },
            indent=2,
        )
    )
    return 0


def _cmd_sign(args: argparse.Namespace) -> int:
    manifest_bytes = _read_manifest_bytes(args.wheel, args.manifest)
    digest = sha256_file(args.wheel)
    payload = canonical_payload(manifest_bytes, digest)
    private_pem = args.private_key.read_bytes()
    signature = sign_ed25519(private_pem, payload)

    signer_key_id: str | None = None
    if args.public_key is not None:
        signer_key_id = key_fingerprint(args.public_key.read_bytes())

    output = {
        "wheel": args.wheel.name,
        "sha256": digest,
        "signature": signature,
        "signature_scheme": "ed25519",
        "signer_key_id": signer_key_id,
    }
    text = json.dumps(output, indent=2)
    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text + "\n", encoding="utf-8")
    else:
        print(text)
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    verifier = _build_verifier(args.public_key, args.scheme)
    manifest_bytes = _read_manifest_bytes(args.wheel, args.manifest)
    manifest = verify_plugin_bundle(
        manifest_bytes=manifest_bytes,
        artifact_path=args.wheel,
        signature_b64=args.signature,
        expected_sha256=args.sha256,
        verifier=verifier,
    )
    print(
        json.dumps(
            {
                "verified": True,
                "name": manifest.name,
                "kind": manifest.kind.value,
                "version": manifest.version,
                "permissions": sorted(p.value for p in manifest.permissions),
                "scheme": verifier.scheme,
                "key_id": verifier.key_id,
            },
            indent=2,
        )
    )
    return 0


def _cmd_list(args: argparse.Namespace) -> int:
    index = load_registry_index(
        args.index,
        sovereign_mode=args.sovereign,
        allow_remote=args.allow_remote,
    )
    for entry in index.entries:
        status = "signed" if entry.signature else "unsigned"
        perms = ",".join(p.value for p in entry.permissions) or "none"
        print(
            f"{entry.name}\t{entry.kind.value}\t{entry.version}\t"
            f"{status}\tpermissions={perms}\twheel={entry.wheel}"
        )
    return 0


def _cmd_install(args: argparse.Namespace) -> int:
    index = load_registry_index(
        args.index,
        sovereign_mode=args.sovereign,
        allow_remote=args.allow_remote,
    )
    candidates = [e for e in index.entries if e.name == args.name]
    if args.kind is not None:
        candidates = [e for e in candidates if e.kind.value == args.kind]
    if args.version is not None:
        candidates = [e for e in candidates if e.version == args.version]

    if not candidates:
        raise MarketplaceError(f"Plugin '{args.name}' not found in registry index.")
    if len(candidates) > 1:
        raise MarketplaceError(
            f"Multiple entries match '{args.name}'; specify --kind and/or --version."
        )

    entry = candidates[0]
    registry_dir = (
        args.registry_dir
        if args.registry_dir is not None
        else Path(args.index).resolve().parent
    )
    verifier = _build_verifier(args.public_key, args.scheme)
    approved = frozenset(Permission(p) for p in (args.approve_permission or []))

    manifest = verify_and_install(
        entry,
        registry_dir=registry_dir,
        target_dir=args.plugins_dir,
        verifier=verifier,
        approved_permissions=approved,
    )
    print(
        json.dumps(
            {
                "installed": True,
                "name": manifest.name,
                "kind": manifest.kind.value,
                "version": manifest.version,
                "plugins_dir": str(args.plugins_dir),
                "permissions": sorted(p.value for p in manifest.permissions),
            },
            indent=2,
        )
    )
    return 0


def _cmd_uninstall(args: argparse.Namespace) -> int:
    removed = uninstall_plugin(args.name, args.plugins_dir)
    print(
        json.dumps(
            {
                "uninstalled": True,
                "name": args.name,
                "removed_count": len(removed),
                "removed": removed,
            },
            indent=2,
        )
    )
    return 0


def _cmd_build_index(args: argparse.Namespace) -> int:
    wheels_dir: Path = args.wheels_dir.resolve()
    if not wheels_dir.is_dir():
        raise MarketplaceError(f"Wheels directory not found: {wheels_dir}")

    private_pem = args.private_key.read_bytes() if args.private_key is not None else None
    signer_key_id: str | None = None
    if args.public_key is not None:
        signer_key_id = key_fingerprint(args.public_key.read_bytes())

    entries: list[RegistryEntry] = []
    for wheel_path in sorted(wheels_dir.rglob("*.whl")):
        manifest_bytes = extract_manifest_from_wheel(wheel_path)
        decoded = json.loads(manifest_bytes.decode("utf-8"))
        manifest = parse_manifest(decoded, source=wheel_path.name)
        digest = sha256_file(wheel_path)
        signature: str | None = None
        scheme: str | None = None
        if private_pem is not None:
            payload = canonical_payload(manifest_bytes, digest)
            signature = sign_ed25519(private_pem, payload)
            scheme = "ed25519"
        rel_wheel = wheel_path.relative_to(wheels_dir).as_posix()
        entries.append(
            RegistryEntry(
                name=manifest.name,
                kind=manifest.kind,
                version=manifest.version,
                description=manifest.description,
                permissions=sorted(manifest.permissions, key=lambda p: p.value),
                wheel=rel_wheel,
                sha256=digest,
                signature=signature,
                signature_scheme=scheme,  # type: ignore[arg-type]
                signer_key_id=signer_key_id if signature is not None else None,
                config_schema=manifest.config_schema,
            )
        )

    index = RegistryIndex(
        generated_at=datetime.now(UTC).isoformat(),
        signer_key_id=signer_key_id,
        entries=entries,
    )
    rendered = index.model_dump_json(indent=2) + "\n"
    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(rendered, encoding="utf-8")
    else:
        print(rendered, end="")
    return 0


def _add_policy_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--sovereign",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Block remote registry URLs (default: enabled).",
    )
    parser.add_argument(
        "--allow-remote",
        action="store_true",
        default=False,
        help="Explicitly allow remote HTTPS registries when --no-sovereign is also set.",
    )


def _add_verifier_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--public-key",
        type=Path,
        required=True,
        help="Path to the trusted public key PEM file.",
    )
    parser.add_argument(
        "--scheme",
        choices=("ed25519", "cosign"),
        default="ed25519",
        help="Signature verification scheme (default: ed25519).",
    )


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="plugin-marketplace",
        description="Offline-first signing, registry indexing, and installation for plugins.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_keygen = sub.add_parser("keygen", help="Generate an Ed25519 signing keypair.")
    p_keygen.add_argument("--private-key", type=Path, required=True)
    p_keygen.add_argument("--public-key", type=Path, required=True)
    p_keygen.set_defaults(func=_cmd_keygen)

    p_sign = sub.add_parser("sign", help="Sign a plugin wheel and its manifest.")
    p_sign.add_argument("--wheel", type=Path, required=True)
    p_sign.add_argument("--manifest", type=Path, default=None)
    p_sign.add_argument("--private-key", type=Path, required=True)
    p_sign.add_argument("--public-key", type=Path, default=None)
    p_sign.add_argument("--out", type=Path, default=None)
    p_sign.set_defaults(func=_cmd_sign)

    p_verify = sub.add_parser("verify", help="Verify a signed plugin wheel.")
    p_verify.add_argument("--wheel", type=Path, required=True)
    p_verify.add_argument("--manifest", type=Path, default=None)
    p_verify.add_argument("--signature", required=True)
    p_verify.add_argument("--sha256", required=True)
    _add_verifier_args(p_verify)
    p_verify.set_defaults(func=_cmd_verify)

    p_list = sub.add_parser("list", help="List entries in a registry index.")
    p_list.add_argument("--index", required=True, help="Local path (or HTTPS URL) to index JSON.")
    _add_policy_args(p_list)
    p_list.set_defaults(func=_cmd_list)

    p_install = sub.add_parser("install", help="Verify and install a plugin wheel offline.")
    p_install.add_argument("name", help="Plugin name from the registry index.")
    p_install.add_argument("--index", required=True, help="Local path (or HTTPS URL) to index.")
    p_install.add_argument("--registry-dir", type=Path, default=None)
    p_install.add_argument("--kind", default=None)
    p_install.add_argument("--version", default=None)
    p_install.add_argument("--plugins-dir", type=Path, default=_DEFAULT_PLUGINS_DIR)
    p_install.add_argument(
        "--approve-permission",
        action="append",
        choices=[p.value for p in Permission],
        default=[],
        help="Approve a declared plugin permission (repeatable).",
    )
    _add_policy_args(p_install)
    _add_verifier_args(p_install)
    p_install.set_defaults(func=_cmd_install)

    p_uninstall = sub.add_parser("uninstall", help="Remove an installed plugin distribution.")
    p_uninstall.add_argument("name", help="Distribution name to uninstall.")
    p_uninstall.add_argument("--plugins-dir", type=Path, default=_DEFAULT_PLUGINS_DIR)
    p_uninstall.set_defaults(func=_cmd_uninstall)

    p_build = sub.add_parser("build-index", help="Build a registry index JSON from wheels.")
    p_build.add_argument("--wheels-dir", type=Path, required=True)
    p_build.add_argument("--private-key", type=Path, default=None)
    p_build.add_argument("--public-key", type=Path, default=None)
    p_build.add_argument("--out", type=Path, default=None)
    p_build.set_defaults(func=_cmd_build_index)

    return parser


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint."""
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except (MarketplaceError, SignatureError, ManifestError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
