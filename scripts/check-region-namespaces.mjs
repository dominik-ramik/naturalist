#!/usr/bin/env node
/**
 * Maintainer check of the built-in map region namespaces (mapregions iso2,
 * mapregions wgsrpd, ...). Read-only: it never writes or changes a file.
 *
 *   node scripts/check-region-namespaces.mjs
 *   node scripts/check-region-namespaces.mjs --svg wgsrpd=path/to/wgsrpd.svg --svg iso2=path/to/world.svg
 *
 * Checks
 *   1. the definitions are well formed (the validation the app runs at start-up);
 *   2. English names and group labels are complete (required);
 *   3. every other shipped locale: coverage report (missing names are only
 *      informational - they fall back to English name by name);
 *   4. optional, per --svg <namespace>=<file>: parity between the namespace and
 *      the class tokens of an SVG map.
 *
 * SVG parity rules
 *   - Colouring looks shapes up by lowercase class token, so every token is
 *     compared in lowercase; tokens that are not written in lowercase are
 *     reported (the shipped maps are expected to use lowercase).
 *   - For a file named *world.svg the app remaps the data codes fr, nl and cn
 *     to the class tokens frx, nlx and cnx; the same remap is applied here.
 *   - A namespace code with no shape is information, not an error (a map may
 *     leave out tiny territories).
 *   - A token that is not a code of the namespace is an error, unless it is
 *     listed with --helper (styling classes such as "land" or "ocean").
 *
 * Options
 *   --svg <namespace>=<file>   compare an SVG with a namespace (repeatable)
 *   --helper <token>           class token that is not a region (repeatable)
 *   --strict                   exit with status 1 on SVG errors too
 *   --list                     list every code in the "missing" lists (default: first 20)
 *   -h, --help                 show this text
 *
 * Exit status: 1 when a definition problem or an incomplete English bundle is
 * found (or, with --strict, an SVG error); otherwise 0.
 */

import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { REGION_NAMESPACE_DEFINITIONS, validateRegionNamespaceDefinitions } from "../src/model/regionNamespaces/definitions.js";

const here = dirname(fileURLToPath(import.meta.url));
const BUNDLE_DIR = join(here, "..", "src", "model", "regionNamespaces", "regionNamespaces.i18n");
const DEFAULT_LOCALE = "en";
const WORLD_SVG_REMAP = { fr: "frx", nl: "nlx", cn: "cnx" };

// ── arguments ────────────────────────────────────────────────────────────────

function parseArguments(argv) {
  const options = { svgs: [], helpers: new Set(), strict: false, list: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const argument = argv[i];
    if (argument === "--svg") {
      const value = argv[++i] ?? "";
      const split = value.indexOf("=");
      if (split <= 0 || split === value.length - 1) fail(`--svg expects <namespace>=<file>, got "${value}"`);
      options.svgs.push({ namespace: value.slice(0, split), file: value.slice(split + 1) });
    } else if (argument === "--helper") {
      const token = (argv[++i] ?? "").trim().toLowerCase();
      if (!token) fail("--helper expects a class token");
      options.helpers.add(token);
    } else if (argument === "--strict") options.strict = true;
    else if (argument === "--list") options.list = true;
    else if (argument === "-h" || argument === "--help") options.help = true;
    else fail(`unknown argument "${argument}" (try --help)`);
  }
  return options;
}

function fail(message) {
  console.error(`check-region-namespaces: ${message}`);
  process.exit(2);
}

// ── helpers ──────────────────────────────────────────────────────────────────

function loadBundles() {
  const bundles = {};
  for (const file of readdirSync(BUNDLE_DIR).filter((name) => name.endsWith(".json")).sort()) {
    bundles[file.slice(0, -".json".length)] = JSON.parse(readFileSync(join(BUNDLE_DIR, file), "utf8"));
  }
  return bundles;
}

function preview(items, all) {
  const shown = all ? items : items.slice(0, 20);
  return shown.join(", ") + (shown.length < items.length ? `, ... +${items.length - shown.length} (use --list for all)` : "");
}

function classTokens(svgText) {
  const tokens = new Set();
  const pattern = /(?<![\w-])class\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match;
  while ((match = pattern.exec(svgText)) !== null) {
    (match[1] ?? match[2]).split(/\s+/).filter(Boolean).forEach((token) => tokens.add(token));
  }
  return tokens;
}

// ── main ─────────────────────────────────────────────────────────────────────

const options = parseArguments(process.argv.slice(2));
if (options.help) {
  const header = readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0];
  console.log(header.replace(/^#!.*\n/, "").replace(/^\/\*\*\n/, "").replace(/^ \* ?/gm, "").trimEnd());
  process.exit(0);
}

let failed = false;
const definitionsById = new Map(REGION_NAMESPACE_DEFINITIONS.map((definition) => [definition.id, definition]));
const bundles = loadBundles();

console.log("Region namespaces: " + REGION_NAMESPACE_DEFINITIONS.map((d) => `${d.id} (${Object.keys(d.codes).length} codes)`).join(", "));

// 1 + 2. definitions and the English bundle (required to be complete)
const english = bundles[DEFAULT_LOCALE];
if (!english) {
  console.error(`ERROR no ${DEFAULT_LOCALE}.json in ${BUNDLE_DIR}`);
  process.exit(1);
}
const problems = validateRegionNamespaceDefinitions(REGION_NAMESPACE_DEFINITIONS, english);
if (problems.length > 0) {
  failed = true;
  problems.forEach((problem) => console.error(`ERROR ${problem}`));
} else {
  console.log("OK    definitions are well formed; English names and group labels are complete");
}

// 3. other locales: coverage
for (const [locale, bundle] of Object.entries(bundles)) {
  if (locale === DEFAULT_LOCALE) continue;
  for (const definition of REGION_NAMESPACE_DEFINITIONS) {
    const names = bundle[definition.id]?.names ?? {};
    const labels = bundle[definition.id]?.groups ?? {};
    const codes = Object.keys(definition.codes);
    const missing = codes.filter((code) => !String(names[code] ?? "").trim());
    const missingGroups = definition.groups.filter((group) => !String(labels[group] ?? "").trim());
    const extra = Object.keys(names).filter((code) => !Object.hasOwn(definition.codes, code));
    const covered = codes.length - missing.length;
    console.log(
      `${missing.length === 0 && missingGroups.length === 0 && extra.length === 0 ? "OK   " : "INFO "} ${locale}/${definition.id}: ` +
      `${covered}/${codes.length} names, ${definition.groups.length - missingGroups.length}/${definition.groups.length} group labels`
    );
    if (missing.length) console.log(`        missing names (English is used instead): ${preview(missing, options.list)}`);
    if (missingGroups.length) console.log(`        missing group labels: ${missingGroups.join(", ")}`);
    if (extra.length) console.log(`        names for codes the namespace does not have: ${preview(extra, options.list)}`);
  }
}

// 4. SVG parity
for (const { namespace, file } of options.svgs) {
  const definition = definitionsById.get(namespace);
  if (!definition) {
    failed = true;
    console.error(`ERROR --svg ${namespace}=${file}: unknown namespace (known: ${[...definitionsById.keys()].join(", ")})`);
    continue;
  }

  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    failed = true;
    console.error(`ERROR cannot read ${file}: ${error.message}`);
    continue;
  }

  const remap = basename(file).toLowerCase().endsWith("world.svg") ? WORLD_SVG_REMAP : {};
  const expected = new Map(Object.keys(definition.codes).map((code) => [remap[code] ?? code, code]));
  const raw = classTokens(text);

  const notLowercase = [...raw].filter((token) => token !== token.toLowerCase());
  const tokens = new Set([...raw].map((token) => token.toLowerCase()));
  const unknown = [...tokens].filter((token) => !expected.has(token) && !options.helpers.has(token)).sort();
  const withoutShape = [...expected.keys()].filter((token) => !tokens.has(token)).sort();
  const covered = expected.size - withoutShape.length;

  console.log(`\nSVG ${basename(file)} against ${namespace}${Object.keys(remap).length ? " (world.svg remap applied)" : ""}: ` +
    `${covered}/${expected.size} codes have a shape, ${tokens.size} class tokens`);
  if (notLowercase.length) {
    console.error(`ERROR class tokens not in lowercase (${notLowercase.length}): ${preview(notLowercase.sort(), options.list)}`);
    if (options.strict) failed = true;
  }
  if (unknown.length) {
    console.error(`ERROR class tokens that are not codes of ${namespace} and not listed with --helper (${unknown.length}): ${preview(unknown, options.list)}`);
    if (options.strict) failed = true;
  }
  if (withoutShape.length) console.log(`INFO  codes with no shape (${withoutShape.length}): ${preview(withoutShape, options.list)}`);
  if (!notLowercase.length && !unknown.length) console.log("OK    every class token is a lowercase code or a declared helper");
}

process.exit(failed ? 1 : 0);
