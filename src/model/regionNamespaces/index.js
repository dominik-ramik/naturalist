/**
 * Runtime API of the built-in map region namespaces (`mapregions iso2`,
 * `mapregions wgsrpd`, ...). This is the only module in this folder that the
 * rest of the app imports.
 *
 * Layering: this module never imports Checklist or sheet data. Where table
 * overrides must be applied it receives a resolver callback (see
 * getDefaultOrdering). Names are literal data in the per-locale i18n bundle
 * (regionNamespaces.i18n/*.json) and are read as plain keys rather than
 * through t(): that avoids the message compiler and the dotted-path parser
 * (digit-only codes such as "7" are not safe there).
 */

import { getActiveLocale, getNamespaceMessages } from "../../i18n/index.js";
import { DEFAULT_LOCALE_CODE } from "../../i18n/availableLocalesInfo.js";
import { REGION_NAMESPACE_DEFINITIONS, validateRegionNamespaceDefinitions } from "./definitions.js";
import { buildDefaultOrdering } from "./ordering.js";
import { normalizeRegionCode, ownValue, pickBuiltInName, pickGroupLabel } from "./names.js";

/** Key of this folder's component bundle in the i18n composer ("regionNamespaces.i18n"). */
export const REGION_NAMESPACE_MESSAGES_KEY = "regionNamespaces";

const definitionsById = new Map(REGION_NAMESPACE_DEFINITIONS.map((definition) => [definition.id, definition]));

// ─── Module-initialisation validation ─────────────────────────────────────────
// Same pattern as customTypes/index.js and filterPlugins/index.js: problems are
// reported through console.error and never throw, so a data slip cannot take
// the whole app down.
validateRegionNamespaceDefinitions(
  REGION_NAMESPACE_DEFINITIONS,
  getNamespaceMessages(REGION_NAMESPACE_MESSAGES_KEY, DEFAULT_LOCALE_CODE)
).forEach((problem) => console.error(`[regionNamespaces] ${problem}`));

function messagesOf(locale) {
  return getNamespaceMessages(REGION_NAMESPACE_MESSAGES_KEY, locale);
}

// ─── Lookup ───────────────────────────────────────────────────────────────────

/** @param {string} id lowercase keyword as written after "mapregions" */
export function hasRegionNamespace(id) {
  return definitionsById.has(id);
}

/** @returns {string[]} registered ids in registration order */
export function listRegionNamespaceIds() {
  return REGION_NAMESPACE_DEFINITIONS.map((definition) => definition.id);
}

/**
 * @param {string} id
 * @param {string} code  any case; normalised here
 * @returns {boolean} true when `code` belongs to the namespace
 */
export function isKnownRegionCode(id, code) {
  const definition = definitionsById.get(id);
  if (!definition) return false;
  return ownValue(definition.codes, normalizeRegionCode(code)) !== undefined;
}

/**
 * Namespaces that contain a code, in registration order. Used for hints
 * ("it exists in 'wgsrpd'"); generic, no per-pair special-casing.
 *
 * @param {string} code  any case
 * @returns {string[]}
 */
export function findNamespacesContaining(code) {
  const normalized = normalizeRegionCode(code);
  return REGION_NAMESPACE_DEFINITIONS
    .filter((definition) => ownValue(definition.codes, normalized) !== undefined)
    .map((definition) => definition.id);
}

/** @returns {string[]} every code of a namespace (empty for an unknown id) */
export function listRegionNamespaceCodes(id) {
  const definition = definitionsById.get(id);
  return definition ? Object.keys(definition.codes) : [];
}

// ─── Names and labels ─────────────────────────────────────────────────────────

/**
 * Built-in display name of a code, resolved per name: the UI locale, then
 * English. Undefined when the namespace or code is unknown.
 *
 * @param {string} id
 * @param {string} code    any case
 * @param {string} [locale] UI locale; defaults to the active one
 * @returns {string|undefined}
 */
export function getBuiltInRegionName(id, code, locale = getActiveLocale()) {
  if (!definitionsById.has(id)) return undefined;
  return pickBuiltInName(messagesOf, id, normalizeRegionCode(code), locale, DEFAULT_LOCALE_CODE);
}

/**
 * Label of a built-in group in the UI locale, then English, then the group id.
 *
 * @param {string} id
 * @param {string} groupId
 * @param {string} [locale]
 * @returns {string}
 */
export function getRegionGroupLabel(id, groupId, locale = getActiveLocale()) {
  return pickGroupLabel(messagesOf, id, groupId, locale, DEFAULT_LOCALE_CODE);
}

// ─── Default ordering ─────────────────────────────────────────────────────────

/**
 * Default ordering of a namespace: groups alphabetical by label, regions
 * alphabetical by name within a group, ungrouped codes (and `extraCodes`) last.
 *
 * @param {string} id
 * @param {(code: string) => string} nameOf  display name of a code; the caller applies table overrides
 * @param {object} [options]
 * @param {string} [options.locale]           UI locale for group labels; defaults to the active one
 * @param {string|string[]} [options.collationLocale]  defaults to `locale`
 * @param {Iterable<string>} [options.extraCodes]      codes outside the namespace (table-only rows)
 * @returns {Array<{ code: string, group: string, title: string }>}  empty for an unknown id
 */
export function getDefaultOrdering(id, nameOf, options = {}) {
  const definition = definitionsById.get(id);
  if (!definition) return [];
  const locale = options.locale ?? getActiveLocale();
  return buildDefaultOrdering({
    definition,
    nameOf,
    groupLabelOf: (groupId) => getRegionGroupLabel(id, groupId, locale),
    locale: options.collationLocale ?? locale,
    extraCodes: options.extraCodes ?? [],
  });
}
