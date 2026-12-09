# Encrypts one day's call scorecard for the Wylth Sales Panel feed using the panel's PUBLIC key.
# Only the panel server (which holds the private key) can decrypt it.
# Usage: python3 tools/sc_encrypt.py <scorecard_full_YYYY-MM-DD.json | biz_YYYY-MM-DD.json> <feed/YYYY-MM-DD.enc | feed/biz/YYYY-MM-DD.enc> [tools/feed_pub.txt]
# Output: JSON {"v":1,"k":<RSA-OAEP(SHA-256) encrypted AES key>,"iv":...,"ct":<AES-256-GCM ciphertext+tag>}, all base64.
import base64, json, os, sys
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
src, out = sys.argv[1], sys.argv[2]
pubf = sys.argv[3] if len(sys.argv) > 3 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "feed_pub.txt")
pub = serialization.load_der_public_key(base64.b64decode(open(pubf).read().strip()))
data = json.load(open(src))
# call scorecard: {date, bundle}; business data from tools/biz_extract.py: {date, rms}
assert data.get("date") and (isinstance(data.get("bundle"), dict) or isinstance(data.get("rms"), list)), "need {date, bundle} or {date, rms}"
key, iv = AESGCM.generate_key(bit_length=256), os.urandom(12)
ct = AESGCM(key).encrypt(iv, json.dumps(data, ensure_ascii=False).encode("utf-8"), None)
ek = pub.encrypt(key, padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
b = lambda x: base64.b64encode(x).decode("ascii")
json.dump({"v": 1, "k": b(ek), "iv": b(iv), "ct": b(ct)}, open(out, "w"))
print("encrypted", data["date"], len(ct), "bytes")
