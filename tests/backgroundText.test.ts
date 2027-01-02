// Unit tests for the 查無人物判定 (server/src/backgroundText.ts).
// Regression: 2026-12-26 另一張名片 manual re-query — the inline summary
// wrote a 查無 variant that missed the old exact-phrase check, was
// stored as success, overwrote the researched background and cleared
// the research status without deep research ever running.
// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  hasSubstantivePersonBackground,
  isCorroboratedPersonHit,
  isGovernmentCompany,
  isNoPersonBackground,
  isSafeHttpsUrl,
} from "../server/src/backgroundText";

const researched =
  "人物：林小華現任台灣範例銀行資訊處處長，此前歷任範例科技公司資訊部副理與代理經理，學歷為範例大學資管碩士[1]。\n公司：台灣範例銀行主要業務為存款、放款與數位金融服務[2]。";

describe("isNoPersonBackground", () => {
  test("exact prompted 查無 sentence", () => {
    expect(
      isNoPersonBackground(
        "人物：查無這位聯絡人的公開資料。\n公司：數位發展部主要職掌為促進全國通訊與資訊產業發展。",
      ),
    ).toBe(true);
  });

  test("查無 wording variants the model may write instead", () => {
    for (const person of [
      "查無公開資料。",
      "未找到這位聯絡人的公開資料。",
      "找不到與本人相符的資料。",
      "查不到此人的經歷資訊。",
      "沒有公開資料可供整理。",
      "公開網路上查無可對應的資料。",
    ]) {
      expect(
        isNoPersonBackground(`人物：${person}\n公司：某公司簡介文字內容。`),
      ).toBe(true);
    }
  });

  test("near-empty person section counts as no-find", () => {
    expect(isNoPersonBackground("人物：\n公司：某公司做資訊服務。")).toBe(true);
    expect(isNoPersonBackground("")).toBe(true);
  });

  test("substantive person section is not a no-find", () => {
    expect(isNoPersonBackground(researched)).toBe(false);
  });

  test("long person section mentioning 查無 in passing stays substantive", () => {
    const text =
      "人物：他現任甲公司資訊處處長，歷任乙機關科長與丙公司經理，專長為資通安全與系統整合，公開紀錄中查無不良事蹟，曾多次受邀演講分享導入經驗[1]。\n公司：甲公司提供資訊服務。";
    expect(isNoPersonBackground(text)).toBe(false);
    expect(hasSubstantivePersonBackground(text)).toBe(true);
  });

  test("label-less company summary is not a person no-find", () => {
    expect(
      isNoPersonBackground("甲公司成立於1990年，提供資訊系統整合與資安服務，客戶涵蓋政府機關與金融業。"),
    ).toBe(false);
  });
});

describe("hasSubstantivePersonBackground", () => {
  test("researched background is substantive", () => {
    expect(hasSubstantivePersonBackground(researched)).toBe(true);
  });

  test("查無 person with a long company section is not substantive", () => {
    expect(
      hasSubstantivePersonBackground(
        "人物：查無這位聯絡人的公開資料。\n公司：數位發展部主要職掌為促進全國通訊、資訊、資通安全、網路與傳播等數位產業發展，統籌數位治理與數位基礎建設。",
      ),
    ).toBe(false);
  });

  test("empty background is not substantive", () => {
    expect(hasSubstantivePersonBackground("")).toBe(false);
  });
});


describe("isSafeHttpsUrl", () => {
  test("accepts complete https URLs only", () => {
    expect(isSafeHttpsUrl("https://www.example.com/page?x=1")).toBe(true);
    for (const bad of [
      "http://www.example.com/",
      "https://",
      "https://nodot/page",
      "https://user:pass@www.example.com/",
      "https://www.example.com/a b",
      "javascript:alert(1)",
      "",
    ]) {
      expect(isSafeHttpsUrl(bad)).toBe(false);
    }
  });
});

describe("isCorroboratedPersonHit", () => {
  const base = {
    nameHit: true,
    companyHit: false,
    deptHit: false,
    title: "經理",
    titleHit: false,
    cardDomainHit: false,
    govHost: false,
    companyIsGov: false,
  };

  test("company/card-domain corroborate; department needs specificity", () => {
    expect(isCorroboratedPersonHit({ ...base, companyHit: true })).toBe(true);
    // Generic department names occur in countless organisations:
    // alone they do not corroborate a same-name hit.
    expect(
      isCorroboratedPersonHit({
        ...base,
        deptHit: true,
        department: "資訊部",
      }),
    ).toBe(false);
    expect(isCorroboratedPersonHit({ ...base, deptHit: true })).toBe(false);
    // Even a specific department alone does not (M11 residual:
    // 資訊安全處 exists in many organisations); department +
    // title together does.
    expect(
      isCorroboratedPersonHit({
        ...base,
        deptHit: true,
        department: "數位金融發展處",
      }),
    ).toBe(false);
    // Generic department + generic title still does not
    // corroborate (second residual review M11).
    expect(
      isCorroboratedPersonHit({
        ...base,
        deptHit: true,
        department: "資訊部",
        titleHit: true,
      }),
    ).toBe(false);
    // Specific department + title together does.
    expect(
      isCorroboratedPersonHit({
        ...base,
        deptHit: true,
        department: "數位金融發展處",
        titleHit: true,
      }),
    ).toBe(true);
    expect(isCorroboratedPersonHit({ ...base, cardDomainHit: true })).toBe(
      true,
    );
    expect(
      isCorroboratedPersonHit({ ...base, nameHit: false, companyHit: true }),
    ).toBe(false);
  });

  test("generic title alone does not corroborate; specific title does", () => {
    expect(isCorroboratedPersonHit({ ...base, titleHit: true })).toBe(false);
    expect(
      isCorroboratedPersonHit({ ...base, title: "資安長", titleHit: true }),
    ).toBe(true);
    expect(
      isCorroboratedPersonHit({ ...base, title: "資訊處處長", titleHit: true }),
    ).toBe(true);
  });

  test(".gov.tw corroborates only for government cards", () => {
    expect(isCorroboratedPersonHit({ ...base, govHost: true })).toBe(false);
    expect(
      isCorroboratedPersonHit({ ...base, govHost: true, companyIsGov: true }),
    ).toBe(true);
    expect(isGovernmentCompany("數位發展部")).toBe(true);
    expect(isGovernmentCompany("範例科技股份有限公司")).toBe(false);
  });
});
