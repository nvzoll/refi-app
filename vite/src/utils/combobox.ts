import {
  useCombobox,
  UseComboboxState,
  UseComboboxStateChangeOptions,
} from "downshift";

export const ignoreInputClick = <Item>(
  state: UseComboboxState<Item>,
  { type, changes }: UseComboboxStateChangeOptions<Item>
): Partial<UseComboboxState<Item>> =>
  type === useCombobox.stateChangeTypes.InputClick ? state : changes;

export const showSelectionWhenClosed = (
  state: UseComboboxState<string>,
  actionAndChanges: UseComboboxStateChangeOptions<string>
): Partial<UseComboboxState<string>> => {
  const changes = ignoreInputClick(state, actionAndChanges);
  if (changes.isOpen) {
    return changes;
  }
  const selectedItem = changes.selectedItem ?? state.selectedItem;
  return { ...changes, selectedItem, inputValue: selectedItem ?? "" };
};
