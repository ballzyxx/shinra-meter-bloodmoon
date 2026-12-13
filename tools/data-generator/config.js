'use strict';
// Paths used by the Shinra data generator for Bloodmoon TERA.
// Every path can be changed with an environment variable of the same name.
// Nothing here is secret: the DataCenter key/IV are read by dclib.js from the
// server's own .env file and are never touched or printed by these scripts.
const os = require('os');
const path = require('path');

const env = (name, fallback) => (process.env[name] && process.env[name].trim()) || fallback;

module.exports = {
	// Installed Shinra Meter data folder (read only; the originals are never changed).
	SHINRA_DATA: env('SHINRA_DATA', 'C:/Games/TeraToolbox Private/mods/shinra-meter/resources/data'),
	// Server datasheets (TW 100.02 plus the server's own edits).
	SERVER_DATASHEET: env('SERVER_DATASHEET', 'C:/Games/TERA-100.02-Server/retail/TERA-Live100_02_TW/TERA-Live100_02_TW/Server/Executable/Bin/Datasheet'),
	// Read-only DataCenter loader of the server project (exports load()).
	DCLIB: env('DCLIB', 'C:/Games/TERA-100.02-Server/tmp/dclib.js'),
	// Where the new data files are written (mirrors resources/data).
	OUT_DIR: env('OUT_DIR', path.join(__dirname, '..')),
	// Cache for the extracted client/server tables (JSON).
	CACHE_DIR: env('CACHE_DIR', path.join(os.tmpdir(), 'shinra-bloodmoon-data-cache')),
	// Data language used by the English client.
	LANG: env('SHINRA_LANG', 'EU-EN'),
	// The only line of servers.txt: "IP Region ServerId Name".
	SERVER_LINE: env('SERVER_LINE', '127.0.0.1 EU 2800 Bloodmoon TERA'),
};
