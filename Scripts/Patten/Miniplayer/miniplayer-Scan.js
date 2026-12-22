const fs = require("fs");

// Same contract as before:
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

    // lookahead replaces the old confirm() check
    {
        name: "miniplayer-smallerPlayerUpsell",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{z-index:2;background:linear-gradient\(#202124 0%,#121212 60\.66%\);justify-content:center;height:100%;padding:12px;display:none;position:absolute;inset:0;overflow:auto\}(?=[^]*?@media \(height<300px\) or \(width<300px\)\{\.\k<cls>\{display:block\})/,
    },

    // I_U8VxUEkqjpBUqhe0Yf
    // found: open.spotifycdn.com/cdn/build/web-player/xpui-pip-mini-player.a6da8ac9.css @1804 (css rule, 0 declarations)
    // verified: 1 match in the whole build, all capture I_U8VxUEkqjpBUqhe0Yf
    {
        name: "miniplayer-likeSong",
        type: "css",
        re: /\.(?<cls>\w{16,20})\[aria-checked=true\]:hover,\.\k<cls>\[aria-checked=true\]:focus,\.\k<cls>\[aria-checked=true\]:focus-visible\{/,
    },

    // _QIaMww_F2Pew2EED7Si
    // (manual fix) .shuffle,.repeat{...}  ...  .shuffle.encore-internal-color-text-bright-accent,.repeat.encore-internal-color-text-bright-accent{
    {
        name: "miniplayer-shuffleButton-active",
        type: "css",
        re: /\.(?<cls>\w{16,20}),\.(?<rep>\w{16,20})\{[^]{0,600}?\.\k<cls>\.encore-internal-color-text-bright-accent,\.\k<rep>\.encore-internal-color-text-bright-accent\{/,
    },
    
    // iXMdjBIomEigmZnzEJhY
    // found: open.spotifycdn.com/cdn/build/web-player/xpui-pip-mini-player.a6da8ac9.css @1281 (css rule, 0 declarations)
    // verified: 1 match in the whole build, all capture iXMdjBIomEigmZnzEJhY
    {
        name: "miniplayer-repeatButton-active",
        type: "css",
        re: /\.\w{16,20}\.encore-internal-color-text-bright-accent,\.(?<cls>\w{16,20})\.encore-internal-color-text-bright-accent\{/,
    },

    {
        name: "overlay",
        type: "css",
        re: /spotify__container--is-desktop \.\w{16,20}\{background:var\(--background-press,#000\)\}\.(?<cls>\w{16,20})\{text-align:center;flex-direction:column;justify-content:center;align-items:center;gap:8px;height:100%;display:flex\}/,
    },

    {
        name: "unk_overlayTitle",
        type: "css",
        re: /\.\w{16,20} \.(?<cls>\w{16,20})\{color:#fff\}\.\w{16,20}\{margin-bottom:8px!important\}/,
    },

    {
        name: "miniplayer-spotifyLogo_container",
        type: "css",
        re: /\.\w{16,20}\{color:#fff\}\.(?<cls>\w{16,20})\{margin-bottom:8px!important\}/,
    },

    {
        name: "unk_overlayExtra",
        type: "css",
        re: /\.\w{16,20},\.(?<cls>\w{16,20})\{display:flex\}\.\w{16,20}\{flex-wrap:wrap;justify-content:center;align-items:center;gap:8px;display:flex\}/,
    },

    {
        name: "unk_overlayActions",
        type: "css",
        re: /\.\w{16,20}\{display:flex\}\.(?<cls>\w{16,20})\{flex-wrap:wrap;justify-content:center;align-items:center;gap:8px;display:flex\}/,
    },

    {
        name: "miniplayer-container",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{--mouse-active-over-controls-fadeout-timeout:/,
    },

    {
        name: "main",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{--window-header-bg-color:#202124;--mini-player-display:grid;/,
    },

    {
        name: "miniplayer-background",
        type: "css",
        re: /spotify__container--is-web \.(?<cls>\w{16,20})\{background:var\(--window-header-bg-color\);background:linear-gradient\(180deg, var\(--window-header-bg-color\) 0%, #121212 21\.35%\)\}/,
    },

    {
        name: "miniplayer-small-controls-container",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{background-color:var\(--over-media-set-background-press,#000000b8\);opacity:0;/,
    },

    {
        name: "unk_windowButton",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{-webkit-app-region:no-drag;border:none;border-radius:50%;justify-content:center;align-items:center;width:12px;height:12px;/,
    },

    {
        name: "miniplayer-album-icon-container",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{background:var\(--background-elevated-base,#242424\);color:#ffffffb3;border-radius:12px;flex-direction:column;justify-content:center;align-items:center;width:181px;height:181px;display:flex\}/,
    },

    {
        name: "miniplayer-album-title",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{color:#fff;grid-area:title;justify-self:start;align-items:baseline;width:100%;display:flex\}/,
    },

    {
        name: "miniplayer-album-artist",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{grid-area:subtitle;width:100%;min-width:0\}/,
    },

    {
        name: "miniplayer-control-buttons-container",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{flex:1;justify-content:center;align-items:center;display:flex\}\.\w{16,20}\{position:relative\}\.\w{16,20}\{display:none\}/,
    },

    // chained on controls-container; see note
    {
        name: "miniplayer-play-button-container",
        type: "css",
        re: /\.(?<ctl>\w{16,20})\{flex:1;justify-content:center;align-items:center;display:flex\}\.\w{16,20}\{position:relative\}\.\w{16,20}\{display:none\}[^]*?\.\k<ctl>>:not\(\.(?<cls>\w{16,20})\)/,
    },
    // VfBE2GhDfGWMRcv2z0Gv
    // confidence: 25
    // found: open.spotifycdn.com/cdn/build/web-player/xpui-pip-mini-player.a6da8ac9.css @18434 (css rule, 0 declarations)
    // verified: 1 match in the whole build, all capture VfBE2GhDfGWMRcv2z0Gv
    // self-check: PASS - All matches captured the requested hash
    // Please check before publishing to the repo that it isn't "AMBIGUOUS" when scanning
    {
        name: "miniplayer-shuffle-button-container",
        type: "css",
        re: /\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.(?<cls>\w{16,20}),\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20}\{/,
    },
    // YPhn2xXKsf6A3eC7ygod
    // confidence: 25
    // found: open.spotifycdn.com/cdn/build/web-player/xpui-pip-mini-player.a6da8ac9.css @18478 (css rule, 0 declarations)
    // verified: 1 match in the whole build, all capture YPhn2xXKsf6A3eC7ygod
    // self-check: PASS - All matches captured the requested hash
    // Please check before publishing to the repo that it isn't "AMBIGUOUS" when scanning
    {
        name: "miniplayer-share-button-container",
        type: "css",
        re: /\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.(?<cls>\w{16,20}),\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20}\{/,
    },
    // rViq4TGvzMQunoHYgDzh
    // found: open.spotifycdn.com/cdn/build/web-player/xpui-pip-mini-player.a6da8ac9.css @18302 (css rule, 0 declarations)
    // verified: 1 match in the whole build, all capture rViq4TGvzMQunoHYgDzh
    {
        name: "miniplayer-previous-song-button-container",
        type: "css",
        re: /\.\w{16,20} \.\w{16,20},\.\w{16,20} \.(?<cls>\w{16,20}),\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20}\{/,
    },
    // BBw8SfQz8Vw4K16sYqtx
    // found: open.spotifycdn.com/cdn/build/web-player/xpui-pip-mini-player.a6da8ac9.css @18200 (css rule, 1 declarations)
    // verified: 1 match in the whole build, all capture BBw8SfQz8Vw4K16sYqtx
    {
        name: "miniplayer-next-song-button-container",
        type: "css",
        re: /\.\w{16,20} \.\w{16,20},\.\w{16,20} \.(?<cls>\w{16,20})\{display:block\}/,
    },
    // fANmkEsldcYaDiDk5wJL
    // found: open.spotifycdn.com/cdn/build/web-player/xpui-pip-mini-player.a6da8ac9.css @18390 (css rule, 0 declarations)
    // verified: 1 match in the whole build, all capture fANmkEsldcYaDiDk5wJL
    {
        name: "miniplayer-repeat-button-container",
        type: "css",
        re: /\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.(?<cls>\w{16,20}),\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20},\.\w{16,20} \.\w{16,20}\{/,
    },
    {
        name: "miniplayer-controls-list-gap",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{justify-content:center;align-items:center;gap:12px;display:flex\}@container \(width<320px\)\{\.\k<cls>\{gap:12px\}\}/,
    },

    // lookahead replaces the old confirm() check
    {
        name: "miniplayer-volume-button",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{cursor:pointer;border-radius:50%;justify-content:center;align-items:center;width:32px;min-width:32px;height:32px;display:flex\}(?=[^]*?\.\k<cls>:focus-visible\+\.)/,
    },

    {
        name: "progress-bar",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{touch-action:none;--bg-color:#ffffff4d;/,
    },

    {
        name: "x-progressBar-fillColor",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{background-color:var\(--fg-color\);[^}]*var\(--progress-bar-transform\)/,
    },

    {
        name: "unk_progressThumb",
        type: "css",
        re: /\.(?<cls>\w{16,20})\{background-color:var\(--fg-color,#fff\);z-index:100;width:12px;height:12px;/,
    },

    {
        name: "mediaHandle",
        type: "css",
        re: /\[data-transition=pip-mini-player\] \.(?<cls>\w{16,20})\{view-transition-name:pip-media-handle\}/,
    },

    {
        name: "media",
        type: "css",
        re: /\[data-transition=pip-mini-player\] \.(?<cls>\w{16,20})\{view-transition-name:pip-media\}/,
    },

    {
        name: "mediaVideo",
        type: "css",
        re: /\[data-transition=pip-mini-player\] \.(?<cls>\w{16,20})\{view-transition-name:pip-media-video\}/,
    },

    {
        name: "contextInfo",
        type: "css",
        re: /\[data-transition=pip-mini-player\] \.(?<cls>\w{16,20})\{view-transition-name:pip-context-info\}/,
    },

    {
        name: "contextInfoMedium",
        type: "css",
        re: /\[data-transition=pip-mini-player\] \.(?<cls>\w{16,20})\{view-transition-name:pip-context-info-medium\}/,
    },

    {
        name: "contextInfoActions",
        type: "css",
        re: /\[data-transition=pip-mini-player\] \.(?<cls>\w{16,20})\{view-transition-name:pip-context-info-actions\}/,
    },

    {
        name: "jamQrFlip",
        type: "css",
        re: /\[data-transition=pip-mini-player\] \.(?<cls>\w{16,20})\{view-transition-name:pip-jam-qr-flip\}/,
    },
];

function resolve(rule) {
    const values = new Set();
    const re = new RegExp(rule.re.source, "g");
    for (const f of filesOf(rule.type || "css")) {
        for (const m of read(f).matchAll(re)) values.add(m.groups.cls);
    }
    return [...values];
}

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
    console.error(`found ${hashed} = ${rule.name}`);

    const existing = Array.isArray(currentOutput[hashed]) ? currentOutput[hashed] : [];
    if (!existing.includes(rule.name)) existing.push(rule.name);
    currentOutput[hashed] = existing;
}

process.stdout.write(JSON.stringify(currentOutput));
