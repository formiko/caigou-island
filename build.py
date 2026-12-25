# SPDX-License-Identifier: AGPL-3.0-only
"""Only distribute reviewed source files. No runtime data or Git history."""

from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent
SOURCES = [
    "docs/test.yml.example",
    ".gitignore",
    "CONTRIBUTING.md",
    "LICENSE",
    "LICENSE-MIT",
    "LICENSES.md",
    "README.md",
    "SKILL.md",
    "bank/init.py",
    "bank/relay.py",
    "bank/requirements.txt",
    "build.py",
    "examples/observer.py",
    "index.html",
    "islet.py",
    "package.json",
    "server.js",
    "tests/smoke.py",
]


def bundle(name, files):
    with ZipFile(ROOT / name, "w", compression=ZIP_DEFLATED) as z:
        for filename in files:
            path = ROOT / filename
            if not path.is_file() or path.resolve() != path:
                raise ValueError(filename)
            z.write(path, filename)


if __name__ == "__main__":
    bundle("islet-agent.zip", ["SKILL.md", "islet.py", "LICENSE-MIT"])
    bundle("source.zip", SOURCES)
