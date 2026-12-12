const fs = require("fs");

// Same contract as Patten/Miniplayer/miniplayer-Scan.js:
//   argv[2] = JSON of the output so far, argv[3] = manifest path
//   stdout  = JSON { "<hashedClass>": ["<name>", ...] }, logs go to stderr
const currentOutput = JSON.parse(process.argv[2] || "{}");
const manifestPath = process.argv[3] || process.env.SPOTIFY_MANIFEST;
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

const cache = new Map();
const read = f => {
    if (!cache.has(f.path)) cache.set(f.path, fs.readFileSync(f.path, "utf8"));
    return cache.get(f.path);
};
const filesOf = type =>
    manifest.files.filter(f => (type === "css" ? /\.css$/i : /\.m?js$/i).test(f.relative));

// ---------------------------------------------------------------------------
// Rules. Generate new ones with:  node FindScan "<name>" --dir <build>
//
//   map : the CSS-module export object { wrapper:"..", input:".." } is found by its
//         KEY NAMES, so minifier renames and key re-ordering don't matter.
//   re  : regex over the minified code, `cls` is the hashed class name.
// ---------------------------------------------------------------------------
const rules = [
    // Toggle switch (the module's keys are: wrapper, indicator, condensed, indicatorWrapper, input)
    {
        name: "x-toggle-indicator",
        map: { keys: ["wrapper", "indicator", "condensed", "indicatorWrapper", "input"], key: "indicator" },
    },
    {
        name: "x-toggle-indicatorWrapper",
        map: { keys: ["wrapper", "indicator", "condensed", "indicatorWrapper", "input"], key: "indicatorWrapper" },
    },
    {
        name: "x-toggle-input",
        map: { keys: ["wrapper", "indicator", "condensed", "indicatorWrapper", "input"], key: "input" },
    },
    {
        name: "x-toggle-wrapper",
        map: { keys: ["wrapper", "indicator", "condensed", "indicatorWrapper", "input"], key: "wrapper" },
    },

    // Global nav: <div #global-nav-bar> > ... > <div class=searchContainer> [home button][search input]
    {
        name: "main-globalNav-searchContainer",
        type: "js",
        re: /"(?<cls>\w{16,20})",ref:[\w$]+,children:\[\(0,[\w$]+\.jsx\)\([\w$]+,\{className:"\w{16,20}"\}\),\(0,[\w$]+\.jsx\)\([\w$]+\.[\w$]+,\{value:"search",children:/,
    },

    // <input data-top-bar-search type="search" class="<searchBar> <searchInputInput>">
    {
        name: "main-topBar-searchBar",
        type: "js",
        re: /"(?<cls>\w{16,20})","\w{16,20}"\),type:"search",/,
    },
    {
        name: "x-searchInput-searchInputInput",
        type: "js",
        re: /"(?<cls>\w{16,20})"\),type:"search",/,
    },
];

// ---------------------------------------------------------------------------

const MAP_RE = /\{((?:[\w$]+:"\w{16,20}",?)+)\}/g;
let mapsCache = null;
const allMaps = () => {
    if (mapsCache) return mapsCache;
    mapsCache = [];
    for (const f of filesOf("js")) {
        for (const m of read(f).matchAll(MAP_RE)) {
            mapsCache.push([...m[1].matchAll(/([\w$]+):"(\w{16,20})"/g)].map(e => [e[1], e[2]]));
        }
    }
    return mapsCache;
};

function resolve(rule) {
    const values = new Set();

    if (rule.map) {
        for (const entries of allMaps()) {
            if (!rule.map.keys.every(k => entries.some(e => e[0] === k))) continue;
            values.add(entries.find(e => e[0] === rule.map.key)[1]);
        }
    } else {
        const re = new RegExp(rule.re.source, "g");
        for (const f of filesOf(rule.type || "js")) {
            for (const m of read(f).matchAll(re)) values.add(m.groups.cls);
        }
    }
    return [...values];
}

const found = {};

for (const rule of rules) {
    const values = resolve(rule);

    if (!values.length) {
        console.error(`MISSING ${rule.name}`);
        continue;
    }
    if (values.length > 1) {
        // two different hashes matched: refuse to guess
        console.error(`AMBIGUOUS ${rule.name}: ${values.join(", ")}`);
        continue;
    }

    const hashed = values[0];
    found[rule.name] = hashed;
    console.error(`found ${hashed} = ${rule.name}`);

    const existing = Array.isArray(currentOutput[hashed]) ? currentOutput[hashed] : [];
    if (!existing.includes(rule.name)) existing.push(rule.name);
    currentOutput[hashed] = existing;
}

process.stdout.write(JSON.stringify(currentOutput));
