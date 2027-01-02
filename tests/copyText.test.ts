// Unit tests for clipboard copy with legacy fallback
// (client/src/copyText.ts).
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import { copyTextToClipboard } from "../client/src/copyText";

describe("copyTextToClipboard", () => {
  test("Clipboard API success does not use the fallback", async () => {
    let fallbackUsed = false;
    const ok = await copyTextToClipboard("BEGIN:VCARD", {
      writeText: async () => undefined,
      execCopy: () => {
        fallbackUsed = true;
        return true;
      },
    });
    expect(ok).toBe(true);
    expect(fallbackUsed).toBe(false);
  });

  test("Clipboard API rejection falls back to execCommand copy", async () => {
    let copied = "";
    const ok = await copyTextToClipboard("BEGIN:VCARD", {
      writeText: async () => {
        throw new Error("not allowed");
      },
      execCopy: (text) => {
        copied = text;
        return true;
      },
    });
    expect(ok).toBe(true);
    expect(copied).toBe("BEGIN:VCARD");
  });

  test("missing Clipboard API goes straight to the fallback", async () => {
    const ok = await copyTextToClipboard("診斷紀錄", {
      execCopy: () => true,
    });
    expect(ok).toBe(true);
  });

  test("both routes failing reports failure for the manual prompt", async () => {
    expect(
      await copyTextToClipboard("x", {
        writeText: async () => {
          throw new Error("denied");
        },
        execCopy: () => false,
      }),
    ).toBe(false);
    expect(
      await copyTextToClipboard("x", {
        writeText: async () => {
          throw new Error("denied");
        },
        execCopy: () => {
          throw new Error("execCommand unavailable");
        },
      }),
    ).toBe(false);
    expect(await copyTextToClipboard("x", {})).toBe(false);
  });
});
