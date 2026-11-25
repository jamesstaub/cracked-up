/**
 * DEPRECATED ALIASES. Everything that keeps an old name working lives here, and the one call that
 * installs each set sits at the bottom of the file that defines the class (search for
 * `installBusAliases`). To drop the old forms, delete this file and those calls, and the
 * `@deprecated` signatures in `src/api/graph.ts`.
 *
 *   bus.chain()   -> bus.send()      (also on a bus's inserts and a remote's bus)
 *   bus.to(null)  -> bus.detach()
 */

const warned = new Set<string>();

/** Logs one console warning per old form for the life of the page, naming its replacement. */
export function warnDeprecated(oldForm: string, replacement: string): void {
  if (warned.has(oldForm)) return;
  warned.add(oldForm);
  console.warn(`cracked-up: ${oldForm} is deprecated and will be removed; use ${replacement}.`);
}

/** For tests: forget which warnings were given. */
export function resetDeprecationWarnings(): void {
  warned.clear();
}

interface BusLike {
  send(): unknown;
  detach(): unknown;
  to(target: unknown): unknown;
}

/** Gives a class with `send`, `detach` and `to` the old `chain()` and `to(null)`. */
export function installBusAliases(proto: object): void {
  const target = proto as BusLike & { chain?: () => unknown };
  const to = target.to;
  target.chain = function (this: BusLike) {
    warnDeprecated('bus.chain()', 'bus.send()');
    return this.send();
  };
  target.to = function (this: BusLike, destination: unknown) {
    if (destination === null) warnDeprecated('bus.to(null)', 'bus.detach()');
    return to.call(this, destination);
  };
}
