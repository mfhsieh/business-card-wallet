// Unit tests for the repo update check (server/src/updateCheck.ts).
// 2026-12-28 user「授權頁偵測 repo 有沒有新版；只是 md 檔修正
// 就不會顯示有新版」「單純有 commit 的版號就好」: version is
// the embedded commit only, and a main that is ahead by .md-only
// changes reads as up-to-date. Same day the update flow changed
// to copy-an-instruction-to-the-chat (no in-Space update request),
// so the instruction wording is pinned by test below.
// 2026-12-31 user「照建議改：repo 改佔位、檢查邏輯處理未設定」:
// the repo copy of CURRENT_COMMIT is an empty-string placeholder
// filled in at build/update time (a deployed Space holds its real
// commit); unset means the check returns unknown without calling
// GitHub and never prompts an update. Tests inject the current
// commit explicitly and never depend on the constant's value, so
// they pass both in the repo (placeholder) and in a Space (real
// commit).
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  classifyChangedFiles,
  buildUpdateInstruction,
  evaluateCompare,
  fetchUpdateStatus,
  isCurrentCommitUnset,
  parseUpdateCheckResult,
  unsetVersionResult,
} from "../server/src/updateCheck";

const NOW = "2026-12-28T10:00:00.000Z";
const EMBEDDED = "c".repeat(40);

function aheadPayload(
  files: { filename: string; previous_filename?: string }[],
  commits = [{ sha: "a".repeat(40), commit: { message: "新版\n\n細節" } }],
) {
  return {
    status: "ahead",
    ahead_by: commits.length,
    behind_by: 0,
    total_commits: commits.length,
    commits,
    files,
  };
}

describe("classifyChangedFiles", () => {
  test("md files are documents, everything else is code", () => {
    expect(
      classifyChangedFiles([
        { filename: "README.md" },
        { filename: "doc/system-architecture.md" },
      ]),
    ).toEqual({ changedFileCount: 2, codeFileCount: 0 });
    expect(
      classifyChangedFiles([
        { filename: "README.md" },
        { filename: "client/src/App.tsx" },
      ]),
    ).toEqual({ changedFileCount: 2, codeFileCount: 1 });
  });

  test("renames count by both names; extension case-insensitive", () => {
    // Code file renamed to .md is not a doc-only change.
    expect(
      classifyChangedFiles([
        { filename: "notes.md", previous_filename: "client/src/old.ts" },
      ]).codeFileCount,
    ).toBe(1);
    expect(
      classifyChangedFiles([{ filename: "CHANGELOG.MD" }]).codeFileCount,
    ).toBe(0);
    // LICENSE / images / config are not .md, so they prompt.
    expect(
      classifyChangedFiles([{ filename: "LICENSE" }]).codeFileCount,
    ).toBe(1);
  });
});

describe("evaluateCompare", () => {
  test("identical is up-to-date at the embedded commit", () => {
    const result = evaluateCompare(
      { status: "identical", ahead_by: 0, commits: [], files: [] },
      NOW,
      EMBEDDED,
    );
    expect(result.status).toBe("up-to-date");
    expect(result.currentCommit).toBe(EMBEDDED);
    expect(result.latestCommit).toBe(EMBEDDED);
    expect(result.docOnly).toBe(false);
  });

  test("ahead by .md-only changes does not show a new version", () => {
    const result = evaluateCompare(
      aheadPayload([
        { filename: "README.md" },
        { filename: "doc/system-architecture.md" },
      ]),
      NOW,
    );
    expect(result.status).toBe("up-to-date");
    expect(result.docOnly).toBe(true);
    expect(result.codeFileCount).toBe(0);
    expect(result.aheadBy).toBe(1);
  });

  test("ahead with a code change is an available update", () => {
    const result = evaluateCompare(
      aheadPayload([
        { filename: "README.md" },
        { filename: "server/src/actions.ts" },
      ]),
      NOW,
    );
    expect(result.status).toBe("update-available");
    expect(result.docOnly).toBe(false);
    expect(result.codeFileCount).toBe(1);
    expect(result.latestCommit).toBe("a".repeat(40));
    expect(result.latestMessage).toBe("新版");
  });

  test("behind/diverged is unknown, malformed payload is error", () => {
    for (const status of ["behind", "diverged"]) {
      const result = evaluateCompare(
        { status, ahead_by: 0, commits: [], files: [] },
        NOW,
      );
      expect(result.status).toBe("unknown");
      expect(result.message).not.toBe("");
    }
    expect(evaluateCompare(null, NOW).status).toBe("error");
    expect(evaluateCompare({ nope: true }, NOW).status).toBe("error");
  });

  test("a full 300-file list may hide code changes, so it prompts", () => {
    const files = Array.from({ length: 300 }, (_, i) => ({
      filename: `doc/page-${i}.md`,
    }));
    const result = evaluateCompare(aheadPayload(files), NOW);
    expect(result.status).toBe("update-available");
    expect(result.codeFileCount).toBe(0);
  });
});

describe("fetchUpdateStatus", () => {
  test("queries the compare endpoint for the current commit", async () => {
    let seenUrl = "";
    const fetchFn = (async (url: string) => {
      seenUrl = String(url);
      return new Response(
        JSON.stringify({
          status: "identical",
          ahead_by: 0,
          commits: [],
          files: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const result = await fetchUpdateStatus(fetchFn, EMBEDDED);
    expect(result.status).toBe("up-to-date");
    expect(seenUrl).toContain(
      `/repos/mfhsieh/business-card-wallet/compare/${EMBEDDED}...main`,
    );
  });

  test("unset version (empty placeholder) is unknown and never calls fetch", async () => {
    for (const unset of ["", "   "]) {
      let calls = 0;
      const fetchFn = (async () => {
        calls += 1;
        throw new Error("must not be called");
      }) as unknown as typeof fetch;
      const result = await fetchUpdateStatus(fetchFn, unset);
      expect(calls).toBe(0);
      expect(result.status).toBe("unknown");
      expect(result.message).toBe("版號未設定，無法檢查更新");
      expect(result.currentCommit).toBe("");
      expect(result.latestCommit).toBeNull();
      expect(result.aheadBy).toBe(0);
      expect(result.changedFileCount).toBe(0);
      expect(result.codeFileCount).toBe(0);
      expect(result.docOnly).toBe(false);
      expect(result.latestMessage).toBe("");
    }
    expect(isCurrentCommitUnset("")).toBe(true);
    expect(isCurrentCommitUnset("  ")).toBe(true);
    expect(isCurrentCommitUnset(EMBEDDED)).toBe(false);
    expect(unsetVersionResult(NOW)).toEqual({
      status: "unknown",
      currentCommit: "",
      latestCommit: null,
      aheadBy: 0,
      changedFileCount: 0,
      codeFileCount: 0,
      docOnly: false,
      latestMessage: "",
      message: "版號未設定，無法檢查更新",
      checkedAt: NOW,
    });
  });

  test("injected non-empty commit keeps the existing compare behaviour", async () => {
    const injected = "b".repeat(40);
    let seenUrl = "";
    const fetchFn = (async (url: string) => {
      seenUrl = String(url);
      return new Response(
        JSON.stringify({
          status: "identical",
          ahead_by: 0,
          commits: [],
          files: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const result = await fetchUpdateStatus(fetchFn, injected);
    expect(seenUrl).toContain(
      `/repos/mfhsieh/business-card-wallet/compare/${injected}...main`,
    );
    expect(result.status).toBe("up-to-date");
    expect(result.currentCommit).toBe(injected);
    expect(result.latestCommit).toBe(injected);
  });

  test("rate limit and network failure are honest errors", async () => {
    const limited = (async () =>
      new Response("{}", { status: 403 })) as unknown as typeof fetch;
    const limitedResult = await fetchUpdateStatus(limited, EMBEDDED);
    expect(limitedResult.status).toBe("error");
    expect(limitedResult.message).toContain("額度");

    const offline = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const offlineResult = await fetchUpdateStatus(offline, EMBEDDED);
    expect(offlineResult.status).toBe("error");
    expect(offlineResult.message).toContain("無法連線");
  });
});

describe("buildUpdateInstruction (copy to the chat, no in-Space update)", () => {
  test("exact approved wording with the checked commit filled in", () => {
    const sha = "65dac036375883cab1e91ae790b2fb6e008b0728";
    expect(buildUpdateInstruction(sha)).toBe(
      `請依 https://github.com/mfhsieh/business-card-wallet 的 commit ${sha} 更新名片快手。這是我同意更新的版本，即使之後有更新的 commit，也不要改用較新的版本。請保留全部名片資料、照片與備份，更新完成後，將 server/src/updateCheck.ts 的 CURRENT_COMMIT 改為這個 commit 的完整 SHA。`,
    );
  });
});

describe("parseUpdateCheckResult (client cache shape)", () => {
  const valid = {
    status: "up-to-date" as const,
    currentCommit: EMBEDDED,
    latestCommit: EMBEDDED,
    aheadBy: 0,
    changedFileCount: 0,
    codeFileCount: 0,
    docOnly: false,
    latestMessage: "",
    message: "",
    checkedAt: NOW,
  };
  test("accepts a well-formed cached result", () => {
    expect(parseUpdateCheckResult(valid)).toEqual(valid);
  });
  test("rejects corrupt or inconsistent cache shapes", () => {
    for (const bad of [
      null,
      "up-to-date",
      { ...valid, status: "newer" },
      { ...valid, currentCommit: "abc" },
      { ...valid, latestCommit: "xyz" },
      { ...valid, aheadBy: -1 },
      { ...valid, changedFileCount: 1.5 },
      { ...valid, docOnly: "yes" },
      { ...valid, message: 42 },
      { ...valid, checkedAt: "not-a-date" },
      { ...valid, status: "update-available" },
      { ...valid, docOnly: true, changedFileCount: 1, codeFileCount: 1 },
    ]) {
      expect(parseUpdateCheckResult(bad)).toBeNull();
    }
  });
});
