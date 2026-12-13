'use strict';
// Step 3: compare the generated files (OUT_DIR, falling back to the installed originals) with the
// server data and the client, the same way the audit did, and list what is still different and why.
// Usage: node check.js [--orig]   (--orig checks the installed originals instead, for a before/after view)
const {
	fs, config, readText, shinra, outOrShinra, loadCache, parseAttrs, splitTsv, makeResolver,
	typeNum, methodNum, norm, isTrue, BRANDING, classSkillNames, pickHotdotName,
} = require('./lib');

const ORIG = process.argv.includes('--orig');
const file = rel => (ORIG ? shinra(rel) : outOrShinra(rel));
const L = config.LANG;
const srvNpcs = loadCache('server_npcs.json');
const srvAbn = loadCache('server_abnormals.json');
const dc = loadCache('client.json');
const resolve = makeResolver(dc.creatureNames, dc.regionNames);
const clean = s => String(s == null ? '' : s).replace(/\r?\n/g, ' ').replace(/\t/g, ' ').trim();
const result = {};
const count = (arr, keyFn) => arr.reduce((o, x) => { const k = keyFn(x); o[k] = (o[k] || 0) + 1; return o; }, {});

// ---------- monsters (main file + monsters-override.xml, applied like NpcDatabase does) ----------
{
	const parse = f => {
		const zones = {}, mons = new Map(); let z = null;
		for (const line of readText(f).lines) {
			let m;
			if ((m = /<Zone\s+([^>]*?)\s*>/.exec(line))) { const a = parseAttrs(m[1]); z = +a.id; zones[z] = a.name; }
			else if ((m = /<Monster\s+([^>]*?)\s*\/>/.exec(line))) { const a = parseAttrs(m[1]); mons.set(z + ',' + a.id, Object.assign({ z, id: +a.id }, a)); }
		}
		return { zones, mons };
	};
	const main = parse(file(`monsters/monsters-${L}.xml`));
	const over = parse(shinra('monsters/monsters-override.xml'));
	const eff = new Map(main.mons);
	const overridden = new Set();
	for (const [k, o] of over.mons) {
		const b = eff.get(k);
		eff.set(k, { z: o.z, id: o.id, isBoss: o.isBoss !== undefined ? o.isBoss : b ? b.isBoss : 'False', hp: o.hp !== undefined ? o.hp : b ? b.hp : '0', name: o.name !== undefined ? o.name : b ? b.name : `Npc ${o.z} ${o.id}` });
		overridden.add(k);
	}
	const bad = [...main.mons.values()].filter(m => m.id === undefined || m.isBoss === undefined || m.hp === undefined || m.name === undefined || !/^(True|False)$/.test(m.isBoss) || !/^-?\d+$/.test(m.hp));
	const missing = [], nameDiff = [], bossDiff = [], hpDiff = [];
	for (const n of srvNpcs) {
		const k = n.z + ',' + n.id;
		const m = eff.get(k);
		const cn = clean(resolve(dc.creatureNames[k]));
		const srvBoss = isTrue(n.showAggroTarget);
		if (!m) {
			missing.push({ k, why: cn ? 'named (should not happen)' : srvBoss ? 'boss (should not happen)' : (isTrue(n.villager) || isTrue(n.isObjectNpc)) ? 'unnamed villager/object: not added on purpose' : 'unnamed non-boss NPC: not added on purpose' });
			continue;
		}
		if (cn && cn !== m.name) nameDiff.push({ k, why: overridden.has(k) ? 'name set by monsters-override.xml' : n.z === 1023 ? 'zone 1023 summon named after its skill (Shinra convention)' : 'other' , sh: m.name, cn });
		if ((m.isBoss === 'True') !== srvBoss) bossDiff.push({ k, why: overridden.has(k) ? 'monsters-override.xml' : k === '358,1002' ? 'Aurah kept non-boss on purpose' : n.showAggroTarget === '' ? 'server leaves showAggroTarget unset; client value used' : 'other', name: m.name });
		if (n.hp != null && Number.isFinite(n.hp) && Math.abs(Number(m.hp) - n.hp) >= 1.5) hpDiff.push({ k, why: overridden.has(k) ? 'monsters-override.xml' : 'other', name: m.name, sh: m.hp, srv: n.hp });
	}
	const srvKeys = new Set(srvNpcs.map(n => n.z + ',' + n.id));
	const srvZones = new Set(srvNpcs.map(n => n.z));
	result.monsters = {
		file: file(`monsters/monsters-${L}.xml`),
		zones: Object.keys(main.zones).length, monsters: main.mons.size, entriesMissingAttributes: bad.length,
		serverTemplates: srvNpcs.length, serverTemplatesCovered: srvNpcs.length - missing.length,
		missing: count(missing, x => x.why),
		serverZonesMissing: [...srvZones].filter(z => main.zones[z] === undefined),
		nameDiffVsClient: count(nameDiff, x => x.why),
		isBossDiffVsServer: count(bossDiff, x => x.why),
		hpDiffVsServer: count(hpDiff, x => x.why),
		notOnServerKept: [...main.mons.keys()].filter(k => !srvKeys.has(k)).length,
		overrideEntries: over.mons.size,
		brandingLeft: [...main.mons.values()].filter(m => BRANDING.test(m.name)).length,
		samples: { nameOther: nameDiff.filter(x => x.why === 'other').slice(0, 5), bossOther: bossDiff.filter(x => x.why === 'other').slice(0, 5), hpOther: hpDiff.filter(x => x.why === 'other').slice(0, 5) },
	};
}

// ---------- hotdot ----------
{
	const f = file(`hotdot/hotdot-${L}.tsv`);
	const rows = splitTsv(readText(f).lines);
	const sh = new Map();
	for (const r of rows) { if (!sh.has(r[0])) sh.set(r[0], []); sh.get(r[0]).push(r); }
	const parseErrors = rows.filter(r => r.length !== 15 || !/^-?\d+$/.test(r[0]) || !/^(True|False)$/.test(r[3]) || !/^(True|False)$/.test(r[14]) || !/^\d+$/.test(r[5]) || Number(r[5]) > 4294967295 || !/^-?\d+$/.test(r[6]) || Math.abs(Number(r[6])) > 2147483647 || !Number.isFinite(Number(r[7])) || Number.isNaN(typeNum(r[1])) && r[1] !== 'Plague' || Number.isNaN(methodNum(r[4]))).length;
	const isHpMp = t => t === 51 || t === 52;
	const effKey = e => `${e.type}/${e.method}/${Number(e.value).toPrecision(6)}/${e.tick}`;
	const skillNames = classSkillNames(dc.userSkills);
	const missing = [], effDiff = [], flagDiff = [], timeDiff = [], nameDiff = [];
	for (const a of Object.values(srvAbn)) {
		const id = String(a.id), g = sh.get(id);
		const cl = clean((dc.abnNames[id] || {}).name);
		const periodic = a.eff.some(e => isHpMp(e.type) && Number(e.tick) > 0);
		if (!g) { missing.push({ id, why: periodic ? 'periodic HP/MP (should not happen)' : String(a.isShow).toLowerCase() === 'false' ? 'hidden in game, not periodic: not added on purpose' : !cl ? 'shown but no client name: not added on purpose' : 'shown, client name is an internal marker: not added on purpose' }); continue; }
		const se = a.eff.filter(e => isHpMp(e.type)).map(e => effKey({ type: e.type, method: e.method, value: e.value, tick: Math.trunc(Number(e.tick) || 0) })).sort().join(' ');
		const he = g.filter(r => isHpMp(typeNum(r[1]))).map(r => effKey({ type: typeNum(r[1]), method: methodNum(r[4]), value: r[7], tick: +r[6] })).sort().join(' ');
		if (se !== he) effDiff.push(id);
		const r = g[0];
		const show = String(a.isShow).toLowerCase() === 'false' ? 'False' : 'True';
		const ab = { 1: 'Debuff', 2: 'DOT', 3: 'Stun', 4: 'Buff' }[a.property] || a.property;
		if (r[2] !== ab || r[3] !== (isTrue(a.isBuff) ? 'True' : 'False') || r[14] !== show) flagDiff.push(id);
		const time = isTrue(a.infinity) ? '0' : String(Math.min(Math.max(Math.trunc(Number(a.time) || 0), 0), 2147483647));
		if (g.some(x => x[5] !== time)) timeDiff.push(id);
		if (cl && norm(cl) !== norm(r[8])) {
			const [picked, why0] = pickHotdotName(id, r[8], cl, show === 'True', skillNames);
			const why = picked === r[8] ? why0 : 'not applied: ' + why0;
			nameDiff.push({ id, why });
		}
	}
	const fish = ['70243', '70244', '70245'].map(id => `${id}=${(sh.get(id) || [[]])[0][5]}`);
	result.hotdot = {
		file: f, rows: rows.length, ids: sh.size, rowsThatWouldNotParse: parseErrors,
		serverAbnormals: Object.keys(srvAbn).length, missing: count(missing, x => x.why),
		hpMpEffectDiff: effDiff.length, flagDiff: flagDiff.length, timeDiff: timeDiff.length, fishBuffetTimes: fish,
		nameDiffVsClient: count(nameDiff, x => x.why),
		notOnServerKept: [...sh.keys()].filter(id => !srvAbn[id]).length,
		brandingLeft: rows.filter(r => BRANDING.test(r[8]) || BRANDING.test(r[10]) || BRANDING.test(r[11])).length,
	};
}

// ---------- regions / world map ----------
{
	const f = file(`regions/regions-${L}.tsv`);
	const rows = splitTsv(readText(f).lines);
	const reg = new Map(rows.map(r => [r[0], r[1]]));
	const dup = rows.length - reg.size;
	const missing = [], diff = [];
	for (const [id, s] of Object.entries(dc.regionNames)) {
		const v = reg.get(String(id));
		if (v === undefined) missing.push(clean(s) ? 'named (should not happen)' : 'empty client name: not added');
		else if (norm(v) !== norm(clean(s))) diff.push(id);
	}
	const ws = Object.entries(dc.regionNames).filter(([id, s]) => reg.has(String(id)) && reg.get(String(id)) !== String(s) && norm(reg.get(String(id))) === norm(clean(s))).length;
	const wf = file(`world_map/world_map-${L}.xml`);
	const have = new Set(); let w = null, g = null;
	for (const line of readText(wf).lines) {
		let m;
		if ((m = /<World\s+([^>]*?)\s*>/.exec(line))) w = parseAttrs(m[1]).id;
		else if ((m = /<Guard\s+([^>]*?)\s*>/.exec(line))) g = parseAttrs(m[1]).id;
		else if ((m = /<Section\s+([^>]*?)\s*\/>/.exec(line))) have.add(`${w}/${g}/${parseAttrs(m[1]).id}`);
	}
	let wmMissing = 0, wmNoName = 0;
	for (const W of dc.worldMap) for (const G of W.guards) for (const S of G.sections) {
		if (!have.has(`${W.attrs.id}/${G.attrs.id}/${S.attrs.id}`)) wmMissing++;
		else if (S.attrs.nameId && !reg.has(String(S.attrs.nameId))) wmNoName++;
	}
	result.regions = { file: f, rows: rows.length, duplicateIds: dup, missing: count(missing, x => x), nameDiff: diff.length, whitespaceOnlyDiffKept: ws };
	result.worldMap = { file: wf, sections: have.size, clientSectionsMissing: wmMissing, sectionsWhoseNameIdHasNoRegionName: wmNoName };
}

// ---------- skills / servers ----------
{
	const f = file(`skills/skills-${L}.tsv`);
	const rows = splitTsv(readText(f).lines);
	result.skills = { file: f, rows: rows.length, badColumnCount: rows.filter(r => r.length !== 8).length, brandingLeft: rows.filter(r => BRANDING.test(r[4])).map(r => r[0] + ' ' + r[4]) };
	const sf = file('servers.txt');
	const lines = fs.readFileSync(sf, 'utf8').split(/\r?\n/).filter(Boolean);
	result.servers = { file: sf, lines: lines.length, onlyTheConfiguredLine: lines.length === 1 && lines[0] === config.SERVER_LINE };
}

console.log(JSON.stringify(result, null, 2));
