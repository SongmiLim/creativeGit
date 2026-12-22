import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load_env_file(path: Path) -> None:
    """Read KEY=VALUE lines. Variables that are already set win."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


def default_data_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME")
    return (Path(base) if base else Path.home() / ".local" / "share") / "CreativeGit" / "data"


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    config_dir: Path = ROOT  # holds workflows/, prompts/, rubrics/
    workflow: str = "mock-v0"
    mock_delay: float = 0.8  # lets the running state be seen
    frontend_dir: Path = ROOT / "frontend" / "dist"

    @staticmethod
    def from_env() -> "Settings":
        load_env_file(ROOT / ".env")
        data = os.environ.get("CREATIVE_GIT_DATA_DIR")
        return Settings(
            data_dir=Path(data) if data else default_data_dir(),
            workflow=os.environ.get("CREATIVE_GIT_WORKFLOW") or "mock-v0",
        )
