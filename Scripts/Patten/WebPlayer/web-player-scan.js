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
const filesOf = type => manifest.files.filter(f => (type === "css" ? /\.css$/i : /\.m?js$/i).test(f.relative));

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
    
    // EmXZMILXH0bP7U461Va6
    // found: open.spotifycdn.com/cdn/build/web-player/web-player.09cab49b.css @67335 (css rule, 0 declarations)
    // verified: 1 match in the whole build, all capture EmXZMILXH0bP7U461Va6
    {
        name: "Root__globalNav",
        type: "css",
        re: /:is\(\[data-cinema-npv-preEnter\],\[data-cinema-npv-duringEnter\],\[data-cinema-npv-preExit\],\[data-cinema-npv-duringExit\]\) \.(?<cls>\w{16,20})\{/,
    },

    // PbMBx95owTmQYYdfnp3j
    // found: open.spotifycdn.com/cdn/build/web-player/web-player.09cab49b.css @16495 (css rule, 1 declarations)
    // verified: 1 match in the whole build, all capture PbMBx95owTmQYYdfnp3j
    {
        name: "Root__top-container",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{--now-playing-bar-height:72px[;}]/,
    },

    // XfguPPuhOyP7lnM_PDAI
    // confidence: 30
    // found: open.spotifycdn.com/cdn/build/web-player/web-player.2248024a.js @2277289 (js, 13 tokens)
    // verified: 1 match in the whole build, all capture XfguPPuhOyP7lnM_PDAI
    // self-check: PASS - All matches captured the requested hash
    {
        name: "main-globalNav-navLinkActive",
        type: "js",
        re: /,"\w{16,20}",[\w$]+,\{(?<cls>\w{16,20}):[\w$]+\}\),"aria-label"/,
    },
    
    
    // BZtenCo63gr6Pz1mZxrC
    // found: open.spotifycdn.com/cdn/build/web-player/web-player.630c22ed.js @1222016 (export map, 2 keys)
    // verified: 1 match in the whole build, all capture BZtenCo63gr6Pz1mZxrC
    {
        name: "main-contextMenu-tippy",
        map: { keys: ["container","fadeIn"], key: "container" },
    },
	
	// skPy8s8VBL2W3a3lo8zz
	// found: open.spotifycdn.com/cdn/build/web-player/dwp-now-playing-bar.ba40a300.css @8849 (css rule, 2 declarations)
	// verified: 1 match in the whole build, all capture skPy8s8VBL2W3a3lo8zz
	{
		name: "main-genericButton-buttonActiveDot",
		type: "css",
		re: /\.\w{16,20}\.(?<cls>\w{16,20}):after\{content:"";background-color:var\(--toggle-button-indicator-color,#1db954\)[;}]/,
	},
	// igMNyIQ_aStQZHNNQL8L
	// found: open.spotifycdn.com/cdn/build/web-player/dwp-now-playing-bar.ba40a300.css @7583 (css rule, 1 declarations)
	// verified: 1 match in the whole build, all capture igMNyIQ_aStQZHNNQL8L
	{
		name: "main-genericButton-buttonActive",
		type: "css",
		re: /\.\w{16,20}\.(?<cls>\w{16,20})\{color:var\(--toggle-button-active-color,#1db954\)\}/,
	},
	
	// MiV511XbYLgWc8rDtHQH
	// found: open.spotifycdn.com/cdn/build/web-player/xpui-debug-window-contents.5c24137f.css @15168 (css rule, 1 declarations)
	// verified: 3 matches in the whole build, all capture MiV511XbYLgWc8rDtHQH
	{
		name: "main-dropDown-dropDown",
		type: "css",
		re: /\.(?<cls>\w{16,20})\{letter-spacing:\.24px[;}]/,
	},
	
	// IUYGQ1ar_HJsjBhthonA
	// found: open.spotifycdn.com/cdn/build/web-player/dwp-now-playing-bar.ba40a300.css @7433 (css rule, 0 declarations)
	// verified: 1 match in the whole build, all capture IUYGQ1ar_HJsjBhthonA
	{
		name: "main-genericButton-button",
		type: "css",
		re: /\.(?<cls>\w{16,20}):hover:active,\.\k<cls>:focus-visible:active\{/,
	},

    // Global nav: <div #global-nav-bar> > ... > <div class=searchContainer> [home button][search input]
    {
        name: "main-globalNav-searchContainer",
        type: "js",
        re: /"(?<cls>\w{16,20})",ref:[\w$]+,children:\[\(0,[\w$]+\.jsx\)\([\w$]+,\{className:"\w{16,20}"\}\),\(0,[\w$]+\.jsx\)\([\w$]+\.[\w$]+,\{value:"search",children:/,
    },

    // yAneh8mS1FolwrgwEr9D
    // found: open.spotifycdn.com/cdn/build/web-player/web-player.3eef78ce.css @19888 (css rule, 2 declarations)
    // verified: 1 match in the whole build, all capture yAneh8mS1FolwrgwEr9D
    {
        name: "main-yourLibraryX-entryPoints",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{cursor:default;background-color:var\(--background-base\)[;}]/,
    },

    // U8pWs66XaNepy9_eLqLk
    // confidence: 30
    // found: open.spotifycdn.com/cdn/build/web-player/web-player.91595595.js @2182158 (js, 2 tokens)
    // verified: 1 match in the whole build, all capture U8pWs66XaNepy9_eLqLk
    // self-check: PASS - All matches captured the requested hash
    {
        name: "main-yourLibraryX-library",
        type: "js",
        re: /(?<cls>\w{16,20})"\),children:\(0,A\.jsx\)\(D\.Suspense,\{fallback:null,children:\(0,A\.jsx\)\(aM\.M,\{value:"/,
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
