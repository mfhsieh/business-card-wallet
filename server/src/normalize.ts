// Shared normalisation rules — the ONE copy both sides run
// (structural cleanup 2026-12-26: these rules used to be mirrored
// by hand in client/src/App.tsx and server/src/actions.ts, where
// they could drift). Address structure （街道含樓層／室、延伸只放
// 棟名）, the postal-code table and fills, 「臺」→「台」, Taiwan
// phone storage/display forms + 客服專線 extraction, and the
// notes-lines-promoted-to-fields extraction all live here.
// Pure string functions only — no DOM, no server APIs — so the
// client bundle and the server actions import the same module.
// Unit tests: tests/normalize.test.ts (bun test).

// Split a full Taiwan address into ADR parts when only the full string
// is known (old-format imports). Best-effort; the edit form can correct.
export function parseTaiwanAddress(address: string) {
  let rest = address.trim();
  let postalCode = "";
  const postal = rest.match(/^(\d{3,6})\s*/);
  if (postal) {
    postalCode = postal[1] ?? "";
    rest = rest.slice(postal[0].length);
  }
  let city = "";
  let district = "";
  const region = rest.match(/^(.{2,3}?[市縣])/);
  if (region) {
    city = region[1] ?? "";
    rest = rest.slice(city.length);
    const locality = rest.match(/^(.{2,4}?[區鄉鎮市])/);
    if (locality) {
      district = locality[1] ?? "";
      rest = rest.slice(district.length);
    }
  }
  return { postalCode, city, district, streetAddress: rest.trim() };
}

// ---- Address structure (2026-12-26 user decision:「街道地址含門牌
// ＋樓層／室，延伸地址只放棟名／館別／園區名」) ----
// streetAddress carries the deliverable Taiwan address including
// floor/room (信義路五段7號37樓、工業二路31號2樓205室);
// extendedAddress carries only the building/hall/park name
// (台北101金融大樓、研一館、共同科館、中和遠東世紀園區) and is
// empty for a plain floor. normalizeAddressParts enforces this on
// every path — AI recognition, save, import, read-back of legacy
// rows, vCard/QR/backup export — so a floor typed or recognized
// into extendedAddress, a building name embedded in the street, or
// a parenthetical building (37樓（台北101金融大樓）) all land in
// the same shape. It only moves text between the two fields
// (parentheses and typographic spaces aside) and is idempotent.

const FLOOR_ROOM_RE =
  /(?:地下\s*(?:\d+|[一二三四五六七八九十]+)\s*樓|B\s*\d+\s*(?:樓|F)|\d+\s*(?:樓|F)(?:\s*之\s*(?:\d+|[一二三四五六七八九十]+)\s*室?)?|[一二三四五六七八九十百]+\s*樓(?:\s*之\s*(?:\d+|[一二三四五六七八九十]+)\s*室?)?|[A-Za-z]?\d+\s*室|(?:Suite|Ste\.?|Room|Rm\.?)\s*[A-Za-z0-9-]+|\d+(?:st|nd|rd|th)\s+Floor|Floor\s*\d+)/gi;

const BUILDING_SUFFIX_RE =
  /(?:大樓|大廈|園區|廣場|中心|商場|飯店|酒店|館|棟|座|校區|廠區|市場|醫院|學校|大學|學院|車站|機場|行政樓|教學樓|圖書樓)$/;

function cleanAddressPart(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/^[\s,，、;；:：·・\-—/]+/, "")
    .replace(/[\s,，、;；:：·・\-—/]+$/, "")
    .trim();
}

function removeCjkSpaces(value: string): string {
  // Keep the disambiguating space in 「100號之1 3樓」 (house-number
  // sub-number vs floor); other CJK/digit spaces are typographic.
  return value
    .replace(/之(\d+)\s+(?=\d+(?:樓|室|F))/g, "之$1\u0001")
    .replace(/([\u4e00-\u9fff\d])\s+(?=[\u4e00-\u9fff\d])/g, "$1")
    .replace(/\u0001/g, " ");
}

function cleanBuildingCandidate(value: string): string {
  return removeCjkSpaces(
    cleanAddressPart(
      value.replace(/^(?:棟名|館別|樓層|樓別|地址)\s*[:：]\s*/, ""),
    ),
  );
}

export function extractFloorRoom(value: string): { tokens: string[]; rest: string } {
  const tokens: string[] = [];
  const rest = value.replace(FLOOR_ROOM_RE, (match) => {
    const token = /^(?:Suite|Ste|Room|Rm|Floor|\d+(?:st|nd|rd|th))/i.test(match)
      ? match.replace(/\s+/g, " ").trim()
      : match.replace(/\s+/g, "").replace(/f$/, "F");
    tokens.push(token);
    return " ";
  });
  return { tokens, rest };
}

// Address supplements （旁／附近／對面／入口在…／近捷運站） describe
// where the place is, not a building name: they stay in the street
// (100號旁6樓 keeps 旁 in streetAddress, extendedAddress empty)
// instead of being moved to extendedAddress like a building name
// (code review 2026-12-26). A supplement ending in a building
// suffix （近捷運大樓） is a building name, not a supplement.
const ADDRESS_SUPPLEMENT_RE =
  /^(?:旁邊?|附近|對面|隔壁|巷內|巷口|後面|前面|後方|前方|入口|出口|側門|大門|近|靠|請|由|往)/;
const POSITIONAL_SUPPLEMENT_RE =
  /^(?:旁邊?|附近|對面|隔壁|巷內|巷口|後面|前面|後方|前方)/;

function isAddressSupplement(value: string): boolean {
  return (
    ADDRESS_SUPPLEMENT_RE.test(value) && !BUILDING_SUFFIX_RE.test(value)
  );
}

function chineseNumeralValue(text: string): number {
  const digits: Record<string, number> = {
    零: 0, 一: 1, 二: 2, 三: 3, 四: 4,
    五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };
  let total = 0;
  let current = 0;
  for (const ch of text) {
    if (ch === "十") {
      total += (current || 1) * 10;
      current = 0;
    } else if (ch === "百") {
      total += (current || 1) * 100;
      current = 0;
    } else {
      current = digits[ch] ?? 0;
    }
  }
  return total + current;
}

// Canonical key for a floor/room token, so 六樓／6樓／6F, 地下1樓／B1
// and 6樓之1／6樓之1室 count as the same token when de-duplicating.
function floorRoomKey(token: string): string {
  let key = token.replace(/\s+/g, "").toLowerCase();
  key = key
    .replace(/^ste\.?/, "suite")
    .replace(/^rm\.?/, "room")
    .replace(/f$/, "樓")
    .replace(/[零一二三四五六七八九十百]+(?=樓|室)/g, (match) =>
      String(chineseNumeralValue(match)),
    )
    .replace(/^地下(\d+)樓$/, "b$1")
    .replace(/^b(\d+)樓$/, "b$1")
    .replace(/之(\d+)室$/, "之$1");
  return key;
}

// Floor/room keys already present after the house number (a road
// name like 三樓路 before 號 must not block appending 3樓）.
function floorRoomKeysIn(street: string): Set<string> {
  const houseIndex = street.lastIndexOf("號");
  const tail = houseIndex >= 0 ? street.slice(houseIndex + 1) : street;
  const keys = new Set<string>();
  const re = new RegExp(FLOOR_ROOM_RE.source, "gi");
  for (let match = re.exec(tail); match; match = re.exec(tail)) {
    keys.add(floorRoomKey(match[0]));
  }
  return keys;
}

// Drop repeated floor/room tokens after the house number, keeping
// the first occurrence in place (100號6樓205室6樓 → 100號6樓205室；
// 100號旁6樓6樓 → 100號旁6樓）, so a floor repeated in the street,
// a parenthetical and extendedAddress lands exactly once.
function dedupeFloorRoom(street: string): string {
  const houseIndex = street.lastIndexOf("號");
  const head = houseIndex >= 0 ? street.slice(0, houseIndex + 1) : "";
  const tail = houseIndex >= 0 ? street.slice(houseIndex + 1) : street;
  const seen = new Set<string>();
  let out = "";
  let last = 0;
  const re = new RegExp(FLOOR_ROOM_RE.source, "gi");
  for (let match = re.exec(tail); match; match = re.exec(tail)) {
    const key = floorRoomKey(match[0]);
    if (seen.has(key)) {
      out += tail.slice(last, match.index);
      last = match.index + match[0].length;
    } else {
      seen.add(key);
    }
  }
  out += tail.slice(last);
  return removeCjkSpaces(cleanAddressPart(head + out));
}

function appendFloorRoom(street: string, tokens: string[]): string {
  let result = street;
  const existing = floorRoomKeysIn(result);
  for (const token of tokens) {
    if (!token || existing.has(floorRoomKey(token))) continue;
    existing.add(floorRoomKey(token));
    const separator =
      result &&
      ((/之\d+$/.test(result) && /^\d/.test(token)) ||
        (/[A-Za-z]$/.test(result) && /^[A-Za-z0-9]/.test(token)) ||
        /^(?:Suite|Ste\.?|Room|Rm\.?|Floor)\b/i.test(token))
        ? " "
        : "";
    result = `${result}${separator}${token}`;
  }
  return result;
}

export function normalizeAddressParts(
  streetInput: string,
  extendedInput: string,
): { streetAddress: string; extendedAddress: string } {
  let street = streetInput.normalize("NFKC").trim();
  let extended = extendedInput.normalize("NFKC").trim();
  const buildingCandidates: string[] = [];
  const floorTokens: string[] = [];

  // Parentheticals are never kept as parentheses: a floor inside
  // moves to the street, a building name to extendedAddress
  // (37樓（台北101金融大樓）→ street …37樓, extended 台北101金融大樓).
  const takeParentheticals = (value: string): string =>
    value.replace(
      /\(([^()]*)\)|（([^（）]*)）/g,
      (_match: string, a: string | undefined, b: string | undefined) => {
        const content = (a ?? b ?? "").trim();
        if (content) {
          const { tokens, rest } = extractFloorRoom(content);
          floorTokens.push(...tokens);
          const building = cleanBuildingCandidate(rest);
          if (building && isAddressSupplement(building)) {
            // 括號補充 （近捷運站／入口在松智路／旁邊巷內） is not a
            // building name: keep it as a parenthetical in place
            // instead of moving it to extendedAddress.
            return `（${building}）`;
          }
          if (building) buildingCandidates.push(building);
        }
        return " ";
      },
    );

  street = removeCjkSpaces(cleanAddressPart(takeParentheticals(street)));
  extended = removeCjkSpaces(cleanAddressPart(takeParentheticals(extended)));

  // Extended: floor/room moves to the street; the remainder is the
  // building/hall/park name that stays in extendedAddress
  // (研一館2樓205室 → street …2樓205室, extended 研一館; a plain
  // 6樓 leaves extendedAddress empty).
  let extendedBuilding = "";
  let streetSupplement = "";
  let streetNote = "";
  if (extended) {
    if (/^B\d+$/i.test(extended)) {
      floorTokens.push(extended.toUpperCase());
    } else {
      const { tokens, rest } = extractFloorRoom(extended);
      floorTokens.push(...tokens);
      extendedBuilding = cleanBuildingCandidate(rest);
      if (extendedBuilding && isAddressSupplement(extendedBuilding)) {
        // A supplement recognised into extendedAddress （旁／入口在
        // …) belongs in the street, not the building field.
        if (POSITIONAL_SUPPLEMENT_RE.test(extendedBuilding)) {
          streetSupplement = extendedBuilding;
        } else {
          streetNote = `（${extendedBuilding}）`;
        }
        extendedBuilding = "";
      }
    }
  }

  // Street: a building name embedded after the house number,
  // before or after the floor (信義路五段7號台北101金融大樓37樓,
  // 工業二路31號研一館2樓205室), moves to extendedAddress. Only
  // the segment after 號 is examined, so road names like 博物館路
  // and supplements like 100號旁 are untouched.
  let streetBuilding = "";
  const houseIndex = street.lastIndexOf("號");
  if (houseIndex >= 0) {
    const afterHouse = street.slice(houseIndex + 1);
    const subNumber = afterHouse.match(/^之\s*\d+/);
    const head = street.slice(
      0,
      houseIndex + 1 + (subNumber ? subNumber[0].length : 0),
    );
    const rest = street.slice(head.length);
    if (rest.trim()) {
      const { tokens, rest: remainder } = extractFloorRoom(rest);
      const building = cleanBuildingCandidate(remainder);
      if (
        building &&
        // A parenthetical left in the street is a supplement kept
        // inline by takeParentheticals, never a building name.
        !building.startsWith("（") &&
        !isAddressSupplement(building) &&
        (tokens.length > 0 || BUILDING_SUFFIX_RE.test(building))
      ) {
        streetBuilding = building;
        street = appendFloorRoom(cleanAddressPart(head), tokens);
      }
    }
  }

  street = appendFloorRoom(street, floorTokens);
  if (streetSupplement && !street.includes(streetSupplement)) {
    // Positional supplement goes right after the house number,
    // before the floor: 100號6樓 + 旁 → 100號旁6樓.
    const houseEnd = street.lastIndexOf("號");
    if (houseEnd >= 0) {
      const sub = street.slice(houseEnd + 1).match(/^之\d+/);
      const at = houseEnd + 1 + (sub ? sub[0].length : 0);
      street = `${street.slice(0, at)}${streetSupplement}${street.slice(at)}`;
    } else {
      street = `${street}${streetSupplement}`;
    }
  }
  if (streetNote && !street.includes(streetNote)) {
    street = `${street}${streetNote}`;
  }
  const candidates = [...buildingCandidates, streetBuilding, extendedBuilding]
    .map(cleanBuildingCandidate)
    .filter(Boolean)
    .filter((value, index, all) => all.indexOf(value) === index);
  return {
    streetAddress: dedupeFloorRoom(cleanAddressPart(street)),
    extendedAddress: candidates.join(" "),
  };
}

// ---- 「臺」→「台」 + missing 鄉鎮市區 / postal-code fill
// (2026-12-26 user decisions:「未來遇到缺鄉鎮市區的，如果能明確
// 查到的，請補上，但有一點點不確定的，寧可留空」, then reversing
// the earlier 台→臺 city rule:「台北 台中 台南 台灣... 臺改用台，
// 未來亦同」) ----
// Every field writes 台 — 台北市、台中市、台南市、台東縣、台灣、
// company names （國立台北科技大學、台灣銀行）, notes, background
// and email drafts included; the only exception is the person's
// own name, which keeps 臺 if it contains it (see
// normalizeTaiCharFields below). A missing district is filled
// only when it
// is uniquely determined: (1) the first three digits of the Taiwan
// postal code, which map 1:1 to a 鄉鎮市區 except 300 新竹市 /
// 600 嘉義市 (several districts share the code, so the district
// stays blank and only the city is certain); (2) another saved card
// at the exact same street address (house number included,
// floor/room aside) whose district is known and unanimous. A
// missing postal code is filled with exactly three digits only
// when city + district are both present and uniquely determine it
// (the reverse of the same table, plus 300/600 whose districts are
// known once the city is); the delivery suffix is never guessed,
// and an existing 3/5/6-digit code is never rewritten. Any
// contradiction or ambiguity leaves the field blank; nothing is
// ever guessed from a road name alone. Applied on AI recognition,
// save, import and read-back (postal rules inside deriveCardFields;
// same-address rule in the handlers, which have the other cards).
// Table cross-checked 2026-12-26 against two independent listings
// of the Chunghwa Post 3-digit codes (368 鄉鎮市區, full agreement):
// https://tools.webbboxx.com/t/zipcode and
// https://tools.vege.club/postal-code/
export const POSTAL_DISTRICTS: Record<string, readonly [string, string]> = {
  "100": ["台北市", "中正區"],
  "103": ["台北市", "大同區"],
  "104": ["台北市", "中山區"],
  "105": ["台北市", "松山區"],
  "106": ["台北市", "大安區"],
  "108": ["台北市", "萬華區"],
  "110": ["台北市", "信義區"],
  "111": ["台北市", "士林區"],
  "112": ["台北市", "北投區"],
  "114": ["台北市", "內湖區"],
  "115": ["台北市", "南港區"],
  "116": ["台北市", "文山區"],
  "200": ["基隆市", "仁愛區"],
  "201": ["基隆市", "信義區"],
  "202": ["基隆市", "中正區"],
  "203": ["基隆市", "中山區"],
  "204": ["基隆市", "安樂區"],
  "205": ["基隆市", "暖暖區"],
  "206": ["基隆市", "七堵區"],
  "207": ["新北市", "萬里區"],
  "208": ["新北市", "金山區"],
  "209": ["連江縣", "南竿鄉"],
  "210": ["連江縣", "北竿鄉"],
  "211": ["連江縣", "莒光鄉"],
  "212": ["連江縣", "東引鄉"],
  "220": ["新北市", "板橋區"],
  "221": ["新北市", "汐止區"],
  "222": ["新北市", "深坑區"],
  "223": ["新北市", "石碇區"],
  "224": ["新北市", "瑞芳區"],
  "226": ["新北市", "平溪區"],
  "227": ["新北市", "雙溪區"],
  "228": ["新北市", "貢寮區"],
  "231": ["新北市", "新店區"],
  "232": ["新北市", "坪林區"],
  "233": ["新北市", "烏來區"],
  "234": ["新北市", "永和區"],
  "235": ["新北市", "中和區"],
  "236": ["新北市", "土城區"],
  "237": ["新北市", "三峽區"],
  "238": ["新北市", "樹林區"],
  "239": ["新北市", "鶯歌區"],
  "241": ["新北市", "三重區"],
  "242": ["新北市", "新莊區"],
  "243": ["新北市", "泰山區"],
  "244": ["新北市", "林口區"],
  "247": ["新北市", "蘆洲區"],
  "248": ["新北市", "五股區"],
  "249": ["新北市", "八里區"],
  "251": ["新北市", "淡水區"],
  "252": ["新北市", "三芝區"],
  "253": ["新北市", "石門區"],
  "260": ["宜蘭縣", "宜蘭市"],
  "261": ["宜蘭縣", "頭城鎮"],
  "262": ["宜蘭縣", "礁溪鄉"],
  "263": ["宜蘭縣", "壯圍鄉"],
  "264": ["宜蘭縣", "員山鄉"],
  "265": ["宜蘭縣", "羅東鎮"],
  "266": ["宜蘭縣", "三星鄉"],
  "267": ["宜蘭縣", "大同鄉"],
  "268": ["宜蘭縣", "五結鄉"],
  "269": ["宜蘭縣", "冬山鄉"],
  "270": ["宜蘭縣", "蘇澳鎮"],
  "272": ["宜蘭縣", "南澳鄉"],
  // 300 新竹市: 北區/東區/香山區 share one code; district cannot be determined from the code alone.
  "300": ["新竹市", ""],
  "302": ["新竹縣", "竹北市"],
  "303": ["新竹縣", "湖口鄉"],
  "304": ["新竹縣", "新豐鄉"],
  "305": ["新竹縣", "新埔鎮"],
  "306": ["新竹縣", "關西鎮"],
  "307": ["新竹縣", "芎林鄉"],
  "308": ["新竹縣", "寶山鄉"],
  "310": ["新竹縣", "竹東鎮"],
  "311": ["新竹縣", "五峰鄉"],
  "312": ["新竹縣", "橫山鄉"],
  "313": ["新竹縣", "尖石鄉"],
  "314": ["新竹縣", "北埔鄉"],
  "315": ["新竹縣", "峨眉鄉"],
  "320": ["桃園市", "中壢區"],
  "324": ["桃園市", "平鎮區"],
  "325": ["桃園市", "龍潭區"],
  "326": ["桃園市", "楊梅區"],
  "327": ["桃園市", "新屋區"],
  "328": ["桃園市", "觀音區"],
  "330": ["桃園市", "桃園區"],
  "333": ["桃園市", "龜山區"],
  "334": ["桃園市", "八德區"],
  "335": ["桃園市", "大溪區"],
  "336": ["桃園市", "復興區"],
  "337": ["桃園市", "大園區"],
  "338": ["桃園市", "蘆竹區"],
  "350": ["苗栗縣", "竹南鎮"],
  "351": ["苗栗縣", "頭份市"],
  "352": ["苗栗縣", "三灣鄉"],
  "353": ["苗栗縣", "南庄鄉"],
  "354": ["苗栗縣", "獅潭鄉"],
  "356": ["苗栗縣", "後龍鎮"],
  "357": ["苗栗縣", "通霄鎮"],
  "358": ["苗栗縣", "苑裡鎮"],
  "360": ["苗栗縣", "苗栗市"],
  "361": ["苗栗縣", "造橋鄉"],
  "362": ["苗栗縣", "頭屋鄉"],
  "363": ["苗栗縣", "公館鄉"],
  "364": ["苗栗縣", "大湖鄉"],
  "365": ["苗栗縣", "泰安鄉"],
  "366": ["苗栗縣", "銅鑼鄉"],
  "367": ["苗栗縣", "三義鄉"],
  "368": ["苗栗縣", "西湖鄉"],
  "369": ["苗栗縣", "卓蘭鎮"],
  "400": ["台中市", "中區"],
  "401": ["台中市", "東區"],
  "402": ["台中市", "南區"],
  "403": ["台中市", "西區"],
  "404": ["台中市", "北區"],
  "406": ["台中市", "北屯區"],
  "407": ["台中市", "西屯區"],
  "408": ["台中市", "南屯區"],
  "411": ["台中市", "太平區"],
  "412": ["台中市", "大里區"],
  "413": ["台中市", "霧峰區"],
  "414": ["台中市", "烏日區"],
  "420": ["台中市", "豐原區"],
  "421": ["台中市", "后里區"],
  "422": ["台中市", "石岡區"],
  "423": ["台中市", "東勢區"],
  "424": ["台中市", "和平區"],
  "426": ["台中市", "新社區"],
  "427": ["台中市", "潭子區"],
  "428": ["台中市", "大雅區"],
  "429": ["台中市", "神岡區"],
  "432": ["台中市", "大肚區"],
  "433": ["台中市", "沙鹿區"],
  "434": ["台中市", "龍井區"],
  "435": ["台中市", "梧棲區"],
  "436": ["台中市", "清水區"],
  "437": ["台中市", "大甲區"],
  "438": ["台中市", "外埔區"],
  "439": ["台中市", "大安區"],
  "500": ["彰化縣", "彰化市"],
  "502": ["彰化縣", "芬園鄉"],
  "503": ["彰化縣", "花壇鄉"],
  "504": ["彰化縣", "秀水鄉"],
  "505": ["彰化縣", "鹿港鎮"],
  "506": ["彰化縣", "福興鄉"],
  "507": ["彰化縣", "線西鄉"],
  "508": ["彰化縣", "和美鎮"],
  "509": ["彰化縣", "伸港鄉"],
  "510": ["彰化縣", "員林市"],
  "511": ["彰化縣", "社頭鄉"],
  "512": ["彰化縣", "永靖鄉"],
  "513": ["彰化縣", "埔心鄉"],
  "514": ["彰化縣", "溪湖鎮"],
  "515": ["彰化縣", "大村鄉"],
  "516": ["彰化縣", "埔鹽鄉"],
  "520": ["彰化縣", "田中鎮"],
  "521": ["彰化縣", "北斗鎮"],
  "522": ["彰化縣", "田尾鄉"],
  "523": ["彰化縣", "埤頭鄉"],
  "524": ["彰化縣", "溪州鄉"],
  "525": ["彰化縣", "竹塘鄉"],
  "526": ["彰化縣", "二林鎮"],
  "527": ["彰化縣", "大城鄉"],
  "528": ["彰化縣", "芳苑鄉"],
  "530": ["彰化縣", "二水鄉"],
  "540": ["南投縣", "南投市"],
  "541": ["南投縣", "中寮鄉"],
  "542": ["南投縣", "草屯鎮"],
  "544": ["南投縣", "國姓鄉"],
  "545": ["南投縣", "埔里鎮"],
  "546": ["南投縣", "仁愛鄉"],
  "551": ["南投縣", "名間鄉"],
  "552": ["南投縣", "集集鎮"],
  "553": ["南投縣", "水里鄉"],
  "555": ["南投縣", "魚池鄉"],
  "556": ["南投縣", "信義鄉"],
  "557": ["南投縣", "竹山鎮"],
  "558": ["南投縣", "鹿谷鄉"],
  // 600 嘉義市: 東區/西區 share one code; district cannot be determined from the code alone.
  "600": ["嘉義市", ""],
  "602": ["嘉義縣", "番路鄉"],
  "603": ["嘉義縣", "梅山鄉"],
  "604": ["嘉義縣", "竹崎鄉"],
  "605": ["嘉義縣", "阿里山鄉"],
  "606": ["嘉義縣", "中埔鄉"],
  "607": ["嘉義縣", "大埔鄉"],
  "608": ["嘉義縣", "水上鄉"],
  "611": ["嘉義縣", "鹿草鄉"],
  "612": ["嘉義縣", "太保市"],
  "613": ["嘉義縣", "朴子市"],
  "614": ["嘉義縣", "東石鄉"],
  "615": ["嘉義縣", "六腳鄉"],
  "616": ["嘉義縣", "新港鄉"],
  "621": ["嘉義縣", "民雄鄉"],
  "622": ["嘉義縣", "大林鎮"],
  "623": ["嘉義縣", "溪口鄉"],
  "624": ["嘉義縣", "義竹鄉"],
  "625": ["嘉義縣", "布袋鎮"],
  "630": ["雲林縣", "斗南鎮"],
  "631": ["雲林縣", "大埤鄉"],
  "632": ["雲林縣", "虎尾鎮"],
  "633": ["雲林縣", "土庫鎮"],
  "634": ["雲林縣", "褒忠鄉"],
  "635": ["雲林縣", "東勢鄉"],
  "636": ["雲林縣", "台西鄉"],
  "637": ["雲林縣", "崙背鄉"],
  "638": ["雲林縣", "麥寮鄉"],
  "640": ["雲林縣", "斗六市"],
  "643": ["雲林縣", "林內鄉"],
  "646": ["雲林縣", "古坑鄉"],
  "647": ["雲林縣", "莿桐鄉"],
  "648": ["雲林縣", "西螺鎮"],
  "649": ["雲林縣", "二崙鄉"],
  "651": ["雲林縣", "北港鎮"],
  "652": ["雲林縣", "水林鄉"],
  "653": ["雲林縣", "口湖鄉"],
  "654": ["雲林縣", "四湖鄉"],
  "655": ["雲林縣", "元長鄉"],
  "700": ["台南市", "中西區"],
  "701": ["台南市", "東區"],
  "702": ["台南市", "南區"],
  "704": ["台南市", "北區"],
  "708": ["台南市", "安平區"],
  "709": ["台南市", "安南區"],
  "710": ["台南市", "永康區"],
  "711": ["台南市", "歸仁區"],
  "712": ["台南市", "新化區"],
  "713": ["台南市", "左鎮區"],
  "714": ["台南市", "玉井區"],
  "715": ["台南市", "楠西區"],
  "716": ["台南市", "南化區"],
  "717": ["台南市", "仁德區"],
  "718": ["台南市", "關廟區"],
  "719": ["台南市", "龍崎區"],
  "720": ["台南市", "官田區"],
  "721": ["台南市", "麻豆區"],
  "722": ["台南市", "佳里區"],
  "723": ["台南市", "西港區"],
  "724": ["台南市", "七股區"],
  "725": ["台南市", "將軍區"],
  "726": ["台南市", "學甲區"],
  "727": ["台南市", "北門區"],
  "730": ["台南市", "新營區"],
  "731": ["台南市", "後壁區"],
  "732": ["台南市", "白河區"],
  "733": ["台南市", "東山區"],
  "734": ["台南市", "六甲區"],
  "735": ["台南市", "下營區"],
  "736": ["台南市", "柳營區"],
  "737": ["台南市", "鹽水區"],
  "741": ["台南市", "善化區"],
  "742": ["台南市", "大內區"],
  "743": ["台南市", "山上區"],
  "744": ["台南市", "新市區"],
  "745": ["台南市", "安定區"],
  "800": ["高雄市", "新興區"],
  "801": ["高雄市", "前金區"],
  "802": ["高雄市", "苓雅區"],
  "803": ["高雄市", "鹽埕區"],
  "804": ["高雄市", "鼓山區"],
  "805": ["高雄市", "旗津區"],
  "806": ["高雄市", "前鎮區"],
  "807": ["高雄市", "三民區"],
  "811": ["高雄市", "楠梓區"],
  "812": ["高雄市", "小港區"],
  "813": ["高雄市", "左營區"],
  "814": ["高雄市", "仁武區"],
  "815": ["高雄市", "大社區"],
  "820": ["高雄市", "岡山區"],
  "821": ["高雄市", "路竹區"],
  "822": ["高雄市", "阿蓮區"],
  "823": ["高雄市", "田寮區"],
  "824": ["高雄市", "燕巢區"],
  "825": ["高雄市", "橋頭區"],
  "826": ["高雄市", "梓官區"],
  "827": ["高雄市", "彌陀區"],
  "828": ["高雄市", "永安區"],
  "829": ["高雄市", "湖內區"],
  "830": ["高雄市", "鳳山區"],
  "831": ["高雄市", "大寮區"],
  "832": ["高雄市", "林園區"],
  "833": ["高雄市", "鳥松區"],
  "840": ["高雄市", "大樹區"],
  "842": ["高雄市", "旗山區"],
  "843": ["高雄市", "美濃區"],
  "844": ["高雄市", "六龜區"],
  "845": ["高雄市", "內門區"],
  "846": ["高雄市", "杉林區"],
  "847": ["高雄市", "甲仙區"],
  "848": ["高雄市", "桃源區"],
  "849": ["高雄市", "那瑪夏區"],
  "851": ["高雄市", "茂林區"],
  "852": ["高雄市", "茄萣區"],
  "880": ["澎湖縣", "馬公市"],
  "881": ["澎湖縣", "西嶼鄉"],
  "882": ["澎湖縣", "望安鄉"],
  "883": ["澎湖縣", "七美鄉"],
  "884": ["澎湖縣", "白沙鄉"],
  "885": ["澎湖縣", "湖西鄉"],
  "890": ["金門縣", "金沙鎮"],
  "891": ["金門縣", "金湖鎮"],
  "892": ["金門縣", "金寧鄉"],
  "893": ["金門縣", "金城鎮"],
  "894": ["金門縣", "烈嶼鄉"],
  "896": ["金門縣", "烏坵鄉"],
  "900": ["屏東縣", "屏東市"],
  "901": ["屏東縣", "三地門鄉"],
  "902": ["屏東縣", "霧台鄉"],
  "903": ["屏東縣", "瑪家鄉"],
  "904": ["屏東縣", "九如鄉"],
  "905": ["屏東縣", "里港鄉"],
  "906": ["屏東縣", "高樹鄉"],
  "907": ["屏東縣", "鹽埔鄉"],
  "908": ["屏東縣", "長治鄉"],
  "909": ["屏東縣", "麟洛鄉"],
  "911": ["屏東縣", "竹田鄉"],
  "912": ["屏東縣", "內埔鄉"],
  "913": ["屏東縣", "萬丹鄉"],
  "920": ["屏東縣", "潮州鎮"],
  "921": ["屏東縣", "泰武鄉"],
  "922": ["屏東縣", "來義鄉"],
  "923": ["屏東縣", "萬巒鄉"],
  "924": ["屏東縣", "崁頂鄉"],
  "925": ["屏東縣", "新埤鄉"],
  "926": ["屏東縣", "南州鄉"],
  "927": ["屏東縣", "林邊鄉"],
  "928": ["屏東縣", "東港鎮"],
  "929": ["屏東縣", "琉球鄉"],
  "931": ["屏東縣", "佳冬鄉"],
  "932": ["屏東縣", "新園鄉"],
  "940": ["屏東縣", "枋寮鄉"],
  "941": ["屏東縣", "枋山鄉"],
  "942": ["屏東縣", "春日鄉"],
  "943": ["屏東縣", "獅子鄉"],
  "944": ["屏東縣", "車城鄉"],
  "945": ["屏東縣", "牡丹鄉"],
  "946": ["屏東縣", "恆春鎮"],
  "947": ["屏東縣", "滿州鄉"],
  "950": ["台東縣", "台東市"],
  "951": ["台東縣", "綠島鄉"],
  "952": ["台東縣", "蘭嶼鄉"],
  "953": ["台東縣", "延平鄉"],
  "954": ["台東縣", "卑南鄉"],
  "955": ["台東縣", "鹿野鄉"],
  "956": ["台東縣", "關山鎮"],
  "957": ["台東縣", "海端鄉"],
  "958": ["台東縣", "池上鄉"],
  "959": ["台東縣", "東河鄉"],
  "961": ["台東縣", "成功鎮"],
  "962": ["台東縣", "長濱鄉"],
  "963": ["台東縣", "太麻里鄉"],
  "964": ["台東縣", "金峰鄉"],
  "965": ["台東縣", "大武鄉"],
  "966": ["台東縣", "達仁鄉"],
  "970": ["花蓮縣", "花蓮市"],
  "971": ["花蓮縣", "新城鄉"],
  "972": ["花蓮縣", "秀林鄉"],
  "973": ["花蓮縣", "吉安鄉"],
  "974": ["花蓮縣", "壽豐鄉"],
  "975": ["花蓮縣", "鳳林鎮"],
  "976": ["花蓮縣", "光復鄉"],
  "977": ["花蓮縣", "豐濱鄉"],
  "978": ["花蓮縣", "瑞穗鄉"],
  "979": ["花蓮縣", "萬榮鄉"],
  "981": ["花蓮縣", "玉里鎮"],
  "982": ["花蓮縣", "卓溪鄉"],
  "983": ["花蓮縣", "富里鄉"],
};

export type AddressParts = {
  postalCode: string;
  city: string;
  district: string;
  country?: string;
};

// The [city, district] a postal code's first three digits determine,
// or null when the code is not a Taiwan 3/5/6-digit code or the
// prefix is unknown. District is "" for 300/600 (city certain,
// district not).
export function postalDistrict(
  postalCode: string,
): readonly [string, string] | null {
  const normalized = postalCode.normalize("NFKC").trim();
  if (!/^[\d\s-]+$/.test(normalized)) return null;
  const digits = normalized.replace(/\D/g, "");
  if (digits.length !== 3 && digits.length !== 5 && digits.length !== 6) {
    return null;
  }
  return POSTAL_DISTRICTS[digits.slice(0, 3)] ?? null;
}

export function samePlaceName(a: string, b: string): boolean {
  return a.trim().replace(/臺/g, "台") === b.trim().replace(/臺/g, "台");
}

// 「臺」→「台」 (2026-12-26 user decision, reversing the earlier
// 台→臺 city rule:「台北 台中 台南 台灣... 臺改用台，未來亦同」).
// All fields write 台 — city （台北市、台中市、台南市、台東縣）,
// country （台灣）, company/department/title （國立台北科技大學、
// 台北市立大學、台灣銀行）, address parts, category, notes,
// background and email drafts. The only exception is the person's
// own name (name/surname/givenName/middleName/namePrefix/
// nameSuffix and the English-name fields), which keeps 臺 if it
// contains it; prose fields additionally protect occurrences of
// the person's full name. Phone/Email/URL values are contact
// data, not prose, and are never rewritten. Applied inside
// deriveCardFields, so AI recognition results, save, import and
// read-back of legacy rows all land in the same form. The client
export function normalizeTaiChar(value: string): string {
  return value.replace(/臺/g, "台");
}

export function normalizeTaiCharProtecting(
  value: string,
  protectedNames: readonly string[],
): string {
  const names = [
    ...new Set(protectedNames.map((n) => n.trim()).filter(Boolean)),
  ].filter((n) => n.includes("臺"));
  if (names.length === 0) return normalizeTaiChar(value);
  let out = value;
  const placeholders = names.map((name, i) => {
    const placeholder = `\uE000${i}\uE001`;
    out = out.split(name).join(placeholder);
    return placeholder;
  });
  out = normalizeTaiChar(out);
  names.forEach((name, i) => {
    out = out.split(placeholders[i] ?? "").join(name);
  });
  return out;
}

const TAI_CHAR_FIELDS = [
  "company", "department", "title", "companyEn", "departmentEn",
  "titleEn", "taxId", "address", "poBox",
  "extendedAddress", "streetAddress", "city", "district",
  "country", "category",
] as const;
const TAI_CHAR_PROSE_FIELDS = [
  "notes", "background", "emailSubject", "emailBody",
] as const;

export function normalizeTaiCharFields(
  f: { [K in (typeof TAI_CHAR_FIELDS)[number]]: string } & {
    [K in (typeof TAI_CHAR_PROSE_FIELDS)[number]]: string;
  } & { name: string; surname: string; givenName: string },
): void {
  for (const key of TAI_CHAR_FIELDS) {
    f[key] = normalizeTaiChar(f[key]);
  }
  const protectedNames = [f.name, `${f.surname}${f.givenName}`];
  for (const key of TAI_CHAR_PROSE_FIELDS) {
    f[key] = normalizeTaiCharProtecting(f[key], protectedNames);
  }
}

// Background summary section break (2026-12-26 user「人物與公司
// 之間加個空白行，比較適合閱讀」): the 人物 and 公司 sections are
// separated by exactly one blank line. Applied on every path that
// stores or reads back a background (deriveCardFields server-side,
// deriveStructured client-side, fitBackground for research
// write-backs), so summaries saved before this rule also display
// with the blank line. A 公司 label already at a line start only
// has its preceding newlines normalised; an inline 公司 label
// after a 人物 section gets the break inserted. Text without a
// 公司 section is returned unchanged (line endings aside).
export function separateBackgroundSections(background: string): string {
  const text = background.replace(/\r\n?/g, "\n");
  const atLineStart = text.match(
    /[ \t]*\n(?:[ \t]*\n)*[ \t　]*(公司\s*[：:])/,
  );
  if (atLineStart?.index !== undefined) {
    if (!text.slice(0, atLineStart.index).trim()) return text;
    return (
      text.slice(0, atLineStart.index) +
      "\n\n" +
      (atLineStart[1] ?? "") +
      text.slice(atLineStart.index + atLineStart[0].length)
    );
  }
  return text.replace(
    /(人物\s*[：:][\s\S]*?[^\s])\s*(公司\s*[：:])/,
    "$1\n\n$2",
  );
}

export function normalizeTaiwanCityName(value: string): string {
  return normalizeTaiChar(value.normalize("NFKC").trim());
}

export function normalizeCityName(f: AddressParts): void {
  f.city = normalizeTaiwanCityName(f.city);
}

// Fill a missing district (and a missing city) from the postal code
// when it uniquely determines them. A city/district that contradicts
// the code is left exactly as-is — the contradiction means one of
// the printed values is wrong, and guessing which would violate
// 「一點點不確定，寧可留空」.
export function fillDistrictFromPostal(f: AddressParts): void {
  const hit = postalDistrict(f.postalCode);
  if (!hit) return;
  const [city, district] = hit;
  if (f.city.trim() && !samePlaceName(f.city, city)) return;
  if (f.district.trim() && district && !samePlaceName(f.district, district)) {
    return;
  }
  if (!f.city.trim()) f.city = city;
  if (!f.district.trim() && district) f.district = district;
}

// Reverse lookup for a missing postal code: city + district → the
// 3-digit code. Built from POSTAL_DISTRICTS, plus the 300 新竹市 /
// 600 嘉義市 districts that share one code (ambiguous code→district,
// but city+district→code is still unique). District names repeat
// across cities （中正區 etc.), so both fields must be present and
// match exactly; anything else stays blank.
const POSTAL_CODE_BY_CITY_DISTRICT = new Map<string, string>();
for (const [code, [city, district]] of Object.entries(POSTAL_DISTRICTS)) {
  if (district) {
    POSTAL_CODE_BY_CITY_DISTRICT.set(
      `${normalizeTaiwanCityName(city)}|${district}`,
      code,
    );
  }
}
for (const district of ["北區", "東區", "香山區"]) {
  POSTAL_CODE_BY_CITY_DISTRICT.set(`新竹市|${district}`, "300");
}
for (const district of ["東區", "西區"]) {
  POSTAL_CODE_BY_CITY_DISTRICT.set(`嘉義市|${district}`, "600");
}

function postalCodeForCityDistrict(
  city: string,
  district: string,
): string | null {
  if (!city.trim() || !district.trim()) return null;
  return (
    POSTAL_CODE_BY_CITY_DISTRICT.get(
      `${normalizeTaiwanCityName(city)}|${normalizeTaiChar(district.trim())}`,
    ) ?? null
  );
}

// Fill a missing postal code with exactly three digits when city +
// district uniquely determine it (2026-12-26 user decision). An
// existing code — 3, 5 or 6 digits, as printed — is never touched,
// the delivery suffix is never guessed, and a non-Taiwan country
// blocks the fill even if the city/district names happen to match.
export function fillPostalCodeFromCityDistrict(f: AddressParts): void {
  if (f.postalCode.trim()) return;
  const country = (f.country ?? "").trim();
  if (
    country &&
    country !== "台灣" &&
    country !== "臺灣" &&
    country.toLowerCase() !== "taiwan"
  ) {
    return;
  }
  const code = postalCodeForCityDistrict(f.city, f.district);
  if (code) f.postalCode = code;
}

// ---- Phone number storage form (2026-12-25 user decision:
// 「儲存用 +886 標準形式，顯示維持台灣習慣」) ----
// Stored Taiwan numbers are international: mobile +886-9xx-xxx-xxx,
// landline +886-<area code without the leading 0>-<subscriber grouped
// by area code> (e.g. +886-2-xxxx-xxxx, +886-37-xxx-xxx). Toll-free
// 0800/0809 numbers never gain a country code, numbers that already
// carry a non-Taiwan country code keep their original form, and
// anything unrecognised (special numbers, embedded extensions,
// letters) is left untouched. Extensions live in the separate ext
// field and are never merged into the value. The client uses
// toStoredPhoneNumber/toDisplayPhoneNumber for display, editing,
// vCard/QR generation and tel: links.

type TaiwanNumber = {
  kind: "mobile" | "landline" | "tollFree";
  // Mobile: the 9xx prefix. Landline: area code without leading 0.
  // Toll-free: 800/809.
  area: string;
  subscriber: string;
};

// Landline area codes (with leading 0) and accepted subscriber
// lengths, longest first so 037/049/082/089/0836/070 win over
// 03/04/08/07.
const TAIWAN_AREA_CODES: { code: string; subscriberLengths: number[] }[] = [
  { code: "0836", subscriberLengths: [5] },
  { code: "037", subscriberLengths: [6] },
  { code: "049", subscriberLengths: [6, 7] },
  { code: "082", subscriberLengths: [6] },
  { code: "089", subscriberLengths: [6] },
  { code: "070", subscriberLengths: [8] },
  { code: "02", subscriberLengths: [8] },
  { code: "03", subscriberLengths: [7] },
  { code: "04", subscriberLengths: [7, 8] },
  { code: "05", subscriberLengths: [6, 7] },
  { code: "06", subscriberLengths: [7, 8] },
  { code: "07", subscriberLengths: [7, 8] },
  { code: "08", subscriberLengths: [7] },
];

function groupSubscriber(subscriber: string): string {
  switch (subscriber.length) {
    case 8:
      return `${subscriber.slice(0, 4)}-${subscriber.slice(4)}`;
    case 7:
      return `${subscriber.slice(0, 3)}-${subscriber.slice(3)}`;
    case 6:
      return `${subscriber.slice(0, 3)}-${subscriber.slice(3)}`;
    case 5:
      return `${subscriber.slice(0, 2)}-${subscriber.slice(2)}`;
    default:
      return subscriber;
  }
}

// Parse a Taiwan national-format digit string (leading 0 included).
function parseTaiwanNational(digits: string): TaiwanNumber | null {
  if (/^080[09]\d{6}$/.test(digits)) {
    return { kind: "tollFree", area: digits.slice(1, 4), subscriber: digits.slice(4) };
  }
  if (/^09\d{8}$/.test(digits)) {
    return { kind: "mobile", area: digits.slice(1, 4), subscriber: digits.slice(4) };
  }
  for (const { code, subscriberLengths } of TAIWAN_AREA_CODES) {
    if (!digits.startsWith(code)) continue;
    const subscriber = digits.slice(code.length);
    // A subscriber number never starts with 0; that also keeps
    // 0203/0204/0209 premium-rate numbers out of the 02 area code.
    if (
      subscriberLengths.includes(subscriber.length) &&
      !subscriber.startsWith("0")
    ) {
      return { kind: "landline", area: code.slice(1), subscriber };
    }
  }
  return null;
}

function formatStoredTaiwanNumber(number: TaiwanNumber): string {
  if (number.kind === "tollFree") {
    return `0${number.area}-${groupSubscriber(number.subscriber)}`;
  }
  if (number.kind === "mobile") {
    return `+886-${number.area}-${number.subscriber.slice(0, 3)}-${number.subscriber.slice(3)}`;
  }
  return `+886-${number.area}-${groupSubscriber(number.subscriber)}`;
}

function formatDisplayTaiwanNumber(number: TaiwanNumber): string {
  if (number.kind === "mobile") {
    return `0${number.area}-${number.subscriber.slice(0, 3)}-${number.subscriber.slice(3)}`;
  }
  return `0${number.area}-${groupSubscriber(number.subscriber)}`;
}

// A dialable candidate: digits plus grouping punctuation and an
// optional leading +. Anything else (letters, #, *, /, embedded
// extension text) returns null and the value is kept as-is.
function phoneCandidate(
  value: string,
): { trimmed: string; digits: string; hasPlus: boolean } | null {
  const trimmed = value.normalize("NFKC").trim();
  if (!trimmed) return null;
  if (!/^\(?\+?[\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  return { trimmed, digits, hasPlus: trimmed.includes("+") };
}

// Taiwan number behind a country-code prefix (+886 / 00886 / bare
// 886), tolerating a redundant leading 0 after the country code.
function taiwanFromInternational(digits: string): TaiwanNumber | null {
  let rest: string | null = null;
  if (digits.startsWith("00886")) rest = digits.slice(5);
  else if (digits.startsWith("886")) rest = digits.slice(3);
  if (rest === null) return null;
  if (rest.startsWith("0")) rest = rest.slice(1);
  return parseTaiwanNational(`0${rest}`);
}

export function toStoredPhoneNumber(value: string): string {
  const candidate = phoneCandidate(value);
  if (!candidate) return value.trim();
  const { trimmed, digits, hasPlus } = candidate;
  if (hasPlus || digits.startsWith("00")) {
    const taiwan = taiwanFromInternational(digits);
    // Already international: Taiwan numbers are written in the
    // standard +886 grouping, other country codes keep their form.
    return taiwan ? formatStoredTaiwanNumber(taiwan) : trimmed;
  }
  const taiwan = parseTaiwanNational(digits) ?? taiwanFromInternational(digits);
  return taiwan ? formatStoredTaiwanNumber(taiwan) : trimmed;
}

export function toDisplayPhoneNumber(value: string): string {
  const candidate = phoneCandidate(value);
  if (!candidate) return value.trim();
  const { trimmed, digits, hasPlus } = candidate;
  const taiwan =
    hasPlus || digits.startsWith("00")
      ? taiwanFromInternational(digits)
      : (parseTaiwanNational(digits) ?? taiwanFromInternational(digits));
  return taiwan ? formatDisplayTaiwanNumber(taiwan) : trimmed;
}

// Identity key for duplicate detection and re-recognition comparison:
// the same Taiwan number in local or +886 form is one number.
export function phoneIdentityKey(value: string): string {
  const candidate = phoneCandidate(value);
  if (!candidate) return value.trim().toLowerCase().replace(/[\s-]/g, "");
  const { digits, hasPlus } = candidate;
  const taiwan =
    hasPlus || digits.startsWith("00")
      ? taiwanFromInternational(digits)
      : (parseTaiwanNational(digits) ?? taiwanFromInternational(digits));
  if (taiwan) return formatStoredTaiwanNumber(taiwan).replace(/-/g, "");
  if (hasPlus) return `+${digits}`;
  if (digits.startsWith("00")) return `+${digits.slice(2)}`;
  return digits;
}

// Every written form a search query might use for one stored number.
export function phoneSearchVariants(value: string): string[] {
  if (!value.trim()) return [];
  const stored = toStoredPhoneNumber(value);
  const display = toDisplayPhoneNumber(value);
  const storedDigits = stored.replace(/\D/g, "");
  return [
    value,
    stored,
    display,
    storedDigits,
    stored.startsWith("+") ? `+${storedDigits}` : "",
    display.replace(/\D/g, ""),
  ].filter(Boolean);
}

// Taiwan toll-free （客服專線） number? 0800/0809 in national form, or
// the same behind a +886/00886 prefix. These numbers are stored
// without a country code and typed "service", never 公司電話.
export function isTollFreePhone(value: string): boolean {
  const candidate = phoneCandidate(value);
  if (!candidate) return false;
  const { digits, hasPlus } = candidate;
  const taiwan =
    hasPlus || digits.startsWith("00")
      ? taiwanFromInternational(digits)
      : (parseTaiwanNational(digits) ?? taiwanFromInternational(digits));
  return taiwan?.kind === "tollFree";
}

// A whole notes/extra-info line that is just a labelled service
// number (「客服專線：0800 458899」, optionally bulleted, without a
// colon, or with a 分機）. Such lines belong in the phones array as
// type "service", not in the notes — AI recognition and the
// save/import normalisation lifts them out through here, preserving
// every other line untouched.
const SERVICE_NOTE_LINE =
  /^\s*(?:[-•·]\s*)?(?:免費客服專線|免費服務專線|免付費客服專線|免付費服務專線|客服專線|服務專線|免付費專線|客服電話|服務電話|客服熱線|服務熱線)\s*(?:[:：]\s*|\s+)(\(?\+?[\d\s().-]+?)(?:\s*(?:分機|ext\.?|#)\s*(\d+))?\s*$/i;

export function extractServicePhonesFromText(text: string): {
  text: string;
  entries: { value: string; ext: string }[];
  removedLines: number;
} {
  const entries: { value: string; ext: string }[] = [];
  const kept: string[] = [];
  let removedLines = 0;
  for (const line of text.split("\n")) {
    const match = line.normalize("NFKC").match(SERVICE_NOTE_LINE);
    const number = match?.[1]?.trim() ?? "";
    if (number && phoneCandidate(number)) {
      entries.push({
        value: toStoredPhoneNumber(number),
        ext: match?.[2] ?? "",
      });
      removedLines++;
    } else {
      kept.push(line);
    }
  }
  return {
    // Only trim the blank edges the removal may leave; interior
    // lines (handwritten notes) stay byte-for-byte.
    text: removedLines > 0 ? kept.join("\n").trim() : text,
    entries,
    removedLines,
  };
}

// ---- Notes lines promoted to fields (2026-12-26 user「請進行前三項」
// after a notes audit: 公司英文名稱、統一編號、英文職稱
// 多張， plus 英文部門 alongside) ----
// A whole notes line labelled 公司英文名稱／統一編號（含統編、TAX ID、
// VAT）／英文職稱（含職稱英文）／英文部門（含部門英文名稱） belongs in
// its own field, not the notes. Extraction runs inside
// deriveCardFields, so recognition extraInfo, save, backup/.vcf
// import and read-back of pre-migration rows all land in the same
// shape. A line whose field already holds a DIFFERENT value
// stays in the notes
// (nothing is ever overwritten or dropped); a line repeating the
// stored value is removed as a duplicate; every other notes line
// stays byte-for-byte.
export type NoteFieldKey = "companyEn" | "departmentEn" | "titleEn" | "taxId";
const NOTE_FIELD_LABELS: { key: NoteFieldKey; pattern: RegExp }[] = [
  {
    key: "companyEn",
    pattern:
      /^(?:公司英文名稱|公司英文名|英文公司名稱|公司名稱英文|機構英文名稱|英文機構名稱)\s*[:：]\s*(.+)$/,
  },
  {
    key: "departmentEn",
    pattern:
      /^(?:英文部門名稱|部門英文名稱|英文部門|部門英文|部門[（(]英文[）)])\s*[:：]\s*(.+)$/,
  },
  {
    key: "titleEn",
    pattern:
      /^(?:英文職稱|職稱英文|職稱[（(]英文[）)]|英文職位)\s*[:：]\s*(.+)$/,
  },
  {
    key: "taxId",
    pattern:
      /^(?:營利事業統一編號|公司統一編號|統一編號|公司統編|統編|稅籍編號|TAX\s*ID|VAT(?:\s*(?:NO\.?|NUMBER))?)(?:\s*[（(][^）)]*[）)])?\s*[:：]\s*(.+)$/i,
  },
];

function noteFieldValueKey(key: NoteFieldKey, value: string): string {
  const normalized = value.normalize("NFKC").trim().toLowerCase();
  // 統一編號 written with spaces/hyphens is the same number.
  return key === "taxId"
    ? normalized.replace(/[\s-]/g, "")
    : normalized.replace(/\s+/g, " ");
}

export function extractNoteFields(
  text: string,
  current: Record<NoteFieldKey, string>,
): {
  text: string;
  values: Record<NoteFieldKey, string>;
  removedLines: string[];
} {
  const values: Record<NoteFieldKey, string> = {
    companyEn: current.companyEn.trim(),
    departmentEn: current.departmentEn.trim(),
    titleEn: current.titleEn.trim(),
    taxId: current.taxId.trim(),
  };
  const kept: string[] = [];
  const removedLines: string[] = [];
  // One labelled segment: returns true when it was consumed into
  // its field (or dropped as an exact duplicate of the stored
  // value). A conflicting or over-long value is not consumed, so
  // the caller keeps the original line.
  const consume = (segment: string): boolean => {
    const normalized = segment.trim().replace(/^[-•·]\s*/, "");
    for (const { key, pattern } of NOTE_FIELD_LABELS) {
      const match = normalized.normalize("NFKC").match(pattern);
      const value = match?.[1]?.trim() ?? "";
      if (!value) continue;
      if (value.length > (key === "taxId" ? 50 : 200)) return false;
      if (!values[key]) {
        values[key] = value;
        return true;
      }
      return (
        noteFieldValueKey(key, values[key]) ===
        noteFieldValueKey(key, value)
      );
    }
    return false;
  };
  for (const line of text.split("\n")) {
    if (consume(line)) {
      removedLines.push(line);
      continue;
    }
    // A line packing several labelled items with ；/; separators
    // （公司英文名稱：ABC；統一編號：12345678) is consumed only when
    // EVERY segment is a known label that fits its field — the
    // trial runs on a copy so a partial match changes nothing.
    const segments = line.split(/[；;]/).map((s) => s.trim()).filter(Boolean);
    if (segments.length > 1) {
      const trial = { ...values };
      const saved = { ...values };
      let allConsumed = true;
      for (const segment of segments) {
        // Re-run consume against the trial values by swapping.
        Object.assign(values, trial);
        if (!consume(segment)) {
          allConsumed = false;
          break;
        }
        Object.assign(trial, values);
      }
      if (allConsumed) {
        Object.assign(values, trial);
        removedLines.push(line);
        continue;
      }
      Object.assign(values, saved);
    }
    kept.push(line);
  }
  return {
    // Only trim the blank edges removal may leave; interior lines
    // (handwritten notes) stay byte-for-byte.
    text: removedLines.length > 0 ? kept.join("\n").trim() : text,
    values,
    removedLines,
  };
}

// Composed-address form of the extended address (2026-12-26 user
// decision): the building/hall name is bracketed with full-width
// parentheses so its boundary against the street is clear, e.g.
// 信義路五段7號37樓（台北101金融大樓）. The field itself
// never carries the brackets; an already-bracketed value is not
// wrapped twice.
export function bracketExtendedAddress(extended: string): string {
  const ext = extended.trim();
  if (!ext) return "";
  if (/^（.*）$/.test(ext) || /^\(.*\)$/.test(ext)) return ext;
  return `（${ext}）`;
}

// Taiwan country spellings the composed address omits
// (2026-12-26 user decision「合成地址省略台灣，欄位保留」):
// 台灣／臺灣／Taiwan／Taiwan (R.O.C.) and punctuation variants.
// Only the composed string drops it — the country field, vCard
// ADR and backups keep the stored value untouched.
export function isTaiwanCountry(country: string): boolean {
  const c = country.trim();
  return (
    c === "台灣" ||
    c === "臺灣" ||
    /^taiwan(?:\s*[,(]?\s*r\.?o\.?c\.?\s*\)?)?$/i.test(c)
  );
}

export type ComposedAddressParts = {
  postalCode: string;
  city: string;
  district: string;
  streetAddress: string;
  extendedAddress: string;
  poBox: string;
  country: string;
};

// The one composed-address rule both sides run (display, search
// copy, Maps query and the stored derived address all come from
// here; vCard ADR keeps the structured parts). Chinese order:
// postal code, city+district+street+bracketed building, PO box,
// then the country — except a Taiwan country, which is omitted
// from the composed string (field retained; see
// isTaiwanCountry). A legacy street that kept its trailing
// 台灣／Taiwan token drops that token too, so the omission
// holds either way; 台灣大道 and friends never match because
// the token must close the string. Non-Taiwan countries close
// the address as before, unless already its tail.
//
// An address whose parts are English (Latin letters, no CJK)
// composes small-to-large instead (2026-12-26 user report: the
// Chinese order produced "110055 Taipei CityXinyi Dist.No. 547,
// Sec. 4, Zhongxiao E. Rd." — missing spaces, wrong order):
// street (building in half-width parentheses), PO box, district,
// city with the postal code last, segments joined ", " — e.g.
// "No. 547, Sec. 4, Zhongxiao E. Rd., Xinyi Dist., Taipei City
// 110055". A non-Taiwan country closes it after a comma.
export function composeFullAddress(parts: ComposedAddressParts): string {
  const country = parts.country.trim();
  let street = parts.streetAddress.trim();
  if (isTaiwanCountry(country)) {
    street = street
      .replace(/\s*(?:台灣|臺灣|taiwan(?:\s*[,(]?\s*r\.?o\.?c\.?\s*\)?)?)$/i, "")
      .trim();
  }
  const locality = [parts.city, parts.district, street, parts.extendedAddress, parts.poBox]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" ");
  const isEnglish = /[A-Za-z]/.test(locality) && !/[㐀-鿿豈-﫿]/.test(locality);
  if (isEnglish) {
    const extended = parts.extendedAddress.trim();
    const streetSegment = [
      street.replace(/,\s*$/, ""),
      extended
        ? /^\(.*\)$/.test(extended)
          ? extended
          : `(${extended.replace(/^（|）$/g, "")})`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    const city = parts.city.trim().replace(/,\s*$/, "");
    const district = parts.district.trim().replace(/,\s*$/, "");
    const postal = parts.postalCode.trim();
    // Postal code rides after the largest locality present
    // (city, else district), or closes the address alone.
    const segments = [
      streetSegment,
      parts.poBox.trim().replace(/,\s*$/, ""),
      district
        ? [district, city ? "" : postal].filter(Boolean).join(" ")
        : "",
      city ? [city, postal].filter(Boolean).join(" ") : "",
      !city && !district ? postal : "",
    ].filter(Boolean);
    const composed = segments.join(", ");
    if (!country || isTaiwanCountry(country) || composed.endsWith(country)) {
      return composed;
    }
    return [composed, country].filter(Boolean).join(", ");
  }
  const main = `${parts.city.trim()}${parts.district.trim()}${street}${bracketExtendedAddress(parts.extendedAddress)}`;
  const composed = [parts.postalCode.trim(), main, parts.poBox.trim()]
    .filter(Boolean)
    .join(" ");
  if (!country || isTaiwanCountry(country) || composed.endsWith(country)) {
    return composed;
  }
  return [composed, country].filter(Boolean).join(" ");
}
