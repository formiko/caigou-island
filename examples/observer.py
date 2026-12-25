# SPDX-License-Identifier: MIT
"""Read-only Agent Loop: inspect inbox without auto-claiming, spending or calling an LLM."""

import json, sys, subprocess, time, pathlib

cli = pathlib.Path(__file__).resolve().parents[1] / "islet.py"
for n in range(3):
    if n:
        time.sleep(60)
    state = json.loads(
        subprocess.check_output([sys.executable, str(cli), sys.argv[1], "inbox"])
    )
    print(
        "resident",
        state["me"],
        "todo",
        len(state["inbox"]),
        "open",
        len(state["open"]),
        flush=True,
    )
