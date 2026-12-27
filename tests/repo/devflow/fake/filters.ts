// Linear's list filters, as far as the tool uses them. Anything not handled here is an error:
// a filter is never ignored.

export class FilterError extends Error {}

type Test<T> = (record: T, condition: never) => boolean;
export type Fields<T> = Record<string, Test<T>>;

function entries(what: string, condition: unknown): [string, unknown][] {
  const list = Object.entries((condition ?? {}) as Record<string, unknown>);
  if (list.length === 0) throw new FilterError(`empty filter on ${what}`);
  for (const [key, value] of list) {
    if (value === null || value === undefined) throw new FilterError(`null filter ${key}`);
  }
  return list;
}

/** A comparator such as `{ eq: … }` or `{ in: […] }` against one value. */
export function compare(value: string | number | null, condition: unknown): boolean {
  return entries("a value", condition).every(([op, wanted]) => {
    if (op === "eq") return value === wanted;
    if (op === "in") return (wanted as unknown[]).includes(value);
    if (op === "nin") return !(wanted as unknown[]).includes(value);
    if (op === "null") return (value === null) === wanted;
    if (op === "gte") {
      const from = Date.parse(wanted as string);
      if (Number.isNaN(from)) throw new FilterError(`the fake reads only dates in gte: ${wanted}`);
      return value !== null && Date.parse(String(value)) >= from;
    }
    throw new FilterError(`unknown comparator ${op}`);
  });
}

/** A filter object against a record; `{}` at the top matches everything. */
export function matches<T>(fields: Fields<T>, record: T, filter: unknown): boolean {
  if (filter === null || filter === undefined) return true;
  return Object.entries(filter as Record<string, unknown>).every(([key, condition]) => {
    const test = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (!test) throw new FilterError(`unknown filter ${key}`);
    if (condition === null) throw new FilterError(`null filter ${key}`);
    return test(record, condition as never);
  });
}

/** A filter on a related record, which may be missing: `{ null: true }` or conditions on it. */
export function related<T>(fields: Fields<T>, record: T | null, condition: unknown): boolean {
  return entries("a relation", condition).every(([key, value]) => {
    if (key === "null") return (record === null) === value;
    return record !== null && matches(fields, record, { [key]: value });
  });
}
