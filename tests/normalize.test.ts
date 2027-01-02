// Unit tests for the shared normalisation rules
// (server/src/normalize.ts — the one copy the client and the
// server both run). Run with `bun test`.
import { describe, expect, test } from "bun:test";
import {
  POSTAL_DISTRICTS,
  bracketExtendedAddress,
  composeFullAddress,
  isTaiwanCountry,
  extractNoteFields,
  extractServicePhonesFromText,
  fillDistrictFromPostal,
  fillPostalCodeFromCityDistrict,
  isTollFreePhone,
  normalizeAddressParts,
  normalizeCityName,
  normalizeTaiChar,
  normalizeTaiCharFields,
  normalizeTaiCharProtecting,
  parseTaiwanAddress,
  phoneIdentityKey,
  postalDistrict,
  separateBackgroundSections,
  toDisplayPhoneNumber,
  toStoredPhoneNumber,
} from "../server/src/normalize";

describe("normalizeAddressParts （街道含樓層／室，延伸只放棟名）", () => {
  test("floor in extendedAddress moves into the street", () => {
    expect(normalizeAddressParts("信義路五段7號", "37樓")).toEqual({
      streetAddress: "信義路五段7號37樓",
      extendedAddress: "",
    });
  });

  test("parenthetical building name moves to extendedAddress", () => {
    expect(
      normalizeAddressParts("工業二路31號2樓205室（研一館）", ""),
    ).toEqual({
      streetAddress: "工業二路31號2樓205室",
      extendedAddress: "研一館",
    });
  });

  test("building name embedded in the street moves out", () => {
    expect(
      normalizeAddressParts("連城路268號4樓中和遠東世紀園區", ""),
    ).toEqual({
      streetAddress: "連城路268號4樓",
      extendedAddress: "中和遠東世紀園區",
    });
  });

  test("already-structured parts are unchanged and idempotent", () => {
    const once = normalizeAddressParts(
      "信義路五段7號37樓",
      "台北101金融大樓",
    );
    expect(once).toEqual({
      streetAddress: "信義路五段7號37樓",
      extendedAddress: "台北101金融大樓",
    });
    expect(
      normalizeAddressParts(once.streetAddress, once.extendedAddress),
    ).toEqual(once);
  });

  test("plain street without floor or building stays put", () => {
    expect(normalizeAddressParts("延平南路143號", "")).toEqual({
      streetAddress: "延平南路143號",
      extendedAddress: "",
    });
  });
});

describe("parseTaiwanAddress / bracketExtendedAddress", () => {
  test("splits postal + city + district + street", () => {
    expect(parseTaiwanAddress("100057 台北市中正區延平南路143號")).toEqual({
      postalCode: "100057",
      city: "台北市",
      district: "中正區",
      streetAddress: "延平南路143號",
    });
  });

  test("extended address is bracketed once, never twice", () => {
    expect(bracketExtendedAddress("研一館")).toBe("（研一館）");
    expect(bracketExtendedAddress("（研一館）")).toBe("（研一館）");
    expect(bracketExtendedAddress("")).toBe("");
  });
});

describe("composeFullAddress （合成地址省略台灣，欄位保留）", () => {
  const base = {
    postalCode: "11049",
    city: "台北市",
    district: "信義區",
    streetAddress: "信義路五段7號37樓",
    extendedAddress: "台北101金融大樓",
    poBox: "",
    country: "台灣",
  };

  test("Taiwan variants are omitted from the composed address", () => {
    for (const country of ["台灣", "臺灣", "Taiwan", "Taiwan (R.O.C.)"]) {
      expect(isTaiwanCountry(country)).toBe(true);
      expect(composeFullAddress({ ...base, country })).toBe(
        "11049 台北市信義區信義路五段7號37樓（台北101金融大樓）",
      );
    }
    // The parts object itself is untouched: the field keeps its value.
    expect(base.country).toBe("台灣");
  });

  test("a legacy street trailing 台灣 drops the token, 台灣大道 stays", () => {
    expect(
      composeFullAddress({ ...base, streetAddress: "信義路五段7號 台灣" }),
    ).toBe("11049 台北市信義區信義路五段7號（台北101金融大樓）");
    expect(
      composeFullAddress({
        ...base,
        district: "西屯區",
        streetAddress: "台灣大道三段99號",
        extendedAddress: "",
      }),
    ).toBe("11049 台北市西屯區台灣大道三段99號");
  });

  test("English parts compose small-to-large, postal code last", () => {
    const english = {
      postalCode: "110055",
      city: "Taipei City",
      district: "Xinyi Dist.",
      streetAddress: "No. 547, Sec. 4, Zhongxiao E. Rd.",
      extendedAddress: "",
      poBox: "",
      country: "Taiwan",
    };
    expect(composeFullAddress(english)).toBe(
      "No. 547, Sec. 4, Zhongxiao E. Rd., Xinyi Dist., Taipei City 110055",
    );
    // Missing pieces drop out without stray commas or spaces.
    expect(composeFullAddress({ ...english, postalCode: "" })).toBe(
      "No. 547, Sec. 4, Zhongxiao E. Rd., Xinyi Dist., Taipei City",
    );
    expect(composeFullAddress({ ...english, city: "" })).toBe(
      "No. 547, Sec. 4, Zhongxiao E. Rd., Xinyi Dist. 110055",
    );
    expect(
      composeFullAddress({ ...english, district: "", city: "" }),
    ).toBe("No. 547, Sec. 4, Zhongxiao E. Rd., 110055");
    // Building name in half-width parentheses after the street;
    // a non-Taiwan country closes after a comma.
    expect(
      composeFullAddress({
        ...english,
        streetAddress: "No. 7, Sec. 5, Xinyi Rd.",
        extendedAddress: "Taipei 101",
        country: "Japan",
      }),
    ).toBe(
      "No. 7, Sec. 5, Xinyi Rd. (Taipei 101), Xinyi Dist., Taipei City 110055, Japan",
    );
    // Chinese composition is unchanged.
    expect(composeFullAddress(base)).toBe(
      "11049 台北市信義區信義路五段7號37樓（台北101金融大樓）",
    );
  });

  test("other countries still close the composed address", () => {
    expect(isTaiwanCountry("Japan")).toBe(false);
    expect(composeFullAddress({ ...base, country: "Japan" })).toBe(
      "11049 台北市信義區信義路五段7號37樓（台北101金融大樓） Japan",
    );
    expect(
      composeFullAddress({ ...base, country: "", postalCode: "" }),
    ).toBe("台北市信義區信義路五段7號37樓（台北101金融大樓）");
  });
});

describe("postal code table and fills", () => {
  test("table covers the 3-digit codes", () => {
    expect(Object.keys(POSTAL_DISTRICTS).length).toBeGreaterThan(360);
    expect(postalDistrict("105")).toEqual(["台北市", "松山區"]);
    expect(postalDistrict("11049")).toEqual(["台北市", "信義區"]);
    expect(postalDistrict("999")).toBeNull();
    expect(postalDistrict("abc")).toBeNull();
  });

  test("300/600 determine the city only, district stays blank", () => {
    expect(postalDistrict("300")).toEqual(["新竹市", ""]);
    const f = { postalCode: "300", city: "", district: "", country: "" };
    fillDistrictFromPostal(f);
    expect(f.city).toBe("新竹市");
    expect(f.district).toBe("");
  });

  test("missing district fills from the postal prefix", () => {
    const f = { postalCode: "105", city: "", district: "", country: "" };
    fillDistrictFromPostal(f);
    expect(f).toMatchObject({ city: "台北市", district: "松山區" });
  });

  test("a city contradicting the code is left untouched", () => {
    const f = { postalCode: "105", city: "高雄市", district: "", country: "" };
    fillDistrictFromPostal(f);
    expect(f.district).toBe("");
  });

  test("missing postal code fills exactly three digits", () => {
    const f = {
      postalCode: "",
      city: "臺北市",
      district: "松山區",
      country: "台灣",
    };
    normalizeCityName(f);
    fillPostalCodeFromCityDistrict(f);
    expect(f.city).toBe("台北市");
    expect(f.postalCode).toBe("105");
  });

  test("300 fills back from city + district; existing code never rewrites", () => {
    const f = {
      postalCode: "",
      city: "新竹市",
      district: "東區",
      country: "台灣",
    };
    fillPostalCodeFromCityDistrict(f);
    expect(f.postalCode).toBe("300");
    const g = {
      postalCode: "11049",
      city: "台北市",
      district: "信義區",
      country: "台灣",
    };
    fillPostalCodeFromCityDistrict(g);
    expect(g.postalCode).toBe("11049");
  });

  test("non-Taiwan country never gains a Taiwan postal code", () => {
    const f = {
      postalCode: "",
      city: "台北市",
      district: "松山區",
      country: "Japan",
    };
    fillPostalCodeFromCityDistrict(f);
    expect(f.postalCode).toBe("");
  });
});

describe("「臺」→「台」", () => {
  test("every occurrence converts", () => {
    expect(normalizeTaiChar("臺北市臺南路臺灣")).toBe("台北市台南路台灣");
  });

  test("the person's name is protected in prose", () => {
    expect(normalizeTaiCharProtecting("王臺生在臺北市", ["王臺生"])).toBe(
      "王臺生在台北市",
    );
  });

  test("fields convert, name fields do not", () => {
    const f = {
      name: "王臺生",
      surname: "王",
      givenName: "臺生",
      company: "國立臺北科技大學",
      department: "",
      title: "",
      companyEn: "",
      departmentEn: "",
      titleEn: "",
      taxId: "",
      address: "臺北市",
      poBox: "",
      extendedAddress: "",
      streetAddress: "臺南路",
      city: "臺北市",
      district: "",
      country: "臺灣",
      category: "",
      notes: "王臺生在臺北市",
      background: "",
      emailSubject: "",
      emailBody: "",
    };
    normalizeTaiCharFields(f);
    expect(f.name).toBe("王臺生");
    expect(f.company).toBe("國立台北科技大學");
    expect(f.city).toBe("台北市");
    expect(f.country).toBe("台灣");
    expect(f.notes).toBe("王臺生在台北市");
  });
});

describe("phone storage / display forms", () => {
  test("Taiwan mobile and landline store as +886", () => {
    expect(toStoredPhoneNumber("0912-345-678")).toBe("+886-912-345-678");
    expect(toStoredPhoneNumber("02-2345-6789")).toBe("+886-2-2345-6789");
    expect(toStoredPhoneNumber("037-123-456")).toBe("+886-37-123-456");
    expect(toStoredPhoneNumber("886-912-345-678")).toBe("+886-912-345-678");
  });

  test("toll-free never gains a country code and is 客服專線", () => {
    expect(toStoredPhoneNumber("0800 458899")).toBe("0800-458-899");
    expect(isTollFreePhone("0809-123-456")).toBe(true);
    expect(isTollFreePhone("0912-345-678")).toBe(false);
  });

  test("non-Taiwan and unrecognised numbers keep their form", () => {
    expect(toStoredPhoneNumber("+1 415 555 0132")).toBe("+1 415 555 0132");
    expect(toStoredPhoneNumber("0204-123-456")).toBe("0204-123-456");
  });

  test("display form is the Taiwan habit", () => {
    expect(toDisplayPhoneNumber("+886-912-345-678")).toBe("0912-345-678");
    expect(toDisplayPhoneNumber("+886-2-2345-6789")).toBe("02-2345-6789");
  });

  test("identity key equates written forms of one number", () => {
    expect(phoneIdentityKey("0912-345-678")).toBe(
      phoneIdentityKey("+886 912 345 678"),
    );
  });

  test("labelled 客服專線 notes line lifts into phones", () => {
    const out = extractServicePhonesFromText(
      "營業時間：週一至五\n客服專線：0800 458899 分機123\n其他",
    );
    expect(out.entries).toEqual([{ value: "0800-458-899", ext: "123" }]);
    expect(out.text).toBe("營業時間：週一至五\n其他");
  });
});

describe("extractNoteFields （備註欄位化）", () => {
  const empty = { companyEn: "", departmentEn: "", titleEn: "", taxId: "" };

  test("labelled lines move into fields, other lines stay", () => {
    const out = extractNoteFields(
      "公司英文名稱：ABC Co.\n統一編號：12345678\n手寫備註",
      empty,
    );
    expect(out.values.companyEn).toBe("ABC Co.");
    expect(out.values.taxId).toBe("12345678");
    expect(out.text).toBe("手寫備註");
  });

  test("a conflicting line stays in the notes, field untouched", () => {
    const out = extractNoteFields("統一編號：87654321", {
      ...empty,
      taxId: "12345678",
    });
    expect(out.values.taxId).toBe("12345678");
    expect(out.text).toBe("統一編號：87654321");
  });

  test("a line repeating the stored value is removed as duplicate", () => {
    const out = extractNoteFields("統一編號：1234 5678\n英文部門：Sales Dept", {
      ...empty,
      taxId: "12345678",
    });
    expect(out.values.departmentEn).toBe("Sales Dept");
    expect(out.text).toBe("");
  });
});

describe("separateBackgroundSections （人物／公司段間空一行）", () => {
  test("single newline becomes a blank line", () => {
    expect(
      separateBackgroundSections("人物：現任處長[1]。\n公司：數位發展部[2]。"),
    ).toBe("人物：現任處長[1]。\n\n公司：數位發展部[2]。");
  });

  test("already separated stays, extra blank lines collapse to one", () => {
    const separated = "人物：現任處長。\n\n公司：數位發展部。";
    expect(separateBackgroundSections(separated)).toBe(separated);
    expect(
      separateBackgroundSections("人物：現任處長。  \n\n\n公司：數位發展部。"),
    ).toBe(separated);
  });

  test("inline 公司 label after 人物 gets the break inserted", () => {
    expect(
      separateBackgroundSections("人物：現任處長。公司：數位發展部。"),
    ).toBe("人物：現任處長。\n\n公司：數位發展部。");
  });

  test("no 公司 section or 公司 first is unchanged", () => {
    expect(separateBackgroundSections("公開網路上查無可對應的資料。")).toBe(
      "公開網路上查無可對應的資料。",
    );
    expect(separateBackgroundSections("公司：數位發展部。")).toBe(
      "公司：數位發展部。",
    );
    expect(separateBackgroundSections("")).toBe("");
  });
});
