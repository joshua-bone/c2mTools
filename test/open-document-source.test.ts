import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { encodeC2mFromJsonV1 } from "../src/c2m/c2mJsonV1.js";
import { createMinimalC2gText } from "../src/c2g/c2gText.js";
import {
  parseC2mLevelsetJsonV1,
  stringifyC2mLevelsetJsonV1,
} from "../src/c2g/c2gLevelsetJsonV1.js";
import { applyRawC2gTextToLevelset } from "../web/src/c2gEditing.js";
import { createEmptyC2mDoc } from "../web/src/editor/createEmptyC2mDoc.js";
import { loadLevelsetFromOpenedDocumentSource } from "../web/src/openDocumentSource.js";
import { buildSavedLevelsetArchive } from "../web/src/saveLevelset.js";

const textEncoder = new TextEncoder();

function encodeLevel(title: string): Uint8Array {
  return encodeC2mFromJsonV1({
    ...createEmptyC2mDoc(),
    title,
  });
}

describe("open document source", () => {
  it("opens a single .c2m as a one-level set", () => {
    const loaded = loadLevelsetFromOpenedDocumentSource({
      kind: "file",
      name: "alpha.c2m",
      bytes: encodeLevel("Alpha"),
    });

    expect(loaded.fileName).toBe("alpha.c2m");
    expect(loaded.levelset.setName).toBe("Alpha");
    expect(loaded.levelset.levels).toHaveLength(1);
    expect(loaded.levelset.levels[0]?.relativePath).toBe("alpha.c2m");
    expect(loaded.levelset.levels[0]?.doc.title).toBe("Alpha");
  });

  it("opens a folder with a root c2g and preserves c2g order", () => {
    const loaded = loadLevelsetFromOpenedDocumentSource({
      kind: "collection",
      name: "Episode Pack",
      entries: [
        {
          relativePath: "set.c2g",
          bytes: textEncoder.encode(
            createMinimalC2gText("Episode Pack", ["levels/002_beta.c2m", "levels/001_alpha.c2m"]),
          ),
        },
        {
          relativePath: "levels/001_alpha.c2m",
          bytes: encodeLevel("Alpha"),
        },
        {
          relativePath: "levels/002_beta.c2m",
          bytes: encodeLevel("Beta"),
        },
      ],
    });

    expect(loaded.fileName).toBe("Episode Pack");
    expect(loaded.levelset.c2gFileName).toBe("set.c2g");
    expect(loaded.levelset.levels.map((level) => level.relativePath)).toEqual([
      "levels/002_beta.c2m",
      "levels/001_alpha.c2m",
    ]);
    expect(loaded.levelset.levels.map((level) => level.doc.title)).toEqual(["Beta", "Alpha"]);
  });

  it("opens a folder without a c2g using lexicographic order", () => {
    const loaded = loadLevelsetFromOpenedDocumentSource({
      kind: "collection",
      name: "No Order Yet",
      entries: [
        {
          relativePath: "b/020_beta.c2m",
          bytes: encodeLevel("Beta"),
        },
        {
          relativePath: "a/010_alpha.c2m",
          bytes: encodeLevel("Alpha"),
        },
      ],
    });

    expect(loaded.fileName).toBe("No Order Yet");
    expect(loaded.levelset.c2gFileName).toBe("set.c2g");
    expect(loaded.levelset.levels.map((level) => level.relativePath)).toEqual([
      "a/010_alpha.c2m",
      "b/020_beta.c2m",
    ]);
    expect(loaded.warnings).toContain("No root .c2g found; synthesized set.c2g.");
  });

  it("opens a zip with nested levels beneath a shared root folder", () => {
    const zipBytes = zipSync({
      "pack/set.c2g": textEncoder.encode(
        createMinimalC2gText("Packed Set", ["episodes/002_beta.c2m", "episodes/001_alpha.c2m"]),
      ),
      "pack/episodes/001_alpha.c2m": encodeLevel("Alpha"),
      "pack/episodes/002_beta.c2m": encodeLevel("Beta"),
    });

    const loaded = loadLevelsetFromOpenedDocumentSource({
      kind: "file",
      name: "pack.zip",
      bytes: zipBytes,
    });

    expect(loaded.fileName).toBe("pack");
    expect(loaded.levelset.setName).toBe("Packed Set");
    expect(loaded.levelset.levels.map((level) => level.relativePath)).toEqual([
      "episodes/002_beta.c2m",
      "episodes/001_alpha.c2m",
    ]);
  });

  it("uses the only .c2g in an archive even when it is not at the root", () => {
    const zipBytes = zipSync({
      "__MACOSX/jbonemisfits/._jbone_misfits.c2g": textEncoder.encode(""),
      "jbonemisfits/.DS_Store": textEncoder.encode(""),
      "jbonemisfits/jbone_misfits.c2g": textEncoder.encode(
        'game "Jbone Misfits"\nmap "misfit.c2m"\n',
      ),
      "jbonemisfits/misfit.c2m": encodeLevel("Misfit"),
    });

    const loaded = loadLevelsetFromOpenedDocumentSource({
      kind: "file",
      name: "jbonemisfits.zip",
      bytes: zipBytes,
    });

    expect(loaded.fileName).toBe("jbonemisfits");
    expect(loaded.levelset.setName).toBe("Jbone Misfits");
    expect(loaded.levelset.c2gFileName).toBe("jbone_misfits.c2g");
    expect(loaded.levelset.levels.map((level) => level.relativePath)).toEqual(["misfit.c2m"]);
    expect(loaded.warnings).toEqual([]);
  });

  it("keeps mixed-case map references in order and unlisted files outside the saved manifest", () => {
    const rawText = 'game "Pack"\n; intro\nmusic "theme" map "maps\\\\Two.c2m"\nmap "../one.c2m"\n';
    const extra = encodeLevel("Spare");
    const loaded = loadLevelsetFromOpenedDocumentSource({
      kind: "file",
      name: "pack.zip",
      bytes: zipSync({
        "pack/set.c2g": textEncoder.encode(rawText),
        "pack/MAPS/Two.C2M": encodeLevel("Two"),
        "one.c2m": encodeLevel("One"),
        "spare.c2m": extra,
      }),
    });
    const expectedPaths = ["pack/MAPS/Two.C2M", "one.c2m"];
    expect(loaded.warnings).toEqual([]);
    expect(loaded.levelset.levels.map((level) => level.relativePath)).toEqual(expectedPaths);

    const restored = parseC2mLevelsetJsonV1(
      JSON.parse(stringifyC2mLevelsetJsonV1(loaded.levelset)),
    );
    const edited = applyRawC2gTextToLevelset(restored, rawText, 1);
    expect(edited.selectedLevelIndex).toBe(1);
    const saved = buildSavedLevelsetArchive(edited.levelset);
    expect(saved.c2gText).toBe(rawText.replace("maps\\\\Two.c2m", "MAPS/Two.C2M"));
    expect(unzipSync(saved.bytes)["spare.c2m"]).toEqual(Uint8Array.from(extra));
    const reopened = loadLevelsetFromOpenedDocumentSource({
      kind: "file",
      name: "pack.zip",
      bytes: saved.bytes,
    });
    expect(reopened.warnings).toEqual([]);
    expect(reopened.levelset.levels.map((level) => level.relativePath)).toEqual(expectedPaths);
  });

  it("prefers exact matches and reports ambiguous or missing references", () => {
    const loaded = loadLevelsetFromOpenedDocumentSource({
      kind: "collection",
      name: "Case variants",
      entries: [
        {
          relativePath: "set.c2g",
          bytes: textEncoder.encode(
            createMinimalC2gText("Case variants", ["MAP.c2m", "Map.c2m", "missing.c2m"]),
          ),
        },
        { relativePath: "map.c2m", bytes: encodeLevel("Lowercase") },
        { relativePath: "MAP.c2m", bytes: encodeLevel("Uppercase") },
      ],
    });
    expect(loaded.levelset.levels.map((level) => level.doc.title)).toEqual(["Uppercase"]);
    expect(loaded.warnings).toHaveLength(2);
    expect(loaded.warnings[0]).toMatch(/Ambiguous C2G map path Map\.c2m/);
    expect(loaded.warnings[1]).toBe("C2G references missing level: missing.c2m");
  });

  it("uses the first .c2g when multiple are present", () => {
    const zipBytes = zipSync({
      "pack/a.c2g": textEncoder.encode('game "Alpha"\nmap "levels/one.c2m"\n'),
      "pack/b.c2g": textEncoder.encode('game "Beta"\nmap "levels/two.c2m"\n'),
      "pack/levels/one.c2m": encodeLevel("One"),
      "pack/levels/two.c2m": encodeLevel("Two"),
    });

    const loaded = loadLevelsetFromOpenedDocumentSource({
      kind: "file",
      name: "pack.zip",
      bytes: zipBytes,
    });

    expect(loaded.levelset.setName).toBe("Alpha");
    expect(loaded.levelset.c2gFileName).toBe("a.c2g");
    expect(loaded.levelset.levels.map((level) => level.doc.title)).toEqual(["One"]);
    expect(loaded.warnings).toContain("Multiple .c2g files found; using a.c2g.");
  });
});
