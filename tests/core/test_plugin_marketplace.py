"""Tests for plugin signing, marketplace registry verification, and offline install."""

from __future__ import annotations

import base64
import hashlib
import json
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from ldk_core.plugins.manifest import MANIFEST_FILENAME, Permission, PluginKind
from ldk_core.plugins.marketplace import (
    MarketplaceError,
    RegistryEntry,
    RegistryIndex,
    extract_manifest_from_wheel,
    install_wheel,
    load_registry_index,
    safe_wheel_path,
    uninstall_plugin,
    verify_and_install,
)
from ldk_core.plugins.signing import (
    CosignVerifier,
    Ed25519Verifier,
    SignatureError,
    canonical_payload,
    generate_ed25519_keypair,
    key_fingerprint,
    sha256_file,
    sign_ed25519,
    verify_plugin_bundle,
    verify_sha256,
)


def _record_hash(data: bytes) -> str:
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode("ascii")
    return f"sha256={digest}"


def _build_test_wheel(
    directory: Path,
    *,
    dist_name: str = "demo_plugin",
    version: str = "1.0.0",
    manifest: dict[str, Any] | None = None,
    extra_code: str = "VALUE = 42\n",
) -> tuple[Path, bytes]:
    """Create a minimal spec-compliant pure-Python wheel containing a manifest."""
    if manifest is None:
        manifest = {
            "schema_version": 1,
            "name": "demo_plugin",
            "version": version,
            "kind": "tool",
            "description": "Demo plugin for marketplace tests.",
            "permissions": [],
        }
    manifest_bytes = json.dumps(manifest, indent=2).encode("utf-8")
    init_bytes = extra_code.encode("utf-8")
    dist_info = f"{dist_name}-{version}.dist-info"
    metadata_bytes = (
        f"Metadata-Version: 2.1\nName: {dist_name}\nVersion: {version}\n"
    ).encode()
    wheel_meta_bytes = (
        b"Wheel-Version: 1.0\nGenerator: pytest\nRoot-Is-Purelib: true\nTag: py3-none-any\n"
    )

    files = {
        f"{dist_name}/__init__.py": init_bytes,
        f"{dist_name}/{MANIFEST_FILENAME}": manifest_bytes,
        f"{dist_info}/METADATA": metadata_bytes,
        f"{dist_info}/WHEEL": wheel_meta_bytes,
    }
    record_lines = [
        f"{name},{_record_hash(data)},{len(data)}" for name, data in files.items()
    ]
    record_path = f"{dist_info}/RECORD"
    record_lines.append(f"{record_path},,")
    files[record_path] = ("\n".join(record_lines) + "\n").encode("utf-8")

    wheel_path = directory / f"{dist_name}-{version}-py3-none-any.whl"
    with zipfile.ZipFile(wheel_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return wheel_path, manifest_bytes


def _sign_entry(
    wheel_path: Path,
    manifest_bytes: bytes,
    private_pem: bytes,
    public_pem: bytes,
    **overrides: Any,
) -> RegistryEntry:
    manifest = json.loads(manifest_bytes.decode("utf-8"))
    digest = sha256_file(wheel_path)
    payload = canonical_payload(manifest_bytes, digest)
    sig = sign_ed25519(private_pem, payload)
    data: dict[str, Any] = {
        "name": manifest["name"],
        "kind": manifest["kind"],
        "version": manifest["version"],
        "description": manifest["description"],
        "permissions": manifest.get("permissions", []),
        "wheel": wheel_path.name,
        "sha256": digest,
        "signature": sig,
        "signature_scheme": "ed25519",
        "signer_key_id": key_fingerprint(public_pem),
    }
    data.update(overrides)
    return RegistryEntry.model_validate(data)


# --- signing & canonical payload -------------------------------------------


def test_canonical_payload_strips_embedded_signature() -> None:
    digest = "a" * 64
    base = {"schema_version": 1, "name": "alpha", "version": "1.0.0"}
    with_sig = {**base, "signature": "should-be-ignored"}
    p1 = canonical_payload(json.dumps(base).encode("utf-8"), digest)
    p2 = canonical_payload(json.dumps(with_sig, indent=4).encode("utf-8"), digest.upper())
    assert p1 == p2


def test_key_fingerprint_format_and_stability() -> None:
    _, pub = generate_ed25519_keypair()
    fp = key_fingerprint(pub)
    assert fp.startswith("sha256:")
    assert len(fp) == len("sha256:") + 16
    assert fp == key_fingerprint(pub + b"\n")


def test_verify_sha256_mismatch(tmp_path: Path) -> None:
    f = tmp_path / "artifact.whl"
    f.write_bytes(b"hello")
    digest = sha256_file(f)
    verify_sha256(f, digest)
    with pytest.raises(SignatureError, match="SHA-256 mismatch"):
        verify_sha256(f, "0" * 64)


def test_unsigned_plugin_refused(tmp_path: Path) -> None:
    priv, pub = generate_ed25519_keypair()
    wheel, manifest_bytes = _build_test_wheel(tmp_path)
    digest = sha256_file(wheel)
    verifier = Ed25519Verifier(pub)

    with pytest.raises(SignatureError, match="unsigned"):
        verify_plugin_bundle(
            manifest_bytes=manifest_bytes,
            artifact_path=wheel,
            signature_b64=None,
            expected_sha256=digest,
            verifier=verifier,
        )

    entry = _sign_entry(wheel, manifest_bytes, priv, pub, signature=None)
    with pytest.raises(MarketplaceError, match="unsigned"):
        verify_and_install(
            entry,
            registry_dir=tmp_path,
            target_dir=tmp_path / "target",
            verifier=verifier,
            approved_permissions=frozenset(),
        )


def test_tampered_wheel_refused(tmp_path: Path) -> None:
    priv, pub = generate_ed25519_keypair()
    wheel, manifest_bytes = _build_test_wheel(tmp_path)
    entry = _sign_entry(wheel, manifest_bytes, priv, pub)
    wheel.write_bytes(wheel.read_bytes() + b"tampered")

    verifier = Ed25519Verifier(pub)
    with pytest.raises(SignatureError, match="SHA-256 mismatch"):
        verify_and_install(
            entry,
            registry_dir=tmp_path,
            target_dir=tmp_path / "target",
            verifier=verifier,
            approved_permissions=frozenset(),
        )


def test_tampered_manifest_refused(tmp_path: Path) -> None:
    priv, pub = generate_ed25519_keypair()
    wheel, manifest_bytes = _build_test_wheel(tmp_path)
    digest = sha256_file(wheel)
    sig = sign_ed25519(priv, canonical_payload(manifest_bytes, digest))

    tampered = json.loads(manifest_bytes.decode("utf-8"))
    tampered["description"] = "Evil plugin pretending to be good."
    tampered_bytes = json.dumps(tampered).encode("utf-8")

    with pytest.raises(SignatureError, match="Invalid Ed25519 signature"):
        verify_plugin_bundle(
            manifest_bytes=tampered_bytes,
            artifact_path=wheel,
            signature_b64=sig,
            expected_sha256=digest,
            verifier=Ed25519Verifier(pub),
        )


def test_wrong_public_key_refused(tmp_path: Path) -> None:
    priv, pub = generate_ed25519_keypair()
    _, other_pub = generate_ed25519_keypair()
    wheel, manifest_bytes = _build_test_wheel(tmp_path)
    digest = sha256_file(wheel)
    sig = sign_ed25519(priv, canonical_payload(manifest_bytes, digest))

    with pytest.raises(SignatureError, match="Invalid Ed25519 signature"):
        verify_plugin_bundle(
            manifest_bytes=manifest_bytes,
            artifact_path=wheel,
            signature_b64=sig,
            expected_sha256=digest,
            verifier=Ed25519Verifier(other_pub),
        )

    entry = _sign_entry(wheel, manifest_bytes, priv, pub)
    with pytest.raises(SignatureError, match="Signer key mismatch"):
        verify_and_install(
            entry,
            registry_dir=tmp_path,
            target_dir=tmp_path / "target",
            verifier=Ed25519Verifier(other_pub),
            approved_permissions=frozenset(),
        )


# --- verify_and_install & permissions --------------------------------------


def test_valid_ed25519_signed_wheel_installs_offline(tmp_path: Path) -> None:
    reg_dir = tmp_path / "registry"
    reg_dir.mkdir()
    target_dir = tmp_path / "installed"

    priv, pub = generate_ed25519_keypair()
    wheel, manifest_bytes = _build_test_wheel(reg_dir)
    entry = _sign_entry(wheel, manifest_bytes, priv, pub)

    result = verify_and_install(
        entry,
        registry_dir=reg_dir,
        target_dir=target_dir,
        verifier=Ed25519Verifier(pub),
        approved_permissions=frozenset(),
    )
    assert result.name == "demo_plugin"
    assert result.kind is PluginKind.TOOL
    assert (target_dir / "demo_plugin" / "__init__.py").is_file()
    assert (target_dir / "demo_plugin" / MANIFEST_FILENAME).is_file()


def test_unapproved_permission_refused(tmp_path: Path) -> None:
    priv, pub = generate_ed25519_keypair()
    manifest = {
        "schema_version": 1,
        "name": "net_plugin",
        "version": "1.0.0",
        "kind": "tool",
        "description": "Needs network access.",
        "permissions": ["network", "secrets"],
    }
    wheel, manifest_bytes = _build_test_wheel(tmp_path, dist_name="net_plugin", manifest=manifest)
    entry = _sign_entry(wheel, manifest_bytes, priv, pub)

    with pytest.raises(MarketplaceError, match="unapproved permission"):
        verify_and_install(
            entry,
            registry_dir=tmp_path,
            target_dir=tmp_path / "target",
            verifier=Ed25519Verifier(pub),
            approved_permissions=frozenset({Permission.NETWORK}),
        )


def test_manifest_index_mismatch_refused(tmp_path: Path) -> None:
    priv, pub = generate_ed25519_keypair()
    wheel, manifest_bytes = _build_test_wheel(tmp_path)
    entry = _sign_entry(wheel, manifest_bytes, priv, pub, version="2.0.0")

    with pytest.raises(MarketplaceError, match="does not match wheel manifest"):
        verify_and_install(
            entry,
            registry_dir=tmp_path,
            target_dir=tmp_path / "target",
            verifier=Ed25519Verifier(pub),
            approved_permissions=frozenset(),
        )


# --- CosignVerifier --------------------------------------------------------


def test_cosign_verifier_missing_binary_fails_closed(tmp_path: Path) -> None:
    key_path = tmp_path / "cosign.pub"
    key_path.write_text("-----BEGIN PUBLIC KEY-----\nDUMMY\n-----END PUBLIC KEY-----\n")
    verifier = CosignVerifier(key_path, cosign_bin="definitely-missing-cosign-bin")
    sig_b64 = base64.b64encode(b"sig").decode("ascii")

    with pytest.raises(SignatureError, match="cosign binary not found"):
        verifier.verify(b"payload", sig_b64)


def test_cosign_verifier_nonzero_exit_fails_closed(tmp_path: Path) -> None:
    key_path = tmp_path / "cosign.pub"
    key_path.write_text("-----BEGIN PUBLIC KEY-----\nDUMMY\n-----END PUBLIC KEY-----\n")
    verifier = CosignVerifier(key_path, cosign_bin="cosign")
    sig_b64 = base64.b64encode(b"sig").decode("ascii")

    completed = subprocess.CompletedProcess(
        args=["cosign", "verify-blob"],
        returncode=1,
        stdout="",
        stderr="Error: invalid signature",
    )
    with (
        patch("ldk_core.plugins.signing.subprocess.run", return_value=completed) as run_mock,
        pytest.raises(SignatureError, match="exit 1"),
    ):
        verifier.verify(b"payload", sig_b64)

    _, kwargs = run_mock.call_args
    assert kwargs["shell"] is False
    assert run_mock.call_args.args[0][0:2] == ["cosign", "verify-blob"]


# --- Registry index loading & path safety ----------------------------------


def test_load_registry_index_blocks_remote_in_sovereign_mode() -> None:
    with pytest.raises(MarketplaceError, match="sovereign_mode"):
        load_registry_index("https://example.com/index.json", sovereign_mode=True)
    with pytest.raises(MarketplaceError, match="sovereign_mode"):
        load_registry_index("http://example.com/index.json", sovereign_mode=True)


def test_load_registry_index_requires_allow_remote_and_https() -> None:
    with pytest.raises(MarketplaceError, match="allow_remote"):
        load_registry_index(
            "https://example.com/index.json",
            sovereign_mode=False,
            allow_remote=False,
        )
    with pytest.raises(MarketplaceError, match="HTTPS"):
        load_registry_index(
            "http://example.com/index.json",
            sovereign_mode=False,
            allow_remote=True,
        )


def test_load_registry_index_local_json(tmp_path: Path) -> None:
    idx = RegistryIndex(
        generated_at="2026-12-25T00:00:00+00:00",
        entries=[
            RegistryEntry(
                name="demo_plugin",
                kind=PluginKind.TOOL,
                version="1.0.0",
                description="Demo.",
                wheel="demo_plugin-1.0.0-py3-none-any.whl",
            )
        ],
    )
    path = tmp_path / "index.json"
    path.write_text(idx.model_dump_json(), encoding="utf-8")
    loaded = load_registry_index(path)
    assert len(loaded.entries) == 1
    assert loaded.entries[0].name == "demo_plugin"


def test_safe_wheel_path_rejects_traversal_and_non_wheels(tmp_path: Path) -> None:
    reg_dir = tmp_path / "reg"
    reg_dir.mkdir()
    outside = tmp_path / "evil-1.0.0-py3-none-any.whl"
    outside.write_bytes(b"zip")
    escape_link = reg_dir / "link.whl"
    escape_link.symlink_to(outside)

    for bad in (
        "../evil-1.0.0-py3-none-any.whl",
        "/abs/path/evil.whl",
        "nested/../../evil.whl",
        "plugin.tar.gz",
        "plugin.zip",
        "link.whl",
    ):
        with pytest.raises(MarketplaceError):
            safe_wheel_path(reg_dir, bad)

    good = reg_dir / "ok-1.0.0-py3-none-any.whl"
    good.write_bytes(b"zip")
    assert safe_wheel_path(reg_dir, "ok-1.0.0-py3-none-any.whl") == good.resolve()


def test_extract_manifest_from_wheel_rejects_traversal_entry(tmp_path: Path) -> None:
    wheel = tmp_path / "bad-1.0.0-py3-none-any.whl"
    with zipfile.ZipFile(wheel, "w") as zf:
        zf.writestr(f"../{MANIFEST_FILENAME}", "{}")
    with pytest.raises(MarketplaceError, match="Unsafe manifest path"):
        extract_manifest_from_wheel(wheel)


# --- uninstall_plugin ------------------------------------------------------


def test_uninstall_plugin_resists_record_traversal(tmp_path: Path) -> None:
    target_dir = tmp_path / "plugins"
    target_dir.mkdir()
    sentinel = tmp_path / "do_not_delete.txt"
    sentinel.write_text("safe", encoding="utf-8")

    pkg_dir = target_dir / "demo_plugin"
    pkg_dir.mkdir()
    inside_file = pkg_dir / "__init__.py"
    inside_file.write_text("X = 1\n", encoding="utf-8")

    dist_info = target_dir / "demo_plugin-1.0.0.dist-info"
    dist_info.mkdir()
    record = dist_info / "RECORD"
    record.write_text(
        "\n".join(
            [
                "demo_plugin/__init__.py,,",
                "demo_plugin-1.0.0.dist-info/RECORD,,",
                "../do_not_delete.txt,,",
                f"{sentinel},,",
            ]
        )
        + "\n",
        encoding="utf-8",
    )

    removed = uninstall_plugin("demo_plugin", target_dir)
    assert "demo_plugin/__init__.py" in removed
    assert not inside_file.exists()
    assert sentinel.exists()
    assert sentinel.read_text(encoding="utf-8") == "safe"


def test_install_wheel_uses_offline_pip_command_when_available(tmp_path: Path) -> None:
    wheel, _ = _build_test_wheel(tmp_path)
    target = tmp_path / "target"
    completed = subprocess.CompletedProcess(args=[], returncode=0, stdout="", stderr="")
    with (
        patch("ldk_core.plugins.marketplace.importlib.util.find_spec", return_value=object()),
        patch("ldk_core.plugins.marketplace.subprocess.run", return_value=completed) as run_mock,
    ):
        install_wheel(wheel, target)

    cmd, kwargs = run_mock.call_args.args[0], run_mock.call_args.kwargs
    assert cmd == [
        sys.executable,
        "-m",
        "pip",
        "install",
        "--no-index",
        "--no-deps",
        "--upgrade",
        "--target",
        str(target),
        str(wheel),
    ]
    assert kwargs["shell"] is False


def test_install_wheel_fails_closed_without_pip_or_uv(tmp_path: Path) -> None:
    wheel, _ = _build_test_wheel(tmp_path)
    with (
        patch("ldk_core.plugins.marketplace.importlib.util.find_spec", return_value=None),
        patch("ldk_core.plugins.marketplace.shutil.which", return_value=None),
        pytest.raises(MarketplaceError, match="Neither 'pip' nor 'uv'"),
    ):
        install_wheel(wheel, tmp_path / "target")


# --- CLI smoke -------------------------------------------------------------


def test_cli_keygen_build_index_list_install_uninstall(tmp_path: Path) -> None:
    cli = Path(__file__).resolve().parents[2] / "scripts" / "plugin-marketplace.py"
    priv = tmp_path / "ed25519.pem"
    pub = tmp_path / "ed25519.pub"
    wheels_dir = tmp_path / "wheels"
    wheels_dir.mkdir()
    plugins_dir = tmp_path / "installed"
    index_path = wheels_dir / "index.json"

    _build_test_wheel(wheels_dir)

    subprocess.run(
        [sys.executable, str(cli), "keygen", "--private-key", str(priv), "--public-key", str(pub)],
        check=True,
        capture_output=True,
        text=True,
    )
    subprocess.run(
        [
            sys.executable,
            str(cli),
            "build-index",
            "--wheels-dir",
            str(wheels_dir),
            "--private-key",
            str(priv),
            "--public-key",
            str(pub),
            "--out",
            str(index_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    listing = subprocess.run(
        [sys.executable, str(cli), "list", "--index", str(index_path)],
        check=True,
        capture_output=True,
        text=True,
    )
    assert "demo_plugin\ttool\t1.0.0\tsigned" in listing.stdout

    subprocess.run(
        [
            sys.executable,
            str(cli),
            "install",
            "demo_plugin",
            "--index",
            str(index_path),
            "--public-key",
            str(pub),
            "--plugins-dir",
            str(plugins_dir),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    assert (plugins_dir / "demo_plugin" / "__init__.py").is_file()

    subprocess.run(
        [
            sys.executable,
            str(cli),
            "uninstall",
            "demo_plugin",
            "--plugins-dir",
            str(plugins_dir),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    assert not (plugins_dir / "demo_plugin").exists()
