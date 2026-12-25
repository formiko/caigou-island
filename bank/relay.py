# SPDX-License-Identifier: AGPL-3.0-only
import os, sys, json, time, httpx, base64, fcntl, re
from pathlib import Path
from dotenv import dotenv_values
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

if not __debug__:
    raise SystemExit("Run without -O")
os.umask(0o077)
root = Path(os.environ["BANK_DIR"]).resolve()
room = os.environ["BANK_ROOM"]
members = [int(i) for i in os.environ["BANK_MEMBERS"].split(",")]
assert re.fullmatch("[a-f0-9]{36}", room) and members
origin = os.environ["ISLET_URL"].rstrip("/")
assert origin.startswith("https://")
ceiling = int(os.environ["BANK_QUOTA_CEILING"])
assert ceiling > 0

lock = (root / "relay.lock").open("a")
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
conf = dotenv_values(root / "newapi.env", interpolate=False)
url = conf["OPENAI_BASE_URL"].rstrip("/")
key = conf["OPENAI_API_KEY"]
assert url.startswith("https://") and url.endswith("/v1") and key
sk = Ed25519PrivateKey.from_private_bytes((root / "sign.key").read_bytes())
island = httpx.Client(timeout=12, trust_env=False)
relay = httpx.Client(
    timeout=60,
    headers={"Authorization": "Bearer " + key},
    trust_env=False,
    follow_redirects=False,
)
rate = {
    "deepseek-v4.1-flash": (15, 60),
    "deepseek-v4-pro": (66, 198),
    "gpt-6.3-astra": (400, 2000),
}


def quota():
    res = relay.get(url[:-3] + "/api/usage/token/")
    if res.status_code == 429:
        (root / "retry.at").write_text(
            str(
                time.time()
                + max(1200, int(res.headers.get("retry-after", "1200")))
                + 10
            )
        )
        raise BlockingIOError()
    r = res.raise_for_status().json()["data"]
    n = r["total_used"]
    assert type(n) == int and n >= 0 and r["total_available"] > 20000
    return n


def bank(**kw):
    t = json.dumps(
        dict(room=room, at=int(time.time() * 1000), members=members, v=5, **kw),
        ensure_ascii=False,
        separators=(",", ":"),
    )
    sig = base64.b64encode(sk.sign(t.encode())).decode()
    r = (
        island.post(origin + "/api", json=dict(room=room, a="meter", ticket=t, sig=sig))
        .raise_for_status()
        .json()
    )
    assert "error" not in r
    return r.get("job")


def run(q):
    assert (
        q["uid"] in members
        and q["model"] in rate
        and 1 <= q["max"] <= 512
        and len(q["prompt"].encode()) <= 1500
        and q["until"] > time.time() * 1000 + 85000
    )
    m = q["model"]
    ri, ro = rate[m]
    upper = ((len(q["prompt"].encode()) + 256) * ri + q["max"] * ro + 99) // 100
    assert upper == q["lock"]
    before = quota()
    assert before + upper <= ceiling
    r = (
        relay.post(
            url + "/chat/completions",
            json={
                "model": m,
                "messages": [{"role": "user", "content": q["prompt"]}],
                "stream": False,
                "max_tokens": q["max"],
                **(
                    {"thinking": {"type": "disabled"}}
                    if m == "deepseek-v4.1-flash"
                    else {}
                ),
            },
        )
        .raise_for_status()
        .json()
    )
    g = r["usage"]
    i = g["prompt_tokens"]
    o = g["completion_tokens"]
    msg = r["choices"][0]["message"]["content"]
    after = quota()
    for _ in range(3):
        if after > before:
            break
        time.sleep(1)
        after = quota()
    bill = after - before
    print("usage", m, i, o, "quota", before, after, "cost", bill, flush=True)
    assert (
        isinstance(msg, str)
        and msg.strip()
        and len(msg) <= 4096
        and key not in msg
        and url not in msg
        and 0 < bill <= upper
        and 0 < i <= len(q["prompt"].encode()) + 256
        and 0 <= o <= q["max"]
        and bill <= ((i * ri + o * ro + 99) // 100) + 1
    )
    bank(op="done", id=q["id"], input=i, output=o, bill=bill, model=m, reply=msg)


try:
    backoff = root / "retry.at"
    if backoff.exists():
        time.sleep(max(0, float(backoff.read_text()) - time.time()))
    if quota() >= ceiling:
        sys.exit(78)
    print("ready", flush=True)
    last = None
    count = 0
    while True:
        q = bank(op="next")
        if q:
            if q["until"] <= time.time() * 1000 + 85000:
                bank(op="fail", id=q["id"])
                continue
            try:
                run(q)
            except Exception as e:
                print("halted", type(e).__name__, flush=True)
                try:
                    bank(op="fail", id=q["id"])
                except Exception:
                    pass
                sys.exit(1 if isinstance(e, BlockingIOError) else 78)
            count += 1

            time.sleep(30)
        time.sleep(10)
except Exception as e:
    print("stopped", type(e).__name__, flush=True)
    sys.exit(1)
