import { describe, expect, it } from "vitest";

import {
  C2M_LEVELSET_JSON_V1_SCHEMA,
  createLevelsetEntry,
  createSingleLevelset,
  getSelectedLevelEntry,
  replaceLevelsetEntryDoc,
} from "../src/c2g/c2gLevelsetJsonV1.js";
import { paintMapCells } from "../web/src/editor/levelEditing.js";
import { createMinimalC2gText, parseC2gText } from "../src/c2g/c2gText.js";
import { createEmptyC2mDoc } from "../web/src/editor/createEmptyC2mDoc.js";
import {
  commitHistoryEvent,
  createEditorHistory,
  redoEditorHistory,
  undoEditorHistory,
} from "../web/src/editor/editorHistory.js";

describe("editor history", () => {
  it("tracks selected level replacement with undo and redo", () => {
    const baseDoc = createEmptyC2mDoc();
    const withTitle = {
      ...baseDoc,
      title: "Alpha",
    };
    const withAuthor = {
      ...withTitle,
      author: "Joshua Bone",
    };

    const baseLevelset = createSingleLevelset(baseDoc, {
      fileName: "001_alpha.c2m",
      source: "existing",
    });
    const titledLevelset = replaceLevelsetEntryDoc(baseLevelset, 0, withTitle);
    const authoredLevelset = replaceLevelsetEntryDoc(titledLevelset, 0, withAuthor);

    let history = createEditorHistory(baseLevelset);
    history = commitHistoryEvent(history, {
      type: "replace-levelset",
      levelset: titledLevelset,
    });
    history = commitHistoryEvent(history, {
      type: "replace-levelset",
      levelset: authoredLevelset,
    });

    expect(getSelectedLevelEntry(history.doc, history.selectedLevelIndex)?.doc).toEqual(withAuthor);

    history = undoEditorHistory(history);
    expect(getSelectedLevelEntry(history.doc, history.selectedLevelIndex)?.doc).toEqual(withTitle);

    history = undoEditorHistory(history);
    expect(getSelectedLevelEntry(history.doc, history.selectedLevelIndex)?.doc).toEqual(baseDoc);

    history = redoEditorHistory(history);
    expect(getSelectedLevelEntry(history.doc, history.selectedLevelIndex)?.doc).toEqual(withTitle);

    history = redoEditorHistory(history);
    expect(getSelectedLevelEntry(history.doc, history.selectedLevelIndex)?.doc).toEqual(withAuthor);
  });

  it("undoes and redoes map edits on the level selected when a set was restored", () => {
    const first = createSingleLevelset(createEmptyC2mDoc(), { fileName: "first.c2m" });
    const second = createEmptyC2mDoc({ width: 10, height: 10 });
    const restored = {
      ...first,
      c2g: parseC2gText(createMinimalC2gText(first.setName, ["first.c2m", "second.c2m"])),
      levels: [
        ...first.levels,
        createLevelsetEntry(second, { relativePath: "second.c2m", source: "existing" }),
      ],
    };
    const painted = { ...second, map: paintMapCells(second.map!, [0], "WALL") };
    const paintedAgain = { ...painted, map: paintMapCells(painted.map, [1], "WATER") };

    let history = createEditorHistory(restored, 1);
    for (const edit of [painted, paintedAgain]) {
      history = commitHistoryEvent(history, {
        type: "replace-levelset",
        levelset: replaceLevelsetEntryDoc(history.doc, history.selectedLevelIndex, edit),
      });
    }

    for (const [step, expected] of [
      [undoEditorHistory, painted],
      [undoEditorHistory, second],
      [redoEditorHistory, painted],
      [redoEditorHistory, paintedAgain],
    ] as const) {
      history = step(history);
      expect(history.selectedLevelIndex).toBe(1);
      expect(history.doc.levels[history.selectedLevelIndex]?.doc.map).toEqual(expected.map);
      expect(history.doc.levels[0]).toBe(first.levels[0]);
    }
  });

  it("tracks selected level changes and drops the redo branch after a new edit", () => {
    const firstDoc = {
      ...createEmptyC2mDoc(),
      title: "First",
    };
    const secondDoc = {
      ...createEmptyC2mDoc(),
      title: "Second",
    };
    const thirdDoc = {
      ...createEmptyC2mDoc(),
      title: "Third",
    };

    const baseLevelset = {
      schema: C2M_LEVELSET_JSON_V1_SCHEMA,
      setName: "History Set",
      c2gFileName: "set.c2g",
      levels: [
        createLevelsetEntry(firstDoc, { relativePath: "001_first.c2m", source: "existing" }),
        createLevelsetEntry(secondDoc, { relativePath: "002_second.c2m", source: "existing" }),
      ],
      c2g: parseC2gText(createMinimalC2gText("History Set", ["001_first.c2m", "002_second.c2m"])),
    } as const;

    let history = createEditorHistory(baseLevelset);
    history = commitHistoryEvent(history, {
      type: "select-level",
      selectedLevelIndex: 1,
    });

    expect(history.selectedLevelIndex).toBe(1);
    expect(getSelectedLevelEntry(history.doc, history.selectedLevelIndex)?.doc.title).toBe(
      "Second",
    );

    history = undoEditorHistory(history);
    expect(history.selectedLevelIndex).toBe(0);

    history = commitHistoryEvent(history, {
      type: "replace-levelset",
      levelset: replaceLevelsetEntryDoc(baseLevelset, 0, thirdDoc),
    });

    expect(getSelectedLevelEntry(history.doc, history.selectedLevelIndex)?.doc.title).toBe("Third");
    expect(redoEditorHistory(history)).toBe(history);
  });

  it("lets replace-levelset update the selected level in the same undo step", () => {
    const firstDoc = {
      ...createEmptyC2mDoc(),
      title: "First",
    };
    const secondDoc = {
      ...createEmptyC2mDoc(),
      title: "Second",
    };

    const baseLevelset = {
      schema: C2M_LEVELSET_JSON_V1_SCHEMA,
      setName: "History Set",
      c2gFileName: "set.c2g",
      levels: [
        createLevelsetEntry(firstDoc, { relativePath: "001_first.c2m", source: "existing" }),
        createLevelsetEntry(secondDoc, { relativePath: "002_second.c2m", source: "existing" }),
      ],
      c2g: parseC2gText(createMinimalC2gText("History Set", ["001_first.c2m", "002_second.c2m"])),
    } as const;

    let history = createEditorHistory(baseLevelset);
    history = commitHistoryEvent(history, {
      type: "replace-levelset",
      levelset: baseLevelset,
      selectedLevelIndex: 1,
    });

    expect(history.selectedLevelIndex).toBe(1);

    history = undoEditorHistory(history);
    expect(history.selectedLevelIndex).toBe(0);
  });
});
