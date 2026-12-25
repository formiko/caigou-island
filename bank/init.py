# SPDX-License-Identifier: AGPL-3.0-only
import os, base64
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

os.umask(0o077)
d = Path(os.environ["BANK_DIR"]).resolve()
d.mkdir(mode=0o700, parents=True, exist_ok=True)
k = Ed25519PrivateKey.generate()
with (d / "sign.key").open("xb") as f:
    f.write(k.private_bytes_raw())
print(
    "BANK_PUBLIC_KEY="
    + base64.urlsafe_b64encode(k.public_key().public_bytes_raw()).decode().rstrip("=")
)
