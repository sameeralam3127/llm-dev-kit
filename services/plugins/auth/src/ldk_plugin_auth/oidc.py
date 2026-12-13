"""``auth.oidc``: access tokens from one or more OpenID Connect issuers."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

import httpx

from ldk_core.auth import ROLES, scopes_for_roles, unauthorized
from ldk_core.errors import ErrorCode, ServiceError
from ldk_core.observability import get_logger, outgoing_headers
from ldk_core.ports import Principal
from ldk_plugin_auth._jwt import KeySet, peek_issuer, verify

_log = get_logger(__name__)

_ISSUER_KEYS = frozenset(
    {"issuer", "audience", "discovery_url", "jwks_url", "roles_claim", "default_role"}
)


class _Issuer:
    """How to verify one issuer's tokens: its keys, audience and role mapping."""

    def __init__(
        self,
        *,
        issuer: str,
        audience: str,
        discovery_url: str | None,
        jwks_url: str | None,
        roles_claim: str,
        default_role: str | None,
        client: httpx.AsyncClient,
    ) -> None:
        self.issuer = issuer
        self.audience = audience
        self._discovery_url = (
            discovery_url or f"{issuer.rstrip('/')}/.well-known/openid-configuration"
        )
        self._jwks_url = jwks_url
        self._roles_path = roles_claim.split(".")
        self._default_role = default_role
        self._client = client
        self.keys = KeySet(self._resolve_jwks_url, client)

    def roles(self, claims: dict[str, Any]) -> frozenset[str]:
        value: Any = claims
        for part in self._roles_path:
            value = value.get(part) if isinstance(value, dict) else None
        named = (
            frozenset(r for r in value if r in ROLES) if isinstance(value, list) else frozenset()
        )
        if named:
            return named
        return frozenset({self._default_role}) if self._default_role else frozenset()

    async def _resolve_jwks_url(self) -> str:
        if self._jwks_url:
            return self._jwks_url
        try:
            res = await self._client.get(self._discovery_url, headers=outgoing_headers())
            res.raise_for_status()
            document = res.json()
        except (httpx.HTTPError, ValueError) as exc:
            _log.warning("OIDC discovery failed", exception_type=type(exc).__name__)
            raise ServiceError(
                ErrorCode.UPSTREAM_UNAVAILABLE, "Identity provider unavailable"
            ) from exc
        if document.get("issuer") != self.issuer:
            # A mismatch means the configuration is wrong; verifying against
            # these keys would accept tokens from somewhere else.
            _log.warning("OIDC discovery issuer mismatch")
            raise ServiceError(ErrorCode.UPSTREAM_UNAVAILABLE, "Identity provider misconfigured")
        jwks_uri = document.get("jwks_uri")
        if not isinstance(jwks_uri, str):
            raise ServiceError(ErrorCode.UPSTREAM_UNAVAILABLE, "Identity provider misconfigured")
        self._jwks_url = jwks_uri
        return jwks_uri


class OidcAuthProvider:
    """Verifies the access tokens of one or more OIDC issuers.

    A token is routed by its (unverified) ``iss`` to the matching issuer, then
    verified against that issuer's own keys, audience and expiry; a token from
    an issuer that is not configured is not claimed. Each issuer's signing
    keys come from its discovery document. Roles are read from
    ``roles_claim`` (a dotted path; Keycloak puts realm roles at
    ``realm_access.roles``) and only ``viewer``, ``user`` and ``admin``
    count. A token with none of them gets ``default_role``, or no access at
    all when that is ``None``.

    Args:
        issuer: One expected ``iss``, exactly as the issuer writes it.
        audience: Expected ``aud``, for every issuer that does not set its own.
            Keycloak needs an audience mapper on the client for this to appear
            in access tokens.
        discovery_url: For ``issuer``: where to fetch its discovery document,
            when its public URL is not reachable from this service (as inside
            Docker). Defaults to ``{issuer}/.well-known/openid-configuration``.
        jwks_url: For ``issuer``: skip discovery and fetch keys from here.
        roles_claim: Dotted path to a list of role names, unless an issuer
            sets its own.
        default_role: Role for a verified token that names none, unless an
            issuer sets its own.
        issuers: More issuers, each a mapping with ``issuer`` and, optionally,
            ``audience``, ``discovery_url``, ``jwks_url``, ``roles_claim`` and
            ``default_role``.
        timeout: Seconds per request to an issuer.
        transport: For tests.

    Raises:
        ValueError: No issuer, an issuer listed twice, or an entry without one.
    """

    name = "oidc"

    def __init__(
        self,
        *,
        audience: str,
        issuer: str | None = None,
        discovery_url: str | None = None,
        jwks_url: str | None = None,
        roles_claim: str = "realm_access.roles",
        default_role: str | None = "viewer",
        issuers: Sequence[Mapping[str, Any]] = (),
        timeout: float = 5.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        entries: list[Mapping[str, Any]] = []
        if issuer:
            entries.append({"issuer": issuer, "discovery_url": discovery_url, "jwks_url": jwks_url})
        entries.extend(issuers)
        if not entries:
            raise ValueError("auth.oidc needs at least one issuer")

        self._client = httpx.AsyncClient(timeout=timeout, transport=transport)
        self._issuers: dict[str, _Issuer] = {}
        for entry in entries:
            unknown = set(entry) - _ISSUER_KEYS
            name = entry.get("issuer")
            if unknown or not isinstance(name, str) or not name:
                raise ValueError("each OIDC issuer needs an 'issuer' and only known settings")
            if name in self._issuers:
                raise ValueError(f"OIDC issuer {name!r} is listed twice")
            self._issuers[name] = _Issuer(
                issuer=name,
                audience=entry.get("audience") or audience,
                discovery_url=entry.get("discovery_url"),
                jwks_url=entry.get("jwks_url"),
                roles_claim=entry.get("roles_claim") or roles_claim,
                default_role=entry.get("default_role", default_role),
                client=self._client,
            )

    @property
    def issuers(self) -> tuple[str, ...]:
        """Every configured issuer, in order."""
        return tuple(self._issuers)

    def accepts(self, credential: str) -> bool:
        """Claim tokens whose ``iss`` is one of the configured issuers."""
        return peek_issuer(credential) in self._issuers

    async def authenticate(self, credential: str) -> Principal:
        """Verify ``credential`` against its issuer and map its roles."""
        issuer = self._issuers.get(peek_issuer(credential) or "")
        if issuer is None:
            raise unauthorized()
        claims = await verify(
            credential, issuer.keys, issuer=issuer.issuer, audience=issuer.audience
        )
        roles = issuer.roles(claims)
        return Principal(
            subject=str(claims["sub"]),
            kind="user",
            roles=roles,
            scopes=scopes_for_roles(roles),
            claims=claims,
            credential=credential,
        )

    async def aclose(self) -> None:
        """Close the HTTP client."""
        await self._client.aclose()
