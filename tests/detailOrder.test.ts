// Unit tests for the detail-page browsing scope
// (client/src/detailOrder.ts): entering from 最近新增 (list shows
// only the newest 10) must browse ALL cards newest-to-oldest
// （共數十張）, per the user's 2026-12-27 clarification.
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  resolveDetailOrderIds,
  snapshotDetailOrder,
  snapshotDetailOrderForNewCard,
} from "../client/src/detailOrder";

// All 85 cards, newest first (id desc stands in for createdAt desc).
const recentAllIds = Array.from({ length: 85 }, (_, i) => 85 - i);
const listIds = Array.from({ length: 85 }, (_, i) => i + 1);

describe("detail browsing scope", () => {
  test("recent entry snapshots all 85 cards newest-to-oldest", () => {
    const snapshot = snapshotDetailOrder("recent", recentAllIds, listIds);
    expect(snapshot).toEqual(recentAllIds);
    expect(snapshot.length).toBe(85);
    expect(snapshot[0]).toBe(85);
    expect(snapshot[84]).toBe(1);
  });

  test("list entry snapshots the full current list order", () => {
    expect(snapshotDetailOrder("list", recentAllIds, listIds)).toEqual(listIds);
  });

  test("snapshot wins even if the source marker is overwritten", () => {
    const snapshot = snapshotDetailOrder("recent", recentAllIds, listIds);
    for (const source of ["recent", "list", null] as const) {
      expect(
        resolveDetailOrderIds({
          source,
          cardId: 85,
          snapshotIds: snapshot,
          recentAllIds,
          listIds,
        }),
      ).toEqual(recentAllIds);
    }
  });

  test("recent source without snapshot is all cards newest-to-oldest", () => {
    const resolved = resolveDetailOrderIds({
      source: "recent",
      cardId: 76, // 10th newest: still browses past the recent 10
      snapshotIds: null,
      recentAllIds,
      listIds,
    });
    expect(resolved).toEqual(recentAllIds);
    expect(resolved.indexOf(76)).toBe(9);
    expect(resolved[10]).toBe(75);
  });

  test("card missing from summaries still browses all after itself", () => {
    const resolved = resolveDetailOrderIds({
      source: "recent",
      cardId: 999,
      snapshotIds: null,
      recentAllIds,
      listIds,
    });
    expect(resolved).toEqual([999, ...recentAllIds]);
  });

  test("new card saved into detail browses all, itself first", () => {
    const snapshot = snapshotDetailOrderForNewCard(86, recentAllIds);
    expect(snapshot).toEqual([86, ...recentAllIds]);
    expect(snapshot.length).toBe(86);
  });

  test("stale snapshot for another card does not hijack the scope", () => {
    expect(
      resolveDetailOrderIds({
        source: "list",
        cardId: 999,
        snapshotIds: recentAllIds,
        recentAllIds,
        listIds,
      }),
    ).toEqual(listIds);
  });
});
