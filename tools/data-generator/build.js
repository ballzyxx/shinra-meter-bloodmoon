'use strict';
// Step 2: build the Bloodmoon TERA data files for Shinra Meter from the cached tables.
// Usage: node build.js        (after node extract.js)
// Writes only files whose content changes, under OUT_DIR with the same layout as resources/data.
// Change lists (TSV) go to CACHE_DIR/changes for review.
const {
	fs, path, config, readText, joinText, writeIfChanged, shinra, loadCache, escapeAttr, parseAttrs, splitTsv,
	listZip, makeResolver, classSkillNames, pickHotdotName, DEV_NAME, BRANDING, typeNum, methodNum, typeStr, methodStr, abTypeStr, numStr, norm, apos, stripRank, isTrue,
} = require('./lib');

const L = config.LANG;
const srvNpcs = loadCache('server_npcs.json');
const srvAbn = loadCache('server_abnormals.json');
const dc = loadCache('client.json');
const resolve = makeResolver(dc.creatureNames, dc.regionNames);
const clean = s => String(s == null ? '' : s).replace(/\r?\n/g, ' ').replace(/\t/g, ' ').trim();
const changesDir = path.join(config.CACHE_DIR, 'changes');
fs.mkdirSync(changesDir, { recursive: true });
const writeChanges = (name, header, rows) => fs.writeFileSync(path.join(changesDir, name), [header.join('\t'), ...rows.map(r => r.join('\t'))].join('\n') + '\n');
const summary = {};

// =====================================================================
// 1. servers.txt
// =====================================================================
{
	const orig = shinra('servers.txt');
	const { style } = readText(orig);
	const changed = writeIfChanged('servers.txt', joinText([config.SERVER_LINE], style), orig);
	summary.servers = { changed, lines: 1 };
}

// =====================================================================
// 2. monsters/monsters-EU-EN.xml
// =====================================================================
{
	const rel = `monsters/monsters-${L}.xml`;
	const orig = shinra(rel);
	const { lines, style } = readText(orig);
	// parse Shinra's layout
	const zones = [];
	let zone = null;
	for (const line of lines) {
		let m;
		if ((m = /^\t<Zone\s+(.*?)\s*>$/.exec(line))) { const a = parseAttrs(m[1]); zone = { id: +a.id, name: a.name, monsters: [] }; zones.push(zone); }
		else if ((m = /^\t\t<Monster\s+(.*?)\s*\/>$/.exec(line))) { const a = parseAttrs(m[1]); zone.monsters.push({ name: a.name, id: +a.id, isBoss: a.isBoss, hp: a.hp, speciesId: a.speciesId }); }
		else if (!/^(<\?xml .*\?>|<Zones>|\t<\/Zone>|<\/Zones>)$/.test(line)) throw new Error('unexpected monsters line: ' + line);
	}
	const render = zs => {
		const out = ['<?xml version="1.0" encoding="utf-8"?>', '<Zones>'];
		for (const z of zs) {
			out.push(`\t<Zone id="${z.id}" name="${escapeAttr(z.name)}" >`);
			for (const m of z.monsters) out.push(`\t\t<Monster name="${escapeAttr(m.name)}" id="${m.id}" isBoss="${m.isBoss}" hp="${m.hp}" speciesId="${m.speciesId}" />`);
			out.push('\t</Zone>');
		}
		out.push('</Zones>');
		return joinText(out, style);
	};
	if (render(zones) !== fs.readFileSync(orig, 'utf8')) throw new Error('monsters writer does not reproduce the original file');

	const before = { zones: zones.length, monsters: zones.reduce((a, z) => a + z.monsters.length, 0) };
	const srv = new Map(srvNpcs.map(n => [n.z + ',' + n.id, n]));
	const cname = k => clean(resolve(dc.creatureNames[k]));
	const hzCont = {};
	for (const [cid, c] of Object.entries(dc.continents)) for (const hz of c.hz) (hzCont[hz] = hzCont[hz] || []).push({ cid, type: c.type });
	const dungeonName = z => { for (const c of hzCont[z] || []) if (c.type === 'dungeon' && dc.dungeonNames[c.cid]) return clean(dc.dungeonNames[c.cid]); return ''; };
	const zoneName = (z, old) => clean(dc.zoneNames[z]) || dungeonName(z) || old || 'unknown';
	const KEEP_NON_BOSS = new Set(['358,1002']); // Aurah: the client draws it as an elite dragon; stays non-boss.
	const NON_LATIN = /[^\u0000-ɏ‘-‟…–—]/;
	// Boss flag = the server's showAggroTarget. Where the server file leaves it unset but the client sets it
	// (only 3204,1000 Nightmare Lumikan, a stub template on this server), the client's value is used.
	const isBossOf = (k, n) => {
		if (KEEP_NON_BOSS.has(k)) return 'False';
		const v = n.showAggroTarget !== '' ? n.showAggroTarget : (dc.npcs[k] && dc.npcs[k].showAggroTarget) || '';
		return isTrue(v) ? 'True' : 'False';
	};
	const hpOf = n => (n.hp == null || !Number.isFinite(n.hp) ? null : String(Math.trunc(n.hp)));

	const ch = { name: [], isBoss: [], hp: [], zone: [], added: [], newZone: [] };
	const inFile = new Set();
	for (const z of zones) {
		const nz = zoneName(z.id, z.name);
		if (nz !== z.name) { ch.zone.push([z.id, z.name, nz]); z.name = nz; }
		for (const m of z.monsters) {
			const k = z.id + ',' + m.id;
			inFile.add(k);
			const n = srv.get(k);
			if (!n) continue; // not on this server: kept unchanged
			const hp = hpOf(n);
			if (hp !== null && hp !== m.hp) { ch.hp.push([z.id, m.id, m.name, m.hp, hp]); m.hp = hp; }
			const b = isBossOf(k, n);
			if (b !== m.isBoss) { ch.isBoss.push([z.id, m.id, m.name, m.isBoss, b]); m.isBoss = b; }
			const cn = cname(k);
			// zone 1023 holds player summons named after their summoning skill (pet naming convention): keep,
			// unless the old name is not English text at all.
			const keep = z.id === 1023 && !NON_LATIN.test(m.name);
			if (cn && !keep && cn !== m.name) { ch.name.push([z.id, m.id, m.name, cn]); m.name = cn; }
		}
	}
	// add missing NPCs: named in the client, boss-type on the server, or in a zone Shinra does not know yet
	const zoneById = new Map(zones.map(z => [z.id, z]));
	const knownZones = new Set(zones.map(z => z.id));
	for (const n of srvNpcs) {
		const k = n.z + ',' + n.id;
		if (inFile.has(k)) continue;
		const cn = cname(k);
		const boss = isBossOf(k, n) === 'True';
		if (!cn && !boss && knownZones.has(n.z)) continue;
		let z = zoneById.get(n.z);
		if (!z) { z = { id: n.z, name: zoneName(n.z, ''), monsters: [] }; zoneById.set(n.z, z); zones.push(z); ch.newZone.push([z.id, z.name]); }
		const m = { name: cn || `Npc ${n.z} ${n.id}`, id: n.id, isBoss: isBossOf(k, n), hp: hpOf(n) || '0', speciesId: String((dc.npcs[k] && dc.npcs[k].speciesId) || 0) };
		z.monsters.push(m);
		ch.added.push([n.z, n.id, m.name, m.isBoss, m.hp, cn ? 'client name' : 'no client name', isTrue(n.villager) || isTrue(n.isObjectNpc) ? 'villager/object' : '']);
	}
	zones.sort((a, b) => a.id - b.id);
	for (const z of zones) z.monsters.sort((a, b) => a.id - b.id);
	const changed = writeIfChanged(rel, render(zones), orig);
	writeChanges('monsters_name.tsv', ['zone', 'id', 'old', 'new'], ch.name);
	writeChanges('monsters_isBoss.tsv', ['zone', 'id', 'name', 'old', 'new'], ch.isBoss);
	writeChanges('monsters_hp.tsv', ['zone', 'id', 'name', 'old', 'new'], ch.hp);
	writeChanges('monsters_zone_name.tsv', ['zone', 'old', 'new'], ch.zone);
	writeChanges('monsters_added.tsv', ['zone', 'id', 'name', 'isBoss', 'hp', 'nameSource', 'note'], ch.added);
	writeChanges('monsters_new_zones.tsv', ['zone', 'name'], ch.newZone);
	summary.monsters = {
		changed, before, after: { zones: zones.length, monsters: zones.reduce((a, z) => a + z.monsters.length, 0) },
		names: ch.name.length, isBoss: ch.isBoss.length, hp: ch.hp.length, zoneNames: ch.zone.length, added: ch.added.length,
		addedBoss: ch.added.filter(r => r[3] === 'True').length, addedUnnamed: ch.added.filter(r => r[5] !== 'client name').length, newZones: ch.newZone.length,
	};
}

// =====================================================================
// 3. hotdot/hotdot-EU-EN.tsv
// =====================================================================
{
	const rel = `hotdot/hotdot-${L}.tsv`;
	const orig = shinra(rel);
	const { lines, style } = readText(orig);
	const rows = splitTsv(lines);
	if (rows.some(r => r.length !== 15)) throw new Error('hotdot: unexpected column count');
	const before = { rows: rows.length, ids: new Set(rows.map(r => r[0])).size };
	const groups = new Map();
	for (const r of rows) { if (!groups.has(r[0])) groups.set(r[0], []); groups.get(r[0]).push(r); }

	const zipIcons = new Set(listZip(shinra('icons.zip')).map(s => s.toLowerCase().replace(/\.png$/, '')));
	const clientIcon = id => { const i = String(dc.abnIcons[id] || '').toLowerCase(); return i; };
	const clientName = id => clean((dc.abnNames[id] || {}).name);
	const clientTip = id => String((dc.abnNames[id] || {}).tooltip || '').replace(/\r?\n/g, '$BR').replace(/\t/g, ' ');

	const skillNames = classSkillNames(dc.userSkills);
	const pickName = (id, sh, cl, shown) => pickHotdotName(id, sh, cl, shown, skillNames);
	const DEV = DEV_NAME;
	const effKey = e => `${e.type}/${e.method}/${Number(e.value).toPrecision(6)}/${e.tick}`;
	const isHpMp = t => t === 51 || t === 52;
	// Shinra's convention: 0 = infinite, durations capped at Int32.MaxValue (the meter parses this column as UInt32)
	const timeOf = a => (isTrue(a.infinity) ? '0' : String(Math.min(Math.max(Math.trunc(Number(a.time) || 0), 0), 2147483647)));
	const showOf = a => (String(a.isShow).toLowerCase() === 'false' ? 'False' : 'True');
	const buffOf = a => (isTrue(a.isBuff) ? 'True' : 'False');
	const rowFromEffect = (id, e, base) => {
		const r = base.slice();
		r[0] = String(id); r[1] = typeStr(e.type); r[4] = methodStr(e.method); r[6] = String(Math.trunc(Number(e.tick) || 0)); r[7] = numStr(e.value);
		return r;
	};

	const ch = { flags: [], time: [], name: [], nameKept: [], effects: [], itemName: [], tooltip: [], added: [] };
	for (const [id, grp] of groups) {
		const a = srvAbn[id];
		if (!a) continue; // not on this server: unchanged
		// flags and duration (Shinra writes 0 for infinite abnormalities; "onlyIcon"/"onlySystemMessage" count as shown)
		const ab = abTypeStr(+a.property), buff = buffOf(a), show = showOf(a), time = timeOf(a);
		const f0 = grp[0];
		if (f0[2] !== ab || f0[3] !== buff || f0[14] !== show) ch.flags.push([id, f0[8], `${f0[2]}/${f0[3]}/${f0[14]}`, `${ab}/${buff}/${show}`]);
		if (grp.some(r => r[5] !== time)) ch.time.push([id, f0[8], [...new Set(grp.map(r => r[5]))].join('/'), time]);
		for (const r of grp) { r[2] = ab; r[3] = buff; r[14] = show; r[5] = time; }
		// periodic HP/MP effects (the part the meter uses for DoT/HoT)
		const se = a.eff.filter(e => isHpMp(e.type)).map(e => ({ type: e.type, method: e.method, value: e.value, tick: Math.trunc(Number(e.tick) || 0) }));
		const he = grp.filter(r => isHpMp(typeNum(r[1]))).map(r => ({ type: typeNum(r[1]), method: methodNum(r[4]), value: r[7], tick: +r[6] }));
		if (se.map(effKey).sort().join(' ') !== he.map(effKey).sort().join(' ')) {
			const at = grp.findIndex(r => isHpMp(typeNum(r[1])));
			const base = grp[0].slice();
			let kept = grp.filter(r => !isHpMp(typeNum(r[1])));
			const add = se.map(e => rowFromEffect(id, e, base));
			if (!kept.length && !add.length) add.push(...a.eff.map(e => rowFromEffect(id, e, base)));
			const pos = at < 0 ? kept.length : grp.slice(0, at).filter(r => !isHpMp(typeNum(r[1]))).length;
			kept.splice(pos, 0, ...add);
			ch.effects.push([id, f0[8], he.map(effKey).join(' ') || '-', se.map(effKey).join(' ') || '-']);
			grp.length = 0; grp.push(...kept);
		}
		// names
		const cl = clientName(id);
		const [nn, why] = pickName(id, grp[0][8], cl, show === 'True');
		if (nn !== grp[0][8]) {
			ch.name.push([id, grp[0][8], nn, why]);
			const tip = clientTip(id);
			const newTip = (why === 'client: different name' || why === 'branding') && tip ? tip : null;
			const icon = clientIcon(id);
			const newIcon = why === 'client: different name' && icon && zipIcons.has(icon) && icon !== grp[0][12] ? icon : null;
			for (const r of grp) { r[8] = nn; if (newTip !== null) r[11] = newTip; if (newIcon) { r[12] = newIcon; r[13] = newIcon; } }
		} else if (why.startsWith('keep')) ch.nameKept.push([id, grp[0][8], cl, why]);
	}
	// another server's branding (also on ids this server does not have): use the client's text
	const DEBRAND = [[/Super MT Dream Time/g, 'Super TERA Time'], [/MT Dream/g, 'TERA'], [/Dream Club/g, 'TERA Club'], [/Menma's /g, '']];
	const debrand = (text, clientText) => {
		let t = text;
		for (const [re, to] of DEBRAND) t = t.replace(re, to);
		// accept the plain replacement only when the client's own text for this id uses the same wording
		return !BRANDING.test(t) && DEBRAND.every(([re, to]) => !re.test(text) || !to || String(clientText).includes(to)) ? t : null;
	};
	for (const [id, grp] of groups) {
		for (const r of grp) {
			if (BRANDING.test(r[8])) {
				const cl = clientName(id);
				const nn = cl && !BRANDING.test(cl) ? cl : null;
				if (nn) { if (!ch.name.some(x => x[0] === id)) ch.name.push([id, r[8], nn, 'branding']); r[8] = nn; }
			}
			if (BRANDING.test(r[11])) {
				const tip = clientTip(id);
				const nt = debrand(r[11], tip) || (tip && !BRANDING.test(tip) ? tip : null);
				if (nt) { ch.tooltip.push([id, r[8], r[11], nt]); r[11] = nt; }
			}
			if (BRANDING.test(r[10])) {
				const itemName = clean(dc.itemNames[r[9]]);
				if (itemName && !BRANDING.test(itemName)) { ch.itemName.push([id, r[8], r[9], r[10], itemName]); r[10] = itemName; }
			}
		}
	}
	// add missing abnormalities: periodic HP/MP effects (DoT/HoT), or shown in the UI with a real client name
	for (const a of Object.values(srvAbn)) {
		const id = String(a.id);
		if (groups.has(id)) continue;
		const periodic = a.eff.some(e => isHpMp(e.type) && Number(e.tick) > 0);
		const cl = clientName(id);
		const visibleNamed = showOf(a) === 'True' && cl && !DEV.test(cl);
		if (!periodic && !visibleNamed) continue;
		const icon = clientIcon(id);
		const useIcon = icon && zipIcons.has(icon) ? icon : (icon || '');
		const base = [id, '', abTypeStr(+a.property), buffOf(a), '', timeOf(a), '0', '0', cl || `Abnormality ${id}`, '', '', clientTip(id), useIcon, useIcon, showOf(a)];
		const grp = (a.eff.length ? a.eff : [{ type: 0, method: 0, value: '0', tick: '0' }]).map(e => rowFromEffect(id, e, base));
		groups.set(id, grp);
		ch.added.push([id, base[8], periodic ? 'periodic HP/MP' : 'shown + named', base[14], a.eff.map(effKey).join(' '), cl ? 'client name' : 'no client name']);
	}
	const ids = [...groups.keys()].sort((x, y) => Number(x) - Number(y));
	const out = [];
	for (const id of ids) for (const r of groups.get(id)) out.push(r.join('\t'));
	const changed = writeIfChanged(rel, joinText(out, style), orig);
	writeChanges('hotdot_flags.tsv', ['id', 'name', 'old AbType/isBuff/isShow', 'new'], ch.flags);
	writeChanges('hotdot_time.tsv', ['id', 'name', 'old', 'new'], ch.time);
	writeChanges('hotdot_name.tsv', ['id', 'old', 'new', 'reason'], ch.name);
	writeChanges('hotdot_name_kept.tsv', ['id', 'shinra (kept)', 'client', 'reason'], ch.nameKept);
	writeChanges('hotdot_effects.tsv', ['id', 'name', 'old HP/MP effects', 'new (server)'], ch.effects);
	writeChanges('hotdot_tooltip_branding.tsv', ['id', 'name', 'old', 'new'], ch.tooltip);
	writeChanges('hotdot_itemName.tsv', ['id', 'name', 'itemId', 'old', 'new'], ch.itemName);
	writeChanges('hotdot_added.tsv', ['id', 'name', 'why', 'isShow', 'effects', 'nameSource'], ch.added);
	const reasons = {};
	for (const r of ch.name) reasons[r[3]] = (reasons[r[3]] || 0) + 1;
	const kept = {};
	for (const r of ch.nameKept) kept[r[3].replace(/ the \w+ skill/, ' the class skill')] = (kept[r[3].replace(/ the \w+ skill/, ' the class skill')] || 0) + 1;
	summary.hotdot = {
		changed, before, after: { rows: out.length, ids: ids.length },
		flagIds: ch.flags.length, timeIds: ch.time.length, nameIds: ch.name.length, nameReasons: reasons, namesKept: kept,
		effectIds: ch.effects.length, itemNameRows: ch.itemName.length, brandedTooltipRows: ch.tooltip.length, addedIds: ch.added.length,
		addedPeriodic: ch.added.filter(r => r[2] === 'periodic HP/MP').length, addedShown: ch.added.filter(r => r[2] !== 'periodic HP/MP').length,
	};
}

// =====================================================================
// 4. regions/regions-EU-EN.tsv and world_map/world_map-EU-EN.xml
// =====================================================================
{
	const rel = `regions/regions-${L}.tsv`;
	const orig = shinra(rel);
	const { lines, style } = readText(orig);
	const rows = splitTsv(lines);
	const before = rows.length;
	const byId = new Map(rows.map(r => [r[0], r]));
	const ch = { name: [], added: [], skippedEmpty: [] };
	for (const [id, s] of Object.entries(dc.regionNames)) {
		const name = clean(s);
		const r = byId.get(String(id));
		if (r) { if (name && norm(r[1]) !== norm(name)) { ch.name.push([id, r[1], name]); r[1] = name; } } // whitespace-only differences are left alone
		else if (name) { const nr = [String(id), name]; byId.set(String(id), nr); ch.added.push([id, name, 'client region text']); }
		else ch.skippedEmpty.push([id]);
	}
	// a client world-map section whose nameId has no region text (only 3152001, Draakon Arena (Solo)) gets the
	// client's name of the section's own zone, so the meter does not show an empty place name there
	for (const W of dc.worldMap) for (const G of W.guards) for (const S of G.sections) {
		const nameId = String(S.attrs.nameId || 0);
		if (nameId === '0' || byId.has(nameId) || clean(dc.regionNames[nameId])) continue;
		const name = clean(dc.regionNames[S.attrs.id]) || clean(dc.zoneNames[S.attrs.id]);
		if (name) { byId.set(nameId, [nameId, name]); ch.added.push([nameId, name, `name of zone ${S.attrs.id}`]); }
	}
	const out = [...byId.values()].sort((a, b) => Number(a[0]) - Number(b[0])).map(r => r.join('\t'));
	const changed = writeIfChanged(rel, joinText(out, style), orig);
	writeChanges('regions_name.tsv', ['nameId', 'old', 'new'], ch.name);
	writeChanges('regions_added.tsv', ['nameId', 'name', 'source'], ch.added);
	summary.regions = { changed, before, after: out.length, names: ch.name.length, added: ch.added.length, skippedEmptyClientName: ch.skippedEmpty.map(r => r[0]) };
}
{
	const rel = `world_map/world_map-${L}.xml`;
	const orig = shinra(rel);
	const { lines, style } = readText(orig);
	// index existing world/guard/section ids and the line of each </Guard>
	const have = new Set(); const guardEnd = new Map(); const worldEnd = new Map();
	let w = null, g = null;
	lines.forEach((line, i) => {
		let m;
		if ((m = /^\s*<World\s+([^>]*?)\s*>/.exec(line))) { w = parseAttrs(m[1]).id; have.add(w + '//'); }
		else if ((m = /^\s*<Guard\s+([^>]*?)\s*>/.exec(line))) { g = parseAttrs(m[1]).id; have.add(w + '/' + g + '/'); }
		else if ((m = /^\s*<Section\s+([^>]*?)\s*\/>/.exec(line))) have.add(w + '/' + g + '/' + parseAttrs(m[1]).id);
		else if (/^\s*<\/Guard>/.test(line)) guardEnd.set(w + '/' + g, i);
		else if (/^\s*<\/World>/.test(line)) worldEnd.set(w, i);
	});
	const sectionLine = a => `      <Section id="${a.id}" mapId="${escapeAttr(a.mapId || '')}" nameId="${a.nameId || 0}"${a.type === 'dungeon' ? ' type="dungeon"' : ''} />`;
	const inserts = new Map(); // line index -> lines to insert before it
	const addAt = (i, l) => { if (!inserts.has(i)) inserts.set(i, []); inserts.get(i).push(l); };
	const added = [];
	for (const W of dc.worldMap) {
		const wid = String(W.attrs.id);
		if (!have.has(wid + '//')) { console.warn('  world_map: client World', wid, 'not in Shinra file; not added'); continue; }
		for (const G of W.guards) {
			const gid = String(G.attrs.id);
			const missing = G.sections.filter(S => !have.has(wid + '/' + gid + '/' + S.attrs.id));
			if (!missing.length) continue;
			if (!have.has(wid + '/' + gid + '/')) {
				const ga = G.attrs;
				addAt(worldEnd.get(wid), `    <Guard id="${gid}" mapId="${escapeAttr(ga.mapId || '')}" nameId="${ga.nameId || 0}"${ga.continentId ? ` continentId="${ga.continentId}"` : ''}>`);
				for (const S of missing) addAt(worldEnd.get(wid), sectionLine(S.attrs));
				addAt(worldEnd.get(wid), '    </Guard>');
			} else for (const S of missing) addAt(guardEnd.get(wid + '/' + gid), sectionLine(S.attrs));
			for (const S of missing) added.push([`${wid}/${gid}/${S.attrs.id}`, S.attrs.nameId, clean(dc.regionNames[S.attrs.nameId]), S.attrs.mapId, S.attrs.type || '']);
		}
	}
	const out = [];
	lines.forEach((line, i) => { if (inserts.has(i)) out.push(...inserts.get(i)); out.push(line); });
	const changed = writeIfChanged(rel, joinText(out, style), orig);
	writeChanges('world_map_added.tsv', ['world/guard/section', 'nameId', 'name', 'mapId', 'type'], added);
	summary.worldMap = { changed, sectionsBefore: lines.filter(l => /<Section\s/.test(l)).length, sectionsAfter: out.filter(l => /<Section\s/.test(l)).length, added: added.length };
}

// =====================================================================
// 5. skills/skills-EU-EN.tsv (only rows with another server's branding)
// =====================================================================
{
	const rel = `skills/skills-${L}.tsv`;
	const orig = shinra(rel);
	const { lines, style } = readText(orig);
	const linked = {};
	for (const [item, skill] of Object.entries(dc.itemLinkSkill)) (linked[skill] = linked[skill] || []).push(+item);
	const byIcon = {};
	for (const [item, icon] of Object.entries(dc.itemIcons)) (byIcon[icon] = byIcon[icon] || []).push(+item);
	const ch = [];
	const out = lines.map(line => {
		const r = line.split('\t');
		if (r.length < 8 || !BRANDING.test(r[4])) return line;
		// the client item that uses this skill; otherwise the client item with the same icon
		const cands = (linked[r[0]] || []).concat(linked[r[0]] ? [] : (byIcon[String(r[7]).toLowerCase()] || []));
		const names = [...new Set(cands.sort((a, b) => a - b).map(i => clean(dc.itemNames[i])).filter(n => n && !BRANDING.test(n)))];
		if (!names.length) { ch.push([r[0], r[4], '(no client name found; unchanged)', '']); return line; }
		ch.push([r[0], r[4], names[0], (linked[r[0]] ? 'item using this skill: ' : 'item with the same icon: ') + cands.join(',')]);
		r[4] = names[0];
		return r.join('\t');
	});
	const changed = writeIfChanged(rel, joinText(out, style), orig);
	writeChanges('skills_name.tsv', ['id', 'old', 'new', 'source'], ch);
	summary.skills = { changed, rows: lines.length, renamed: ch.filter(r => !r[2].startsWith('(')).length, details: ch.map(r => `${r[0]}: ${r[1]} -> ${r[2]}`) };
}

console.log(JSON.stringify(summary, null, 2));
console.log('change lists:', changesDir);
