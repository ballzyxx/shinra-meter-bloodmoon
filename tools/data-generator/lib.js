'use strict';
// Shared helpers for the Shinra data generator (no third-party modules).
const fs = require('fs');
const path = require('path');
const config = require('./config');

// ---------- files ----------
const BOM = '﻿';

// Reads a text file and remembers its layout (BOM, line ending, final newline),
// so a rewritten file keeps exactly the same style as the original.
function readText(file) {
	let text = fs.readFileSync(file, 'utf8');
	const bom = text.startsWith(BOM);
	if (bom) text = text.slice(1);
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const finalNewline = text.endsWith('\n');
	const lines = text.split(/\r?\n/);
	if (finalNewline) lines.pop();
	return { lines, style: { bom, eol, finalNewline } };
}

function joinText(lines, style) {
	return (style.bom ? BOM : '') + lines.join(style.eol) + (style.finalNewline ? style.eol : '');
}

// Writes a file under OUT_DIR only when its bytes differ from the original.
function writeIfChanged(rel, content, originalFile) {
	const out = path.join(config.OUT_DIR, rel);
	const orig = fs.existsSync(originalFile) ? fs.readFileSync(originalFile) : null;
	const buf = Buffer.from(content, 'utf8');
	if (orig && orig.equals(buf)) {
		// (OUT_DIR is SHINRA_DATA by default: then out is the original itself and there is no copy to remove)
		if (fs.existsSync(out) && path.resolve(out) !== path.resolve(originalFile)) console.warn('  note: ' + rel + ' is now identical to the original; the old copy in OUT_DIR can be removed by hand.');
		return false;
	}
	fs.mkdirSync(path.dirname(out), { recursive: true });
	fs.writeFileSync(out, buf);
	return true;
}

const shinra = (...p) => path.join(config.SHINRA_DATA, ...p);
const outOrShinra = (...p) => {
	const o = path.join(config.OUT_DIR, ...p);
	return fs.existsSync(o) ? o : shinra(...p);
};

// ---------- cache ----------
function cacheFile(name) { return path.join(config.CACHE_DIR, name); }
function saveCache(name, obj) {
	fs.mkdirSync(config.CACHE_DIR, { recursive: true });
	fs.writeFileSync(cacheFile(name), JSON.stringify(obj));
}
function loadCache(name) {
	const f = cacheFile(name);
	if (!fs.existsSync(f)) throw new Error(`Cache ${name} not found in ${config.CACHE_DIR}. Run "node extract.js" first.`);
	return JSON.parse(fs.readFileSync(f, 'utf8'));
}

// ---------- XML ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(s) {
	return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) =>
		e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e]);
}
// Escaping used by Shinra's own monster file: & < > " (apostrophes stay as they are).
function escapeAttr(s) {
	return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function parseAttrs(s) {
	const o = {};
	const re = /([^\s=\/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	let m;
	while ((m = re.exec(s))) o[m[1]] = decodeXml(m[2] !== undefined ? m[2] : m[3]);
	return o;
}
// Minimal streaming tokenizer: calls onOpen(name, attrs, depth, selfClosing) and onClose(name, depth).
function walkXml(xml, onOpen, onClose) {
	const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=\/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
	let m, depth = 0;
	while ((m = re.exec(xml))) {
		if (m[2] === undefined) continue;
		if (m[1]) { depth--; if (onClose) onClose(m[2], depth); continue; }
		const self = m[4] === '/';
		if (onOpen) onOpen(m[2], parseAttrs(m[3] || ''), depth, self);
		if (!self) depth++;
		else if (onClose) onClose(m[2], depth);
	}
}

// ---------- TSV ----------
function splitTsv(lines) { return lines.filter(l => l.length).map(l => l.split('\t')); }

// ---------- zip listing (central directory only, nothing is extracted) ----------
function listZip(file) {
	const b = fs.readFileSync(file);
	let eocd = -1;
	for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
	if (eocd < 0) throw new Error('not a zip: ' + file);
	const count = b.readUInt16LE(eocd + 10);
	let p = b.readUInt32LE(eocd + 16);
	const names = [];
	for (let i = 0; i < count; i++) {
		if (b.readUInt32LE(p) !== 0x02014b50) break;
		const n = b.readUInt16LE(p + 28), x = b.readUInt16LE(p + 30), c = b.readUInt16LE(p + 32);
		names.push(b.slice(p + 46, p + 46 + n).toString('utf8'));
		p += 46 + n + x + c;
	}
	return names;
}

// ---------- client text references ----------
// Client creature names may contain {@Creature:zone#template} and {@Rgn:id$$fallback}.
function makeResolver(creatureRaw, regionNames) {
	const resolve = (v, depth = 0) => {
		if (v == null) return '';
		v = String(v);
		if (depth > 4) return v;
		return v
			.replace(/\{@Creature:(\d+)#(\d+)(?:\$\$([^}]*))?\}/g, (_, z, i, fb) => {
				const r = creatureRaw[z + ',' + i];
				return r != null ? resolve(r, depth + 1) : (fb || '');
			})
			.replace(/\{@Rgn:(\d+)(?:\$\$([^}]*))?\}/g, (_, id, fb) => {
				const r = regionNames[id];
				return r != null && r !== '' ? resolve(r, depth + 1) : (fb || '');
			});
	};
	return resolve;
}

// ---------- Shinra enums (Tera.Core HotDot) ----------
const TYPES = { Unknown: 0, MaxHP: 1, MaxMP: 2, Power: 3, Endurance: 4, MovSpd: 5, Crit: 6, CritResist: 7, ImpactEffective: 8, Ballance: 9, WeakResist: 14, DotResist: 15, StunResist: 16, AllResist: 18, CritPower: 19, CritPower1: 36, Aggro: 20, NoMPDecay: 21, Attack: 22, XPBoost: 23, ASpd: 24, MovSpdInCombat: 25, CraftTime: 26, OutOfCombatMovSpd: 27, HPDrain: 28, Stamina: 30, Gathering: 31, RidingSpeed: 34, GatheringTime: 35, HPChange: 51, MPChange: 52, RageChange: 53, KnockDownChance: 103, DefPotion: 104, IncreasedHeal: 105, PVPDef: 108, Reflect: 110, RestoreHpOnHit: 151, AtkPotion: 162, DamageAura: 163, CritChance: 167, PVPAtk: 168, ChangeBody: 192, BigHead: 193, NoHeal: 202, Noctenium: 203, StaminaDecay: 207, CDR: 208, Block: 210, Stun: 211, Stun1: 61, Chaos: 213, AllowAggro: 216, HPLoss: 221, DelayedEffect: 223, BuffNearbyParty: 226, Absorb: 227, AbsorbToMP: 228, Resurrect: 229, ReducedMPCost: 230, Mark: 231, Fear: 232, ShareDamageWithNearbyTank: 233, ResistNegative: 234, SkillCastSpeed: 235, CastSpeed: 236, CrystalBind: 237, Drunk1: 241, Drunk: 244, Immune: 245, StunKnockDown: 246, StackCounter: 248, CCrystalBind: 249, Visibility: 254, DropUp: 255, StaminaRegen: 258, Range: 259, HPChange2: 260, ReloadingSkill: 261, Rage: 280, SuperArmor: 283, StatusImmune: 287, StaggerImmune: 288, EnchantChance: 291, ForceCrit: 316, Charm: 65535 };
// Shinra's own data also uses "Plague" for effect type 64 (not in the enum; parsed as Unknown either way).
const EXTRA_TYPE_NAMES = { Plague: 64 };
const TYPE_NAME = {};
for (const [k, v] of Object.entries(TYPES)) if (TYPE_NAME[v] === undefined) TYPE_NAME[v] = k;
for (const [k, v] of Object.entries(EXTRA_TYPE_NAMES)) TYPE_NAME[v] = k;
const METHODS = { swch: 0, seta: 1, abs: 2, perc: 3, setp: 4 };
const METHOD_NAME = Object.fromEntries(Object.entries(METHODS).map(([k, v]) => [v, k]));
const ABTYPE_NAME = { 1: 'Debuff', 2: 'DOT', 3: 'Stun', 4: 'Buff' };

const typeNum = s => (TYPES[s] !== undefined ? TYPES[s] : EXTRA_TYPE_NAMES[s] !== undefined ? EXTRA_TYPE_NAMES[s] : /^-?\d+$/.test(s) ? +s : NaN);
const methodNum = s => (METHODS[s] !== undefined ? METHODS[s] : /^-?\d+$/.test(s) ? +s : NaN);
const typeStr = n => (TYPE_NAME[n] !== undefined ? TYPE_NAME[n] : String(n));
const methodStr = n => (METHOD_NAME[n] !== undefined ? METHOD_NAME[n] : String(n));
const abTypeStr = n => (ABTYPE_NAME[n] !== undefined ? ABTYPE_NAME[n] : String(n));

// Number formatting for the TSV amount column (invariant culture, shortest form).
const numStr = v => { const n = Number(v); return Number.isFinite(n) ? String(n) : String(v); };

// ---------- misc ----------
const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const apos = s => norm(s).replace(/[‘’]/g, "'");
const ROMAN = /\s+(?:I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII|XIII|XIV|XV|XVI|XVII|XVIII|XIX|XX)$/;
const stripRank = s => norm(s).replace(ROMAN, '');
const isTrue = v => String(v).toLowerCase() === 'true';


// ---------- hotdot naming rules (shared by build.js and check.js) ----------
const BRANDING = /Menma|MT Dream|Dream Club|Dream Time/i; // other servers' names left in Shinra's data
// client names that are internal markers, not text a player sees
const DEV_NAME = /\bBTS\b|not used|not supposed|\babnormality\b|^\[test\]|^test|_|if shown|^x \(/i;
const CLASS_BY_RANGE = ['Warrior', 'Lancer', 'Slayer', 'Berserker', 'Sorcerer', 'Archer', 'Elementalist', 'Priest'];
const CLASS_BY_ID = ['Soulless', 'Engineer', 'Fighter', 'Assassin', 'Glaiver'];
// class of a player-skill abnormality id (100000-899999 by class, 10151000-10155999 for the newer classes)
function classOf(id) {
	if (id >= 100000 && id < 900000 && id % 100000 < 20000) return CLASS_BY_RANGE[Math.floor(id / 100000) - 1];
	if (id >= 10151000 && id < 10156000) return CLASS_BY_ID[Math.floor(id / 1000) - 10151];
	return null;
}
function classSkillNames(userSkills) {
	const o = {};
	for (const s of userSkills) { if (!s.name) continue; (o[s.cls] = o[s.cls] || new Set()).add(apos(stripRank(s.name))); }
	return o;
}
// Which name to use for an abnormality: Shinra's own naming conventions are kept
// (glyph names, rank/suffix/context, effects named after the class skill, labels of hidden effects).
// HOTDOT_NAMES=client switches the last two off and uses the client's name instead.
function pickHotdotName(id, sh, cl, shown, skillNames) {
	const allClient = process.env.HOTDOT_NAMES === 'client';
	if (!cl || norm(sh) === norm(cl)) return [sh, 'same'];
	if (BRANDING.test(sh)) return [cl, 'branding'];
	if (apos(sh) === apos(cl)) return [sh, 'keep: apostrophe only'];
	if (DEV_NAME.test(cl)) return [sh, 'keep: client name is an internal marker'];
	if (/\bGlyph\b/.test(cl)) return [sh, 'keep: Shinra glyph name'];
	if (apos(sh).includes(apos(cl))) return [sh, 'keep: Shinra rank/suffix/context'];
	if (apos(cl).includes(apos(sh))) return [cl, 'client: more specific'];
	if (allClient) return [cl, 'client: different name'];
	const cls = classOf(+id);
	if (cls && skillNames[cls] && skillNames[cls].has(apos(stripRank(sh)))) return [sh, 'keep: Shinra names the effect after the class skill'];
	if (!shown) return [sh, 'keep: hidden in game (isShow False), Shinra label kept'];
	return [cl, 'client: different name'];
}

module.exports = {
	fs, path, config, readText, joinText, writeIfChanged, shinra, outOrShinra,
	saveCache, loadCache, decodeXml, escapeAttr, parseAttrs, walkXml, splitTsv, listZip, makeResolver,
	BRANDING, DEV_NAME, classOf, classSkillNames, pickHotdotName, TYPES, typeNum, methodNum, typeStr, methodStr, abTypeStr, numStr, norm, apos, stripRank, isTrue,
};
