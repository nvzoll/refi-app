import { describe, expect, test } from "bun:test";
import { useCombobox, UseComboboxState } from "downshift";
import { showSelectionWhenClosed } from "./combobox";

const { InputBlur, InputChange, InputKeyDownEscape } =
  useCombobox.stateChangeTypes;

const typing: UseComboboxState<string> = {
  isOpen: true,
  highlightedIndex: -1,
  selectedItem: "id",
  inputValue: "na",
};

const closed: UseComboboxState<string> = {
  ...typing,
  isOpen: false,
  inputValue: "id",
};

describe("showSelectionWhenClosed", () => {
  test("keeps the typed text while the menu is open", () => {
    const changes = { ...typing, inputValue: "nam" };
    expect(
      showSelectionWhenClosed(typing, { type: InputChange, changes })
    ).toEqual(changes);
  });

  test("puts the selection back when the menu closes on unmatched text", () => {
    expect(
      showSelectionWhenClosed(typing, {
        type: InputBlur,
        changes: { ...typing, isOpen: false },
      })
    ).toMatchObject({ selectedItem: "id", inputValue: "id" });
  });

  test("keeps the selection when Escape on a closed menu clears it", () => {
    expect(
      showSelectionWhenClosed(closed, {
        type: InputKeyDownEscape,
        changes: { ...closed, selectedItem: null, inputValue: "" },
      })
    ).toMatchObject({ selectedItem: "id", inputValue: "id" });
  });
});
