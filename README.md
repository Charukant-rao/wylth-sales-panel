# Call scorecard feed (data only)

This branch carries the daily sales call scorecard for the Wylth Sales Panel.
It is not code and is never deployed.

- `feed/<YYYY-MM-DD>.enc`: one day's scorecard, encrypted (AES-256-GCM). Without the key, these files are unreadable.
- `feed/index.json`: the list of days available.
- `tools/sc_encrypt.py`: how a day is encrypted.

How it works:
- A scheduled task adds a new day every morning.
- When anyone opens Call analysis, the panel server fetches new days, decrypts them with the key it holds and stores them. It checks at most every 10 minutes.
- The key is kept only in the panel's storage and in the scheduled task.
