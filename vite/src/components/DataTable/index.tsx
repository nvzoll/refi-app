import {
  collectionWithQueryAtom,
  displayQueryVersionAtom,
  queryStatusAtom,
} from "@/atoms/firestore";
import {
  actionDeleteDoc,
  actionDuplicateDoc,
  actionSetFieldValue,
} from "@/atoms/firestore.action";
import {
  navigatorCollectionPathAtom,
  navigatorPathAtom,
  propertyListAtom,
  propertyListCoreAtom,
  sorterAtom,
} from "@/atoms/navigator";
import {
  actionAddFilter,
  actionExportDocCSV,
  actionExportDocJSON,
  actionExportViewCSV,
  actionExportViewJSON,
  actionRemoveProperty,
  actionSetProperty,
  actionSubmitQuery,
} from "@/atoms/navigator.action";
import { store } from "@/atoms/store";
import { actionToggleModalPickProperty } from "@/atoms/ui.action";
import { useContextMenu } from "@/hooks/contextMenu";
import { ClientDocumentSnapshot } from "@/types/ClientDocumentSnapshot";
import {
  getIdFromPath,
  getSampleColumn,
  ignoreBackdropEvent,
} from "@/utils/common";
import classNames from "classnames";
import { get, sumBy, throttle, uniqueId } from "es-toolkit/compat";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Spinner } from "@zendeskgarden/react-loaders";
import { Scrollbars } from "react-custom-scrollbars";
import {
  useFlexLayout,
  Row,
  useResizeColumns,
  useSortBy,
  useTable,
} from "react-table";
import { useAsync, useCustomCompareEffect } from "react-use";
import { AutoSizer } from "react-virtualized-auto-sizer";
import { FixedSizeList } from "react-window";
import { useAtomValue, useSetAtom } from "jotai";
import EditableCell, { IDReadOnlyField } from "../EditableCell";

const EASY_SCROLL_COLUMN_COUNT = 5;
const LOADING_INDICATOR_DELAY_MS = 150;

function TableWrapper({
  columns,
  data,
  queryVersion,
  showLoading,
  hasResult,
  error,
  onRowClick,
  onSortColumn,
}: {
  columns: any[];
  data: ClientDocumentSnapshot[];
  queryVersion: number | null;
  showLoading: boolean;
  hasResult: boolean;
  error: string | null;
  onRowClick: (
    e: React.MouseEvent<HTMLDivElement, MouseEvent>,
    doc: ClientDocumentSnapshot
  ) => void;
  onSortColumn: (
    sorter: {
      id: string;
      desc: boolean;
    }[]
  ) => void;
}) {
  const defaultColumn = React.useMemo(
    () => ({
      minWidth: 50,
      width: 100,
      maxWidth: 600,
    }),
    []
  );

  const {
    getTableProps,
    getTableBodyProps,
    headerGroups,
    rows,
    prepareRow,
    state,
  } = useTable<ClientDocumentSnapshot>(
    {
      columns,
      data,
      defaultColumn,
      disableMultiSort: false,
      manualSortBy: true,
    } as any,
    useSortBy,
    useResizeColumns,
    useFlexLayout
    // useBlockLayout
  );

  const tableState = state as any;

  const listRef = useRef();
  const headerRef = useRef<HTMLDivElement>(null);
  const newestDocRef = useRef<undefined | ClientDocumentSnapshot>(undefined);
  const scrollerRef = useRef(null);

  useEffect(() => {
    onSortColumn(tableState.sortBy);
  }, [tableState.sortBy]);

  useEffect(() => {
    (scrollerRef.current as any)?.scrollToTop();
    (listRef.current as any)?.scrollTo(0);
  }, [queryVersion]);

  useEffect(() => {
    return store.sub(navigatorPathAtom, () => {
      const docId = getIdFromPath(store.get(navigatorPathAtom));
      if (docId) {
        scrollToDocId(docId);
      }
    });
  }, [data]);

  // Hook to auto scroll to newest doc
  useCustomCompareEffect(
    () => {
      const newestDoc = data
        .filter((doc) => doc.isNew)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .pop();

      if (newestDoc && newestDoc.id !== newestDocRef.current?.id) {
        newestDocRef.current = newestDoc;
        scrollToDocId(newestDoc.id);
      }
    },
    [data.length],
    ([prevLength], [nextLength]) => {
      return prevLength <= nextLength;
    }
  );

  const scrollToDocId = useCallback(
    (id: string) => {
      const docElement = document.querySelector(`[data-id='${id}']`);
      if (docElement) {
        const observer = new IntersectionObserver(
          function (entries, observer) {
            if (!entries[0].isIntersecting) {
              docElement.scrollIntoView({ block: "center" });
            }
            // Ignore scroll if element is in view
            observer.disconnect();
          },
          { threshold: [1] }
        );
        observer.observe(docElement);
        return;
      }
      const dataIndex = data.findIndex((doc) => doc.id === id);
      const position = (listRef.current as any)?._getItemStyle(dataIndex);
      if (position && position.top >= 0) {
        (scrollerRef.current as any)?.scrollTop(position.top);
      }
    },
    [data]
  );

  const RenderRow = useCallback(
    ({
      data,
      index,
      style,
    }: {
      data: Row<ClientDocumentSnapshot>[];
      index: number;
      style: React.CSSProperties;
    }) => {
      const row = data[index];
      prepareRow(row);
      const rowOrigin = row.original as ClientDocumentSnapshot;
      const { key: rowKey, ...rowProps } = row.getRowProps({
        style: {
          ...style,
          minWidth: "100%",
          width: "auto",
        },
        key: rowOrigin.id,
      });
      return (
        <div
          key={rowKey}
          {...rowProps}
          className="border-b border-gray-300 dark:border-gray-600 hover:bg-gray-200 dark:hover:bg-gray-900 group dark:text-gray-200"
          data-id={rowOrigin.id}
          onClick={(e) => onRowClick(e, rowOrigin)}
        >
          {row.cells.map((cell) => {
            const { key: cellKey, ...cellProps } = cell.getCellProps();
            return (
              <div
                key={cellKey}
                {...cellProps}
                className="border-r border-gray-200 dark:border-gray-600 last:border-r-0 group-hover:border-gray-300"
                data-cm-template="rowContext"
                data-cm-id="rowContext"
                data-cm-payload-id={rowOrigin.id}
                data-cm-payload-path={rowOrigin.ref.path}
                data-cm-payload-column={cell.column.id}
              >
                {cell.render("Cell")}
              </div>
            );
          })}
        </div>
      );
    },
    [prepareRow]
  );

  const handleScroll = useCallback(
    ({ target }: React.UIEvent<HTMLElement>) => {
      if (columns.length < EASY_SCROLL_COLUMN_COUNT) {
        scrollWindowDebounce(target);
      }
    },
    [columns.length]
  );

  const handleScrollStop = useCallback(() => {
    if (columns.length >= EASY_SCROLL_COLUMN_COUNT) {
      const scrollTop = (scrollerRef.current as any)?.getScrollTop() || 0;
      const scrollLeft = (scrollerRef.current as any)?.getScrollLeft() || 0;
      (listRef.current as any)?.scrollTo(scrollTop);
      headerRef.current?.scrollTo(scrollLeft, 0);
    }
  }, [scrollerRef.current, columns.length]);

  const scrollWindowDebounce = useCallback(
    throttle(({ scrollTop, scrollLeft }) => {
      (listRef.current as any)?.scrollTo(scrollTop);
      headerRef.current?.scrollTo(scrollLeft, 0);
    }, 200),
    []
  );

  const isReloading = showLoading && hasResult;

  return (
    <AutoSizer
      box="border-box"
      style={{ overflow: "visible", height: 0, width: 0 }}
      renderProp={({ height, width }) => {
        if (!height || !width) {
          return null;
        }
        return (
          <table
            {...getTableProps()}
            className="w-full h-full border-b border-gray-300 dark:border-gray-600"
          >
            <thead>
              {headerGroups.map((headerGroup) => {
                const { key: headerGroupKey, ...headerGroupProps } =
                  headerGroup.getHeaderGroupProps({
                    style: {
                      width,
                      overflow: "hidden",
                      minWidth: "unset",
                    },

                    className:
                      "border-t border-b border-gray-300 dark:border-gray-600",
                  });
                return (
                  <div
                    key={headerGroupKey}
                    {...headerGroupProps}
                    ref={headerRef}
                  >
                    {headerGroup.headers.map((column) => {
                      const { key: headerKey, ...headerProps } =
                        column.getHeaderProps(
                          (column as any).getSortByToggleProps()
                        );
                      return (
                        <th
                          key={headerKey}
                          {...headerProps}
                          className="text-left text-gray-500 border-r border-gray-200 dark:border-gray-600"
                        >
                          <div
                            {...(column as any).getResizerProps({
                              onClick: ignoreBackdropEvent,
                            })}
                            className={classNames(
                              "w-px h-full inline-block transform translate-x-px hover:bg-gray-400 pl-1 absolute top-0 -right-px"
                            )}
                          />
                          {column.render("Header", {
                            isSorted: (column as any)?.isSorted,
                            isSortedDesc: (column as any).isSortedDesc,
                            toggleSortBy: (column as any).toggleSortBy,
                          })}
                        </th>
                      );
                    })}
                  </div>
                );
              })}
            </thead>
            <tbody {...getTableBodyProps()} className="relative block h-full">
              {isReloading && (
                <div className="absolute top-0 left-0 right-0 z-10 h-0.5 overflow-hidden bg-blue-100 pointer-events-none dark:bg-blue-900">
                  <div className="w-1/3 h-full bg-blue-500 loading-bar-indicator" />
                </div>
              )}
              <Scrollbars
                style={{
                  height: height - 36,
                  width,
                  opacity: isReloading ? 0.6 : 1,
                  transition: "opacity 150ms",
                }}
                autoHide
                onScroll={handleScroll}
                onScrollStop={handleScrollStop}
                hideTracksWhenNotNeeded
                ref={scrollerRef}
              >
                <FixedSizeList
                  height={height - 34}
                  itemCount={rows.length}
                  itemSize={36}
                  width={width}
                  itemData={rows}
                  itemKey={(id: number, data: Row<ClientDocumentSnapshot>[]) =>
                    data[id].original.id
                  }
                  ref={listRef}
                  style={{ overflow: false }}
                >
                  {RenderRow}
                </FixedSizeList>
              </Scrollbars>
              {showLoading && !hasResult && (
                <div
                  className="absolute top-0 left-0 flex items-center justify-center pointer-events-none"
                  style={{ height: height - 36, width }}
                >
                  <Spinner size="28" delayMS={0} />
                </div>
              )}
              {error && !hasResult && (
                <div
                  className="absolute top-0 left-0 flex items-center justify-center p-4 text-sm text-center text-red-600 select-text wrap-anywhere dark:text-red-400"
                  style={{ height: height - 36, width }}
                >
                  {error}
                </div>
              )}
            </tbody>
          </table>
        );
      }}
    />
  );
}

interface IColumnHeaderProps {
  fieldPath: string;
  collectionPath: string;
  isSorted: boolean;
  isSortedDesc: boolean;
  hidable?: boolean;
  toggleSortBy: (descending: boolean, isMulti: boolean) => void;
  isIdColumn?: boolean;
}

type IHeaderRenderProps = Omit<
  IColumnHeaderProps,
  "fieldPath" | "collectionPath" | "isIdColumn"
>;

function ColumnHeader({
  fieldPath,
  collectionPath,
  isSorted,
  isSortedDesc,
  toggleSortBy,
  hidable = true,
  isIdColumn = false,
}: IColumnHeaderProps) {
  // TODO: Move listener to outside component
  useContextMenu(
    "ADD",
    () => {
      actionToggleModalPickProperty(true);
    },
    fieldPath
  );

  useContextMenu(
    "HIDE",
    ({ column }: { column: string }) => {
      if (hidable) {
        actionRemoveProperty(collectionPath, column);
      }
    },
    fieldPath
  );

  useContextMenu(
    "ASC",
    () => {
      toggleSortBy(false, false);
    },
    fieldPath
  );

  useContextMenu(
    "DESC",
    () => {
      toggleSortBy(true, false);
    },
    fieldPath
  );

  useContextMenu(
    "FILTER",
    ({ column }: { column: string }) => {
      actionAddFilter(column, "==", collectionPath);
    },
    fieldPath
  );

  return (
    <div
      className="flex flex-row items-center justify-between p-1.5"
      data-cm-template={isIdColumn ? undefined : "columnHeaderContext"}
      data-cm-payload-column={fieldPath}
      data-cm-id={fieldPath}
    >
      <div className="font-semibold dark:text-gray-200 truncate dark:text-gray-100">
        {fieldPath}
      </div>
      {isSorted && (
        <span>
          {isSortedDesc ? (
            <svg
              className="w-4"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M3 4h13M3 8h9m-9 4h6m4 0l4-4m0 0l4 4m-4-4v12"
              />
            </svg>
          ) : (
            <svg
              className="w-4"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M3 4h13M3 8h9m-9 4h9m5-4v12m0 0l-4-4m4 4l4-4"
              />
            </svg>
          )}
        </span>
      )}
    </div>
  );
}

interface IRowContextPayload {
  id: string;
  path: string;
}

function DataTable() {
  const collectionPath = useAtomValue(navigatorCollectionPathAtom);
  const setPath = useSetAtom(navigatorPathAtom);
  const data = useAtomValue(collectionWithQueryAtom(collectionPath));
  const displayQueryVersion = useAtomValue(
    displayQueryVersionAtom(collectionPath)
  );
  const { isLoading, hasResult, error } = useAtomValue(
    queryStatusAtom(collectionPath)
  );
  const properties = useAtomValue(propertyListAtom(collectionPath));
  const [showLoading, setShowLoading] = useState(false);

  if (!isLoading && showLoading) {
    setShowLoading(false);
  }

  useEffect(() => {
    if (!isLoading) {
      return;
    }
    const timer = setTimeout(() => {
      setShowLoading(true);
    }, LOADING_INDICATOR_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [isLoading]);

  const showDelayedLoading = isLoading && showLoading;

  useAsync(async () => {
    // Auto set property if it haven't set
    const propertiesCore = store.get(propertyListCoreAtom(collectionPath));
    if (!propertiesCore && properties.length === 0 && data.length > 0) {
      actionSetProperty(collectionPath, getSampleColumn(data));
    }
  }, [collectionPath, properties, data]);

  const columnViewer = useMemo(() => {
    const docColumns = properties.map((key, index) => ({
      Header: (props: IHeaderRenderProps) => (
        <ColumnHeader
          {...props}
          fieldPath={key}
          collectionPath={collectionPath}
        />
      ),
      accessor: (originalRow: ClientDocumentSnapshot) => get(originalRow, key),
      id: key,
      width: Math.max(
        Math.min(
          key.length * 10,
          (sumBy(
            data,
            (row) => get(row.data(), key)?.toString()?.length || 100
          ) /
            (data.length || 1)) *
            10 // 1 character = 3px
        ),
        200
      ),
      Cell: ({ row, column, value }: { row: any; column: any; value: any }) => {
        return (
          <EditableCell
            value={value}
            key={column.id}
            row={row.original}
            column={column}
            tabIndex={row.index * row.cells.length + index}
          />
        );
      },
    }));

    return [
      {
        Header: (props: IHeaderRenderProps) => (
          <ColumnHeader
            {...props}
            fieldPath="_id"
            hidable={false}
            collectionPath={collectionPath}
            isIdColumn
          />
        ),
        id: "__id",
        accessor: "id",
        disableSortBy: true,
        Cell: ({
          value,
          row,
        }: {
          value: any;
          row: { original: ClientDocumentSnapshot };
        }) => <IDReadOnlyField value={value} isNew={row.original.isNew} />,
      },
      ...docColumns,
      {
        Header: () => (
          <div
            className="flex justify-center w-5 h-full text-gray-400 cursor-pointer"
            role="presentation"
            onClick={() => actionToggleModalPickProperty(true)}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 6v6m0 0v6m0-6h6m-6 0H6"
              />
            </svg>
          </div>
        ),
        width: 50,
        id: "addColumn",
        Cell: () => null,
      },
    ];
  }, [properties, collectionPath]);

  const handleRowClick = useCallback(
    (
      e: React.MouseEvent<HTMLDivElement, MouseEvent>,
      doc: ClientDocumentSnapshot
    ) => {
      setPath(doc.ref.path);
    },
    []
  );

  useContextMenu<IRowContextPayload>(
    "DUPLICATE",
    ({ path }) => {
      actionDuplicateDoc(path);
    },
    "rowContext"
  );

  useContextMenu(
    "CONVERT_NUMBER",
    ({ path, column }: { path: string; column: string }) => {
      actionSetFieldValue(path, column, "number");
    },
    "rowContext"
  );

  useContextMenu(
    "CONVERT_STRING",
    ({ path, column }: { path: string; column: string }) => {
      actionSetFieldValue(path, column, "string");
    },
    "rowContext"
  );

  useContextMenu(
    "CONVERT_BOOLEAN",
    ({ path, column }: { path: string; column: string }) => {
      actionSetFieldValue(path, column, "boolean");
    },
    "rowContext"
  );

  useContextMenu(
    "CONVERT_MAP",
    ({ path, column }: { path: string; column: string }) => {
      actionSetFieldValue(path, column, "map");
    },
    "rowContext"
  );

  useContextMenu(
    "CONVERT_ARRAY",
    ({ path, column }: { path: string; column: string }) => {
      actionSetFieldValue(path, column, "array");
    },
    "rowContext"
  );

  useContextMenu(
    "CONVERT_TIME",
    ({ path, column }: { path: string; column: string }) => {
      actionSetFieldValue(path, column, "timestamp");
    },
    "rowContext"
  );

  useContextMenu(
    "CONVERT_GEOPOINT",
    ({ path, column }: { path: string; column: string }) => {
      actionSetFieldValue(path, column, "geopoint");
    },
    "rowContext"
  );

  useContextMenu(
    "CONVERT_NULL",
    ({ path, column }: { path: string; column: string }) => {
      actionSetFieldValue(path, column, "null");
    },
    "rowContext"
  );

  useContextMenu<IRowContextPayload>(
    "EXPORT_CSV",
    ({ path }) => {
      actionExportDocCSV(path);
    },
    "rowContext"
  );

  useContextMenu<IRowContextPayload>(
    "EXPORT_JSON",
    ({ path }) => {
      actionExportDocJSON(path);
    },
    "rowContext"
  );

  useContextMenu<IRowContextPayload>(
    "EXPORT_VIEW_CSV",
    () => {
      actionExportViewCSV();
    },
    "rowContext"
  );

  useContextMenu<IRowContextPayload>(
    "EXPORT_VIEW_JSON",
    () => {
      actionExportViewJSON();
    },
    "rowContext"
  );

  useContextMenu<IRowContextPayload>(
    "DELETE",
    ({ path }) => {
      actionDeleteDoc(path);
    },
    "rowContext"
  );

  const handleSortColumn = useCallback(
    (sortBy: { id: string; desc: boolean }[]) => {
      store.set(
        sorterAtom(collectionPath),
        sortBy.map((sorter) => ({
          id: uniqueId("sorter_"),
          field: sorter.id,
          sort: sorter.desc ? "desc" : "asc",
        }))
      );

      actionSubmitQuery();
    },
    [collectionPath]
  );

  return (
    <div className="flex flex-col w-full h-full mt-2 border-l border-r border-gray-300 dark:border-gray-600">
      {error && hasResult && (
        <div
          role="alert"
          className="px-2 py-1 text-xs text-red-700 border-b border-red-200 select-text wrap-anywhere bg-red-50 dark:text-red-300 dark:bg-red-900/30 dark:border-red-800"
        >
          {error}
        </div>
      )}
      <div className="relative flex-1 min-h-0">
        <TableWrapper
          columns={columnViewer}
          data={data}
          queryVersion={displayQueryVersion}
          showLoading={showDelayedLoading}
          hasResult={hasResult}
          error={error}
          onRowClick={handleRowClick}
          onSortColumn={handleSortColumn}
        />
      </div>
    </div>
  );
}

export default DataTable;
