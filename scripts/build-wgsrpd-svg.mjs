#!/usr/bin/env node
/**
 * build-wgsrpd-svg.mjs - builds the WGSRPD level-3 choropleth map for NaturaList.
 *
 *   node scripts/build-wgsrpd-svg.mjs [svgfile] [--source <url|file>]    build (default)
 *   node scripts/build-wgsrpd-svg.mjs --check [svgfile]                   validate only
 *
 * Reads the official TDWG polygons (github.com/tdwg/wgsrpd, geojson/level3.geojson),
 * projects and simplifies them with mapshaper and writes maps/wgsrpd.svg and
 * maps/wgsrpd-pacific.svg. The latter is centered on 150°E. The GeoJSON and
 * the finished SVGs are checked against the app's region namespace
 * (src/model/regionNamespaces/wgsrpd.js) BEFORE anything is written: on any problem the
 * existing file is left alone and the exit code is 1. Generated files under public/
 * are also written to the matching path under dev-public/.
 *
 *   svgfile    SVG to write or check. Default: the existing maps/wgsrpd.svg under
 *              usercontent/ or public/usercontent/ (paths are relative to the repo root).
 *   --source   GeoJSON with the WGSRPD level-3 polygons, URL or local file.
 *   --check    Validate an existing SVG only: no mapshaper, no network, writes nothing.
 *
 * Setup (once; mapshaper needs Node >= 20.11, the output was tested with 0.8.10):
 *   pnpm add -D -E mapshaper@0.8.10
 * Optional package.json scripts:
 *   "wgsrpd-svg": "node scripts/build-wgsrpd-svg.mjs",
 *   "wgsrpd-svg:check": "node scripts/build-wgsrpd-svg.mjs --check"
 *
 * THE SVG CONTRACT (what the app relies on; enforced here and by --check)
 *   1. Class tokens are region codes. Every shape carries exactly three, most specific first:
 *        <path class="van 60 6" .../>     level-3 code, its level-2 code, its level-1 code
 *      They are the codes of the "wgsrpd" namespace: lowercase letters for level 3, the
 *      official numbers for levels 1 and 2. A data cell can therefore colour a whole
 *      level-1 or level-2 area ("6", "60") or a single botanical country ("van").
 *      colorSVGMap paints in Object.keys order and JavaScript lists integer-like keys
 *      first, so the numeric (broad) codes are painted before the letter (specific) ones
 *      and the most specific code wins, whatever the order in the data cell. This needs
 *      the colour map to stay a plain object.
 *   2. Shapes carry nothing but geometry and that class: no fill, stroke, id, names or data-*.
 *   3. All presentation lives in ONE <style> block, as in world.svg. Its fills are the
 *      defaults that colorSVGMap's inline styles override, and the shapes fall back to them
 *      when colorSVGMap resets a region. Change the look in STYLE_RULES below.
 *   4. Layers, bottom to top: #ocean, #regions, #markers (dots for areas too small to see
 *      at this scale) and #outline.
 * Principles 2 and 3 are meant to be shared by every map shipped with the app.
 *
 * Source data: TDWG World Geographical Scheme for Recording Plant Distributions
 * (Brummitt 2001), polygons from github.com/tdwg/wgsrpd.
 */

import { readFile, writeFile, stat, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const DEV_PUBLIC_DIR = path.join(ROOT, "dev-public");

const SOURCE_URL = "https://raw.githubusercontent.com/tdwg/wgsrpd/master/geojson/level3.geojson";
const NAMESPACE_FILE = path.join(ROOT, "src", "model", "regionNamespaces", "wgsrpd.js");
const SVG_CANDIDATES = [
  path.join(ROOT, "usercontent", "maps", "wgsrpd.svg"),
  path.join(ROOT, "public", "usercontent", "maps", "wgsrpd.svg"),
];
const TESTED_MAPSHAPER = "0.8.10";
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** Geometry and rendering parameters. Change them here and rebuild. */
const MAP = {
  width: 1600, // px, width of the SVG viewBox
  margin: 8, // px around the map
  precision: 0.1, // coordinates are rounded to this many px (0.1 = one decimal)
  densifyDegrees: 0.25, // long straight edges are densified before projecting so that they curve
  simplifyPercent: 15, // share of the polygon vertices that is kept
  markerBelowKm2: 3000, // areas smaller than this (in the projected plane) become dots
  markerRadius: 3.55, // px
  frameToleranceMeters: 3000, // simplification of the ocean and outline (about 0.14 px)
};

/** The one style block (same id as in world.svg). Fills are only the defaults. */
const STYLE_ID = "style_css_sheet";
const STYLE_RULES = [
  "#ocean path{fill:#fff}",
  "#regions path{fill:#ccc;stroke:#fff;stroke-width:.4;fill-rule:evenodd}",
  "#markers circle{fill:#ccc}",
  "#outline path{fill:none;stroke:#000;stroke-width:1.2}",
];

const GENERATED_NOTE =
  "WGSRPD level 3 (TDWG, Brummitt 2001). Generated by scripts/build-wgsrpd-svg.mjs; " +
  "change the look in STYLE_RULES there, not here.";

const LAYERS = ["ocean", "regions", "markers", "outline"];
const OUTPUT_NAME = "wgsrpd.svg"; // name inside mapshaper's in-memory output
const PACIFIC_CENTRAL_MERIDIAN = 150;
const PACIFIC_SOUTHERN_LATITUDE = -62;
const PACIFIC_OFFSCREEN_REGIONS = [{ l3: "ant", l2: "91", l1: "9" }];

/** What each layer may contain. Anything else (fill, id, data-*, names ...) is a problem. */
const LAYER_SPEC = {
  ocean: { shape: "path", attrs: ["d"], coded: false },
  regions: { shape: "path", attrs: ["class", "d"], coded: true },
  markers: { shape: "circle", attrs: ["class", "cx", "cy", "r"], coded: true },
  outline: { shape: "path", attrs: ["d"], coded: false },
};

/** Presentation attributes that must live in the style block, never on elements. */
const PRESENTATION_ATTRS = [
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity",
  "opacity", "style", "class",
];

// Shapes of the codes in the "wgsrpd" namespace.
const isL1 = (code) => /^[1-9]$/.test(code);
const isL2 = (code) => /^[1-9][0-9]$/.test(code);
const isL3 = (code) => /^[a-z]{3}$/.test(code);

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

class UsageError extends Error {}

class ValidationError extends Error {
  constructor(title, lines, nothingWritten = true) {
    super(title);
    this.lines = lines;
    this.nothingWritten = nothingWritten;
  }
}

/** Collects problems grouped by topic so that 589 identical mistakes make one line. */
class Problems {
  #topics = new Map();

  add(topic, detail = "") {
    const entry = this.#topics.get(topic) ?? { n: 0, examples: [] };
    entry.n += 1;
    if (detail && entry.examples.length < 4 && !entry.examples.includes(detail)) {
      entry.examples.push(detail);
    }
    this.#topics.set(topic, entry);
  }

  get size() {
    return this.#topics.size;
  }

  report() {
    return [...this.#topics].map(([topic, { n, examples }]) => {
      const count = n > 1 ? ` [${n}x]` : "";
      const more = n > examples.length ? " ..." : "";
      const eg = examples.length ? `  e.g. ${examples.join(" | ")}${more}` : "";
      return `${topic}${count}${eg}`;
    });
  }
}

const fmt = (n) => n.toLocaleString("en-US");
const rel = (file) => {
  const r = path.relative(ROOT, file);
  return r === "" || r.startsWith("..") || path.isAbsolute(r) ? file : r;
};
const exists = (file) => stat(file).then(() => true, () => false);
const seconds = (ms) => (ms / 1000).toFixed(1) + " s";

function failIfProblems(problems, title, nothingWritten = true) {
  if (problems.size > 0) throw new ValidationError(title, problems.report(), nothingWritten);
}

// ---------------------------------------------------------------------------
// The namespace (src/model/regionNamespaces/wgsrpd.js)
// ---------------------------------------------------------------------------

/**
 * wgsrpd.js is pure data without imports and the package is not "type": "module", so it is
 * imported from a data: URL. That works on every Node version and prints no
 * MODULE_TYPELESS_PACKAGE_JSON warning.
 */
async function loadNamespace(file) {
  if (!(await exists(file))) {
    throw new Error(`Namespace file not found: ${file}`);
  }
  const source = await readFile(file, "utf8");
  let mod;
  try {
    mod = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  } catch (err) {
    throw new Error(
      `Cannot load ${rel(file)}: ${err.message}\n` +
        "(it has to stay a pure-data ES module without imports)"
    );
  }
  const ns = mod.wgsrpd;
  if (!ns || ns.id !== "wgsrpd" || typeof ns.codes !== "object" || !Array.isArray(ns.groups)) {
    throw new Error(`${rel(file)} does not export a "wgsrpd" namespace with id, groups and codes`);
  }
  return ns;
}

// ---------------------------------------------------------------------------
// The hierarchy: level-3 code -> level-2 code -> level-1 code
// ---------------------------------------------------------------------------

/**
 * Reads the hierarchy from the GeoJSON properties LEVEL3_COD ("VAN"), LEVEL2_COD (60) and
 * LEVEL1_COD (6) and returns it as [{ l3: "van", l2: "60", l1: "6" }] in the namespace's form.
 */
function hierarchyFromGeoJson(geojson, problems) {
  const triples = [];
  if (geojson?.type !== "FeatureCollection" || !Array.isArray(geojson.features)) {
    problems.add("the source is not a GeoJSON FeatureCollection");
    return triples;
  }
  const seen = new Set();
  geojson.features.forEach((feature, index) => {
    const props = feature?.properties ?? {};
    const l3 = typeof props.LEVEL3_COD === "string" ? props.LEVEL3_COD.trim().toLowerCase() : "";
    const l2 = Number(props.LEVEL2_COD);
    const l1 = Number(props.LEVEL1_COD);
    const who = l3 || `feature #${index}`;
    if (!/^(Multi)?Polygon$/.test(feature?.geometry?.type ?? "")) {
      problems.add("source feature without polygon geometry", who);
    }
    if (!l3 || !Number.isInteger(l2) || !Number.isInteger(l1)) {
      problems.add("source feature lacks LEVEL3_COD, LEVEL2_COD or LEVEL1_COD", who);
      return;
    }
    if (seen.has(l3)) problems.add("source has several features with the same LEVEL3_COD", l3);
    seen.add(l3);
    triples.push({ l3, l2: String(l2), l1: String(l1) });
  });
  return triples;
}

/**
 * Checks a list of { l3, l2, l1 } triples (from the GeoJSON or read back from the SVG)
 * against the namespace: well-formed codes, one parent per code, the same code sets, and
 * the namespace's groups agreeing with the level-1 regions.
 */
function checkHierarchy(triples, ns, label, problems, omitted = { 1: new Set(), 2: new Set(), 3: new Set() }) {
  const codes = ns.codes;
  const nsCodes = Object.keys(codes);
  const nsByLevel = {
    1: new Set(nsCodes.filter(isL1)),
    2: new Set(nsCodes.filter(isL2)),
    3: new Set(nsCodes.filter(isL3)),
  };
  nsCodes
    .filter((c) => !isL1(c) && !isL2(c) && !isL3(c))
    .forEach((c) => problems.add("namespace code is neither a level-1, level-2 nor level-3 code", c));

  // 1. every code well-formed, each code under exactly one parent
  const parentOf3 = new Map(); // l3 -> { l2, l1 }
  const parentOf2 = new Map(); // l2 -> l1
  for (const { l3, l2, l1 } of triples) {
    if (!isL3(l3)) problems.add(`${label}: level-3 code is not three letters a-z`, l3);
    if (!isL2(l2)) problems.add(`${label}: level-2 code is not a two-digit number`, l2);
    if (!isL1(l1)) problems.add(`${label}: level-1 code is not a single digit`, l1);
    const known3 = parentOf3.get(l3);
    if (known3 && (known3.l2 !== l2 || known3.l1 !== l1)) {
      problems.add(`${label}: a level-3 code occurs under different parents`, `${l3}: ${known3.l2}/${known3.l1} and ${l2}/${l1}`);
    } else {
      parentOf3.set(l3, { l2, l1 });
    }
    const known2 = parentOf2.get(l2);
    if (known2 !== undefined && known2 !== l1) {
      problems.add(`${label}: a level-2 code occurs under different level-1 codes`, `${l2}: ${known2} and ${l1}`);
    } else {
      parentOf2.set(l2, l1);
    }
    if (isL2(l2) && isL1(l1) && l2[0] !== l1) {
      problems.add(`${label}: a level-2 code does not start with its level-1 digit`, `${l2} under ${l1}`);
    }
  }

  // 2. the same code sets as the namespace
  const seen = { 1: new Set(), 2: new Set(), 3: new Set() };
  for (const [l3, { l2, l1 }] of parentOf3) {
    seen[3].add(l3);
    seen[2].add(l2);
    seen[1].add(l1);
  }
  for (const level of [1, 2, 3]) {
    nsByLevel[level].forEach((c) => {
      if (!seen[level].has(c) && !omitted[level].has(c)) problems.add(`level-${level} codes in the namespace but missing from the ${label}`, c);
    });
    seen[level].forEach((c) => {
      if (!nsByLevel[level].has(c)) problems.add(`level-${level} codes in the ${label} but missing from the namespace`, c);
    });
  }

  // 3. namespace groups against the level-1 regions. The group of a level-1 region is
  //    derived from its level-2 codes; the array order of ns.groups is not assumed.
  const groupOfL1 = new Map();
  for (const [l2, l1] of parentOf2) {
    const group = codes[l2];
    if (group === undefined) continue; // reported above
    if (typeof group !== "string") {
      problems.add("namespace level-2 code without a group", l2);
      continue;
    }
    const known = groupOfL1.get(l1);
    if (known === undefined) groupOfL1.set(l1, group);
    else if (known !== group) {
      problems.add("namespace: level-2 codes of one level-1 region are in different groups", `${l2} is "${group}", others "${known}"`);
    }
  }
  const l1OfGroup = new Map();
  for (const [l1, group] of groupOfL1) {
    if (l1OfGroup.has(group)) {
      problems.add("namespace: one group covers two level-1 regions", `"${group}": ${l1OfGroup.get(group)} and ${l1}`);
    } else {
      l1OfGroup.set(group, l1);
    }
  }
  for (const [l3, { l1 }] of parentOf3) {
    const group = codes[l3];
    const expected = groupOfL1.get(l1);
    if (group !== undefined && expected !== undefined && group !== expected) {
      problems.add("namespace: group of a level-3 code differs from the group of its level-1 region", `${l3} is "${group}", expected "${expected}"`);
    }
  }
  nsByLevel[1].forEach((c) => {
    if (codes[c] !== null) problems.add("namespace: a level-1 code must have the group null", c);
  });
}

// ---------------------------------------------------------------------------
// The source GeoJSON
// ---------------------------------------------------------------------------

async function readSource(source) {
  let text;
  let label;
  if (/^https?:\/\//i.test(source)) {
    label = source;
    let res;
    try {
      res = await fetch(source, {
        headers: { "user-agent": "naturalist-build-wgsrpd-svg" },
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
    } catch (err) {
      const why = err.name === "TimeoutError" ? `timed out after ${DOWNLOAD_TIMEOUT_MS / 1000} s` : (err.cause?.code ?? err.message);
      throw new Error(
        `Download failed (${why}): ${source}\n` +
          "Save the file manually and pass it with --source <file>."
      );
    }
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status} ${res.statusText} for ${source}`);
    text = await res.text();
  } else {
    label = path.resolve(source);
    if (!(await exists(label))) throw new UsageError(`Source file not found: ${label}`);
    text = await readFile(label, "utf8");
  }
  return { text: text.replace(/^\uFEFF/, ""), label };
}

// ---------------------------------------------------------------------------
// mapshaper
// ---------------------------------------------------------------------------

async function loadMapshaper() {
  let mod;
  try {
    mod = await import("mapshaper");
  } catch (err) {
    if (err.code === "ERR_MODULE_NOT_FOUND") {
      throw new Error(`The "mapshaper" package is not installed. Run:  pnpm add -D -E mapshaper@${TESTED_MAPSHAPER}`);
    }
    throw err;
  }
  const version = createRequire(import.meta.url)("mapshaper/package.json").version;
  return { api: mod.default ?? mod, version };
}

/**
 * The pipeline. The geometry steps are those of the mapshaper.org console script the map was
 * first made with (densify, projection, clean, simplify, dots for small areas). What differs is
 * the labelling and the weight: shapes get the class "<l3> <l2> <l1>" and nothing else (no
 * per-area groups, ids or data fields), no -style fill/stroke (the style block does that),
 * the dots are r=MAP.markerRadius without a ring, the ocean and the outline are simplified and
 * coordinates are rounded to MAP.precision.
 */
function mapshaperCommands(projection, outputName, southernLatitude = null) {
  const southernClip = southernLatitude === null
    ? ""
    : `
    -rectangle bbox=-180,${southernLatitude},180,90 name=pacific-extent no-replace
    `;
  const projectionTargets = southernLatitude === null
    ? "level3"
    : "level3,pacific-extent";
  return `
    -i level3.geojson
    -clean
    ${southernClip}
    -densify interval=${MAP.densifyDegrees} planar
    -proj ${projection} target=${projectionTargets}
    -clean
    -each 'km2 = Math.round(this.area / 1e6)' target=level3
    -points inner no-replace name=markers target=level3
    -filter 'km2 < ${MAP.markerBelowKm2}' target=markers
    -filter 'km2 >= ${MAP.markerBelowKm2}' target=level3
    -simplify ${MAP.simplifyPercent}% keep-shapes target=level3
    -explode target=level3
    -rename-layers regions target=level3
    -each 'cls = LEVEL3_COD.toLowerCase() + " " + LEVEL2_COD + " " + LEVEL1_COD' target=regions,markers
    -style class=cls target=regions
    -style class=cls r=${MAP.markerRadius} target=markers
    -graticule polygon name=ocean
    -simplify dp interval=${MAP.frameToleranceMeters} target=ocean
    -graticule outline name=outline
    -simplify dp interval=${MAP.frameToleranceMeters} target=outline
    ${southernLatitude === null ? "" : "-clip pacific-extent target=regions,markers,ocean,outline"}
    -o ${outputName} target=${LAYERS.join(",")} width=${MAP.width} margin=${MAP.margin} precision=${MAP.precision}
  `;
}

async function runMapshaper(api, geojsonText, projection, outputName, southernLatitude = null) {
  let output;
  try {
    output = await api.applyCommands(
      mapshaperCommands(projection, outputName, southernLatitude),
      { "level3.geojson": geojsonText }
    );
  } catch (err) {
    throw new Error(`mapshaper failed: ${err.message}`);
  }
  const svg = output[outputName];
  if (svg === undefined) throw new Error(`mapshaper produced no ${outputName} (got: ${Object.keys(output).join(", ")})`);
  return Buffer.isBuffer(svg) ? svg.toString("utf8") : String(svg);
}

/** Adds the style block and the provenance comment, removes what the style block now covers. */
function finalizeSvg(raw, offscreenRegions = []) {
  let svg = raw.replace(/\r\n?/g, "\n");

  const style = `<style id="${STYLE_ID}">\n${STYLE_RULES.join("\n")}\n</style>`;
  let injected = false;
  svg = svg.replace(/<svg\b[^>]*>/, (tag) => {
    injected = true;
    return `${tag}\n${style}`;
  });
  if (!injected) throw new Error("mapshaper's output has no <svg> root tag");

  const note = `<!-- ${GENERATED_NOTE} -->`;
  svg = /^<\?xml[^>]*\?>\n?/.test(svg)
    ? svg.replace(/^(<\?xml[^>]*\?>)\n?/, `$1\n${note}\n`)
    : `${note}\n${svg}`;

  svg = svg.replace(/<(path|circle)\b[^>]*>/g, (tag) =>
    tag.replace(
      /\s+(fill|fill-opacity|fill-rule|stroke|stroke-width|stroke-opacity|opacity|style)="[^"]*"/g,
      ""
    )
  );
  svg = svg.replace(/<g id="outline"[^>]*>/, '<g id="outline">'); // drop mapshaper's fill/stroke defaults

  if (offscreenRegions.length > 0) {
    const placeholders = offscreenRegions
      .map(({ l3, l2, l1 }) => `<circle class="${l3} ${l2} ${l1}" cx="0" cy="0" r="0"/>`)
      .join("\n");
    svg = svg.replace(
      /(<g id="markers">)([\s\S]*?)(<\/g>)/,
      `$1$2\n${placeholders}$3`
    );
  }

  return svg.endsWith("\n") ? svg : svg + "\n";
}

// ---------------------------------------------------------------------------
// SVG validation (used on the fresh output and by --check)
// ---------------------------------------------------------------------------

/** Parses the small, regular SVG this script writes into a tree; null if it is malformed. */
function parseSvg(text, problems) {
  const cleaned = text
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const styles = [];
  const marked = cleaned.replace(/(<style\b[^>]*?)\s*>([\s\S]*?)<\/style>/g, (whole, open, css) => {
    styles.push(css);
    return `${open}/>`; // keep the element in place, its text is not markup
  });

  const TAG = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[A-Za-z_:][\w:.-]*\s*=\s*"[^"]*")*)\s*(\/?)>/g;
  const ATTR = /([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
  const document = { tag: "#document", attrs: {}, children: [] };
  const stack = [document];
  let pos = 0;
  let styleIndex = 0;
  let match;
  while ((match = TAG.exec(marked)) !== null) {
    const gap = marked.slice(pos, match.index).trim();
    if (gap) problems.add("unexpected text or malformed tag in the SVG", JSON.stringify(gap.slice(0, 40)));
    pos = TAG.lastIndex;
    const [, closing, tag, attrText, selfClosing] = match;
    if (closing) {
      const open = stack.pop();
      if (stack.length === 0 || open.tag !== tag) {
        problems.add("unbalanced tags in the SVG", `</${tag}>`);
        return null;
      }
      continue;
    }
    const attrs = {};
    for (const a of attrText.matchAll(ATTR)) attrs[a[1]] = a[2];
    const node = { tag, attrs, children: [] };
    if (tag === "style") node.css = styles[styleIndex++] ?? "";
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (marked.slice(pos).trim()) problems.add("unexpected text or malformed tag in the SVG", JSON.stringify(marked.slice(pos).trim().slice(0, 40)));
  if (stack.length !== 1) {
    problems.add("unbalanced tags in the SVG (file truncated?)");
    return null;
  }
  return document;
}

/** The set of class tokens the app sees: the regular expression of fetchSvgClasses() in CustomTypeMapregions.js. */
function classTokensAsTheAppSeesThem(text) {
  const tokens = new Set();
  const re = /\bclass=["']([^"']*)["']/g;
  let m;
  while ((m = re.exec(text)) !== null) m[1].split(/\s+/).forEach((t) => t && tokens.add(t));
  return tokens;
}

/**
 * Validates SVG text against the contract in the header and the namespace.
 * `expected` (optional) is the hierarchy read from the GeoJSON, which the SVG must repeat.
 * Returns { problems, stats }.
 */
function validateSvg(text, ns, expected = null, omitted = undefined) {
  const problems = new Problems();
  const svg = text.replace(/\r\n?/g, "\n");
  const stats = { bytes: Buffer.byteLength(text), regions: 0, markers: 0, tokens: 0 };

  const doc = parseSvg(svg, problems);
  if (!doc) return { problems, stats };
  const root = doc.children.find((n) => n.tag === "svg");
  if (!root || doc.children.length !== 1) {
    problems.add("the file must contain exactly one <svg> root element");
    return { problems, stats };
  }
  for (const attr of ["viewBox", "width", "height"]) {
    if (!(attr in root.attrs)) problems.add("the <svg> root lacks an attribute", attr);
  }
  for (const attr of PRESENTATION_ATTRS) {
    if (attr in root.attrs) problems.add("presentation attribute on <svg> (belongs in the style block)", attr);
  }

  // style block: present once, before the layers, with a default fill for every layer
  const styleNodes = root.children.filter((n) => n.tag === "style");
  if (styleNodes.length !== 1) {
    problems.add("the SVG needs exactly one <style> block", `found ${styleNodes.length}`);
  } else {
    const css = styleNodes[0].css.replace(/\s+/g, " ");
    const needs = [
      ["#ocean path", "fill"],
      ["#regions path", "fill"],
      ["#markers circle", "fill"],
      ["#outline path", "stroke"],
    ];
    for (const [selector, property] of needs) {
      const rule = css.match(new RegExp(`${selector.replace(/[#.]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
      if (!rule || !new RegExp(`(^|[;\\s])${property}\\s*:`).test(rule[1])) {
        problems.add(`the style block has no "${property}" in a "${selector}" rule`);
      }
    }
  }

  // layers
  const order = root.children.map((n) => (n.tag === "g" ? `g#${n.attrs.id ?? ""}` : n.tag));
  const wanted = ["style", ...LAYERS.map((id) => `g#${id}`)];
  if (order.join() !== wanted.join()) {
    const shown = order.length > 8 ? `${order.slice(0, 8).join(", ")}, ... (${order.length} in total)` : order.join(", ");
    problems.add("the children of <svg> must be, in this order: " + wanted.join(", "), `found ${shown}`);
  }

  const triples = [];
  for (const id of LAYERS) {
    const layer = root.children.find((n) => n.tag === "g" && n.attrs.id === id);
    if (!layer) continue;
    const spec = LAYER_SPEC[id];
    const extra = Object.keys(layer.attrs).filter((a) => a !== "id");
    if (extra.length) problems.add(`attributes on the #${id} group (only id is allowed)`, extra.join(", "));
    if (layer.children.length === 0) problems.add(`the #${id} layer is empty`);

    for (const shape of layer.children) {
      if (shape.tag !== spec.shape || shape.children.length > 0) {
        problems.add(`#${id} may only contain <${spec.shape}/> elements`, `<${shape.tag}>`);
        continue;
      }
      const have = Object.keys(shape.attrs).sort();
      if (have.join() !== spec.attrs.join()) {
        problems.add(`attributes of a #${id} shape must be exactly: ${spec.attrs.join(", ")}`, `found ${have.join(", ") || "none"}`);
      }
      if (!spec.coded) continue;

      if (id === "regions") stats.regions++;
      else stats.markers++;
      const tokens = (shape.attrs.class ?? "").split(/\s+/).filter(Boolean);
      const [l3, l2, l1] = tokens;
      if (tokens.length !== 3 || !isL3(l3) || !isL2(l2) || !isL1(l1)) {
        problems.add('class of a shape must be "<level-3 code> <level-2 code> <level-1 code>", e.g. "van 60 6"', `class="${shape.attrs.class ?? ""}"`);
        continue;
      }
      triples.push({ l3, l2, l1 });
    }
  }

  checkHierarchy(triples, ns, "SVG", problems, omitted);

  // what the app extracts from the raw text must be exactly these tokens
  const used = new Set(triples.flatMap(({ l3, l2, l1 }) => [l3, l2, l1]));
  const seenByApp = classTokensAsTheAppSeesThem(svg);
  stats.tokens = seenByApp.size;
  seenByApp.forEach((t) => {
    if (!used.has(t)) problems.add("class token found in the file text outside the region and marker shapes", t);
  });

  // the SVG must repeat the hierarchy of the GeoJSON
  if (expected) {
    const fromSvg = new Map(triples.map((t) => [t.l3, t]));
    for (const { l3, l2, l1 } of expected) {
      const t = fromSvg.get(l3);
      if (t && (t.l2 !== l2 || t.l1 !== l1)) {
        problems.add("hierarchy in the SVG differs from the GeoJSON", `${l3}: SVG ${t.l2}/${t.l1}, GeoJSON ${l2}/${l1}`);
      }
    }
  }

  return { problems, stats };
}

const describeStats = (s) =>
  `${fmt(s.regions + s.markers)} shapes (${fmt(s.regions)} regions + ${fmt(s.markers)} dots), ` +
  `${fmt(s.tokens)} class tokens, ${fmt(s.bytes)} bytes`;

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function resolveSvgPath(arg) {
  if (arg) return path.resolve(arg);
  for (const file of SVG_CANDIDATES) if (await exists(file)) return file;
  for (const file of SVG_CANDIDATES) if (await exists(path.dirname(file))) return file;
  throw new UsageError(
    `Cannot find the maps folder (looked for ${SVG_CANDIDATES.map(rel).join(" and ")}).\n` +
      "Pass the output file: node scripts/build-wgsrpd-svg.mjs path/to/wgsrpd.svg"
  );
}

function devPublicMirror(file) {
  const relative = path.relative(PUBLIC_DIR, file);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) return null;
  return path.join(DEV_PUBLIC_DIR, relative);
}

function pacificSvgPath(file) {
  const extension = path.extname(file);
  return extension
    ? `${file.slice(0, -extension.length)}-pacific${extension}`
    : `${file}-pacific`;
}

async function check(options) {
  const ns = await loadNamespace(NAMESPACE_FILE);
  const file = await resolveSvgPath(options.svg);
  if (!(await exists(file))) throw new UsageError(`SVG not found: ${file}`);
  console.log(`Checking ${rel(file)} against ${rel(NAMESPACE_FILE)} (${Object.keys(ns.codes).length} codes)`);
  const { problems, stats } = validateSvg(await readFile(file, "utf8"), ns);
  failIfProblems(problems, "The SVG does not meet the contract", false);
  console.log(`OK: ${describeStats(stats)}`);
}

async function build(options) {
  const started = performance.now();
  const ns = await loadNamespace(NAMESPACE_FILE);
  const file = await resolveSvgPath(options.svg);
  const pacificFile = pacificSvgPath(file);

  console.log("WGSRPD level 3 -> SVG");
  console.log(`  namespace : ${rel(NAMESPACE_FILE)} (${Object.keys(ns.codes).length} codes)`);

  // 1. source
  const { text, label } = await readSource(options.source);
  const sha = createHash("sha256").update(text).digest("hex");
  console.log(`  source    : ${label}`);
  console.log(`              ${fmt(Buffer.byteLength(text))} bytes, sha256 ${sha.slice(0, 16)}...`);
  let geojson;
  try {
    geojson = JSON.parse(text);
  } catch (err) {
    throw new Error(`The source is not valid JSON (${err.message}). Did the download return an error page?`);
  }
  const problems = new Problems();
  const triples = hierarchyFromGeoJson(geojson, problems);
  checkHierarchy(triples, ns, "GeoJSON", problems);
  failIfProblems(problems, "The GeoJSON and the namespace do not agree");
  console.log(`  hierarchy : ${triples.length} features, GeoJSON and namespace agree`);

  // 2. mapshaper
  const { api, version } = await loadMapshaper();
  console.log(`  mapshaper : ${version}` + (version === TESTED_MAPSHAPER ? "" : ` (tested with ${TESTED_MAPSHAPER}; the geometry may differ slightly)`));
  const variants = [
    {
      file,
      label: "standard",
      projection: "robinson",
      outputName: OUTPUT_NAME,
    },
    {
      file: pacificFile,
      label: `Pacific (150°E, clipped at 62°S)`,
      projection: `'+proj=gall +lon_0=${PACIFIC_CENTRAL_MERIDIAN}'`,
      outputName: `wgsrpd-pacific.svg`,
      southernLatitude: PACIFIC_SOUTHERN_LATITUDE,
    },
  ];
  const t0 = performance.now();
  for (const variant of variants) {
    variant.svg = finalizeSvg(
      await runMapshaper(
        api,
        text,
        variant.projection,
        variant.outputName,
        variant.southernLatitude
      ),
      variant.southernLatitude === undefined ? [] : PACIFIC_OFFSCREEN_REGIONS
    );
  }
  console.log(`  built in  : ${seconds(performance.now() - t0)}`);

  // 3. validation
  for (const variant of variants) {
    const result = validateSvg(variant.svg, ns, triples);
    failIfProblems(
      result.problems,
      `The generated ${variant.label} SVG does not meet the contract`
    );
    console.log(`  checked   : ${variant.label}: ${describeStats(result.stats)}`);
  }

  // 4. write
  for (const variant of variants) {
    const mirror = devPublicMirror(variant.file);
    const outputFiles = mirror ? [variant.file, mirror] : [variant.file];
    for (const outputFile of outputFiles) {
      const outputPrevious = (await exists(outputFile)) ? (await stat(outputFile)).size : null;
      await mkdir(path.dirname(outputFile), { recursive: true });
      await writeFile(outputFile, variant.svg, "utf8");
      console.log(`  written   : ${outputFile}` + (outputPrevious === null ? "" : ` (was ${fmt(outputPrevious)} bytes)`));
      console.log(`  sha256    : ${createHash("sha256").update(variant.svg).digest("hex")}`);
    }
  }
  console.log(`Done in ${seconds(performance.now() - started)}.`);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const HELP = `Usage:
  node scripts/build-wgsrpd-svg.mjs [svgfile] [--source <url|file>]
  node scripts/build-wgsrpd-svg.mjs --check [svgfile]

  svgfile    Base SVG to write or check (default: maps/wgsrpd.svg inside usercontent/ or public/usercontent/);
             the standard map uses Robinson; generation also writes a Gall
             stereographic "-pacific" SVG centered on 150°E and clipped at 62°S;
             files generated under public/ are mirrored into dev-public/
  --source   GeoJSON with the WGSRPD level-3 polygons (default: ${SOURCE_URL})
  --check    validate an existing SVG only; no mapshaper, no network, writes nothing
  -h, --help this text`;

function parseArguments(argv) {
  const options = { svg: null, source: SOURCE_URL, check: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") options.check = true;
    else if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "--source" || arg.startsWith("--source=")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!value) throw new UsageError("--source needs a URL or a file name");
      options.source = value;
    } else if (arg.startsWith("-")) {
      throw new UsageError(`Unknown option: ${arg}\n\n${HELP}`);
    } else if (options.svg === null) {
      options.svg = arg;
    } else {
      throw new UsageError(`Unexpected argument: ${arg}\n\n${HELP}`);
    }
  }
  return options;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }
  await (options.check ? check(options) : build(options));
}

// process.exitCode instead of process.exit(): lets stderr drain before the process ends.
main().catch((err) => {
  if (err instanceof UsageError) {
    process.exitCode = 2;
    console.error(err.message);
  } else if (err instanceof ValidationError) {
    process.exitCode = 1;
    console.error(`\n${err.message}:`);
    err.lines.forEach((line) => console.error(`  - ${line}`));
    if (err.nothingWritten) console.error("\nNothing was written.");
  } else {
    process.exitCode = 1;
    console.error(`\nFAILED: ${err?.message ?? err}`);
  }
});
