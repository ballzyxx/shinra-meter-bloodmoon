# Shinra Meter (Bloodmoon)

The Shinra DPS meter as a TERA Toolbox mod, fixed and set up for the **Bloodmoon TERA** server (TERA 100.02).

It is based on [Shinra Meter](https://github.com/neowutran/ShinraMeter) by neowutran, Gl0, Foglio and others, and on Foglio's Toolbox release (mt3.3.3). The original MIT license is kept in `LICENSE`.

## Install
Put this repository in your Toolbox `mods` folder as `shinra-meter-bloodmoon` (or let Toolbox install it from this repo). Toolbox updates it from this repository. It needs the `external-interface` mod, which Toolbox installs by itself. Do not run it together with `shinra-meter` or `shinra-meter-asura`.

**It needs the .NET 7 Desktop Runtime** (Windows x64) from Microsoft: <https://dotnet.microsoft.com/en-us/download/dotnet/7.0> (".NET Desktop Runtime 7.0.x"). Toolbox does not install it. If only a newer .NET Desktop Runtime (8 or later) is installed, the meter is set to run on that one instead; that is not tested yet. If the meter does not start, the Toolbox log says "Shinra exited because it closed or it is already running." or "Could not start Shinra Meter".

## What is different from the original
**Bug fixes** (source in `source/`, one commit per fix; see `CHANGELOG.md`):
- **Guild logos:** a bad guild logo from the server no longer crashes the meter.
- **Bad packets:** a packet that fails to read is skipped instead of crashing the meter.
- **Toolbox connection:** packets are read whole, the meter reconnects after errors, and it waits for a valid version.
- **Unknown server:** an unknown server id no longer stops the meter.
- **Internet:** the always-on anonymous DPS upload to neowutran.ovh and the error reports to diclah.com are removed. Moongourd and TeraLogs uploads stay off unless you turn them on.
- **Discord:** presence is sent only when it changes, at most every 15 s.
- **Starting late:** a meter started (or reconnected) after login works from the next character select. It gets the opcode map from Toolbox (fixed in 1.0.1; it did not work in 1.0.0).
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
- **What the mod ships:** only `Tera.Core.dll`, `DamageMeter.dll`, `DamageMeter.Sniffing.dll`, `Data.dll`, `index.js` and `ShinraMeter.runtimeconfig.json` (`rollForward`) differ from Foglio's release, plus the data files.
- **Data files:** `tools/data-generator/` rebuilds `resources/data` from the server's Datasheet and the client's DataCenter: `node extract.js`, then `node build.js` (`node check.js` lists what still differs). By default it starts from and updates this repo's `resources/data`, so `git diff` shows the changes. Environment variables: `SHINRA_DATA` (data folder to start from, e.g. Foglio's original), `OUT_DIR` (where changed files go), `SERVER_DATASHEET`, `DCLIB` (the server project's DataCenter loader), `CACHE_DIR`, `SHINRA_LANG`, `SERVER_LINE` (see `config.js`). `validate-dll.ps1` parses `resources/data` with this repo's `Tera.Core.dll` (`-DataDir`, `-ShinraDir` to change).
- **Release files:** `node tools/make_release.js` rewrites `manifest.json` from the files in this repo; set `BUILD_OUT` and/or `DATA_DIR` to copy rebuilt DLLs or data files in first. Run from the work kit (or with `SHINRA_KIT`), it puts the whole release together in `stage/`.
