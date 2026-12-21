"use strict";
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
  node FindScan "main-topBar-searchBar"
  node FindScan "main-topBar-searchBar" --dir ./build
  node FindScan "x-toggle-wrapper" --dir ~/Downloads/Spotify.zip
  node FindScan "my-new-name" --hash AbCdEf0123456789xyZ_ --dir ./build
  node FindScan --near "global-nav-bar" --dir ./build`;

const esc = s => s.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
const HASH_RE = /^(?=.*[A-Z])(?=.*[a-z])(?=.*[\d_])\w{16,20}$/;
const isHash = s => HASH_RE.test(s);
const HASH_WILD = "\\w{16,20}";
const CAPTURE = `(?<cls>${HASH_WILD})`;
const WILDCARD_PIECES = new Set(["[\\w$]+", HASH_WILD, "\\d+", "\\s+"]);
const KEEP_SHORT = new Set(["if", "in", "of", "do"]);
const GENERIC = new Set(["className", "children", "onClick", "onChange", "onFocus", "onBlur", "function", "return", "undefined"]);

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
const START_URL = process.env.SPOTIFY_URL || "https://open.spotify.com/";
const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const CONCURRENCY = 8;
const MAX_FILES = 2000;

async function fetchText(url) {
    const res = await fetch(url, {
        headers: {
            "user-agent": USER_AGENT,
            accept: "*/*"
        },
        redirect: "follow"
    });

    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return res.text();
}

function urlToRelative(url) {
    const u = new URL(url);
    let p = u.pathname.replace(/^\/+/, "");

    if (!p || p.endsWith("/")) p += "index.html";

    return `${u.hostname}/${p}`.replace(/[<>:"|?*]/g, "_");
}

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

    for (const m of source.matchAll(/(?:src|href)\s*=\s*["']([^"']+\.(?:m?js|css)[^"']*)["']/gi)) {
        add(m[1], baseUrl);
    }

    for (const m of source.matchAll(/["'`]((?:https?:)?\/\/[^"'`\s\\]+?\.(?:m?js|css))["'`]/g)) {
        add(m[1], baseUrl);
    }

    for (const m of source.matchAll(/["'`]((?:[\w~.-]+\/)*[\w~.-]+\.[0-9a-f]{6,}\.(?:m?js|css))["'`]/g)) {
        add(m[1], buildBase || baseUrl);
    }

    return found;
}

function* flatMaps(text) {
    const re = /\{((?:(?:[\w$]+|"[^"]*"):"[^"]*",?)+)\}/g;

    for (const m of text.matchAll(re)) {
        const map = {};

        for (const e of m[1].matchAll(/(?:([\w$]+)|"([^"]*)"):"([^"]*)"/g)) {
            map[e[1] ?? e[2]] = e[3];
        }

        yield map;
    }
}

function discoverLazyChunks(files, buildBase, wanted) {
    const HEX = /^[0-9a-f]{6,}$/;
    const nameMap = {};
    const hashMaps = [];

    for (const f of files) {
        for (const map of flatMaps(f.text)) {
            const keys = Object.keys(map);
            const vals = Object.values(map);

            if (vals.every(v => HEX.test(v))) {
                hashMaps.push(map);
            } else if (
                keys.every(k => /^\d+$/.test(k)) &&
                vals.every(v => /^[\w~.-]+$/.test(v))
            ) {
                Object.assign(nameMap, map);
            }
        }
    }

    const urls = new Set();

    for (const map of hashMaps) {
        for (const [key, hash] of Object.entries(map)) {
            const name = nameMap[key] ?? key;

            if (!wanted.test(name)) continue;

            for (const ext of ["js", "css"]) {
                urls.add(`${buildBase}${name}.${hash}.${ext}`);
            }
        }
    }

    return urls;
}

async function downloadWebPlayer(destDir) {
    const files = new Map();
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

        if (m) {
            buildBase = m[1];
            break;
        }
    }

    if (!buildBase) {
        for (const u of queue) {
            const m = u.match(/^(.*\/cdn\/build\/web-player\/)/);

            if (m) {
                buildBase = m[1];
                break;
            }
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
                    if (!/^(403|404)/.test(e.message)) {
                        console.error(`  skip ${url} (${e.message})`);
                    }

                    return null;
                }
            }));

            for (const r of results) {
                if (!r) continue;

                save(r.url, r.text);

                for (const next of extractUrls(r.text, r.url, buildBase)) {
                    if (!seen.has(next)) queue.push(next);
                }
            }
        }
    }

    await drain();

    if (buildBase) {
        const LAZY = (process.env.SPOTIFY_LAZY || "*")
            .split(",")
            .map(x => x.trim())
            .filter(Boolean);

        const wanted = LAZY.includes("*")
            ? /./
            : new RegExp(LAZY.map(esc).join("|"));

        for (let pass = 0; pass < 3; pass++) {
            const candidates = [
                ...discoverLazyChunks([...files.values()], buildBase, wanted)
            ].filter(u => !seen.has(u));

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
            execFileSync("unzip", ["-q", "-o", input, "-d", root], {
                stdio: "ignore"
            });
        } catch {
            execFileSync("tar", ["-xf", input, "-C", root], {
                stdio: "ignore"
            });
        }
    } else if (
        !input ||
        !fs.existsSync(input) ||
        !fs.statSync(input).isDirectory()
    ) {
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
            text: fs.readFileSync(p, "utf8")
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

        for (;;) {
            const i = f.text.indexOf(hash, from);
            if (i < 0) break;

            from = i + hash.length;

            if (
                /\w/.test(f.text[i - 1] || "") ||
                /\w/.test(f.text[i + hash.length] || "")
            ) {
                continue;
            }

            out.push({ file: f, index: i });

            if (out.length >= cap) return out;
        }
    }

    return out;
}


const MAP_RE = /\{((?:[\w$]+:"\w{16,20}",?)+)\}/g;

const parseMap = body =>
    [...body.matchAll(/([\w$]+):"(\w{16,20})"/g)]
        .map(m => [m[1], m[2]]);

function mapAt(text, index) {
    const a = text.lastIndexOf("{", index);
    const b = text.indexOf("}", index);

    if (a < 0 || b < 0) return null;

    const m = /^\{((?:[\w$]+:"\w{16,20}",?)+)\}$/.exec(
        text.slice(a, b + 1)
    );

    return m ? parseMap(m[1]) : null;
}

function allMaps(files) {
    const out = [];

    for (const f of files.filter(f => f.type === "js")) {
        for (const m of f.text.matchAll(MAP_RE)) {
            out.push({
                file: f,
                index: m.index,
                entries: parseMap(m[1])
            });
        }
    }

    return out;
}

const mapsWithKeys = (maps, keys) =>
    maps.filter(m =>
        keys.every(k => m.entries.some(e => e[0] === k))
    );

function tryMapSignature(files, occ, target) {
    const entries = mapAt(occ.file.text, occ.index);

    if (!entries || entries.length < 2) return null;

    const keys = entries.map(e => e[0]);
    const hit = entries.find(e => e[1] === target);

    if (!hit) return null;

    const matches = mapsWithKeys(allMaps(files), keys);

    const values = new Set(
        matches.map(m =>
            m.entries.find(e => e[0] === hit[0])[1]
        )
    );

    if (
        matches.length !== 1 &&
        !(values.size === 1 && values.has(target))
    ) {
        return null;
    }

    return {
        kind: "map",
        type: "js",
        map: {
            keys,
            key: hit[0]
        },
        matches: matches.length,
        where: `${occ.file.relative} @${occ.index} (export map, ${keys.length} keys)`
    };
}


const TOKEN_RE = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[A-Za-z_$][\w$]*|\d+|\s+|[\s\S]/g;

function tokenize(text, occIndex) {
    const end = Math.min(text.length, occIndex + 4000);

    for (
        let start = Math.max(0, occIndex - 4000), tries = 0;
        tries < 60;
        start++, tries++
    ) {
        TOKEN_RE.lastIndex = start;

        const tokens = [];
        let target = -1;

        for (;;) {
            const m = TOKEN_RE.exec(text);

            if (!m || m.index >= end) break;

            const tok = {
                s: m[0],
                at: m.index
            };

            if (m.index === occIndex || m.index === occIndex - 1) {
                const inner = /^["'`]/.test(m[0])
                    ? m[0].slice(1, -1)
                    : m[0];

                if (text.startsWith(inner, occIndex)) {
                    target = tokens.length;
                }
            }

            tokens.push(tok);
        }

        if (target >= 0) return { tokens, target };
    }

    return null;
}

function nonSpaceNeighbour(tokens, k, dir) {
    for (
        let j = k + dir;
        j >= 0 && j < tokens.length;
        j += dir
    ) {
        if (!/^\s+$/.test(tokens[j].s)) {
            return tokens[j].s[0];
        }
    }

    return "";
}

function pieceFor(tokens, k, target) {
    const s = tokens[k].s;
    const quoted = /^["'`]/.test(s);

    if (k === target) {
        return quoted
            ? `${esc(s[0])}${CAPTURE}${esc(s[0])}`
            : CAPTURE;
    }

    if (quoted) {
        return isHash(s.slice(1, -1))
            ? `${esc(s[0])}${HASH_WILD}${esc(s[0])}`
            : esc(s);
    }

    if (/^[A-Za-z_$]/.test(s)) {
        if (isHash(s)) return HASH_WILD;

        const prev = nonSpaceNeighbour(tokens, k, -1);
        const next = nonSpaceNeighbour(tokens, k, 1);

        if (next === ":" && (prev === "{" || prev === ",")) {
            return esc(s);
        }

        if (s.length <= 2 && !KEEP_SHORT.has(s)) {
            return "[\\w$]+";
        }

        return esc(s);
    }

    if (/^\d{4,}$/.test(s)) return "\\d+";
    if (/^\s+$/.test(s)) return "\\s+";

    return esc(s);
}

function countMatches(files, re, target, type, limit = 1000) {
    let matches = 0;
    let wrongCaptures = 0;
    let missingCaptures = 0;
    const examples = [];

    for (const f of files) {
        if (f.type !== type) continue;

        const test = new RegExp(
            re.source,
            re.flags.replace(/[gy]/g, "") + "g"
        );

        for (const m of f.text.matchAll(test)) {
            matches++;

            const captured = m.groups?.cls;

            if (!captured) {
                missingCaptures++;

                if (examples.length < 5) {
                    examples.push({
                        file: f.relative,
                        index: m.index,
                        captured: "(no cls capture)"
                    });
                }
            } else if (captured !== target) {
                wrongCaptures++;

                if (examples.length < 5) {
                    examples.push({
                        file: f.relative,
                        index: m.index,
                        captured
                    });
                }
            }

            if (matches >= limit) {
                return {
                    n: matches,
                    ok: false,
                    wrongCaptures,
                    missingCaptures,
                    examples,
                    reason: `Match limit (${limit}) exceeded`
                };
            }
        }
    }

    return {
        n: matches,
        ok: matches > 0 && wrongCaptures === 0 && missingCaptures === 0,
        wrongCaptures,
        missingCaptures,
        examples,
        reason: !matches
            ? "No matches"
            : wrongCaptures
                ? `${wrongCaptures} matches captured a different hash`
                : missingCaptures
                    ? `${missingCaptures} matches had no class capture`
                    : "All matches captured the requested hash"
    };
}

function tryJsSignature(files, occ, target, maxTokens) {
    const tk = tokenize(occ.file.text, occ.index);
    if (!tk) return null;

    const { tokens, target: t } = tk;
    const pieces = tokens.map((_, k) => pieceFor(tokens, k, t));

    const widths = [
        0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16,
        20, 24, 28, 32, 36, 40, 44, 48, 54, 60
    ].filter(w => w <= maxTokens);

    const build = (L, R) => {
        const a = t - L;
        const b = t + R;

        if (a < 0 || b >= tokens.length) return null;

        const first = pieces[a];
        const last = pieces[b];

        if (a !== t && WILDCARD_PIECES.has(first)) return null;
        if (b !== t && WILDCARD_PIECES.has(last)) return null;

        if (/^\s+$/.test(tokens[a].s) || /^\s+$/.test(tokens[b].s)) {
            return null;
        }

        let anchored = false;

        for (let k = a; k <= b; k++) {
            if (k !== t && isAnchorToken(tokens[k].s)) {
                anchored = true;
            }
        }

        return {
            src: pieces.slice(a, b + 1).join(""),
            anchored
        };
    };

    const widest = build(
        widths[widths.length - 1],
        widths[widths.length - 1]
    );

    if (
        widest &&
        !countMatches(
            files,
            new RegExp(widest.src, "g"),
            target,
            "js"
        ).ok
    ) {
        return null;
    }

    const combos = [];

    for (const L of widths) {
        for (const R of widths) {
            combos.push([L, R]);
        }
    }

    combos.sort((x, y) =>
        x[0] + x[1] - (y[0] + y[1]) ||
        x[0] - y[0]
    );

    const started = Date.now();

    for (const needAnchor of [true, false]) {
        for (const [L, R] of combos) {
            if (Date.now() - started > 60000) return null;

            const built = build(L, R);

            if (!built || (needAnchor && !built.anchored)) {
                continue;
            }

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
                    where:
                        `${occ.file.relative} @${occ.index} ` +
                        `(js, ${L + R + 1} tokens` +
                        `${built.anchored ? "" : ", NO semantic anchor - fragile"})`
                };
            }
        }
    }

    return null;
}


function trySignatureCss(files, occ, target) {
    const text = occ.file.text;

    const selStart = Math.max(
        text.lastIndexOf("}", occ.index),
        text.lastIndexOf("{", occ.index)
    ) + 1;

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

            return isHash(cls)
                ? `\\.${HASH_WILD}`
                : esc(part);
        })
        .join("");

    if (!named) return null;

    const decls = text.slice(selEnd + 1, bodyEnd).split(";");

    for (let k = 0; k <= decls.length; k++) {
        const prefix = decls.slice(0, k).join(";");

        const tail = k === decls.length
            ? "\\}"
            : k === 0
                ? ""
                : "[;}]";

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
                where: `${occ.file.relative} @${occ.index} (css rule, ${k} declarations)`
            };
        }
    }

    return null;
}


function analyse(files, target, maxTokens) {
    const occs = findOccurrences(files, target);

    if (!occs.length) return null;

    // 1. An export map is the most stable anchor.
    for (const o of occs.filter(o => o.file.type === "js")) {
        const r = tryMapSignature(files, o, target);
        if (r) return r;
    }

    // 2. Otherwise the shortest unique regex, over JS and CSS occurrences.
    let best = null;

    for (const o of occs) {
        const r = o.file.type === "css"
            ? trySignatureCss(files, o, target)
            : tryJsSignature(files, o, target, maxTokens);

        if (r && (!best || r.tokens < best.tokens)) {
            best = r;
        }
    }

    return best;
}

// Rank candidates by evidence strength. Scores are heuristic, not proof.
function rankCandidate(files, hash, sig) {
    if (!sig) {
        return {
            hash,
            sig: null,
            score: -Infinity,
            reasons: ["No unique signature"]
        };
    }

    let score = 0;
    const reasons = [];

    if (sig.kind === "map") {
        score += 150;
        reasons.push("CSS-module export-map key match (+150)");
    } else if (sig.kind === "re" && sig.type === "js") {
        if (sig.anchored) {
            score += 35;
            reasons.push("Semantic JS anchor (+35)");
        } else {
            score += 10;
            reasons.push("Unanchored JS signature (+10)");
        }
    } else if (sig.kind === "re" && sig.type === "css") {
        score += 30;
        reasons.push("CSS selector signature (+30)");
    }

    const occurrenceCount = findOccurrences(files, hash).length;

    if (occurrenceCount === 1) {
        score += 10;
        reasons.push("Single occurrence in build (+10)");
    } else if (occurrenceCount > 1) {
        score -= 5;
        reasons.push(`Multiple occurrences in build (${occurrenceCount}, -5)`);
    }

    return {
        hash,
        sig,
        score,
        reasons,
        occurrenceCount
    };
}

// Independently verify the finished signature against the complete build.
function verifySignature(files, hash, sig) {
    if (!sig) {
        return {
            ok: false,
            matches: 0,
            reason: "No signature was generated"
        };
    }

    if (sig.kind === "map") {
        const maps = allMaps(files).filter(map =>
            sig.map.keys.every(key =>
                map.entries.some(entry => entry[0] === key)
            )
        );

        const values = maps
            .map(map =>
                map.entries.find(entry => entry[0] === sig.map.key)?.[1]
            )
            .filter(value => value !== undefined);

        const wrong = values.filter(value => value !== hash);

        return {
            ok: values.length > 0 && wrong.length === 0,
            matches: values.length,
            wrongCaptures: wrong.length,
            reason: values.length === 0
                ? "No export maps matched the generated key signature"
                : wrong.length
                    ? `${wrong.length} matching export map(s) resolve to a different hash`
                    : "Every matching export map resolves to the requested hash"
        };
    }

    const result = countMatches(files, sig.re, hash, sig.type, Infinity);

    return {
        ok: result.ok,
        matches: result.n,
        wrongCaptures: result.wrongCaptures,
        missingCaptures: result.missingCaptures,
        examples: result.examples,
        reason: result.reason
    };
}
// Resolve equal heuristic scores using actual signature strength, not array order.
function compareCandidates(a, b) {
    const quality = candidate => [
        candidate.sig.kind === "map" ? 1 : 0,
        candidate.sig.anchored ? 1 : 0,
        -candidate.sig.matches,
        candidate.occurrenceCount === 1 ? 1 : 0,
        -(candidate.sig.tokens ?? 0)
    ];

    if (a.score !== b.score) return b.score - a.score;

    const qa = quality(a);
    const qb = quality(b);

    for (let i = 0; i < qa.length; i++) {
        if (qa[i] !== qb[i]) return qb[i] - qa[i];
    }

    return 0;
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
        .map(c => ({
            ...c,
            overlap: siblingKeys.filter(k =>
                c.entries.some(e => e[0] === k)
            ).length
        }))
        .filter(c => c.overlap >= Math.min(3, siblingKeys.length))
        .sort((a, b) => b.overlap - a.overlap);

    if (!candidates.length) return null;

    const top = candidates.filter(c =>
        c.overlap === candidates[0].overlap
    );

    const hashes = new Set(
        top.map(c => c.entries.find(e => e[0] === key)[1])
    );

    if (hashes.size !== 1) return null;

    return {
        hash: [...hashes][0],
        siblingKeys,
        overlap: candidates[0].overlap
    };
}

function nearLiteral(files, literal) {
    let shown = 0;

    for (const f of files.filter(f => f.type === "js")) {
        let from = 0;

        for (; shown < 8;) {
            const i = f.text.indexOf(literal, from);

            if (i < 0) break;

            from = i + literal.length;

            const win = f.text.slice(
                Math.max(0, i - 600),
                i + 900
            );

            const hashes = [
                ...win.matchAll(/["'`]?(\w{16,20})["'`]?/g)
            ]
                .map(m => m[1])
                .filter(isHash);

            console.log(`\n${f.relative} @${i}`);
            console.log("  " + win.slice(500, 800).replace(/\s+/g, " "));
            console.log(
                "  hashed classes nearby (in order): " +
                ([...new Set(hashes)].join(", ") || "(none)")
            );

            shown++;
        }
    }

    if (!shown) {
        console.log(`"${literal}" not found in any js file.`);
    }

    console.log(
        '\nPick the hash you mean, then:  node FindScan "<name>" --hash <hash> --dir <build>'
    );
}

function formatRule(name, sig) {
    const lines = [
        "{",
        `    name: ${JSON.stringify(name)},`
    ];

    if (sig.kind === "map") {
        lines.push(
            `    map: { keys: ${JSON.stringify(sig.map.keys)}, key: ${JSON.stringify(sig.map.key)} },`
        );
    } else {
        lines.push(`    type: ${JSON.stringify(sig.type)},`);
        lines.push(
            `    re: ${sig.re.toString().replace(/\/g$/, "/")},`
        );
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
        if (!files.length) {
            throw new Error(`No .js/.css files found in ${dir}`);
        }

        if (args.flags.near) {
            nearLiteral(files, args.flags.near);
            return;
        }

        const name = args._[0];
        const maxTokens = Number(args.flags["max-tokens"]) || 60;

        const mappings = loadMappings(
            args.flags.mappings ||
            path.join(__dirname, "..", "mappings.yaml")
        );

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

                const close = Object.keys(mappings)
                    .filter(n => n.toLowerCase().includes(lower))
                    .slice(0, 15);

                console.error(
                    `"${name}" is not in the mappings.` +
                    (close.length
                        ? ` Did you mean:\n  ${close.join("\n  ")}`
                        : "")
                );

                console.error(
                    "For a new name pass the class with --hash <class>."
                );

                cleanup();
                process.exit(1);
            }

            targets = known.filter(h =>
                findOccurrences(files, h, 1).length
            );

            if (targets.length) {
                note = `${targets.length} of ${known.length} known hashes exist in this build`;
            } else {
                const sib = resolveBySiblings(files, name, mappings);

                if (sib) {
                    targets = [sib.hash];

                    note =
                        `none of the ${known.length} known hashes exist in this build; resolved from the ` +
                        `module's key set (${sib.overlap}/${sib.siblingKeys.length} sibling keys matched)`;
                } else {
                    console.error(
                        `None of the ${known.length} known hashes for "${name}" exist in this build.`
                    );

                    console.error(
                        'Find the new one with --near "<nearby literal>" and re-run with --hash <class>.'
                    );

                    cleanup();
                    process.exit(2);
                }
            }
        }

        const evaluated = targets.map(hash => {
            const candidate = rankCandidate(
                files,
                hash,
                analyse(files, hash, maxTokens)
            );

            candidate.verification = verifySignature(
                files,
                hash,
                candidate.sig
            );

            return candidate;
        });

        const ranked = evaluated
            .filter(candidate =>
                candidate.sig &&
                Number.isFinite(candidate.score) &&
                candidate.verification.ok
            )
            .sort(compareCandidates);

        const rejected = evaluated
            .filter(candidate => !candidate.verification.ok)
            .map(candidate => ({
                hash: candidate.hash,
                verification: candidate.verification
            }));

        const MIN_SCORE = 10;
        const top = ranked[0] || null;

        const tiedForTop =
            !!top &&
            ranked.length > 1 &&
            compareCandidates(top, ranked[1]) === 0;

        const selected =
            top &&
            (args.flags.hash || top.score >= MIN_SCORE) &&
            !tiedForTop
                ? top
                : null;

        results.push(
            ...(selected
                ? [{ hash: selected.hash, sig: selected.sig }]
                : [])
        );

        if (args.flags.json) {
            console.log(JSON.stringify({
                name,
                note,

                selected: selected ? {
                    hash: selected.hash,
                    score: selected.score,
                    reasons: selected.reasons,

                    signature: selected.sig.kind === "map"
                        ? {
                            kind: "map",
                            ...selected.sig.map
                        }
                        : {
                            kind: "re",
                            type: selected.sig.type,
                            re: selected.sig.re.source
                        },

                    matches: selected.verification.matches,
                    selfCheck: selected.verification
                } : null,

                ambiguous: tiedForTop,
                rejected,

                candidates: ranked.map(candidate => ({
                    hash: candidate.hash,
                    score: candidate.score,
                    reasons: candidate.reasons,
                    matches: candidate.verification.matches,
                    verification: candidate.verification.reason,
                    where: candidate.sig.where
                }))
            }, null, 2));

            if (!selected) process.exitCode = 3;
            return;
        }

        console.log(`# ${name}: ${note}`);

        if (!selected) {
            if (!ranked.length) {
                if (rejected.length) {
                    console.log("\nSelf-check rejected every candidate:");

                    for (const item of rejected) {
                        console.log(
                            `  ${item.hash}: ${item.verification.reason}`
                        );
                    }
                } else {
                    console.log(
                        "\nNo candidate produced a verifiable signature. Try increasing maxtokens (e.g: --max-tokens 500) or --near <literal>."
                    );
                }
            } else if (tiedForTop) {
                console.log(
                    "\nTop candidates have identical evidence after self-check; refusing to guess. Use --hash <class> to choose explicitly."
                );
            } else {
                console.log(
                    `\nBest candidate scored ${top.score}, below the minimum confidence score (${MIN_SCORE}); refusing to guess.`
                );
            }

            process.exitCode = 3;
            return;
        }
        // THE OUTPUT
        console.log(`\n// ${selected.hash}`);
        console.log(`// confidence: ${selected.score}`);
        console.log(`// found: ${selected.sig.where}`);

        console.log(
            `// verified: ${selected.verification.matches} match` +
            `${selected.verification.matches === 1 ? "" : "es"} in the whole build, all capture ${selected.hash}`
        );

        console.log(
            `// self-check: PASS - ${selected.verification.reason}` +
            `\n// Please check before publishing to the repo that it isn't "AMBIGUOUS" when scanning`
        );

        console.log(formatRule(name, selected.sig));
    } finally {
        cleanup();
    }
}

main().catch(err => {
    console.error(err.message || err);
    process.exit(1);
});