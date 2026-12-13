# Shinra Meter (Bloodmoon)

The Shinra DPS meter as a TERA Toolbox mod, fixed and set up for the **Bloodmoon TERA** server (TERA 100.02).

It is based on [Shinra Meter](https://github.com/neowutran/ShinraMeter) by neowutran, Gl0, Foglio and others, and on Foglio's Toolbox release (mt3.3.3). The original MIT license is kept in `LICENSE`.

## Install
Put this repository in your Toolbox `mods` folder as `shinra-meter-bloodmoon` (or let Toolbox install it from this repo). Toolbox updates it from this repository. It needs the `external-interface` mod, which Toolbox installs by itself. Do not run it together with `shinra-meter` or `shinra-meter-asura`.

## What is different from the original
**Bug fixes** (source in `source/`, one commit per fix; see `CHANGELOG.md`):
- **Guild logos:** a bad guild logo from the server no longer crashes the meter.
- **Bad packets:** a packet that fails to read is skipped instead of crashing the meter.
- **Toolbox connection:** packets are read whole, the meter reconnects after errors, and it waits for a valid version.
- **Unknown server:** an unknown server id no longer stops the meter.
- **Internet:** the always-on anonymous DPS upload to neowutran.ovh and the error reports to diclah.com are removed. Moongourd and TeraLogs uploads stay off unless you turn them on.
- **Discord:** presence is sent only when it changes, at most every 15 s.
- **Starting late:** a meter started after login works from the next character select.
- **Exports:** Excel/JSON export errors no longer crash the meter, and two players with the same name no longer crash it.
- **Settings:** `window.xml` and `hotkeys.xml` are saved safely, so a crash can't empty them.
- **Closing:** the meter closes only after 3 failed Toolbox checks in a row, not after one.

**Data for Bloodmoon TERA** (generator in `tools/data-generator/`):
- **Server name:** server 2800 is "Bloodmoon TERA" (it was shown as another server's name).
- **Monsters:** HP, boss flags and names come from the server and client, and missing bosses and zones are added.
- **DoTs/HoTs and buffs:** missing ones are added, and wrong effects, flags and durations are fixed.
- **Zones and the world map** match the client.
- Names from other servers are replaced with this client's names.

## Build
- **Source:** `source/` (Visual Studio 2022 or the .NET 8 SDK; target `net7-windows`):
  `dotnet build source/DamageMeter.UI -c Release -f net7-windows`
- **What the mod ships:** only `Tera.Core.dll`, `DamageMeter.dll`, `DamageMeter.Sniffing.dll` and `Data.dll` differ from Foglio's release.
- **Release files:** `tools/make_release.js` puts the release together and writes `manifest.json`.
