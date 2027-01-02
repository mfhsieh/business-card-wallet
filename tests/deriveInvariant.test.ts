// Regression tests for the 2026-12-27 code-review P1 fixes
// (「依優先序分批修復」): deriveCardFields must always end within
// the cardFields storage limits, and monthly-backup orphan
// cleanup must never delete a recently stored zip that a
// concurrent create has not registered yet. Run with `bun test`.
import { describe, expect, test } from "bun:test";
import { deriveCardFields } from "../server/src/deriveCard";
import { cardFields } from "../server/src/cardSchema";
import { selectOrphanBackupBlobKeys } from "../server/src/monthlyBackup";

function baseFields() {
  return cardFields.parse({ name: "王小明", company: "範例科技" });
}

describe("derive invariant enforcement", () => {
  test("20 phones plus a notes 客服專線 stays within the 20 cap and keeps the service line", () => {
    const fields = baseFields();
    fields.phones = Array.from({ length: 20 }, (_, i) => ({
      type: "work" as const,
      value: `+886-2-2700-${String(1000 + i)}`,
      ext: "",
    }));
    fields.notes = "客服專線：0800-123-456";
    const derived = deriveCardFields(fields);
    expect(derived.phones.length).toBeLessThanOrEqual(20);
    expect(
      derived.phones.some(
        (p) => p.type === "service" && p.value.includes("800"),
      ),
    ).toBe(true);
    expect(cardFields.safeParse(derived).success).toBe(true);
  });

  test("duplicate entries collapse; same number under two types stays", () => {
    const fields = baseFields();
    fields.phones = [
      { type: "work", value: "+886-2-2700-1234", ext: "9" },
      { type: "work", value: "02-2700-1234", ext: "9" },
      { type: "cell", value: "+886-2-2700-1234", ext: "" },
    ];
    fields.emails = [
      { type: "work", value: "A@example.com" },
      { type: "work", value: "a@example.com" },
    ];
    const derived = deriveCardFields(fields);
    expect(derived.phones.length).toBe(2);
    expect(derived.phones[0]?.ext).toBe("9");
    expect(derived.emails.length).toBe(1);
  });

  test("overlong scalars and composed address are capped to schema limits", () => {
    const fields = baseFields();
    fields.company = "公".repeat(500);
    fields.streetAddress = "路".repeat(500);
    fields.extendedAddress = "棟".repeat(200);
    fields.poBox = "郵政123號信箱" + "箱".repeat(200);
    fields.city = "台北市";
    fields.district = "松山區";
    fields.postalCode = "105";
    const derived = deriveCardFields(fields);
    expect(derived.company.length).toBeLessThanOrEqual(200);
    expect(derived.address.length).toBeLessThanOrEqual(1600);
    expect(cardFields.safeParse(derived).success).toBe(true);
  });
});

describe("monthly backup orphan cleanup recency guard", () => {
  const now = 1_800_000_000_000;
  test("a zip stored minutes ago is never an orphan", () => {
    const recent = `backups/monthly-2027-01-${now - 5 * 60 * 1000}-abcd1234.zip`;
    expect(selectOrphanBackupBlobKeys([recent], [], now)).toEqual([]);
  });
  test("an hour-old unreferenced zip is cleaned; referenced and foreign keys are not", () => {
    const old = `backups/monthly-2027-01-${now - 2 * 60 * 60 * 1000}.zip`;
    const kept = `backups/monthly-2027-01-${now - 3 * 60 * 60 * 1000}-efgh5678.zip`;
    expect(
      selectOrphanBackupBlobKeys(
        [old, kept, "cards/1-thumb-123.jpg"],
        [kept],
        now,
      ),
    ).toEqual([old]);
  });
});
