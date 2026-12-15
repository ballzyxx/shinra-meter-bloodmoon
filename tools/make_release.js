// Builds the shinra-meter-bloodmoon Toolbox mod folder (also the GitHub repo root) from:
//   stage/shinra-meter-bloodmoon  (Foglio's mt3.3.3 release files, copied unchanged)
//   build/out/*.dll               (DLLs rebuilt from the fixed source)
//   data-new/resources/...         (data regenerated from the Bloodmoon server + client)
//   build/src                      (fixed source, published under source/)
//   data-new/scripts               (data generator, published under tools/data-generator/)
// and writes module.json + manifest.json. The manifest hashes raw bytes (sha256) like Toolbox does,
// so the repo must keep bytes unchanged (.gitattributes: * -text).
// Run from this repo (tools/ inside the mod folder, no stage/ next to it), the repo itself is the release folder:
// rebuilt DLLs and data are copied in only from BUILD_OUT / DATA_DIR when set, source/, tools/ and module.json are
// left as they are, and manifest.json is rewritten.
// Environment variables (all optional): SHINRA_KIT (work kit folder; default: the folder above tools/),
// BUILD_OUT (rebuilt DLLs; kit default build/out), DATA_DIR (data with the layout of resources/data; kit default data-new).
// usage: node make_release.js [--dry]
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const A = path.resolve(process.env.SHINRA_KIT || path.join(__dirname, '..'));
const IN_REPO = !process.env.SHINRA_KIT && !fs.existsSync(path.join(A, 'stage')) && fs.existsSync(path.join(A, 'module.json'));
const ST = IN_REPO ? A : path.join(A, 'stage', 'shinra-meter-bloodmoon');
const DRY = process.argv.includes('--dry');
const optDir = (name, kitDefault) => (process.env[name] ? path.resolve(process.env[name]) : IN_REPO ? null : kitDefault);
const log = (...a) => console.log(...a);

function walk(dir, base = dir, out = []) {
	if (!fs.existsSync(dir)) return out;
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) { if (e.name !== '.git') walk(p, base, out); }
		else out.push(path.relative(base, p).split(path.sep).join('/'));
	}
	return out;
}
function copy(src, dst) {
	if (DRY) return;
	fs.mkdirSync(path.dirname(dst), { recursive: true });
	fs.copyFileSync(src, dst);
}
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// 1. Rebuilt DLLs: only ones that already exist in the release (never add stray build files).
const outDir = optDir('BUILD_OUT', path.join(A, 'build', 'out'));
let dlls = 0;
for (const f of outDir ? walk(outDir) : []) {
	const dst = path.join(ST, f);
	if (!fs.existsSync(dst)) { log('  skip (not in release):', f); continue; }
	if (sha(path.join(outDir, f)) === sha(dst)) continue;
	copy(path.join(outDir, f), dst); dlls++; log('  dll  ', f);
}

// 2. Regenerated data files: only files that already exist in the release.
const dataDir = optDir('DATA_DIR', path.join(A, 'data-new'));
let data = 0;
// data-new mirrors resources/data (hotdot/, monsters/, regions/, skills/, world_map/, servers.txt).
for (const f of dataDir ? walk(dataDir).filter(f => !f.startsWith('scripts/')) : []) {
	const dst = path.join(ST, 'resources', 'data', f);
	if (!fs.existsSync(dst)) { log('  skip (not in release):', f); continue; }
	if (sha(path.join(dataDir, f)) === sha(dst)) continue;
	copy(path.join(dataDir, f), dst); data++; log('  data ', 'resources/data/' + f);
}

// 3. Source and data generator (not part of the Toolbox download). In the repo they are already in place.
// Only files tracked by the source repo's git (no restored NuGet packages, bin/ or obj/).
let src = 0;
let gen = 0;
if (!IN_REPO) {
	const srcFiles = require('child_process').execFileSync('git', ['ls-files', '-z'], { cwd: path.join(A, 'build', 'src') })
		.toString('utf8').split('\0').filter(Boolean);
	for (const f of srcFiles) {
		const p = path.join(A, 'build', 'src', f);
		if (!fs.statSync(p).isFile()) continue; // git submodule link (resources/data); the data ships in resources/
		copy(p, path.join(ST, 'source', f)); src++;
	}
	for (const f of walk(path.join(dataDir, 'scripts'))) {
		copy(path.join(dataDir, 'scripts', f), path.join(ST, 'tools', 'data-generator', f)); gen++;
	}
	copy(path.join(A, 'tools', 'make_release.js'), path.join(ST, 'tools', 'make_release.js'));
}

// 4. module.json (the repo keeps its own)
if (!IN_REPO) {
	const original = JSON.parse(fs.readFileSync(path.join(A, 'stage', 'foglio-module.json'), 'utf8'));
	const mod = {
		name: 'shinra-meter-bloodmoon',
		servers: [
			'https://raw.githubusercontent.com/ballzyxx/shinra-meter-bloodmoon/main/',
			'https://cdn.jsdelivr.net/gh/ballzyxx/shinra-meter-bloodmoon@main/',
		],
		supportUrl: 'https://github.com/ballzyxx/shinra-meter-bloodmoon/issues',
		author: 'Foglio, Gl0, neowutran and others; Bloodmoon TERA fixes by ballzyxx',
		description: 'Shinra DPS meter for the Bloodmoon TERA server.',
		disableAutoUpdate: false,
		keywords: original.keywords,
		options: { cliName: original.options.cliName, guiName: 'Shinra Meter (Bloodmoon)' },
		dependencies: original.dependencies,
		conflicts: ['shinra-meter', 'shinra-meter-asura'],
	};
	if (!DRY) fs.writeFileSync(path.join(ST, 'module.json'), JSON.stringify(mod, null, 4) + '\n');
}

// 5. manifest.json: every file Toolbox should download (the mod itself, not the repo extras, and never the
// user's own settings in resources/config).
const NOT_MOD = new Set(['manifest.json', 'README.md', 'LICENSE', 'CHANGELOG.md', '.gitattributes']);
const files = {};
for (const f of walk(ST).sort()) {
	if (NOT_MOD.has(f) || /^(\.git|source|tools|resources\/config)\//.test(f)) continue;
	files[f] = sha(path.join(ST, f));
}
if (!DRY) fs.writeFileSync(path.join(ST, 'manifest.json'), JSON.stringify({ files }, null, '\t') + '\n');
log(`${IN_REPO ? 'repo mode: ' : ''}dlls changed ${dlls}, data files changed ${data}, source files ${src}, generator files ${gen}, manifest files ${Object.keys(files).length}${DRY ? ' (dry run)' : ''}`);
