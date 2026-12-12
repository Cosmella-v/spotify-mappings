"use strict";
/*
 * FindScan.js - generate a sigscan rule
 *
 *   node FindScan "x-toggle-wrapper" --dir <build folder | build.zip>
 *
 * What it does
 *   1. Looks the name up in mappings.yaml and works out which of its known
 *      hashed class names still exists in the build you point it at.
 *   2. Builds the SHORTEST signature that matches only that spot:
 *        - map   : a CSS-module export map  {wrapper:"..",input:".."}  matched by
 *                  its key names (survives minifier renames and key re-ordering)
 *        - js    : a regex over the minified code around the class name
 *        - css   : a regex over the rule `.cls{decl;decl...`
 *   3. Verifies the signature against the whole build and prints a rule you can
 *      paste
 *
 * If none of the known hashes are in the build any more (Spotify rotated them):
 *   - x-<module>-<key> names are resolved from sibling names (same module key set)
 *   - otherwise use  --near "<stable literal>"  to list hashes next to a literal,
 *     then re-run with  --hash <newHash>.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

let YAML;
try {
    YAML = require("yaml");
} catch {
    console.error('Missing dependency "yaml". Run `npm install` in the repo root.');
    process.exit(1);
}

const USAGE = `Usage:
  node FindScan "<name>" [--dir <folder|.zip>] [options]

Options:
  --dir <path>        Folder (or .zip) holding the web player build. Default: $SPOTIFY_DIR.
                      If it is missing or doesn't exist, the build is downloaded from
                      $SPOTIFY_URL (default https://open.spotify.com/) 
  --save <folder>     Keep a downloaded build in <folder> so later runs can use --dir <folder>
  --hash <class>      Use this hashed class instead of looking <name> up in the mappings
  --near "<literal>"  List hashed classes that sit next to a literal string (to find a new hash)
  --mappings <file>   Mappings yaml (default: ../mappings.yaml)
  --max-tokens <n>    Widest context to try per side (default 60)
  --json              Machine readable output
  --help              This text

Examples:
  node FindScan "main-topBar-searchBar"                 # downloads the live web player
  node FindScan "main-topBar-searchBar" --dir ./build
  node FindScan "x-toggle-wrapper" --dir ~/Downloads/Spotify.zip
  node FindScan "my-new-name" --hash AbCdEf0123456789xyZ_ --dir ./build
  node FindScan --near "global-nav-bar" --dir ./build`;

// ----------------------------------------------------------------- helpers

const esc = s => s.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
const HASH_RE = /^(?=.*[A-Z])(?=.*[a-z])(?=.*[\d_])\w{16,20}$/; // random css-module class
const isHash = s => HASH_RE.test(s);
const HASH_WILD = "\\w{16,20}";
const CAPTURE = `(?<cls>${HASH_WILD})`;
const WILDCARD_PIECES = new Set(["[\\w$]+", HASH_WILD, "\\d+", "\\s+"]);
const KEEP_SHORT = new Set(["if", "in", "of", "do"]);
const GENERIC = new Set(["className", "children", "onClick", "onChange", "onFocus", "onBlur", "function", "return", "undefined"]);

// A literal that says what the code is about ("data-top-bar-search", "search", "global-nav-bar").
// Signatures that contain one keep working when unrelated code with the same shape appears.
function isAnchorToken(s) {
    if (/^["'`]/.test(s)) {
        const inner = s.slice(1, -1);
        return inner.length >= 4 && !isHash(inner);
    }
    return /^[A-Za-z_$][\w$]{7,}$/.test(s) && !GENERIC.has(s) && !isHash(s);
}

function parseArgs(argv) {
    const out = { _: [], flags: {} };
    const booleans = new Set(["json", "help"]);
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith("--")) {
            out._.push(a);
            continue;
        }
        const body = a.slice(2);
        const eq = body.indexOf("=");
        if (eq >= 0) out.flags[body.slice(0, eq)] = body.slice(eq + 1);
        else if (booleans.has(body)) out.flags[body] = true;
        else out.flags[body] = argv[++i];
    }
    return out;
}

function walk(dir, acc = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, acc);
        else if (/\.(m?js|css)$/i.test(e.name)) acc.push(full);
    }
    return acc;
}

// ------------------------------------------------- download (same method as Sigscan.js)

const START_URL = process.env.SPOTIFY_URL || "https://open.spotify.com/";
const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const CONCURRENCY = 8;
const MAX_FILES = 2000;

async function fetchText(url) {
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT, accept: "*/*" }, redirect: "follow" });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return res.text();
}

function urlToRelative(url) {
    const u = new URL(url);
    let p = u.pathname.replace(/^\/+/, "");
    if (!p || p.endsWith("/")) p += "index.html";
    return `${u.hostname}/${p}`.replace(/[<>:"|?*]/g, "_");
}

// Script URLs from the page and from the chunk files. Unlike Sigscan.js this also keeps
// stylesheets, because FindScan can build signatures from CSS rules too.
function extractUrls(source, baseUrl, buildBase) {
    const found = new Set();
    const add = (raw, base) => {
        try {
            const u = new URL(raw, base);
            if (!/^https?:$/.test(u.protocol)) return;
            if (!/\.(m?js|css)$/.test(u.pathname)) return;
            if (!/(^|\.)spotify(cdn)?\.com$|\.scdn\.co$/.test(u.hostname)) return;
            u.hash = "";
            found.add(u.href);
        } catch { }
    };
    for (const m of source.matchAll(/(?:src|href)\s*=\s*["']([^"']+\.(?:m?js|css)[^"']*)["']/gi)) add(m[1], baseUrl);
    for (const m of source.matchAll(/["'`]((?:https?:)?\/\/[^"'`\s\\]+?\.(?:m?js|css))["'`]/g)) add(m[1], baseUrl);
    for (const m of source.matchAll(/["'`]((?:[\w~.-]+\/)*[\w~.-]+\.[0-9a-f]{6,}\.(?:m?js|css))["'`]/g)) add(m[1], buildBase || baseUrl);
    return found;
}

function* flatMaps(text) {
    const re = /\{((?:(?:[\w$]+|"[^"]*"):"[^"]*",?)+)\}/g;
    for (const m of text.matchAll(re)) {
        const map = {};
        for (const e of m[1].matchAll(/(?:([\w$]+)|"([^"]*)"):"([^"]*)"/g)) map[e[1] ?? e[2]] = e[3];
        yield map;
    }
}

// Webpack-style lazy chunk maps, both layouts:
//   {"pip-mini-player":"1fadab3f"}   or   {1234:"pip-mini-player"} + {1234:"1fadab3f"}
function discoverLazyChunks(files, buildBase, wanted) {
    const HEX = /^[0-9a-f]{6,}$/;
    const nameMap = {};
    const hashMaps = [];
    for (const f of files) {
        for (const map of flatMaps(f.text)) {
            const keys = Object.keys(map);
            const vals = Object.values(map);
            if (vals.every(v => HEX.test(v))) hashMaps.push(map);
            else if (keys.every(k => /^\d+$/.test(k)) && vals.every(v => /^[\w~.-]+$/.test(v))) Object.assign(nameMap, map);
        }
    }
    const urls = new Set();
    for (const map of hashMaps) {
        for (const [key, hash] of Object.entries(map)) {
            const name = nameMap[key] ?? key;
            if (!wanted.test(name)) continue;
            for (const ext of ["js", "css"]) urls.add(`${buildBase}${name}.${hash}.${ext}`);
        }
    }
    return urls;
}

async function downloadWebPlayer(destDir) {
    const files = new Map(); // url -> { text }
    const seen = new Set();
    let buildBase = null;

    const save = (url, content) => {
        const full = path.join(destDir, urlToRelative(url));
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, "utf8");
        files.set(url, { text: content });
    };

    console.error(`No build folder given, downloading ${START_URL} ...`);
    const html = await fetchText(START_URL);
    save(START_URL, html);

    const fromHtml = [...extractUrls(html, START_URL, null)];
    const queue = [...fromHtml];

    for (const u of queue) {
        const m = u.match(/^(.*\/)web-player\.[0-9a-f]+\.js/);
        if (m) { buildBase = m[1]; break; }
    }
    if (!buildBase) {
        for (const u of queue) {
            const m = u.match(/^(.*\/cdn\/build\/web-player\/)/);
            if (m) { buildBase = m[1]; break; }
        }
    }
    console.error(`  build folder: ${buildBase || "(not found)"}`);

    async function drain() {
        while (queue.length && files.size < MAX_FILES) {
            const batch = queue.splice(0, CONCURRENCY).filter(u => !seen.has(u));
            batch.forEach(u => seen.add(u));
            const results = await Promise.all(batch.map(async url => {
                try {
                    return { url, text: await fetchText(url) };
                } catch (e) {
                    // 403/404 are expected for the js/css guesses of lazy chunks
                    if (!/^(403|404)/.test(e.message)) console.error(`  skip ${url} (${e.message})`);
                    return null;
                }
            }));
            for (const r of results) {
                if (!r) continue;
                save(r.url, r.text);
                for (const next of extractUrls(r.text, r.url, buildBase)) if (!seen.has(next)) queue.push(next);
            }
        }
    }
    await drain();

    if (buildBase) {
        const LAZY = (process.env.SPOTIFY_LAZY || "pip-mini-player,vendor~web-player").split(",").map(x => x.trim()).filter(Boolean);
        const wanted = new RegExp(LAZY.map(esc).join("|"));
        for (let pass = 0; pass < 3; pass++) { // new chunks can reference more chunks
            const candidates = [...discoverLazyChunks([...files.values()], buildBase, wanted)].filter(u => !seen.has(u));
            if (!candidates.length) break;
            queue.push(...candidates);
            await drain();
        }
    } else {
        console.error("  could not work out the build folder, skipping lazy chunks.");
    }
    console.error(`  downloaded ${files.size} files.`);
}

async function loadBuild(input, saveTo) {
    let root = input;
    let cleanup = () => { };
    const tmp = () => {
        const d = fs.mkdtempSync(path.join(os.tmpdir(), "findscan-"));
        cleanup = () => fs.rmSync(d, { recursive: true, force: true });
        return d;
    };

    if (input && /\.zip$/i.test(input) && fs.existsSync(input)) {
        root = tmp();
        try {
            execFileSync("unzip", ["-q", "-o", input, "-d", root], { stdio: "ignore" });
        } catch {
            // Windows 10+ ships bsdtar, which reads zips
            execFileSync("tar", ["-xf", input, "-C", root], { stdio: "ignore" });
        }
    } else if (!input || !fs.existsSync(input) || !fs.statSync(input).isDirectory()) {
        if (input) console.error(`"${input}" not found.`);
        if (saveTo) {
            root = path.resolve(saveTo);
            fs.mkdirSync(root, { recursive: true });
        } else {
            root = tmp();
        }
        await downloadWebPlayer(root);
        if (saveTo) console.error(`  saved to ${root}`);
    }

    const files = walk(root)
        .sort()
        .map(p => ({
            path: p,
            relative: path.relative(root, p).replace(/\\/g, "/"),
            type: /\.css$/i.test(p) ? "css" : "js",
            text: fs.readFileSync(p, "utf8"),
        }));
    return { files, cleanup };
}

function loadMappings(file) {
    const merged = {};
    const add = obj => {
        for (const [k, v] of Object.entries(obj || {})) {
            if (!Array.isArray(v)) continue;
            merged[k] = [...new Set([...(merged[k] || []), ...v])];
        }
    };
    if (file && fs.existsSync(file)) {
        add(YAML.parse(fs.readFileSync(file, "utf8")));
        return merged;
    }
    const dir = path.join(__dirname, "..", "Mappings");
    if (fs.existsSync(dir)) {
        for (const f of fs.readdirSync(dir).filter(f => /\.ya?ml$/.test(f))) {
            add(YAML.parse(fs.readFileSync(path.join(dir, f), "utf8")));
        }
    }
    return merged;
}

// All places a class name appears as a whole word.
function findOccurrences(files, hash, cap = 40) {
    const out = [];
    for (const f of files) {
        let from = 0;
        for (; ;) {
            const i = f.text.indexOf(hash, from);
            if (i < 0) break;
            from = i + hash.length;
            if (/\w/.test(f.text[i - 1] || "") || /\w/.test(f.text[i + hash.length] || "")) continue;
            out.push({ file: f, index: i });
            if (out.length >= cap) return out;
        }
    }
    return out;
}

// -------------------------------------------------------- export-map signatures

const MAP_RE = /\{((?:[\w$]+:"\w{16,20}",?)+)\}/g;
const parseMap = body => [...body.matchAll(/([\w$]+):"(\w{16,20})"/g)].map(m => [m[1], m[2]]);

function mapAt(text, index) {
    const a = text.lastIndexOf("{", index);
    const b = text.indexOf("}", index);
    if (a < 0 || b < 0) return null;
    const m = /^\{((?:[\w$]+:"\w{16,20}",?)+)\}$/.exec(text.slice(a, b + 1));
    return m ? parseMap(m[1]) : null;
}

function allMaps(files) {
    const out = [];
    for (const f of files.filter(f => f.type === "js")) {
        for (const m of f.text.matchAll(MAP_RE)) out.push({ file: f, index: m.index, entries: parseMap(m[1]) });
    }
    return out;
}

// Maps whose key set contains every one of `keys`.
const mapsWithKeys = (maps, keys) => maps.filter(m => keys.every(k => m.entries.some(e => e[0] === k)));

function tryMapSignature(files, occ, target) {
    const entries = mapAt(occ.file.text, occ.index);
    if (!entries || entries.length < 2) return null;
    const keys = entries.map(e => e[0]);
    const hit = entries.find(e => e[1] === target);
    if (!hit) return null;
    const matches = mapsWithKeys(allMaps(files), keys);
    const values = new Set(matches.map(m => m.entries.find(e => e[0] === hit[0])[1]));
    if (matches.length !== 1 && !(values.size === 1 && values.has(target))) return null;
    return {
        kind: "map",
        type: "js",
        map: { keys, key: hit[0] },
        matches: matches.length,
        where: `${occ.file.relative} @${occ.index} (export map, ${keys.length} keys)`,
    };
}

// ------------------------------------------------------------ JS regex signatures

const TOKEN_RE = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[A-Za-z_$][\w$]*|\d+|\s+|[\s\S]/g;

function tokenize(text, occIndex) {
    const end = Math.min(text.length, occIndex + 4000);
    for (let start = Math.max(0, occIndex - 4000), tries = 0; tries < 60; start++, tries++) {
        TOKEN_RE.lastIndex = start;
        const tokens = [];
        let target = -1;
        for (; ;) {
            const m = TOKEN_RE.exec(text);
            if (!m || m.index >= end) break;
            const tok = { s: m[0], at: m.index };
            if (m.index === occIndex || m.index === occIndex - 1) {
                const inner = /^["'`]/.test(m[0]) ? m[0].slice(1, -1) : m[0];
                if (text.startsWith(inner, occIndex)) target = tokens.length;
            }
            tokens.push(tok);
        }
        if (target >= 0) return { tokens, target };
    }
    return null;
}

function nonSpaceNeighbour(tokens, k, dir) {
    for (let j = k + dir; j >= 0 && j < tokens.length; j += dir) {
        if (!/^\s+$/.test(tokens[j].s)) return tokens[j].s[0];
    }
    return "";
}

function pieceFor(tokens, k, target) {
    const s = tokens[k].s;
    const quoted = /^["'`]/.test(s);
    if (k === target) {
        return quoted ? `${esc(s[0])}${CAPTURE}${esc(s[0])}` : CAPTURE;
    }
    if (quoted) {
        return isHash(s.slice(1, -1)) ? `${esc(s[0])}${HASH_WILD}${esc(s[0])}` : esc(s);
    }
    if (/^[A-Za-z_$]/.test(s)) {
        if (isHash(s)) return HASH_WILD;
        const prev = nonSpaceNeighbour(tokens, k, -1);
        const next = nonSpaceNeighbour(tokens, k, 1);
        if (next === ":" && (prev === "{" || prev === ",")) return esc(s); // object key: never minified
        if (s.length <= 2 && !KEEP_SHORT.has(s)) return "[\\w$]+"; // minified variable
        return esc(s);
    }
    if (/^\d{4,}$/.test(s)) return "\\d+"; // webpack module ids
    if (/^\s+$/.test(s)) return "\\s+";
    return esc(s);
}

function countMatches(files, re, target, type, limit = 20) {
    let n = 0;
    for (const f of files) {
        if (f.type !== type) continue;
        re.lastIndex = 0;
        for (const m of f.text.matchAll(re)) {
            if (m.groups.cls !== target) return { n: n + 1, ok: false };
            if (++n > limit) return { n, ok: false };
        }
    }
    return { n, ok: n > 0 };
}

function tryJsSignature(files, occ, target, maxTokens) {
    const tk = tokenize(occ.file.text, occ.index);
    if (!tk) return null;
    const { tokens, target: t } = tk;
    const pieces = tokens.map((_, k) => pieceFor(tokens, k, t));
    const widths = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60].filter(w => w <= maxTokens);

    const build = (L, R) => {
        const a = t - L;
        const b = t + R;
        if (a < 0 || b >= tokens.length) return null;
        const first = pieces[a];
        const last = pieces[b];
        // keep the pattern anchored on literal text at both ends so the regex stays fast
        if (a !== t && WILDCARD_PIECES.has(first)) return null;
        if (b !== t && WILDCARD_PIECES.has(last)) return null;
        if (/^\s+$/.test(tokens[a].s) || /^\s+$/.test(tokens[b].s)) return null;
        let anchored = false;
        for (let k = a; k <= b; k++) if (k !== t && isAnchorToken(tokens[k].s)) anchored = true;
        return { src: pieces.slice(a, b + 1).join(""), anchored };
    };

    const widest = build(widths[widths.length - 1], widths[widths.length - 1]);
    if (widest && !countMatches(files, new RegExp(widest.src, "g"), target, "js").ok) return null;

    const combos = [];
    for (const L of widths) for (const R of widths) combos.push([L, R]);
    combos.sort((x, y) => x[0] + x[1] - (y[0] + y[1]) || x[0] - y[0]);

    const started = Date.now();
    // pass 1: shortest signature that contains a meaningful literal; pass 2: shortest of any kind
    for (const needAnchor of [true, false]) {
        for (const [L, R] of combos) {
            if (Date.now() - started > 60000) return null;
            const built = build(L, R);
            if (!built || (needAnchor && !built.anchored)) continue;
            const re = new RegExp(built.src, "g");
            const res = countMatches(files, re, target, "js");
            if (res.ok) {
                return {
                    kind: "re",
                    type: "js",
                    re,
                    matches: res.n,
                    tokens: L + R + 1,
                    anchored: built.anchored,
                    where: `${occ.file.relative} @${occ.index} (js, ${L + R + 1} tokens${built.anchored ? "" : ", NO semantic anchor - fragile"})`,
                };
            }
        }
    }
    return null;
}

// ----------------------------------------------------------------- CSS signatures

function trySignatureCss(files, occ, target) {
    const text = occ.file.text;
    const selStart = Math.max(text.lastIndexOf("}", occ.index), text.lastIndexOf("{", occ.index)) + 1;
    const selEnd = text.indexOf("{", occ.index);
    const bodyEnd = text.indexOf("}", selEnd);
    if (selEnd < 0 || bodyEnd < 0) return null;

    const selector = text.slice(selStart, selEnd);
    let named = false;
    const selRe = selector
        .split(/(\.\w+)/)
        .map(part => {
            if (!part.startsWith(".")) return esc(part);
            const cls = part.slice(1);
            if (cls === target) {
                if (named) return "\\.\\k<cls>";
                named = true;
                return `\\.${CAPTURE}`;
            }
            return isHash(cls) ? `\\.${HASH_WILD}` : esc(part);
        })
        .join("");
    if (!named) return null;

    const decls = text.slice(selEnd + 1, bodyEnd).split(";");
    for (let k = 0; k <= decls.length; k++) {
        const prefix = decls.slice(0, k).join(";");
        const tail = k === decls.length ? "\\}" : k === 0 ? "" : "[;}]";
        const src = `${selRe}\\{${esc(prefix)}${tail}`;
        const re = new RegExp(src, "g");
        const res = countMatches(files, re, target, "css");
        if (res.ok) {
            return {
                kind: "re",
                type: "css",
                re,
                matches: res.n,
                tokens: k,
                where: `${occ.file.relative} @${occ.index} (css rule, ${k} declarations)`,
            };
        }
    }
    return null;
}

// ------------------------------------------------------------------- orchestration

function analyse(files, target, maxTokens) {
    const occs = findOccurrences(files, target);
    if (!occs.length) return null;

    // 1. an export map is the most stable anchor
    for (const o of occs.filter(o => o.file.type === "js")) {
        const r = tryMapSignature(files, o, target);
        if (r) return r;
    }
    // 2. otherwise the shortest unique regex, over js and css occurrences
    let best = null;
    for (const o of occs) {
        const r = o.file.type === "css" ? trySignatureCss(files, o, target) : tryJsSignature(files, o, target, maxTokens);
        if (r && (!best || r.tokens < best.tokens)) best = r;
    }
    return best;
}

// x-<module>-<key>: the keys of the module are the suffixes of its sibling names.
function resolveBySiblings(files, name, mappings) {
    const m = /^(x-[^-]+)-(.+)$/.exec(name);
    if (!m) return null;
    const [, prefix, key] = m;
    const siblingKeys = Object.keys(mappings)
        .filter(n => n.startsWith(prefix + "-"))
        .map(n => n.slice(prefix.length + 1));
    if (siblingKeys.length < 2) return null;
    const candidates = allMaps(files)
        .filter(c => c.entries.some(e => e[0] === key))
        .map(c => ({ ...c, overlap: siblingKeys.filter(k => c.entries.some(e => e[0] === k)).length }))
        .filter(c => c.overlap >= Math.min(3, siblingKeys.length))
        .sort((a, b) => b.overlap - a.overlap);
    if (!candidates.length) return null;
    const top = candidates.filter(c => c.overlap === candidates[0].overlap);
    const hashes = new Set(top.map(c => c.entries.find(e => e[0] === key)[1]));
    if (hashes.size !== 1) return null;
    return { hash: [...hashes][0], siblingKeys, overlap: candidates[0].overlap };
}

function nearLiteral(files, literal) {
    let shown = 0;
    for (const f of files.filter(f => f.type === "js")) {
        let from = 0;
        for (; shown < 8;) {
            const i = f.text.indexOf(literal, from);
            if (i < 0) break;
            from = i + literal.length;
            const win = f.text.slice(Math.max(0, i - 600), i + 900);
            const hashes = [...win.matchAll(/["'`]?(\w{16,20})["'`]?/g)].map(m => m[1]).filter(isHash);
            console.log(`\n${f.relative} @${i}`);
            console.log("  " + win.slice(500, 800).replace(/\s+/g, " "));
            console.log("  hashed classes nearby (in order): " + ([...new Set(hashes)].join(", ") || "(none)"));
            shown++;
        }
    }
    if (!shown) console.log(`"${literal}" not found in any js file.`);
    console.log('\nPick the hash you mean, then:  node FindScan "<name>" --hash <hash> --dir <build>');
}

function formatRule(name, sig) {
    const lines = ["{", `    name: ${JSON.stringify(name)},`];
    if (sig.kind === "map") {
        lines.push(`    map: { keys: ${JSON.stringify(sig.map.keys)}, key: ${JSON.stringify(sig.map.key)} },`);
    } else {
        lines.push(`    type: ${JSON.stringify(sig.type)},`);
        lines.push(`    re: ${sig.re.toString().replace(/\/g$/, "/")},`);
    }
    lines.push("},");
    return lines.join("\n");
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.flags.help) {
        console.log(USAGE);
        return;
    }
    const dir = args.flags.dir || process.env.SPOTIFY_DIR;
    if (!args._.length && !args.flags.near) {
        console.error(USAGE);
        process.exit(1);
    }

    const { files, cleanup } = await loadBuild(dir, args.flags.save);
    try {
        if (!files.length) throw new Error(`No .js/.css files found in ${dir}`);

        if (args.flags.near) {
            nearLiteral(files, args.flags.near);
            return;
        }

        const name = args._[0];
        const maxTokens = Number(args.flags["max-tokens"]) || 60;
        const mappings = loadMappings(args.flags.mappings || path.join(__dirname, "..", "mappings.yaml"));
        const results = [];
        let note = "";

        let targets = [];
        if (args.flags.hash) {
            targets = [args.flags.hash];
            note = "hash given with --hash";
        } else {
            const known = mappings[name];
            if (!known) {
                const lower = name.toLowerCase();
                const close = Object.keys(mappings).filter(n => n.toLowerCase().includes(lower)).slice(0, 15);
                console.error(`"${name}" is not in the mappings.` + (close.length ? ` Did you mean:\n  ${close.join("\n  ")}` : ""));
                console.error("For a new name pass the class with --hash <class>.");
                cleanup();
                process.exit(1);
            }
            targets = known.filter(h => findOccurrences(files, h, 1).length);
            if (targets.length) {
                note = `${targets.length} of ${known.length} known hashes exist in this build`;
            } else {
                const sib = resolveBySiblings(files, name, mappings);
                if (sib) {
                    targets = [sib.hash];
                    note = `none of the ${known.length} known hashes exist in this build; resolved from the ` +
                        `module's key set (${sib.overlap}/${sib.siblingKeys.length} sibling keys matched)`;
                } else {
                    console.error(`None of the ${known.length} known hashes for "${name}" exist in this build.`);
                    console.error('Find the new one with --near "<nearby literal>" and re-run with --hash <class>.');
                    cleanup();
                    process.exit(2);
                }
            }
        }

        for (const hash of targets) {
            const sig = analyse(files, hash, maxTokens);
            results.push({ hash, sig });
        }

        if (args.flags.json) {
            console.log(JSON.stringify(results.map(r => ({
                name, hash: r.hash,
                signature: r.sig && (r.sig.kind === "map"
                    ? { kind: "map", ...r.sig.map }
                    : { kind: "re", type: r.sig.type, re: r.sig.re.source }),
                matches: r.sig && r.sig.matches,
            })), null, 2));
            return;
        }

        console.log(`# ${name}: ${note}`);
        for (const { hash, sig } of results) {
            console.log(`\n// ${hash}`);
            if (!sig) {
                console.log("// no unique signature found (class not used in a way that can be anchored). Try --max-tokens 100.");
                continue;
            }
            console.log(`// found: ${sig.where}`);
            console.log(`// verified: ${sig.matches} match${sig.matches === 1 ? "" : "es"} in the whole build, all capture ${hash}`);
            console.log(formatRule(name, sig));
        }
        if (results.every(r => !r.sig)) process.exitCode = 3;
    } finally {
        cleanup();
    }
}

main().catch(err => {
    console.error(err.message || err);
    process.exit(1);
});