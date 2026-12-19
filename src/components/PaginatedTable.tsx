"use client";

import React, { useEffect, useState } from "react";

export const DEFAULT_TABLE_PAGE_SIZE = 10;

export function useTablePagination<T>(items: readonly T[], pageSize = DEFAULT_TABLE_PAGE_SIZE) {
  const safeSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage((prev) => Math.min(Math.max(1, prev), totalPages));
  }, [totalPages]);

  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * safeSize;
  const endIndex = Math.min(startIndex + safeSize, items.length);
  const pageItems = items.slice(startIndex, endIndex);

  return {
    page: currentPage,
    totalPages,
    pageItems,
    startIndex,
    endIndex,
    setPage,
  };
}

export function TablePager({
  page,
  totalPages,
  totalItems,
  startIndex,
  endIndex,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  totalItems: number;
  startIndex: number;
  endIndex: number;
  onPageChange: (nextPage: number) => void;
}) {
  if (totalItems <= 0 || totalPages <= 1) return null;

  return (
    <div className="table-pager" role="navigation" aria-label="Table pagination">
      <span>
        Showing {startIndex + 1}–{endIndex} of {totalItems}
      </span>
      <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
        <button
          type="button"
          className="btn ghost"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          ← Prev
        </button>
        <span className="mono" style={{ padding: "0 4px" }}>
          Page {page} / {totalPages}
        </span>
        <button
          type="button"
          className="btn ghost"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        >
          Next →
        </button>
      </div>
    </div>
  );
}

export function PaginatedTable({
  caption,
  head,
  rows,
  colSpan,
  pageSize = DEFAULT_TABLE_PAGE_SIZE,
  emptyMessage = "No records found.",
}: {
  caption?: string;
  head: React.ReactNode;
  rows: React.ReactNode[];
  colSpan: number;
  pageSize?: number;
  emptyMessage?: string;
}) {
  const { page, totalPages, pageItems, startIndex, endIndex, setPage } = useTablePagination(rows, pageSize);

  return (
    <div className="tablewrap">
      <table>
        {caption && (
          <caption className="small muted" style={{ textAlign: "left", padding: "8px 12px 4px" }}>
            {caption}
          </caption>
        )}
        <thead>{head}</thead>
        <tbody>
          {pageItems.length > 0 ? (
            pageItems
          ) : (
            <tr>
              <td colSpan={colSpan} className="small muted">
                {emptyMessage}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <TablePager
        page={page}
        totalPages={totalPages}
        totalItems={rows.length}
        startIndex={startIndex}
        endIndex={endIndex}
        onPageChange={setPage}
      />
    </div>
  );
}
