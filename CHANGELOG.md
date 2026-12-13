# Changelog

## 1.0.0-bloodmoon (2026-12-14)
First release for the Bloodmoon TERA server, based on Foglio's Shinra Meter toolbox release mt3.3.3 (ShinraMeter 6ae2fc6, TeraCommon b27b88c).

### Fixed (code)
- **Crash on malformed guild logos** (S_GET_USER_GUILD_LOGO): it has full bounds checks and falls back to a 1x1 logo. Replaced logo bitmaps are disposed.
- **Crash on any packet that fails to parse:** the packet is logged and skipped.
- **Toolbox sniffer:**
  - It reads whole packets (a split length field or a 0-byte read no longer desyncs the stream or spins a core).
  - It reconnects after errors instead of stopping for good.
  - It ignores a release version of 0.
- **Server ids missing from `servers.txt`:** they get a generic server entry instead of a silent stop.
- **Removed the always-on anonymous DPS upload** (neowutran.ovh) and the error telemetry (diclah.com, plain HTTP).
- **Discord presence:** only changes, at most every 15 s. Boss HP only.
- **Started after login:** the opcode map is built from Toolbox's protocol version on connect, so the meter works from the next character select.
- **Connection events** run on the packet thread, in order with the packets.
- **Excel/JSON export:** errors no longer crash the meter. No `Dictionary.Add` on player names.
- **`window.xml` and `hotkeys.xml` are saved safely** (temp file + replace). `window_backup.xml` is now a real copy.
- **Closing:** the meter closes only after 3 failed Toolbox PID checks in a row.

### Changed (data, generated from the Bloodmoon server and client)
- `servers.txt`: one server, `2800 Bloodmoon TERA`.
- `monsters-EU-EN.xml`:
  - Changed: 636 HP values, 33 boss flags, 219 names, 27 zone names.
  - Added: 449 NPCs (265 bosses) and 8 zones.
- `hotdot-EU-EN.tsv`:
  - Added: 176 abnormalities.
  - Fixed: flags, durations (e.g. fish buffets 30 min), HP/MP effects and names.
  - Other servers' branding removed.
- `regions-EU-EN.tsv` (59 added, 78 renamed) and `world_map-EU-EN.xml` (46 sections added).
- `skills-EU-EN.tsv`: 5 names from other servers replaced.

### Packaging
- Renamed to `shinra-meter-bloodmoon` ("Shinra Meter (Bloodmoon)"). It updates from `ballzyxx/shinra-meter-bloodmoon` and conflicts with `shinra-meter` and `shinra-meter-asura`.
