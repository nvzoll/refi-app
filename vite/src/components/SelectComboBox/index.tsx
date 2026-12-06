import { Input } from "@zendeskgarden/react-forms";
import classNames from "classnames";
import { useCombobox } from "downshift";
import { showSelectionWhenClosed } from "@/utils/combobox";
import { ReactElement, useState } from "react";

interface ISelectComboBoxProps<T> {
  items: T[];
  selectedItem: T;
  handleSelectedItemChange: (item: T) => void;
  className?: string;
}

const SelectComboBox = ({
  items,
  selectedItem,
  handleSelectedItemChange,
  className,
}: ISelectComboBoxProps<string>): ReactElement => {
  const [query, setQuery] = useState("");
  const visibleItems = items.filter((item) =>
    item.toLowerCase().startsWith(query.toLowerCase())
  );

  const {
    isOpen,
    getToggleButtonProps,
    getMenuProps,
    getInputProps,
    highlightedIndex,
    getItemProps,
  } = useCombobox({
    items: visibleItems,
    selectedItem,
    stateReducer: showSelectionWhenClosed,
    onSelectedItemChange: ({ selectedItem }) => {
      if (selectedItem != null) {
        handleSelectedItemChange(selectedItem);
      }
    },
    onInputValueChange: ({ type, inputValue }) => {
      if (type !== useCombobox.stateChangeTypes.InputChange) {
        return;
      }
      setQuery(inputValue);
      if (items.includes(inputValue)) {
        handleSelectedItemChange(inputValue);
      }
    },
    onIsOpenChange: ({ isOpen }) => {
      if (!isOpen) {
        setQuery("");
      }
    },
  });

  return (
    <div className={classNames("relative", className)}>
      <div className="relative">
        <Input {...getInputProps({ className: "pr-4 truncate" })} isCompact />
        <button
          type="button"
          {...getToggleButtonProps()}
          aria-label="toggle menu"
          className="absolute transform -translate-y-1/2 top-1/2 right-1"
        >
          <svg
            className="w-4 text-gray-500"
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M19 9l-7 7-7-7"
            />
          </svg>
        </button>
      </div>
      <ul
        {...getMenuProps({ style: { minWidth: "100px" } })}
        className={classNames(
          "absolute z-20 max-w-md w-auto overflow-y-auto bg-white border border-gray-300 shadow-md max-h-64 top-8 text-sm text-gray-900 dark:bg-gray-800 dark:border-gray-600 dark:text-gray-200",
          {
            "opacity-0 pointer-events-none":
              !isOpen || visibleItems.length === 0,
          }
        )}
      >
        {visibleItems.map((item, index) => (
          <li
            key={`${item}${index}`}
            {...getItemProps({ item, index })}
            className={classNames("h-7 p-1 truncate cursor-pointer", {
              ["bg-blue-200 dark:bg-blue-800"]: highlightedIndex === index,
            })}
          >
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
};

export default SelectComboBox;
