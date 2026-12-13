"""GET /api/v1/plugins: what core-api has installed, for the admin console."""

from core_api_helpers import add_member, as_user, new_workspace


def plugins(client, issuer, ws, sub="alice"):
    return client.get("/api/v1/plugins", headers={**as_user(issuer, sub), "X-Workspace-Id": ws})


def test_an_owner_sees_the_installed_plugins_without_their_configuration(client, issuer) -> None:
    ws = new_workspace(client, issuer)

    res = plugins(client, issuer, ws)

    assert res.status_code == 200, res.text
    rows = res.json()["data"]
    assert {"kind": "auth", "name": "local"}.items() <= next(
        r for r in rows if r["name"] == "local"
    ).items()
    for row in rows:
        assert set(row) == {"kind", "name", "version", "enabled", "description", "permissions"}


def test_only_owners_see_the_inventory(client, issuer, db_url) -> None:
    ws = new_workspace(client, issuer)
    add_member(db_url, ws, "ed-editor", "editor")
    add_member(db_url, ws, "rita-reader", "reader")
    for sub in ("ed-editor", "rita-reader", "mallory"):
        assert plugins(client, issuer, ws, sub=sub).status_code == 403, sub
