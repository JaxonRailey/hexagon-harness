import type { it } from "./it";

/** Stessa forma di it.ts, con le stringhe larghe (string) invece dei letterali: en.ts deve avere le stesse chiavi. */
type Widen<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => Widen<R>
    : T extends readonly (infer U)[]
      ? Widen<U>[]
      : T extends object
        ? { [K in keyof T]: Widen<T[K]> }
        : T;

export type Locale = Widen<typeof it>;
