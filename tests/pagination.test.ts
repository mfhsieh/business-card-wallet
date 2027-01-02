// Unit tests for list pagination (server/src/pagination.ts).
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  LIST_PAGE_DEFAULT,
  LIST_PAGE_MAX,
  paginate,
} from "../server/src/pagination";

describe("paginate", () => {
  test("first page reports hasMore and nextOffset", () => {
    const items = Array.from({ length: 250 }, (_, i) => i);
    const first = paginate(items, LIST_PAGE_DEFAULT, 0);
    expect(first.page).toHaveLength(100);
    expect(first.page[0]).toBe(0);
    expect(first.filteredTotal).toBe(250);
    expect(first.hasMore).toBe(true);
    expect(first.nextOffset).toBe(100);
  });

  test("paging through assembles every item exactly once, in order", () => {
    const items = Array.from({ length: 250 }, (_, i) => i);
    const assembled: number[] = [];
    let offset = 0;
    for (;;) {
      const { page, hasMore, nextOffset } = paginate(
        items,
        LIST_PAGE_DEFAULT,
        offset,
      );
      assembled.push(...page);
      if (!hasMore) break;
      offset = nextOffset;
    }
    expect(assembled).toEqual(items);
  });

  test("exact page boundary has no extra page", () => {
    const items = Array.from({ length: 200 }, (_, i) => i);
    const second = paginate(items, 100, 100);
    expect(second.page).toHaveLength(100);
    expect(second.hasMore).toBe(false);
    expect(second.nextOffset).toBe(200);
  });

  test("offset past the end and empty list return an empty page", () => {
    expect(paginate([1, 2, 3], 100, 10)).toEqual({
      page: [],
      filteredTotal: 3,
      hasMore: false,
      nextOffset: 10,
    });
    expect(paginate([], LIST_PAGE_DEFAULT, 0)).toEqual({
      page: [],
      filteredTotal: 0,
      hasMore: false,
      nextOffset: 0,
    });
  });

  test("page size bounds are the documented defaults", () => {
    expect(LIST_PAGE_DEFAULT).toBe(100);
    expect(LIST_PAGE_MAX).toBe(500);
  });
});
