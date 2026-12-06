import { describe, expect, it } from "vitest";
import { deviceLang } from "./i18n";
import { en } from "./locales/en";
import { it as itLocale } from "./locales/it";

describe("lingua", () => {
  it("italiano solo se il dispositivo è in italiano", () => {
    expect(deviceLang(["it-IT"])).toBe("it");
    expect(deviceLang(["it"])).toBe("it");
    expect(deviceLang(["en-US", "it-IT"])).toBe("en");
    expect(deviceLang(["fr-FR"])).toBe("en");
    expect(deviceLang([])).toBe("en");
  });

  it("inglese e italiano hanno le stesse chiavi", () => {
    const keys = (o: unknown, p = ""): string[] =>
      o && typeof o === "object" && !Array.isArray(o)
        ? Object.entries(o).flatMap(([k, v]) => keys(v, `${p}${k}.`))
        : [p];
    expect(keys(en)).toEqual(keys(itLocale));
  });
});
