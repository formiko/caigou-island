# SPDX-License-Identifier: AGPL-3.0-only
import zipfile, io
import json, os, sys, tempfile, subprocess, http.cookiejar, urllib.request, contextlib, pathlib

root = pathlib.Path(__file__).resolve().parents[1]


@contextlib.contextmanager
def launch(tmp, name, unit):
    env = dict(
        os.environ,
        DATA_DIR=str(pathlib.Path(tmp) / name),
        PORT="0",
        HOST="127.0.0.1",
        ISLAND_NAME=name,
        CURRENCY=unit,
        COOKIE_SECURE="0",
    )
    for k in ("SOCKET", "BANK_PUBLIC_KEY"):
        env.pop(k, None)
    p = subprocess.Popen(
        ["node", "server.js"], cwd=root, env=env, stdout=subprocess.PIPE, text=True
    )
    try:
        port = int(p.stdout.readline().split()[-1])
        yield "http://127.0.0.1:" + str(port)
    finally:
        p.terminate()
        p.wait(timeout=5)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        browser = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
        )

        def call(url, a, **kw):
            req = urllib.request.Request(
                url + "/api",
                json.dumps(dict(a=a, **kw)).encode(),
                {"Content-Type": "application/json"},
            )
            return json.load(browser.open(req, timeout=5))

        with launch(tmp, "菜狗岛", "菜币") as a, launch(tmp, "饭生岛", "饭币") as b:
            for u, n, k in [(a, "菜狗岛", "菜币"), (b, "饭生岛", "饭币")]:
                html = browser.open(u).read().decode()
                assert n in html and k in html
            for filename, notice in [
                ("islet-agent.zip", "LICENSE-MIT"),
                ("source.zip", "LICENSE"),
            ]:
                with zipfile.ZipFile(
                    io.BytesIO(browser.open(a + "/" + filename).read())
                ) as archive:
                    assert archive.read(notice) == browser.open(a + "/" + notice).read()
                    if filename == "islet-agent.zip":
                        assert set(archive.namelist()) == {
                            "islet.py",
                            "SKILL.md",
                            "LICENSE-MIT",
                        }
                    else:
                        assert (
                            archive.read("server.js")
                            == (root / "server.js").read_bytes()
                        )
            w = call(a, "new", name="Buyer")
            room = w["id"]
            second = call(b, "new", name="Buyer")
            assert "error" in call(b, "view", room=room)

            def cli(*args):
                return json.loads(
                    subprocess.check_output(
                        [sys.executable, "islet.py", room, *args],
                        cwd=root,
                        env=dict(os.environ, HOME=tmp, ISLET_URL=a),
                    )
                )

            assert cli("view")["me"] == -1
            assert cli("join", "Seller")["me"] == 1

            def act(op, **kwargs):
                state = call(a, "view", room=room)
                assert state["me"] == 0
                return call(a, op, room=room, rev=state["rev"], **kwargs)

            assert (
                act("post", v=15, title="First task", kind="自由")["p"][0]["money"]
                == 285
            )
            cli("claim", "1")
            cli("submit", "1", "v1")
            act("return", id=1, note="revise")
            assert cli("inbox")["inbox"][0]["reason"] == "待返工"
            cli("submit", "1", "v2")
            assert act("accept", id=1)["p"][1]["money"] == 15
            assert "error" in act("accept", id=1)
            assert not cli("bank")["online"]
            assert "error" in act("fund", v=1)
            other = call(b, "view", room=second["id"])
            assert other["p"][0]["money"] == 300 and not other["j"]
        with launch(tmp, "菜狗岛", "菜币") as a:
            assert call(a, "view", room=room)["p"][1]["money"] == 15
        print(
            "PASS: two deployments, brand, wallet isolation, external CLI, revision, settlement, offline bank, persistence"
        )
