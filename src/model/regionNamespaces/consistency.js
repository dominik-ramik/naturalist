/**
 * Compile-time analysis of how the "Map regions information" table interacts
 * with the mapregions columns of a project. Pure: no imports, and it returns
 * structured findings; turning them into messages is the caller's job.
 *
 * Terms: a column's *vocabulary* is its namespace id, or "" for a plain column
 * (custom codes). The table is global, so one row can reach columns with
 * different vocabularies.
 */

const hasOwn = Object.prototype.hasOwnProperty;

function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === "";
}

/**
 * @typedef {{ code: string, name?: (string|null) }} NameRow         codes already normalised
 * @typedef {{ dataPath: string, namespace: string }} ColumnRef      namespace "" = plain column
 *
 * @param {object} p
 * @param {Object<string, NameRow[]>} p.tables
 *        rows of the names table per language code
 * @param {ColumnRef[]} p.columns
 *        every mapregions column that has data
 * @param {string[]} [p.declaredNamespaces]
 *        namespaces named in the Data type column; they count as "in use" even
 *        when no cell uses them yet
 * @param {Map<string, Iterable<string>>} p.usage
 *        data path -> region codes used in that column (normalised)
 * @param {(namespaceId: string, code: string) => boolean} p.namespaceHasCode
 *
 * @returns {{
 *   overrides:  Array<{ namespace: string, codes: string[] }>,
 *   ambiguous:  Array<{ code: string, columns: ColumnRef[] }>,
 *   emptyNames: Array<{ language: string, code: string, columns: string[] }>
 * }}
 */
export function analyzeRegionTableUsage({ tables, columns, declaredNamespaces = [], usage, namespaceHasCode }) {
  const languages = Object.keys(tables || {});
  const usageSets = new Map();
  (columns || []).forEach((column) => {
    usageSets.set(column.dataPath, new Set(usage?.get(column.dataPath) || []));
  });

  // 1. Table rows that rename built-in names, per namespace that is in use ----
  const namespacesInUse = [
    ...new Set([...declaredNamespaces, ...(columns || []).map((c) => c.namespace)].filter((ns) => ns !== "")),
  ].sort();
  const overrides = [];
  namespacesInUse.forEach((namespace) => {
    const codes = new Set();
    languages.forEach((language) => {
      (tables[language] || []).forEach((row) => {
        if (!isBlank(row.name) && namespaceHasCode(namespace, row.code)) codes.add(row.code);
      });
    });
    if (codes.size > 0) overrides.push({ namespace, codes: [...codes].sort() });
  });

  // 2. One table row reaching columns with different vocabularies ------------
  const rowCodes = new Set();
  languages.forEach((language) => (tables[language] || []).forEach((row) => rowCodes.add(row.code)));

  const ambiguous = [];
  [...rowCodes].sort().forEach((code) => {
    const using = (columns || []).filter((column) => usageSets.get(column.dataPath)?.has(code));
    const vocabularies = new Set(using.map((column) => column.namespace));
    if (vocabularies.size > 1) {
      ambiguous.push({
        code,
        columns: using
          .map((column) => ({ dataPath: column.dataPath, namespace: column.namespace }))
          .sort((a, b) => (a.dataPath < b.dataPath ? -1 : a.dataPath > b.dataPath ? 1 : 0)),
      });
    }
  });

  // 3. Plain columns whose only source for a name is an empty table cell ------
  const emptyNames = [];
  languages.forEach((language) => {
    const seen = new Set();
    (tables[language] || []).forEach((row) => {
      if (!isBlank(row.name) || seen.has(row.code)) return;
      seen.add(row.code);
      const plainColumns = (columns || [])
        .filter((column) => column.namespace === "" && usageSets.get(column.dataPath)?.has(row.code))
        .map((column) => column.dataPath)
        .sort();
      if (plainColumns.length > 0) emptyNames.push({ language, code: row.code, columns: plainColumns });
    });
  });
  emptyNames.sort((a, b) =>
    a.language !== b.language ? (a.language < b.language ? -1 : 1) : a.code < b.code ? -1 : a.code > b.code ? 1 : 0
  );

  return { overrides, ambiguous, emptyNames };
}

/**
 * Short, language-neutral rendering of a code list for log messages:
 * the first `limit` codes, then "..." and the number left.
 *
 * @param {string[]} codes
 * @param {number} [limit=8]
 * @returns {string}
 */
export function summarizeCodes(codes, limit = 8) {
  if (codes.length <= limit) return codes.join(", ");
  return codes.slice(0, limit).join(", ") + ", \u2026 +" + (codes.length - limit);
}

/**
 * Describes a column reference as "path (namespace)", or just "path" for a
 * plain column (language-neutral, so it can sit inside any translated message).
 *
 * @param {ColumnRef} column
 * @returns {string}
 */
export function describeColumn(column) {
  return column.namespace ? `${column.dataPath} (${column.namespace})` : column.dataPath;
}
