/**
 * Single registration point of the built-in map region namespaces, plus the
 * pure validation used when the registry initialises (and by the tests).
 *
 * Adding a namespace:
 *   1. create <id>.js in this folder (id matching ID_PATTERN, lowercase
 *      letters-and-digits codes, code -> group id or null);
 *   2. add it to REGION_NAMESPACE_DEFINITIONS below;
 *   3. add its names and group labels to regionNamespaces.i18n/en.json
 *      (required) and optionally to the other locale files.
 *
 * Pure: imports only the definition files, never the app, the i18n runtime
 * or sheet data, so it can be imported from plain Node (tests, docs build).
 */

import { iso2 } from "./iso2.js";
import { wgsrpd } from "./wgsrpd.js";

export const REGION_NAMESPACE_DEFINITIONS = [iso2, wgsrpd];

/** Namespace ids: lowercase letters and digits, starting with a letter. */
export const ID_PATTERN = /^[a-z][a-z0-9]*$/;

/** Region codes and group ids as stored in definitions (already normalised). */
export const CODE_PATTERN = /^[a-z0-9]+$/;
export const GROUP_ID_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * Checks a list of namespace definitions against the English message bundle
 * (the only locale that must be complete).
 *
 * Verifies that ids and codes are well formed and unique, that every group a
 * code refers to is declared, that every declared group has an English label
 * and that every code has an English name. Never throws; returns the list of
 * human-readable problems (empty when everything is fine).
 *
 * @param {Array<object>} definitions
 * @param {object} englishMessages  contents of the "regionNamespaces" key of the English bundle
 * @returns {string[]}
 */
export function validateRegionNamespaceDefinitions(definitions, englishMessages) {
  const problems = [];
  const seenIds = new Set();

  if (!Array.isArray(definitions)) {
    return ["region namespace definitions must be an array"];
  }

  definitions.forEach((def, position) => {
    const where = `region namespace #${position + 1}`;
    if (!def || typeof def !== "object") {
      problems.push(`${where}: definition is not an object`);
      return;
    }

    const id = def.id;
    const label = typeof id === "string" ? `"${id}"` : where;

    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      problems.push(`${where}: id ${JSON.stringify(id)} must match ${ID_PATTERN}`);
      return;
    }
    if (seenIds.has(id)) {
      problems.push(`region namespace ${label}: duplicate id`);
      return;
    }
    seenIds.add(id);

    // groups ---------------------------------------------------------------
    const groups = Array.isArray(def.groups) ? def.groups : null;
    if (!groups) {
      problems.push(`region namespace ${label}: "groups" must be an array`);
    }
    const declaredGroups = new Set();
    (groups || []).forEach((groupId) => {
      if (typeof groupId !== "string" || !GROUP_ID_PATTERN.test(groupId)) {
        problems.push(`region namespace ${label}: group id ${JSON.stringify(groupId)} must match ${GROUP_ID_PATTERN}`);
      } else if (declaredGroups.has(groupId)) {
        problems.push(`region namespace ${label}: duplicate group id "${groupId}"`);
      } else {
        declaredGroups.add(groupId);
      }
    });

    // codes ----------------------------------------------------------------
    const codes = def.codes && typeof def.codes === "object" ? def.codes : null;
    if (!codes) {
      problems.push(`region namespace ${label}: "codes" must be an object`);
    }
    const names = englishMessages?.[id]?.names;
    const groupLabels = englishMessages?.[id]?.groups;
    if (!names || typeof names !== "object") {
      problems.push(`region namespace ${label}: no English names in the i18n bundle`);
    }
    if (!groupLabels || typeof groupLabels !== "object") {
      problems.push(`region namespace ${label}: no English group labels in the i18n bundle`);
    }

    const usedGroups = new Set();
    Object.keys(codes || {}).forEach((code) => {
      if (!CODE_PATTERN.test(code)) {
        problems.push(`region namespace ${label}: code ${JSON.stringify(code)} must match ${CODE_PATTERN}`);
      }
      const group = codes[code];
      if (group !== null) {
        if (!declaredGroups.has(group)) {
          problems.push(`region namespace ${label}: code "${code}" refers to undeclared group ${JSON.stringify(group)}`);
        } else {
          usedGroups.add(group);
        }
      }
      if (names && typeof names === "object") {
        const name = names[code];
        if (typeof name !== "string" || name.trim() === "") {
          problems.push(`region namespace ${label}: code "${code}" has no English name`);
        }
      }
    });

    // every declared group needs an English label and at least one code -----
    declaredGroups.forEach((groupId) => {
      if (groupLabels && typeof groupLabels === "object") {
        const text = groupLabels[groupId];
        if (typeof text !== "string" || text.trim() === "") {
          problems.push(`region namespace ${label}: group "${groupId}" has no English label`);
        }
      }
      if (!usedGroups.has(groupId)) {
        problems.push(`region namespace ${label}: group "${groupId}" has no codes`);
      }
    });

    // names for codes that are not in the definition are almost surely typos
    if (names && typeof names === "object" && codes) {
      Object.keys(names).forEach((code) => {
        if (!Object.prototype.hasOwnProperty.call(codes, code)) {
          problems.push(`region namespace ${label}: English name given for unknown code "${code}"`);
        }
      });
    }
  });

  return problems;
}
