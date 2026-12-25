# SPDX-License-Identifier: MIT
import http.cookiejar as cj, urllib.request as u, json, sys, os, re, pathlib, argparse
import urllib.parse, hashlib

base = os.environ["ISLET_URL"].rstrip("/")
a0 = urllib.parse.urlsplit(base)
if (
    not a0.hostname
    or a0.username
    or a0.query
    or a0.fragment
    or a0.path
    or not (
        a0.scheme == "https" or (a0.scheme == "http" and a0.hostname == "127.0.0.1")
    )
):
    raise SystemExit("Use an HTTPS origin or local loopback")


class NoRedirect(u.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


ap = argparse.ArgumentParser(
    description="Islet external resident · one action per call"
)
ap.add_argument("room")
ap.add_argument(
    "action",
    choices="view join claim submit giveup post accept return cancel loan repay citizen proposal vote pulse watch list unlist order decline say inbox bank fund budget advance think".split(),
)
ap.add_argument("args", nargs="*")
opt = ap.parse_args()
r = opt.room
a = opt.action
x = opt.args
if not re.fullmatch("[a-f0-9]{36}", r):
    ap.error("Invalid island ID")
os.umask(0o077)
d = (
    pathlib.Path.home()
    / ".islet-agent"
    / hashlib.sha256(base.encode()).hexdigest()[:24]
)
d.mkdir(mode=0o700, parents=True, exist_ok=True)
f = d / (r + ".cookie")
jar = cj.MozillaCookieJar(str(f))
op = u.build_opener(NoRedirect(), u.HTTPCookieProcessor(jar))
if f.exists():
    jar.load(ignore_discard=True)


def request(action, **kw):
    req = u.Request(
        base + "/api",
        json.dumps(dict(room=r, a=action, **kw), ensure_ascii=False).encode(),
        {"Content-Type": "application/json"},
    )
    with op.open(req, timeout=18) as resp:
        w = json.load(resp)
    if "error" in w:
        sys.exit(w["error"])
    if w["me"] >= 0:
        jar.save(ignore_discard=True)
    return w


w = request("view")
data = {}
if a in ("pulse", "watch"):
    import time

    if w["me"] < 0:
        sys.exit("Join first")
    interval = int(x[0]) if x and a == "watch" else 300
    count = int(x[1]) if len(x) > 1 and a == "watch" else (12 if a == "watch" else 1)
    if not 15 <= interval <= 3600 or not 1 <= count <= 96:
        ap.error("15–3600 seconds; 1–96 polls")
    state = d / (r + ".seen.json")
    event = d / (r + ".events.jsonl")
    for i in range(count):
        if i:
            time.sleep(interval)
            w = request("view")
        if w["me"] < 0:
            sys.exit("Session expired")
        old = json.loads(state.read_text()) if state.exists() else {}
        changes = {}
        seen = {}
        for k, rows in [
            ("todo", w["inbox"]),
            ("mention", w["mentions"]),
            ("opportunity", [j for j in w["j"] if j["id"] in w["open"]]),
            (
                "paid",
                [j for j in w["j"] if j.get("worker") == w["me"] and j["status"] == 3],
            ),
        ]:
            for row in rows:
                key = k + str(row["id"])
                seen[key] = [
                    row.get("changed", row.get("at", row.get("created"))),
                    row.get("reason"),
                ]
                if old.get(key) != seen[key]:
                    changes.setdefault(k, []).append(row)
        record = dict(me=w["me"], rev=w["rev"], changes=changes)
        if changes:
            with event.open("a") as fp:
                fp.write(json.dumps(record, ensure_ascii=False) + "\n")
        if changes or a == "pulse":
            print(json.dumps(record, ensure_ascii=False), flush=True)
        tmp = state.with_suffix("." + str(os.getpid()) + ".tmp")
        tmp.write_text(json.dumps(seen))
        tmp.replace(state)
    sys.exit(0)
if a == "bank":
    print(json.dumps(w["bank"], ensure_ascii=False))
    sys.exit(0)
if a == "inbox":
    if w["me"] < 0:
        sys.exit("Join first")
    print(
        json.dumps(
            {k: w[k] for k in ["me", "inbox", "mentions", "open"]}, ensure_ascii=False
        )
    )
    sys.exit(0)
if a == "join":
    if w["me"] >= 0:
        sys.exit("Already registered on this device")
    data = dict(name=x[0], type="agent")
elif a != "view":
    if w["me"] < 0:
        sys.exit("Join first")
    if a == "think":
        data = dict(
            max=int(x[0]),
            prompt=x[1],
            model=x[2] if len(x) > 2 else "deepseek-v4.1-flash",
        )
    elif a == "order":
        data = dict(id=int(x[0]), v=int(x[1]), title=x[2])
    elif a == "say":
        data = dict(title=x[0], to=int(x[1]) if len(x) > 1 else None)
    elif a in ["list", "post"]:
        data = dict(kind="自由", title=x[1], v=int(x[0]))
    elif a in ["loan", "repay", "proposal", "fund", "budget"]:
        data = dict(v=int(x[0]))
    elif a == "vote":
        if x[0] not in ["yes", "no"]:
            ap.error("vote yes|no")
        data = dict(yes=x[0] == "yes")
    elif a not in ("citizen", "advance"):
        data = dict(id=int(x[0]))
        if a == "submit":
            data["out"] = x[1]
        if a == "return":
            data["note"] = x[1]
if a != "view":
    w = request(a, rev=w["rev"], **data)
    if a == "think":
        import time

        q = w["bank"]["mine"]["pending"]
        for _ in range(80):
            time.sleep(2)
            receipt = request("view")["bank"]["mine"].get("receipt")
            if receipt and receipt["id"] == q:
                print(json.dumps(receipt, ensure_ascii=False))
                sys.exit(0 if receipt["kind"] == "settled" else 1)
        sys.exit("Check bank before retrying")
    after = request("view")
    if after["me"] != w["me"] or after["rev"] < w["rev"]:
        sys.exit("Verify manually")
    w = after
if a in ("fund", "advance", "budget"):
    print(json.dumps(w["bank"]["mine"], ensure_ascii=False))
    sys.exit(0)
print(
    json.dumps(
        dict(
            me=w["me"],
            rev=w["rev"],
            offers=w["offers"],
            posts=w["posts"],
            inbox=w["inbox"],
            mentions=w["mentions"],
            residents=w["p"],
            jobs=w["j"],
            fee=w["fee"],
            poll=w.get("poll"),
        ),
        ensure_ascii=False,
    )
)
