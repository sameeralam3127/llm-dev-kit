"""Every image ships with its libraries' telemetry turned off (#13).

The variables are baked into the images rather than set in Compose, so they
also hold for an image run on its own.
"""

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

PYTHON_KILL_LIST = {
    "DO_NOT_TRACK": "1",
    "ANONYMIZED_TELEMETRY": "False",
    "HF_HUB_DISABLE_TELEMETRY": "1",
    "OTEL_SDK_DISABLED": "true",
    "LITELLM_TELEMETRY_DISABLED": "True",
}


def _stage(dockerfile: Path, name: str) -> str:
    """The text of one build stage, from its FROM line to the next."""
    stages = dockerfile.read_text().split("\nFROM ")
    matches = [s for s in stages if s.split("\n", 1)[0].rstrip().endswith(f" AS {name}")]
    assert len(matches) == 1, f"no single stage {name!r} in {dockerfile}"
    return matches[0].replace("\\\n", " ")


@pytest.mark.parametrize(("variable", "value"), sorted(PYTHON_KILL_LIST.items()))
def test_python_base_stage_turns_telemetry_off(variable: str, value: str) -> None:
    # Every Python service image builds FROM base.
    assert f"{variable}={value}" in _stage(ROOT / "Dockerfile", "base")


@pytest.mark.parametrize("stage", ["build", "runtime"])
def test_web_image_turns_telemetry_off(stage: str) -> None:
    text = _stage(ROOT / "web/Dockerfile", stage)
    assert "NEXT_TELEMETRY_DISABLED=1" in text
    assert "DO_NOT_TRACK=1" in text
    if stage == "runtime":
        assert "OTEL_SDK_DISABLED=true" in text
