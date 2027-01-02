// Download filename sanitising (2026-12-27 second code review
// P2): card name/company are foreign data used as file names.
// Plus the lightbox share-image extension mapping (2027-01-02).
import { describe, expect, test } from "bun:test";
import { imageExtensionForType, safeFileBaseName } from "../client/src/shareFile";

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

describe("imageExtensionForType", () => {
  test("maps raster image types to their extension", () => {
    expect(imageExtensionForType("image/jpeg")).toBe("jpg");
    expect(imageExtensionForType("image/png")).toBe("png");
    expect(imageExtensionForType("image/webp")).toBe("webp");
    expect(imageExtensionForType("image/gif")).toBe("gif");
  });

  test("ignores parameters/case and defaults unknown to jpg", () => {
    expect(imageExtensionForType("IMAGE/PNG; charset=binary")).toBe("png");
    expect(imageExtensionForType("application/octet-stream")).toBe("jpg");
    expect(imageExtensionForType("")).toBe("jpg");
  });
});
