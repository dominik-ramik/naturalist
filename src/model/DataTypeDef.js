/**
 * Parser for the "Data type" cell of the Custom data definition table.
 *
 * The cell holds a type word optionally followed by a qualifier:
 *
 *   text                  -> { base: "text",       qualifier: "" }
 *   list comma            -> { base: "list",       qualifier: "comma" }
 *   list [ | ]            -> { base: "list",       qualifier: "[ | ]" }
 *   mapregions iso2       -> { base: "mapregions", qualifier: "iso2" }
 *
 * `base` is the first whitespace-delimited word exactly as written (the type
 * word keeps its case-sensitive check elsewhere). `qualifier` is everything
 * after it with runs of whitespace collapsed to a single space, which is what
 * the former inline `list <separator>` split produced.
 *
 * Pure: no imports, safe to use from Node tests and the docs build.
 *
 * @param {*} raw  the raw cell value (anything non-string is stringified)
 * @returns {{ base: string, qualifier: string }}
 */
export function parseDataTypeDef(raw) {
  const parts = String(raw ?? "")
    .trim()
    .split(/\s+/)
    .filter((part) => part !== "");
  return {
    base: parts[0] ?? "",
    qualifier: parts.slice(1).join(" "),
  };
}
