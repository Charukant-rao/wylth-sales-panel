# Encrypts a scorecard file for the sales panel feed: AES-256-GCM, output = base64(12-byte IV + ciphertext + tag).
# Usage: python3 sc_encrypt.py <scorecard_full_YYYY-MM-DD.json> <out.enc>   (key from env SC_FEED_KEY, base64 of 32 bytes)
import base64, json, os, sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
src, out = sys.argv[1], sys.argv[2]
key = base64.b64decode(os.environ["SC_FEED_KEY"])
assert len(key) == 32, "key must be 32 bytes"
data = json.load(open(src))
assert data.get("date") and isinstance(data.get("bundle"), dict), "need {date, bundle}"
iv = os.urandom(12)
ct = AESGCM(key).encrypt(iv, json.dumps(data, ensure_ascii=False).encode("utf-8"), None)
open(out, "w").write(base64.b64encode(iv + ct).decode("ascii"))
print("encrypted", data["date"], len(ct), "bytes")
