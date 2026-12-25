# Plugin Guide

`llm-dev-kit` loads swappable capabilities — LLM providers, embedders, vector stores, document loaders, chunkers, auth providers, rate limiters, MCP tools, and storage backends — as Python distributions discovered through entry points (`decision D6`).

> **Security Warning — Plugins Are Not Sandboxed**
>
> Plugins run **in-process Python** with the host service's full OS, network, filesystem, and secret-access permissions (`decision D6`, `risk R4`).
>
> The `permissions` list in `llm-dev-kit-plugin.json` is **disclosure for the reviewing admin**, **not enforcement** and **not a sandbox**. A malicious or compromised plugin can read environment variables, open network sockets, and modify any file the service process can reach — even if it declares `"permissions": []`.
>
> Only install plugins that you have reviewed and verified against a trusted signing key. Out-of-process / sandboxed plugin runners are a post-v2 item.

---

## 1. Plugin Package Structure

Each plugin is a standalone Python distribution with a manifest shipped inside its package:

```text
my_plugin/
├── pyproject.toml
└── src/
    └── my_plugin/
        ├── __init__.py
        └── llm-dev-kit-plugin.json
```

Three zero-dependency example plugins live under `plugins/examples/`:

| Directory | Entry point | Kind | Port protocol | Permissions |
| --- | --- | --- | --- | --- |
| `plugins/examples/example_docx_loader` | `loader.example_docx` | `loader` | `ldk_core.ports.DocumentLoader` | `["filesystem"]` |
| `plugins/examples/example_tool` | `tool.example_echo` | `tool` | `ldk_core.ports.Tool` | `[]` |
| `plugins/examples/example_chunker` | `chunker.example_paragraph` | `chunker` | `ldk_core.ports.Chunker` | `[]` |

All three use only the Python standard library plus `ldk-core`.

### Entry Point Naming (`pyproject.toml`)

Every plugin registers under the `llm_dev_kit.plugins` entry-point group. The entry-point name **must** be `<kind>.<name>` matching its manifest — discovery skips any entry point whose name disagrees with its manifest:

```toml
[project]
name = "example-chunker"
version = "0.1.0"
requires-python = ">=3.12"
dependencies = ["ldk-core"]

[project.entry-points."llm_dev_kit.plugins"]
"chunker.example_paragraph" = "example_chunker:plugin"

[tool.setuptools.packages.find]
where = ["src"]

[tool.setuptools.package-data]
example_chunker = ["llm-dev-kit-plugin.json"]

[build-system]
requires = ["setuptools>=77"]
build-backend = "setuptools.build_meta"
```

The entry-point target resolves to an `ldk_core.plugins.Plugin(manifest, factory)` instance, where `factory(config)` accepts a mapping already validated against `config_schema` and returns an object satisfying the port protocol whose `.name` matches `manifest.name`.

### Manifest Schema (`llm-dev-kit-plugin.json`)

Validated by `ldk_core.plugins.PluginManifest` (`extra="forbid"`):

| Field | Required | Rules |
| --- | --- | --- |
| `schema_version` | yes (default `1`) | Literal `1`. |
| `name` | yes | Pattern `^[a-z][a-z0-9_-]{0,62}$`, unique within its `kind`. |
| `version` | yes | Semantic version (`MAJOR.MINOR.PATCH` with optional prerelease/build). |
| `kind` | yes | One of: `llm`, `embedder`, `vector_store`, `loader`, `chunker`, `auth`, `rate_limiter`, `tool`, `storage`. |
| `description` | yes | 1–500 characters shown to the approving admin. |
| `permissions` | no (default `[]`) | Subset of `["network", "filesystem", "secrets"]` (disclosure only). |
| `config_schema` | no (default `{"type": "object"}`) | Valid JSON Schema (draft 2020-12) with `"type": "object"`. |
| `signature` | no (default `null`) | Optional detached signature metadata. |

Example manifest (`plugins/examples/example_chunker/src/example_chunker/llm-dev-kit-plugin.json`):

```json
{
  "schema_version": 1,
  "name": "example_paragraph",
  "version": "0.1.0",
  "kind": "chunker",
  "description": "Example chunker that splits documents on blank-line paragraph boundaries with a configurable maximum chunk length.",
  "permissions": [],
  "config_schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "max_chars": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100000
      }
    }
  }
}
```

### Permission Disclosure Values

- `network` — makes outbound connections beyond the services explicitly configured for it.
- `filesystem` — reads or writes files outside its own package.
- `secrets` — receives credentials through its configuration.

Remember: declaring `[]` does **not** block network, filesystem, or secret access at runtime.

---

## 2. Testing Against Contract Suites

`ldk_core.testing.contracts` ships reusable pytest contract mixins for every port:

- `DocumentLoaderContract` (`loader`, `sample`, `expected_text`, `malformed`)
- `ChunkerContract` (`chunker`)
- `ToolContract` (`tool`, `valid_arguments`, optional `principal`)
- `AuthProviderContract`, `RateLimiterContract`, `StorageBackendContract`

Subclass the relevant contract suite in your tests:

```python
import pytest

from example_chunker import ExampleParagraphChunker
from ldk_core.testing.contracts import ChunkerContract


class TestExampleChunkerContract(ChunkerContract):
    @pytest.fixture
    def chunker(self) -> ExampleParagraphChunker:
        return ExampleParagraphChunker()
```

Run the example plugin tests (including manifest, registry, security, and catalog checks):

```bash
.venv/bin/pytest tests/plugins/test_example_plugins.py -v
```

---

## 3. Signing, Verification, and Local Registry Indexes

The bundled local catalog at `plugins/marketplace/index.json` ships with `signer_key_id: null` and each entry marked unsigned (`"sha256": null`, `"signature": null`, `"signature_scheme": null`). That is intentional: the marketplace refuses unsigned plugins out of the box until an operator builds and signs the wheels with a trusted key.

### 3.1 Generate an Ed25519 Keypair

Keep the private key offline and pin only the public key in your deployment configuration.

Using `openssl`:

```bash
openssl genpkey -algorithm ED25519 -out plugin-signing-key.pem
openssl pkey -in plugin-signing-key.pem -pubout -out plugin-signing-pub.pem
```

(Or, if using `cosign` offline keypairs: `cosign generate-key-pair` produces `cosign.key` and `cosign.pub`.)

### 3.2 Build a Wheel

Build each plugin wheel without pulling external dependencies:

```bash
python -m build --wheel --no-isolation \
  plugins/examples/example_docx_loader \
  --outdir plugins/marketplace/wheels
```

Verify the resulting filename matches the PEP 427 name in `index.json` (for example, `example_docx_loader-0.1.0-py3-none-any.whl`).

### 3.3 Sign the Wheel and Record Hashes

Compute the wheel's SHA-256 digest and create a detached signature:

**Option A — Ed25519 (`openssl`):**

```bash
sha256sum plugins/marketplace/wheels/example_docx_loader-0.1.0-py3-none-any.whl
openssl pkeyutl -sign -inkey plugin-signing-key.pem -rawin \
  -in plugins/marketplace/wheels/example_docx_loader-0.1.0-py3-none-any.whl \
  -out plugins/marketplace/wheels/example_docx_loader-0.1.0-py3-none-any.whl.sig
```

Base64-encode the detached signature and populate `sha256`, `signature`, `signature_scheme` (`"ed25519"`), and top-level `signer_key_id` in your registry index (or use `scripts/plugin-marketplace.py` when present in your deployment).

**Option B — Offline Cosign (`cosign`):**

```bash
cosign sign-blob --yes --key cosign.key \
  --output-signature plugins/marketplace/wheels/example_docx_loader-0.1.0-py3-none-any.whl.sig \
  plugins/marketplace/wheels/example_docx_loader-0.1.0-py3-none-any.whl
```

Set `"signature_scheme": "cosign"` in the index entry.

### 3.4 Verify Offline

Before installing a wheel, verify its signature against the pinned public key — no network or keyless OIDC transparency log is required:

**Ed25519:**

```bash
openssl pkeyutl -verify -pubin -inkey plugin-signing-pub.pem -rawin \
  -in plugins/marketplace/wheels/example_docx_loader-0.1.0-py3-none-any.whl \
  -sigfile plugins/marketplace/wheels/example_docx_loader-0.1.0-py3-none-any.whl.sig
```

**Cosign:**

```bash
cosign verify-blob --key cosign.pub --insecure-ignore-tlog \
  --signature plugins/marketplace/wheels/example_docx_loader-0.1.0-py3-none-any.whl.sig \
  plugins/marketplace/wheels/example_docx_loader-0.1.0-py3-none-any.whl
```

### 3.5 Serve a Local Registry Index

A registry index (`index.json`) follows this schema:

```json
{
  "schema_version": 1,
  "generated_at": "2026-12-25T00:00:00Z",
  "signer_key_id": null,
  "entries": [
    {
      "id": "loader.example_docx",
      "kind": "loader",
      "name": "example_docx",
      "version": "0.1.0",
      "description": "...",
      "permissions": ["filesystem"],
      "wheel": "example_docx_loader-0.1.0-py3-none-any.whl",
      "sha256": null,
      "signature": null,
      "signature_scheme": null
    }
  ]
}
```

Keep `index.json` and its `wheels/` directory on a mounted local volume (or serve them over an internal-only HTTP endpoint reachable only from the Docker internal network).

---

## 4. Installing and Uninstalling Without Rebuilding Images

Core service images do **not** need to be rebuilt to add or remove plugins (`decision D6`):

1. Mount a shared `plugins` volume into the Python service containers containing:
   - the verified `.whl` files, and
   - an overlay site-packages directory (for example `/plugins/site-packages`) added to `PYTHONPATH`.
2. **Install** an approved wheel offline with no index and no dependency downloads:

   ```bash
   pip install --no-index --no-deps --upgrade \
     --target /plugins/site-packages \
     /plugins/wheels/example_docx_loader-0.1.0-py3-none-any.whl
   ```

3. Restart the target service so `importlib.metadata.entry_points(group="llm_dev_kit.plugins")` picks up the new distribution from the overlay on `PYTHONPATH`.
4. **Enable / disable / configure** the plugin from the admin dashboard (persisted in `rag.plugins`). Disabling a plugin drops its live instance without uninstalling the wheel.
5. **Uninstall** by removing the distribution's package directory and `*.dist-info` directory from `/plugins/site-packages` (and deleting the wheel if no longer needed), then restarting the service:

   ```bash
   rm -rf /plugins/site-packages/example_docx_loader \
          /plugins/site-packages/example_docx_loader-*.dist-info
   ```

---

## 5. Sovereign Mode Rules

- By default, the marketplace reads **only the bundled local registry index** (`plugins/marketplace/index.json`).
- **Remote registries are opt-in and refused by default in sovereign mode.** No outbound HTTP request is made to fetch catalogs or wheels unless an operator explicitly leaves sovereign mode and enables a remote registry.
- Keep verification strictly offline (pinned Ed25519 or `cosign` public key) so air-gapped deployments never contact external transparency logs or package indexes.

---

## 6. Automatic MCP Tool Discovery

`mcp_service` has no hard-coded list of tools. On startup, it builds a `PluginRegistry` and passes all enabled `Tool` plugins directly to the MCP server:

```python
server = create_server(
    settings.app_name,
    registry.get_all(TOOL),
    api_key=settings.ldk_api_key,
)
```

Any installed and enabled `tool.<name>` plugin that satisfies `ldk_core.ports.Tool` (such as `tool.example_echo`) is automatically exposed over MCP with its `name`, `description`, and draft 2020-12 `input_schema`.
