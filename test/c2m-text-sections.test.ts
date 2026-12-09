import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { C2M_LEVELSET_JSON_V1_SCHEMA, createLevelsetEntry } from "../src/c2g/c2gLevelsetJsonV1.js";
import { createMinimalC2gText, parseC2gText } from "../src/c2g/c2gText.js";
import { decodeC2mToJsonV1, encodeC2mFromJsonV1 } from "../src/c2m/c2mJsonV1.js";
import { createEmptyC2mDoc } from "../web/src/editor/createEmptyC2mDoc.js";
import { buildSavedLevelsetArchive } from "../web/src/saveLevelset.js";

type SectionInfo = {
  tag: string;
  offset: number;
  length: number;
  payload: Buffer;
};

const NULL_TERMINATED_TEXT_TAGS = new Set(["CC2M", "LOCK", "TITL", "AUTH", "VERS", "CLUE", "NOTE"]);

function readSections(bytes: Uint8Array): SectionInfo[] {
  const buffer = Buffer.from(bytes);
  const sections: SectionInfo[] = [];

  for (let offset = 0; offset + 8 <= buffer.length; ) {
    const tag = buffer.subarray(offset, offset + 4).toString("ascii");
    const length = buffer.readUInt32LE(offset + 4);
    const payloadOffset = offset + 8;
    if (tag === "END ") break;
    sections.push({
      tag,
      offset,
      length,
      payload: buffer.subarray(payloadOffset, payloadOffset + length),
    });
    offset = payloadOffset + length;
  }

  return sections;
}

function assertNotccOffsets(bytes: Uint8Array): void {
  const buffer = Buffer.from(bytes);

  for (let offset = 0; offset + 8 <= buffer.length; ) {
    const tag = buffer.subarray(offset, offset + 4).toString("ascii");
    const length = buffer.readUInt32LE(offset + 4);
    let cursor = offset + 8;
    const payloadStart = cursor;

    if (tag === "END ") return;

    if (NULL_TERMINATED_TEXT_TAGS.has(tag)) {
      while (cursor < buffer.length && buffer[cursor] !== 0) cursor++;
      if (cursor < buffer.length) cursor++;
    } else {
      cursor += length;
    }

    if (payloadStart + length !== cursor) {
      throw new Error("Offsets don't match up!");
    }

    offset = cursor;
  }
}

function dropTitleTerminator(bytes: Uint8Array): Uint8Array {
  const sections = readSections(bytes);
  const title = sections.find((section) => section.tag === "TITL");
  if (!title) throw new Error("Missing TITL section");
  if (title.payload.length <= 0 || title.payload[title.payload.length - 1] !== 0) {
    throw new Error("TITL section is already missing a terminator");
  }

  const buffer = Buffer.from(bytes);
  const before = buffer.subarray(0, title.offset);
  const header = Buffer.alloc(8);
  header.write("TITL", 0, "ascii");
  header.writeUInt32LE(title.length - 1, 4);
  const payload = title.payload.subarray(0, title.payload.length - 1);
  const after = buffer.subarray(title.offset + 8 + title.length);
  return Buffer.concat([before, header, payload, after]);
}

describe("c2m text sections", () => {
  it("repairs On the Contrary on standalone and set saves, changing only the NOTE chunk", () => {
    const name = "on-the-contrary.c2m";
    const original = readFileSync(new URL(`../fixtures/regressions/${name}`, import.meta.url));
    const doc = decodeC2mToJsonV1(original);
    const expected = [
      "[CLUE]",
      "These tiles block you if you're carrying the not-allowed item.",
      "[CLUE]",
      "Blue tanks travel in straight lines. They reverse with the blue button.",
      "[CLUE]",
      "Green toggle doors open and close with the green button. Toggle bombs swap with toggle chips.",
      "[CLUE]",
    ].join("\r\n");
    const sections = readSections(original);
    const note = sections.find((s) => s.tag === "NOTE")!;
    expect(note.payload.toString("latin1")).toBe(
      expected.split("\r\n").slice(0, -1).join("\n") + "\0",
    );

    const saved = Buffer.from(encodeC2mFromJsonV1(doc));
    const repaired = readSections(saved).find((s) => s.tag === "NOTE")!;
    expect(repaired.payload).toEqual(Buffer.from(expected + "\0", "latin1"));
    expect(saved.subarray(0, repaired.offset)).toEqual(original.subarray(0, note.offset));
    expect(saved.subarray(repaired.offset + 8 + repaired.length)).toEqual(
      original.subarray(note.offset + 8 + note.length),
    );
    expect(Buffer.from(encodeC2mFromJsonV1(decodeC2mToJsonV1(saved)))).toEqual(saved);

    const pack = buildSavedLevelsetArchive({
      schema: C2M_LEVELSET_JSON_V1_SCHEMA,
      setName: "Hints",
      c2gFileName: "hints.c2g",
      levels: [createLevelsetEntry(doc, { relativePath: name, source: "existing" })],
      c2g: parseC2gText(createMinimalC2gText("Hints", [name])),
    });
    expect(Buffer.from(unzipSync(pack.bytes)[name]!)).toEqual(saved);
  });

  it("formats new and edited hints while retaining empty hints, hard breaks and other directives", () => {
    const doc = {
      ...createEmptyC2mDoc(),
      clue: "default\rsecond line",
      note: "Intro\r[CLUE]\r\n[clue] one\ncontinued\r[COM]\rcomment",
    };
    const parsed = decodeC2mToJsonV1(encodeC2mFromJsonV1(doc));
    expect(parsed.clue).toBe("default\r\nsecond line");
    expect(parsed.note).toBe(
      "Intro\r\n[CLUE]\r\n[CLUE]\r\none\r\ncontinued\r\n[CLUE]\r\n[COM]\r\ncomment",
    );
    const edited = { ...parsed, note: parsed.note!.replaceAll("\r\n", "\n") };
    expect(decodeC2mToJsonV1(encodeC2mFromJsonV1(edited)).note).toBe(parsed.note);
  });

  it("preserves author notes after the final hint and plain notes that mention the tag", () => {
    const map = {
      width: 1,
      height: 1,
      tiles: [{ tile: "CHIP", dir: "N", lower: "CLUE" }],
    } as const;
    for (const note of [
      "[CLUE]\r\nOne\r\n[CLUE]\r\n\r\nCredits",
      "Use [CLUE] for hints.\nCredits",
    ]) {
      const doc = { ...createEmptyC2mDoc(), map, note };
      expect(decodeC2mToJsonV1(encodeC2mFromJsonV1(doc)).note).toBe(note);
    }
  });

  it("writes spec-compliant null terminators and repairs malformed text chunks on re-save", () => {
    const bytes = encodeC2mFromJsonV1({
      ...createEmptyC2mDoc({ width: 10, height: 10 }),
      title: "Level 2",
      author: "Joshua Bone",
    });

    const sections = readSections(bytes);
    expect(sections.find((section) => section.tag === "CC2M")?.payload.at(-1)).toBe(0);
    expect(sections.find((section) => section.tag === "TITL")?.payload.at(-1)).toBe(0);
    expect(sections.find((section) => section.tag === "AUTH")?.payload.at(-1)).toBe(0);
    expect(() => assertNotccOffsets(bytes)).not.toThrow();

    const reparsed = decodeC2mToJsonV1(bytes);
    expect(reparsed.fileVersion).toBe("7");
    expect(reparsed.title).toBe("Level 2");
    expect(reparsed.author).toBe("Joshua Bone");

    const malformed = dropTitleTerminator(bytes);
    expect(() => assertNotccOffsets(malformed)).toThrow("Offsets don't match up!");

    const repaired = encodeC2mFromJsonV1(decodeC2mToJsonV1(malformed));
    expect(() => assertNotccOffsets(repaired)).not.toThrow();
    expect(
      readSections(repaired)
        .find((section) => section.tag === "TITL")
        ?.payload.at(-1),
    ).toBe(0);
  });
});
