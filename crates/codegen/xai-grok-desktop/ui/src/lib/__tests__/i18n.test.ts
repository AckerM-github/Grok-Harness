import { describe, expect, it } from "vitest";

import {
  DEFAULT_LANG_PREF,
  LANG_STORAGE_KEY,
  MESSAGES,
  createTranslator,
  readLangPref,
  resolveLang,
  translate,
  writeLangPref,
  type Lang,
} from "../i18n";

/** Minimal Storage stand-in so the test never touches the jsdom/node global. */
function fakeStorage(seed: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(seed));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  } as Storage;
}

describe("i18n dictionaries", () => {
  it("keeps the Chinese dictionary complete", () => {
    const enKeys = Object.keys(MESSAGES.en).sort();
    const zhKeys = Object.keys(MESSAGES.zh).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  it("never ships an empty string", () => {
    for (const lang of ["en", "zh"] as Lang[]) {
      for (const [key, value] of Object.entries(MESSAGES[lang])) {
        expect(value.trim(), `${lang}:${key}`).not.toBe("");
      }
    }
  });
});

describe("translate", () => {
  it("substitutes every named placeholder", () => {
    expect(translate("en", "composer.removeImage", { name: "shot.png" })).toBe(
      "Remove shot.png",
    );
    expect(translate("zh", "thought.done", { seconds: 8 })).toBe(
      MESSAGES.zh["thought.done"].replace("{seconds}", "8"),
    );
  });

  it("leaves unknown placeholders alone", () => {
    const rendered = translate("en", "header.waiting", {});
    expect(rendered).toContain("{elapsed}");
  });

  it("creates a bound translator", () => {
    const t = createTranslator("zh");
    expect(t("composer.send")).toBe(MESSAGES.zh["composer.send"]);
    expect(t("header.files", { count: 3 })).toContain("3");
  });
});

describe("resolveLang", () => {
  it("honours an explicit choice", () => {
    expect(resolveLang("en", "zh-CN")).toBe("en");
    expect(resolveLang("zh", "en-US")).toBe("zh");
  });

  it("follows the host locale when auto", () => {
    expect(resolveLang("auto", "zh-CN")).toBe("zh");
    expect(resolveLang("auto", "zh-Hant-TW")).toBe("zh");
    expect(resolveLang("auto", "en-US")).toBe("en");
    expect(resolveLang("auto", "de-DE")).toBe("en");
  });
});

describe("language preference storage", () => {
  it("round-trips a valid preference", () => {
    const storage = fakeStorage();
    writeLangPref("zh", storage);
    expect(storage.getItem(LANG_STORAGE_KEY)).toBe("zh");
    expect(readLangPref(storage)).toBe("zh");
  });

  it("falls back to auto for unknown values", () => {
    const storage = fakeStorage({ [LANG_STORAGE_KEY]: "fr" });
    expect(readLangPref(storage)).toBe(DEFAULT_LANG_PREF);
  });

  it("survives a throwing storage", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    } as unknown as Storage;
    expect(readLangPref(broken)).toBe(DEFAULT_LANG_PREF);
    expect(() => writeLangPref("zh", broken)).not.toThrow();
  });
});
