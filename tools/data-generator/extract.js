'use strict';
// Step 1: read the client DataCenter (through the server project's dclib.js, read only)
// and the server datasheets, and save the tables the generator needs as JSON in CACHE_DIR.
// Usage: node extract.js
// Nothing secret is read or printed here: dclib.js loads the DataCenter key/IV by itself.
const { fs, path, config, walkXml, saveCache } = require('./lib');

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

// ---------------- server datasheets ----------------
function readServerNpcs() {
	const files = fs.readdirSync(config.SERVER_DATASHEET).filter(f => /^NpcData_\d+\.xml$/i.test(f));
	const out = [];
	for (const f of files) {
		const xml = fs.readFileSync(path.join(config.SERVER_DATASHEET, f), 'utf8');
		let zone = null, cur = null;
		walkXml(xml, (name, a, depth, self) => {
			if (depth === 0 && name === 'NpcData') zone = +a.huntingZoneId;
			else if (depth === 1 && name === 'Template') {
				cur = { z: zone, id: +a.id, showAggroTarget: a.showAggroTarget || '', villager: a.villager || '', isObjectNpc: a.isObjectNpc || '', hp: null, lvl: null };
				if (self) { out.push(cur); cur = null; }
			} else if (depth === 2 && cur && name === 'Stat') {
				if (a.maxHp !== undefined) cur.hp = Number(a.maxHp);
				if (a.level !== undefined) cur.lvl = Number(a.level);
			}
		}, (name, depth) => {
			if (depth === 1 && name === 'Template' && cur) { out.push(cur); cur = null; }
		});
	}
	return { files: files.length, npcs: out };
}

function readServerAbnormals() {
	const xml = fs.readFileSync(path.join(config.SERVER_DATASHEET, 'Abnormality.xml'), 'utf8');
	const abn = {};
	let cur = null;
	walkXml(xml, (name, a, depth, self) => {
		if (depth === 1 && name === 'Abnormal') {
			cur = { id: +a.id, isShow: a.isShow || '', isBuff: a.isBuff || '', property: a.property || '', time: a.time || '0', infinity: a.infinity || '', kind: a.kind || '', eff: [] };
			abn[cur.id] = cur;
			if (self) cur = null;
		} else if (depth === 2 && cur && name === 'AbnormalityEffect') {
			cur.eff.push({ type: +a.type, method: +a.method, value: a.value, tick: a.tickInterval || '0' });
		}
	}, (name, depth) => { if (depth === 1 && name === 'Abnormal') cur = null; });
	return abn;
}

log('reading server NpcData ...');
const srvNpc = readServerNpcs();
log('server NpcData files', srvNpc.files, 'templates', srvNpc.npcs.length);
saveCache('server_npcs.json', srvNpc.npcs);

log('reading server Abnormality.xml ...');
const srvAbn = readServerAbnormals();
log('server abnormalities', Object.keys(srvAbn).length);
saveCache('server_abnormals.json', srvAbn);

// ---------------- client DataCenter ----------------
log('loading client DataCenter (read only) ...');
const d = require(config.DCLIB).load();
const nm = el => d.getName(el.nameIndex);
const each = (sheet, fn) => { for (const s of d.sheet(sheet)) fn(s); };
const strSheet = sheet => { const o = {}; each(sheet, s => { for (const e of d.kids(s)) { const a = d.attrs(e); o[a.id] = a.string; } }); return o; };

const dc = {};
dc.creatureNames = {};
each('StrSheet_Creature', s => { for (const hz of d.kids(s)) { if (nm(hz) !== 'HuntingZone') continue; const z = d.attrs(hz).id; for (const st of d.kids(hz)) { const a = d.attrs(st); dc.creatureNames[z + ',' + a.templateId] = a.name; } } });

dc.npcs = {};
each('NpcData', s => { const z = d.attrs(s).huntingZoneId; for (const t of d.kids(s)) { if (nm(t) !== 'Template') continue; const a = d.attrs(t); dc.npcs[z + ',' + a.id] = { showAggroTarget: a.showAggroTarget, speciesId: a.speciesId }; } });

dc.regionNames = strSheet('StrSheet_Region');
dc.zoneNames = strSheet('StrSheet_ZoneName');
dc.dungeonNames = strSheet('StrSheet_Dungeon');

dc.continents = {};
each('ContinentData', s => { for (const c of d.kids(s)) { const a = d.attrs(c); dc.continents[a.id] = { type: a.channelType, hz: d.kids(c).filter(k => nm(k) === 'HuntingZone').map(k => d.attrs(k).id) }; } });

dc.abnNames = {};
each('StrSheet_Abnormality', s => { for (const e of d.kids(s)) { const a = d.attrs(e); dc.abnNames[a.id] = { name: a.name, tooltip: a.tooltip }; } });
dc.abnIcons = {};
each('AbnormalityIconData', s => { for (const e of d.kids(s)) { const a = d.attrs(e); dc.abnIcons[a.abnormalityId] = a.iconName; } });

dc.userSkills = [];
each('StrSheet_UserSkill', s => { for (const e of d.kids(s)) { const a = d.attrs(e); dc.userSkills.push({ id: a.id, name: a.name, cls: a.class, race: a.race, gender: a.gender }); } });

dc.itemNames = strSheet('StrSheet_Item');
dc.itemLinkSkill = {};
dc.itemIcons = {};
each('ItemData', s => { for (const it of d.kids(s)) { const a = d.attrs(it); if (a.linkSkillId) dc.itemLinkSkill[a.id] = a.linkSkillId; if (a.icon) dc.itemIcons[a.id] = String(a.icon).toLowerCase(); } });

dc.worldMap = [];
each('NewWorldMapData', s => {
	for (const w of d.kids(s)) {
		if (nm(w) !== 'World') continue;
		const world = { attrs: d.attrs(w), guards: [] };
		for (const g of d.kids(w)) {
			if (nm(g) !== 'Guard') continue;
			const guard = { attrs: d.attrs(g), sections: [] };
			for (const se of d.kids(g)) if (nm(se) === 'Section') guard.sections.push({ attrs: d.attrs(se) });
			world.guards.push(guard);
		}
		dc.worldMap.push(world);
	}
});

for (const [k, v] of Object.entries(dc)) log('client', k, Array.isArray(v) ? v.length : Object.keys(v).length);
saveCache('client.json', dc);
log('done; cache in', config.CACHE_DIR);
