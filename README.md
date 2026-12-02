# Call scorecard feed (data only)

This branch carries the daily sales call scorecard for the Wylth Sales Panel.
It is not code and is never deployed.

- `feed/<YYYY-MM-DD>.enc`: one day's scorecard, encrypted with the panel's public key (RSA-OAEP + AES-256-GCM). Only the panel server, which holds the private key, can read them.
- `feed/index.json`: the list of days available.
- `tools/sc_encrypt.py`: how a day is encrypted.
- `tools/feed_pub.txt`: the panel's public key. It is safe to share: it can only lock files, not open them.

How it works:
- A scheduled task adds a new day every morning.
- When anyone opens Call analysis, the panel server fetches new days, decrypts them with the key it holds and stores them. It checks at most every 10 minutes.
- The private key is created inside the panel and never leaves it.
