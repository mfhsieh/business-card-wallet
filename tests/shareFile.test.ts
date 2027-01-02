// Download filename sanitising (2026-12-27 second code review
// P2): card name/company are foreign data used as file names.
import { describe, expect, test } from "bun:test";
import { safeFileBaseName } from "../client/src/shareFile";

describe("safeFileBaseName", () => {
  test("keeps ordinary Chinese/English names", () => {
    expect(safeFileBaseName("林小華")).toBe("林小華");
    expect(safeFileBaseName("Hsiao-Ming Wang")).toBe("Hsiao-Ming Wang");
  });

  test("strips path separators, controls and trailing dots", () => {
    expect(safeFileBaseName("../../etc/passwd")).toBe("etc passwd");
    expect(safeFileBaseName('a/b\\c:d*e?f"g<h>i|j')).toBe("a b c d e f g h i j");
    expect(safeFileBaseName("王小明...")).toBe("王小明");
    expect(safeFileBaseName("王\u0000小明")).toBe("王 小明");
  });

  test("reserved names and empty fall back safely", () => {
    expect(safeFileBaseName("CON")).toBe("CON-contact");
    expect(safeFileBaseName("")).toBe("contact");
    expect(safeFileBaseName("///")).toBe("contact");
    expect(safeFileBaseName("長".repeat(200))).toHaveLength(80);
  });
});
