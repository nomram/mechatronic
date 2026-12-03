# Anchors

One file pair per day, written by `.github/workflows/anchor.yml`:

- `YYYY-MM-DD.json` - the audit log's newest link that day (`id`, `hash`, time). The nightly mirror job checks that the database still has exactly this hash at exactly this row.
- `YYYY-MM-DD.txt` - the same hash as text, and `YYYY-MM-DD.txt.ots` - its OpenTimestamps proof (a Bitcoin timestamp, complete about a day after stamping).

Verify one by hand:  `pip install opentimestamps-client` then `ots verify anchors/2026-12-03.txt.ots`.
These files contain only hashes - nothing about machines, people or companies.
