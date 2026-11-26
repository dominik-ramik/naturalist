/**
 * Pure helpers shared by the compiler and the runtime for region codes and
 * region display names. No imports - safe for plain Node (tests, docs build).
 */

const hasOwn = Object.prototype.hasOwnProperty;

/**
 * Own-property read. Region codes are lowercase letters and digits, so a code
 * such as "constructor" is legal and must not resolve to an inherited member.
 *
 * @param {object|undefined|null} object
 * @param {string} key
 * @returns {*} the value, or undefined when `key` is not an own property
 */
export function ownValue(object, key) {
  return object !== null && object !== undefined && hasOwn.call(object, key)
    ? object[key]
    : undefined;
}

/**
 * Canonical form of a region code: trimmed, lowercase string.
 * Excel delivers a lone `7` as a number, so everything is stringified first.
 *
 * @param {*} value
 * @returns {string}
 */
export function normalizeRegionCode(value) {
  return String(value ?? "").trim().toLowerCase();
}

/**
 * The first candidate that is a non-blank string once stringified.
 *
 * @param {...*} candidates
 * @returns {string|undefined}
 */
export function firstNonEmpty(...candidates) {
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    const text = String(candidate);
    if (text.trim() !== "") return text;
  }
  return undefined;
}

/**
 * Built-in display name of a code: the UI locale, then the default locale
 * (English), resolved per name so a partial translation falls back name by name.
 *
 * @param {(locale: string) => (object|undefined)} messagesOf  returns the "regionNamespaces" message object of a locale
 * @param {string} namespaceId
 * @param {string} code             normalised code
 * @param {string} locale           UI locale
 * @param {string} defaultLocale    fallback locale (English)
 * @returns {string|undefined}      undefined when neither locale has a name
 */
export function pickBuiltInName(messagesOf, namespaceId, code, locale, defaultLocale) {
  const read = (loc) => ownValue(ownValue(ownValue(messagesOf(loc), namespaceId), "names"), code);
  return firstNonEmpty(read(locale), read(defaultLocale));
}

/**
 * Display label of a group: the UI locale, then the default locale, then the
 * group id itself (so a missing label never produces an empty group heading).
 *
 * @param {(locale: string) => (object|undefined)} messagesOf
 * @param {string} namespaceId
 * @param {string} groupId
 * @param {string} locale
 * @param {string} defaultLocale
 * @returns {string}
 */
export function pickGroupLabel(messagesOf, namespaceId, groupId, locale, defaultLocale) {
  const read = (loc) => ownValue(ownValue(ownValue(messagesOf(loc), namespaceId), "groups"), groupId);
  return firstNonEmpty(read(locale), read(defaultLocale)) ?? groupId;
}

/**
 * Name precedence for a region code in a given column and language:
 *
 *   1. the row of the "Map regions information" table, when its name for the
 *      language is non-empty (an empty name means "no override");
 *   2. the built-in name of the column's namespace (UI locale, then English);
 *   3. the code itself.
 *
 * @param {object} p
 * @param {string|null|undefined} p.tableName    name from the names table (may be empty)
 * @param {string|null|undefined} p.builtInName  built-in name (already locale-then-English)
 * @param {string} p.code                        returned when nothing else is available
 * @returns {string}
 */
export function resolveRegionName({ tableName, builtInName, code }) {
  return firstNonEmpty(tableName, builtInName) ?? code;
}
