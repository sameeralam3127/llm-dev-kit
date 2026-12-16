"""Guards on the gateway config.

Every proxied location in the gateway sends the client's real address.

nginx inherits server-level ``proxy_set_header`` directives only into a
location that sets none of its own. A location that sets even one (``Host``,
say) silently drops ``X-Real-IP``, so the upstream sees no client address, and
a client can supply the header itself. The web app keys its rate limits on
``X-Real-IP``, so that would let anyone pick a fresh rate-limit bucket per
request, or put every client in one shared bucket.
"""

import re
from pathlib import Path

import pytest

CONFS = [
    Path(__file__).resolve().parents[1] / "nginx" / "nginx.conf",
    Path(__file__).resolve().parents[1] / "nginx" / "nginx.lite.conf",
]

CLIENT_HEADERS = {
    "X-Real-IP": "$remote_addr",
    "X-Forwarded-For": "$proxy_add_x_forwarded_for",
    "X-Forwarded-Proto": "$scheme",
}


def _blocks(text: str, keyword: str) -> list[tuple[str, str]]:
    """(header, body) for each ``keyword ... { body }``, braces balanced."""
    found = []
    # The header must sit on one line with no ";": an upstream's
    # "server web:3000 resolve;" line is a directive, not a block.
    for match in re.finditer(rf"^[ \t]*{keyword}\b([^{{;\n]*)\{{", text, re.MULTILINE):
        depth, i = 1, match.end()
        while depth:
            depth += {"{": 1, "}": -1}.get(text[i], 0)
            i += 1
        found.append((match.group(1).strip(), text[match.end() : i - 1]))
    return found


def _headers(body: str) -> dict[str, str]:
    return dict(re.findall(r"^\s*proxy_set_header\s+(\S+)\s+([^;]+);", body, re.MULTILINE))


def _proxied_locations(conf: Path) -> list[tuple[str, str]]:
    (_, server), *_ = _blocks(conf.read_text(), "server")
    return [(name, body) for name, body in _blocks(server, "location") if "proxy_pass" in body]


@pytest.mark.parametrize("conf", CONFS, ids=lambda p: p.name)
def test_the_server_block_sets_the_client_headers(conf: Path) -> None:
    (_, server), *_ = _blocks(conf.read_text(), "server")
    top_level = re.sub(r"location\b[^{]*\{(?:[^{}]|\{[^{}]*\})*\}", "", server)
    assert _headers(top_level).items() >= CLIENT_HEADERS.items()


@pytest.mark.parametrize(
    "conf,name,body",
    [(conf, name, body) for conf in CONFS for name, body in _proxied_locations(conf)],
    ids=lambda v: (
        v.name if isinstance(v, Path) else (v if v.startswith("/") or v.startswith("=") else "")
    ),
)
def test_every_proxied_location_sends_the_client_address(conf: Path, name: str, body: str) -> None:
    del conf
    own = _headers(body)
    if not own:
        return  # inherits the server-level headers, which the test above checks
    missing = {h: v for h, v in CLIENT_HEADERS.items() if own.get(h) != v}
    assert not missing, (
        f"location {name} sets its own proxy_set_header, so nginx drops the "
        f"server-level ones; it must repeat {sorted(missing)}"
    )


@pytest.mark.parametrize("conf", CONFS, ids=lambda p: p.name)
def test_server_header_hides_the_nginx_version(conf: Path) -> None:
    text = conf.read_text()
    assert re.search(r"^\s*server_tokens\s+off;", text, re.MULTILINE)


@pytest.mark.parametrize(
    "name",
    [name for name, body in _proxied_locations(CONFS[0]) if "http://rag_service" in body],
)
def test_replicated_upstream_fails_over_quickly(name: str) -> None:
    """A dead rag-service replica must not hang requests for the 60s default.

    Its address stays in DNS for up to 10s and never refuses a connection, so
    only a short connect timeout lets nginx move the request to another
    replica. scripts/replica-failover-check.sh proves this against a stack.
    """
    body = dict(_proxied_locations(CONFS[0]))[name]
    match = re.search(r"^\s*proxy_connect_timeout\s+(\d+)s;", body, re.MULTILINE)
    assert match, f"location {name} needs a short proxy_connect_timeout"
    assert int(match.group(1)) <= 5
    assert not re.search(r"^\s*proxy_next_upstream\s+off;", body, re.MULTILINE)


@pytest.mark.parametrize("conf", CONFS, ids=lambda p: p.name)
def test_outer_rate_limiting_returns_429_with_retry_after(conf: Path) -> None:
    """Every gateway enforces outer limit_req bounds returning 429 + Retry-After."""
    text = conf.read_text()
    assert re.search(r"^\s*limit_req_zone\s+\$binary_remote_addr\s+zone=api_outer:", text, re.M)
    assert re.search(r"^\s*limit_req_zone\s+\$binary_remote_addr\s+zone=auth_outer:", text, re.M)
    assert re.search(r"^\s*limit_req_status\s+429;", text, re.M)
    assert re.search(r"^\s*error_page\s+429\s+=\s+@rate_limited;", text, re.M)

    blocks = dict(_blocks(text, "location"))
    assert "@rate_limited" in blocks
    rate_limited_block = blocks["@rate_limited"]
    assert re.search(r"^\s*add_header\s+Retry-After\s+\S+\s+always;", rate_limited_block, re.M)
    assert re.search(r"^\s*return\s+429\b", rate_limited_block, re.M)

    for name, body in _proxied_locations(conf):
        if name == "/":
            continue
        assert re.search(r"^\s*limit_req\s+zone=(api_outer|auth_outer)\b", body, re.M), (
            f"location {name} must apply an outer limit_req bound"
        )
