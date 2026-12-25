"""Cryptographic signing and verification for plugin bundles.

A plugin bundle consists of its manifest JSON (``llm-dev-kit-plugin.json``)
and its wheel artifact (``.whl``). Signing binds the canonicalized manifest
(with any embedded ``signature`` field removed so signatures never
self-reference) to the artifact's SHA-256 hex digest.

``cryptography`` is imported lazily so ``ldk_core`` stays importable in
environments that do not install the optional crypto stack; calling an
Ed25519 helper without it fails closed with :class:`SignatureError`.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Protocol, runtime_checkable

from ldk_core.plugins.manifest import PluginManifest, parse_manifest

_SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_READ_CHUNK_BYTES = 64 * 1024
_DEFAULT_COSIGN_TIMEOUT = 30.0


class SignatureError(ValueError):
    """A plugin signature, digest, or key is missing, invalid, or rejected."""


@runtime_checkable
class SignatureVerifier(Protocol):
    """Verifies detached base64 signatures over canonical plugin payloads."""

    @property
    def scheme(self) -> str:
        """Verifier scheme identifier (e.g. ``"ed25519"`` or ``"cosign"``)."""
        ...

    @property
    def key_id(self) -> str:
        """Short fingerprint identifying the trusted public key."""
        ...

    def verify(self, payload: bytes, signature_b64: str) -> None:
        """Verify ``signature_b64`` against ``payload``.

        Raises:
            SignatureError: If the signature cannot be verified.
        """
        ...


def _normalize_sha256(sha256_hex: str | None) -> str:
    """Validate and lowercase a SHA-256 hex digest."""
    if not isinstance(sha256_hex, str):
        raise SignatureError("Missing SHA-256 digest.")
    value = sha256_hex.strip().lower()
    if not _SHA256_RE.fullmatch(value):
        raise SignatureError("Invalid SHA-256 digest: expected 64 hexadecimal characters.")
    return value


def _decode_signature(signature_b64: str | None) -> bytes:
    """Validate and strictly decode a detached base64 signature."""
    if not isinstance(signature_b64, str) or not signature_b64.strip():
        raise SignatureError("Plugin bundle is unsigned.")
    try:
        return base64.b64decode(signature_b64.strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise SignatureError("Signature is not valid base64.") from exc


def _require_cryptography() -> tuple[Any, Any, Any, Any]:
    """Import Ed25519 primitives from ``cryptography``, failing closed if absent."""
    try:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.ed25519 import (
            Ed25519PrivateKey,
            Ed25519PublicKey,
        )
    except ImportError as exc:
        raise SignatureError(
            "Ed25519 signing/verification requires the 'cryptography' package."
        ) from exc
    return InvalidSignature, serialization, Ed25519PrivateKey, Ed25519PublicKey


def canonical_payload(manifest_bytes: bytes, sha256_hex: str) -> bytes:
    """Build deterministic bytes binding a manifest and wheel SHA-256 digest.

    Any top-level ``signature`` field is stripped from the manifest object so
    signatures never self-reference.

    Args:
        manifest_bytes: Raw UTF-8 JSON bytes of ``llm-dev-kit-plugin.json``.
        sha256_hex: 64-character hex SHA-256 digest of the plugin artifact.

    Returns:
        UTF-8 encoded canonical JSON (``sort_keys=True, separators=(",", ":")``).

    Raises:
        SignatureError: If ``manifest_bytes`` is not a JSON object or
            ``sha256_hex`` is invalid.
    """
    digest = _normalize_sha256(sha256_hex)
    try:
        text = manifest_bytes.decode("utf-8")
        decoded = json.loads(text)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SignatureError(f"Manifest is not valid UTF-8 JSON: {exc}") from None
    if not isinstance(decoded, dict):
        raise SignatureError("Manifest must be a JSON object.")
    body = {k: v for k, v in decoded.items() if k != "signature"}
    envelope = {"manifest": body, "sha256": digest}
    return json.dumps(envelope, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sha256_file(path: Path) -> str:
    """Compute the lowercase SHA-256 hex digest of a file.

    Raises:
        SignatureError: If ``path`` cannot be read as a regular file.
    """
    if not path.is_file():
        raise SignatureError(f"Artifact file not found: {path}")
    hasher = hashlib.sha256()
    try:
        with path.open("rb") as handle:
            while chunk := handle.read(_READ_CHUNK_BYTES):
                hasher.update(chunk)
    except OSError as exc:
        raise SignatureError(f"Unable to read artifact '{path}': {exc}") from exc
    return hasher.hexdigest()


def verify_sha256(path: Path, expected_sha256: str) -> None:
    """Verify a file's SHA-256 digest using constant-time comparison.

    Raises:
        SignatureError: If the expected digest is invalid or does not match.
    """
    expected = _normalize_sha256(expected_sha256)
    actual = sha256_file(path)
    if not hmac.compare_digest(actual, expected):
        raise SignatureError(
            f"SHA-256 mismatch for '{path.name}': expected {expected}, got {actual}."
        )


def key_fingerprint(public_key_pem: bytes) -> str:
    """Return a short deterministic fingerprint for a PEM public key.

    Format: ``sha256:<first16hex>``.
    """
    normalized = public_key_pem.strip()
    if not normalized:
        raise SignatureError("Public key PEM is empty.")
    digest = hashlib.sha256(normalized).hexdigest()
    return f"sha256:{digest[:16]}"


def generate_ed25519_keypair() -> tuple[bytes, bytes]:
    """Generate a new Ed25519 keypair encoded as PEM bytes.

    Returns:
        ``(private_key_pem, public_key_pem)``.
    """
    _, serialization, ed25519_private_cls, _ = _require_cryptography()
    private_key = ed25519_private_cls.generate()
    private_pem: bytes = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_pem: bytes = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return private_pem, public_pem


def sign_ed25519(private_key_pem: bytes, payload: bytes) -> str:
    """Sign ``payload`` with an Ed25519 PEM private key.

    Returns:
        Detached base64-encoded signature string.

    Raises:
        SignatureError: If the key is missing, invalid, or not Ed25519.
    """
    if not private_key_pem or not private_key_pem.strip():
        raise SignatureError("Private key PEM is empty.")
    _, serialization, ed25519_private_cls, _ = _require_cryptography()
    try:
        key = serialization.load_pem_private_key(private_key_pem, password=None)
    except (TypeError, ValueError) as exc:
        raise SignatureError(f"Invalid Ed25519 private key: {exc}") from None
    if not isinstance(key, ed25519_private_cls):
        raise SignatureError("Private key is not an Ed25519 key.")
    signature: bytes = key.sign(payload)
    return base64.b64encode(signature).decode("ascii")


class Ed25519Verifier:
    """Verifies detached base64 Ed25519 signatures against a PEM public key."""

    def __init__(self, public_key_pem: bytes) -> None:
        if not public_key_pem or not public_key_pem.strip():
            raise SignatureError("Public key PEM is empty.")
        invalid_sig_cls, serialization, _, ed25519_public_cls = _require_cryptography()
        try:
            key = serialization.load_pem_public_key(public_key_pem)
        except (TypeError, ValueError) as exc:
            raise SignatureError(f"Invalid Ed25519 public key: {exc}") from None
        if not isinstance(key, ed25519_public_cls):
            raise SignatureError("Public key is not an Ed25519 key.")
        self._public_key: Any = key
        self._invalid_signature: type[BaseException] = invalid_sig_cls
        self._key_id = key_fingerprint(public_key_pem)

    @property
    def scheme(self) -> str:
        """Scheme identifier (``"ed25519"``)."""
        return "ed25519"

    @property
    def key_id(self) -> str:
        """Fingerprint of the trusted Ed25519 public key."""
        return self._key_id

    def verify(self, payload: bytes, signature_b64: str) -> None:
        """Verify a detached base64 Ed25519 signature over ``payload``.

        Raises:
            SignatureError: If the signature is missing, malformed, or invalid.
        """
        signature = _decode_signature(signature_b64)
        try:
            self._public_key.verify(signature, payload)
        except self._invalid_signature:
            raise SignatureError("Invalid Ed25519 signature.") from None


class CosignVerifier:
    """Verifies detached signatures by invoking ``cosign verify-blob`` safely.

    Fails closed when ``cosign`` is missing, times out, or exits non-zero.
    """

    def __init__(
        self,
        public_key_path: Path,
        *,
        cosign_bin: str = "cosign",
        offline: bool = True,
        ignore_tlog: bool = True,
        timeout: float = _DEFAULT_COSIGN_TIMEOUT,
    ) -> None:
        self._public_key_path = Path(public_key_path)
        if not self._public_key_path.is_file():
            raise SignatureError(f"Cosign public key not found: {self._public_key_path}")
        try:
            key_bytes = self._public_key_path.read_bytes()
        except OSError as exc:
            raise SignatureError(
                f"Unable to read cosign public key '{self._public_key_path}': {exc}"
            ) from exc
        self._key_id = key_fingerprint(key_bytes)
        self._cosign_bin = cosign_bin
        self._offline = offline
        self._ignore_tlog = ignore_tlog
        self._timeout = timeout

    @property
    def scheme(self) -> str:
        """Scheme identifier (``"cosign"``)."""
        return "cosign"

    @property
    def key_id(self) -> str:
        """Fingerprint of the trusted cosign public key."""
        return self._key_id

    def verify(self, payload: bytes, signature_b64: str) -> None:
        """Verify a detached base64 signature via ``cosign verify-blob``.

        Writes the payload and decoded signature to a temporary directory and
        runs ``cosign`` without a shell.

        Raises:
            SignatureError: If decoding fails, ``cosign`` is missing, times
                out, or exits with a non-zero status.
        """
        sig_bytes = _decode_signature(signature_b64)
        with tempfile.TemporaryDirectory(prefix="ldk-cosign-") as tmp_dir:
            tmp_path = Path(tmp_dir)
            payload_path = tmp_path / "payload.bin"
            sig_path = tmp_path / "payload.sig"
            payload_path.write_bytes(payload)
            sig_path.write_bytes(sig_bytes)

            cmd = [
                self._cosign_bin,
                "verify-blob",
                "--key",
                str(self._public_key_path),
                "--signature",
                str(sig_path),
            ]
            if self._offline:
                cmd.append("--offline")
            if self._ignore_tlog:
                cmd.append("--insecure-ignore-tlog")
            cmd.append(str(payload_path))

            try:
                result = subprocess.run(  # noqa: S603 - explicit argv list, shell=False
                    cmd,
                    check=False,
                    capture_output=True,
                    text=True,
                    timeout=self._timeout,
                    shell=False,
                )
            except FileNotFoundError as exc:
                raise SignatureError(
                    f"cosign binary not found: '{self._cosign_bin}'."
                ) from exc
            except subprocess.TimeoutExpired as exc:
                raise SignatureError(
                    f"cosign verification timed out after {self._timeout}s."
                ) from exc
            except OSError as exc:
                raise SignatureError(f"Failed to execute cosign: {exc}") from exc

        if result.returncode != 0:
            detail = (result.stderr or result.stdout).strip()[:400]
            message = f"cosign verification failed (exit {result.returncode})"
            if detail:
                message = f"{message}: {detail}"
            raise SignatureError(message)


def verify_plugin_bundle(
    *,
    manifest_bytes: bytes,
    artifact_path: Path,
    signature_b64: str | None,
    expected_sha256: str | None,
    verifier: SignatureVerifier,
) -> PluginManifest:
    """Verify a plugin artifact's digest, signature, and manifest.

    Refuses unsigned bundles, missing or mismatched SHA-256 digests, invalid
    signatures, and invalid manifests.

    Raises:
        SignatureError: If the bundle is unsigned, its digest mismatches, its
            manifest is not valid JSON, or signature verification fails.
        ManifestError: If the manifest JSON fails schema validation.
    """
    if not isinstance(signature_b64, str) or not signature_b64.strip():
        raise SignatureError("Plugin bundle is unsigned.")
    if not isinstance(expected_sha256, str) or not expected_sha256.strip():
        raise SignatureError("Plugin bundle is missing expected SHA-256 digest.")

    normalized_sha256 = _normalize_sha256(expected_sha256)
    verify_sha256(artifact_path, normalized_sha256)

    payload = canonical_payload(manifest_bytes, normalized_sha256)
    verifier.verify(payload, signature_b64)

    decoded = json.loads(manifest_bytes.decode("utf-8"))
    return parse_manifest(decoded, source=f"{artifact_path.name}/llm-dev-kit-plugin.json")
