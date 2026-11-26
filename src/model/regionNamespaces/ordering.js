/**
 * Default ordering of a region namespace for filter dropdowns, Regional
 * Distribution grouping and the details-map data table.
 *
 *   - group headings sorted alphabetically by their label (locale collation);
 *   - regions sorted alphabetically by name within each group;
 *   - codes without a group (for WGSRPD the nine level-1 codes, which are the
 *     groups themselves) and any extra codes (rows the author added to the
 *     names table) listed after the groups, ungrouped.
 *
 * Pure: no imports. The caller supplies names, labels and the collation
 * locale, so table overrides and UI locale live outside this module.
 */

/**
 * @param {string|string[]|undefined} locale  BCP 47 tag(s) for collation
 * @returns {Intl.Collator}
 */
export function makeCollator(locale) {
  // Same options as the taxon tree sort (treefiedTaxa): punctuation ignored.
  try {
    return new Intl.Collator(locale, { ignorePunctuation: true });
  } catch (error) {
    return new Intl.Collator(undefined, { ignorePunctuation: true });
  }
}

/**
 * @param {object} p
 * @param {{ groups: string[], codes: Object<string, (string|null)> }} p.definition
 * @param {(code: string) => string} p.nameOf         display name of a code (table overrides applied)
 * @param {(groupId: string) => string} p.groupLabelOf label of a group in the UI locale
 * @param {string|string[]} [p.locale]                 collation locale
 * @param {Iterable<string>} [p.extraCodes]            codes outside the namespace, listed last and ungrouped
 * @returns {Array<{ code: string, group: string, title: string }>}
 *          `group` is the group label ("" when ungrouped), `title` the region name,
 *          the same shape author rows of Search category custom order have.
 */
export function buildDefaultOrdering({ definition, nameOf, groupLabelOf, locale, extraCodes = [] }) {
  const collator = makeCollator(locale);
  const byTitle = (a, b) =>
    collator.compare(a.title, b.title) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);

  const buckets = new Map();
  const ungrouped = [];
  const seen = new Set();

  Object.keys(definition.codes).forEach((code) => {
    seen.add(code);
    const entry = { code, title: nameOf(code) };
    const groupId = definition.codes[code];
    if (groupId === null || groupId === undefined) {
      ungrouped.push(entry);
      return;
    }
    if (!buckets.has(groupId)) buckets.set(groupId, []);
    buckets.get(groupId).push(entry);
  });

  const groups = [...buckets.keys()]
    .map((id) => ({ id, label: groupLabelOf(id) }))
    .sort((a, b) => collator.compare(a.label, b.label) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const result = [];
  groups.forEach(({ id, label }) => {
    buckets
      .get(id)
      .sort(byTitle)
      .forEach((entry) => result.push({ code: entry.code, group: label, title: entry.title }));
  });

  for (const code of extraCodes) {
    if (seen.has(code)) continue;
    seen.add(code);
    ungrouped.push({ code, title: nameOf(code) });
  }
  ungrouped
    .sort(byTitle)
    .forEach((entry) => result.push({ code: entry.code, group: "", title: entry.title }));

  return result;
}
