// QR 編碼器測試（client/src/qrCode.ts，2026-12-26 自組位元流加
// ECI 26）：用獨立寫的解碼器把矩陣讀回來——解析格式資訊（等級／
// 遮罩）、去遮罩、抽 codewords、反交錯、驗 Reed–Solomon 校驗值
// 為零、再解析段落（ECI 26 → Byte 模式 → UTF-8 原文）。Run with
// `bun test`.
import { describe, expect, test } from "bun:test";
import {
  encodeQrUtf8,
  qrSvgPath,
  QR_ALIGNMENT_POSITIONS,
  QR_MAX_PAYLOAD_BYTES,
  type QrMatrix,
} from "../client/src/qrCode";
import { addQrQuietZone } from "../client/src/vcard";

// 等級 L 表格（測試端獨立一份，與編碼器互核）。
const ECC_PER_BLOCK_L = [
  7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28,
  28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  30, 30,
];
const NUM_BLOCKS_L = [
  1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12,
  12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
];

const MASK_FUNCTIONS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

// GF(256) 校驗：區塊多項式在 α^0..α^(ecc-1) 的值皆應為 0。
const GF_EXP = new Uint8Array(512);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255] ?? 0;
}
const GF_LOG = new Uint8Array(256);
for (let i = 0; i < 255; i++) GF_LOG[GF_EXP[i] ?? 0] = i;
function gfMultiply(x: number, y: number): number {
  if (x === 0 || y === 0) return 0;
  return GF_EXP[(GF_LOG[x] ?? 0) + (GF_LOG[y] ?? 0)] ?? 0;
}

interface Decoded {
  levelBits: number;
  mask: number;
  eciAssignment: number | null;
  text: string;
  syndromesZero: boolean;
}

function decodeMatrix(qr: QrMatrix): Decoded {
  const { version, size, modules } = qr;
  const dark = (x: number, y: number): boolean => modules[y]?.[x] ?? false;

  // 格式資訊（左上副本）→ 等級位元＋遮罩，並驗 BCH 餘數。
  let formatBits = 0;
  const formatPositions: [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  formatPositions.forEach(([x, y], i) => {
    if (dark(x, y)) formatBits |= 1 << i;
  });
  const unmasked = formatBits ^ 0x5412;
  const formatData = unmasked >>> 10;
  let remainder = formatData;
  for (let i = 0; i < 10; i++) {
    remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  }
  expect(remainder).toBe(unmasked & 0x3ff);
  const levelBits = formatData >>> 3;
  const mask = formatData & 0b111;

  // 功能模組圖：時序、定位＋分隔、對齊、格式、版本、固定深色模組。
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  const mark = (x: number, y: number): void => {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      const row = isFunction[y];
      if (row) row[x] = true;
    }
  };
  for (let i = 0; i < size; i++) {
    mark(6, i);
    mark(i, 6);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) mark(cx + dx, cy + dy);
    }
  }
  const align = QR_ALIGNMENT_POSITIONS[version - 1] ?? [];
  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      const skip =
        (i === 0 && j === 0) ||
        (i === 0 && j === align.length - 1) ||
        (i === align.length - 1 && j === 0);
      if (skip) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          mark((align[j] ?? 0) + dx, (align[i] ?? 0) + dy);
        }
      }
    }
  }
  for (const [x, y] of formatPositions) mark(x, y);
  for (let i = 0; i < 8; i++) mark(size - 1 - i, 8);
  for (let i = 8; i < 15; i++) mark(8, size - 15 + i);
  mark(8, size - 8);
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      mark(size - 11 + (i % 3), Math.floor(i / 3));
      mark(Math.floor(i / 3), size - 11 + (i % 3));
    }
  }

  // 蛇行抽位元並去遮罩。
  const maskFunction = MASK_FUNCTIONS[mask] ?? MASK_FUNCTIONS[0];
  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vertical : vertical;
        if (isFunction[y]?.[x]) continue;
        let bit = dark(x, y) ? 1 : 0;
        if (maskFunction?.(x, y)) bit ^= 1;
        bits.push(bit);
      }
    }
  }
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | (bits[i + j] ?? 0);
    codewords.push(byte);
  }

  // 反交錯成區塊並驗 RS 校驗值。
  const numBlocks = NUM_BLOCKS_L[version - 1] ?? 1;
  const eccPerBlock = ECC_PER_BLOCK_L[version - 1] ?? 0;
  const rawCodewords = codewords.length;
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLength = Math.floor(rawCodewords / numBlocks);
  const blocks: number[][] = Array.from({ length: numBlocks }, () => []);
  let index = 0;
  const maxDataLength = shortBlockLength - eccPerBlock + 1;
  for (let i = 0; i < maxDataLength; i++) {
    for (let b = 0; b < numBlocks; b++) {
      const dataLength =
        shortBlockLength - eccPerBlock + (b >= numShortBlocks ? 1 : 0);
      if (i < dataLength) blocks[b]?.push(codewords[index++] ?? 0);
    }
  }
  for (let i = 0; i < eccPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) {
      blocks[b]?.push(codewords[index++] ?? 0);
    }
  }
  expect(index).toBe(rawCodewords);
  let syndromesZero = true;
  for (const block of blocks) {
    for (let s = 0; s < eccPerBlock; s++) {
      let value = 0;
      for (const byte of block) {
        value = gfMultiply(value, GF_EXP[s] ?? 0) ^ byte;
      }
      if (value !== 0) syndromesZero = false;
    }
  }

  // 資料 codewords → 段落解析。
  const dataCodewords: number[] = [];
  blocks.forEach((block, b) => {
    const dataLength =
      shortBlockLength - eccPerBlock + (b >= numShortBlocks ? 1 : 0);
    dataCodewords.push(...block.slice(0, dataLength));
  });
  let bitPosition = 0;
  const readBits = (count: number): number => {
    let value = 0;
    for (let i = 0; i < count; i++) {
      const byte = dataCodewords[bitPosition >>> 3] ?? 0;
      value = (value << 1) | ((byte >>> (7 - (bitPosition & 7))) & 1);
      bitPosition++;
    }
    return value;
  };
  let eciAssignment: number | null = null;
  let mode = readBits(4);
  if (mode === 0b0111) {
    const first = readBits(8);
    // 指定值 <128 以 0xxxxxxx 一個 byte 表示；26 屬此類。
    expect(first & 0x80).toBe(0);
    eciAssignment = first & 0x7f;
    mode = readBits(4);
  }
  expect(mode).toBe(0b0100); // Byte 模式
  const count = readBits(version <= 9 ? 8 : 16);
  const payload = new Uint8Array(count);
  for (let i = 0; i < count; i++) payload[i] = readBits(8);
  return {
    levelBits,
    mask,
    eciAssignment,
    text: new TextDecoder().decode(payload),
    syndromesZero,
  };
}

const SAMPLE_VCARD = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "FN;CHARSET=UTF-8:王小明",
  "N;CHARSET=UTF-8:王;小明;;;",
  "ORG;CHARSET=UTF-8:範例科技股份有限公司;資訊部",
  "TITLE;CHARSET=UTF-8:資深經理",
  "TEL;TYPE=WORK:+886-2-1234-5678",
  "TEL;TYPE=CELL:+886-912-345-678",
  "EMAIL;TYPE=INTERNET,WORK:wang@example.com.tw",
  "ADR;TYPE=WORK;CHARSET=UTF-8:;;範例路一段1號8樓;信義區;台北市;110;台灣",
  "CATEGORIES;CHARSET=UTF-8:名片快手",
  "END:VCARD",
  "",
].join("\r\n");

describe("encodeQrUtf8 (ECI 26)", () => {
  test("中文 vCard：ECI 26 標頭、等級 L、解碼原文一致", () => {
    const qr = encodeQrUtf8(SAMPLE_VCARD);
    expect(qr).not.toBeNull();
    const decoded = decodeMatrix(qr as QrMatrix);
    expect(decoded.eciAssignment).toBe(26);
    expect(decoded.levelBits).toBe(0b01); // L
    expect(decoded.text).toBe(SAMPLE_VCARD);
    expect(decoded.syndromesZero).toBe(true);
  });

  test("短內容（版本 1）與長內容（版本 ≥10，16 位元字元數）皆可讀回", () => {
    for (const text of ["HELLO", "測".repeat(300), "資".repeat(900)]) {
      const qr = encodeQrUtf8(text);
      expect(qr).not.toBeNull();
      const decoded = decodeMatrix(qr as QrMatrix);
      expect(decoded.eciAssignment).toBe(26);
      expect(decoded.text).toBe(text);
      expect(decoded.syndromesZero).toBe(true);
    }
  });

  test("長 vCard 接近容量上限仍可編碼並讀回", () => {
    const longNote = "備註".repeat(400); // 2400 bytes
    const text = SAMPLE_VCARD.replace(
      "END:VCARD",
      `NOTE;CHARSET=UTF-8:${longNote}\r\nEND:VCARD`,
    );
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(
      QR_MAX_PAYLOAD_BYTES,
    );
    const qr = encodeQrUtf8(text);
    expect(qr).not.toBeNull();
    expect((qr as QrMatrix).version).toBe(40);
    const decoded = decodeMatrix(qr as QrMatrix);
    expect(decoded.eciAssignment).toBe(26);
    expect(decoded.text).toBe(text);
    expect(decoded.syndromesZero).toBe(true);
  });

  test("容量邊界：2952 bytes 可編碼、2953 bytes 回傳 null", () => {
    expect(QR_MAX_PAYLOAD_BYTES).toBe(2952);
    const max = encodeQrUtf8("a".repeat(2952));
    expect(max).not.toBeNull();
    expect((max as QrMatrix).version).toBe(40);
    const decoded = decodeMatrix(max as QrMatrix);
    expect(decoded.eciAssignment).toBe(26);
    expect(decoded.text).toBe("a".repeat(2952));
    expect(encodeQrUtf8("a".repeat(2953))).toBeNull();
    // 中文以 UTF-8 bytes 計：984 字 = 2952 bytes 可、985 字不可。
    expect(encodeQrUtf8("名".repeat(984))).not.toBeNull();
    expect(encodeQrUtf8("名".repeat(985))).toBeNull();
  });

  test("qrSvgPath 涵蓋全部深色模組", () => {
    const qr = encodeQrUtf8(SAMPLE_VCARD) as QrMatrix;
    const path = qrSvgPath(qr.modules);
    // 每段 M x y h len v1 h-len z 的 len 總和 = 深色模組數。
    let covered = 0;
    for (const match of path.matchAll(/h(\d+)v1/g)) {
      covered += Number(match[1]);
    }
    const darkCount = qr.modules.flat().filter(Boolean).length;
    expect(covered).toBe(darkCount);
  });

  test("靜區只擴一次：viewBox 擴 4 模組且重複套用不變", () => {
    const attrs = new Map<string, string>([["viewBox", "0 0 49 49"]]);
    const fakeSvg = {
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => attrs.set(name, value),
    } as unknown as SVGSVGElement;
    addQrQuietZone(fakeSvg);
    expect(attrs.get("viewBox")).toBe("-4 -4 57 57");
    addQrQuietZone(fakeSvg);
    expect(attrs.get("viewBox")).toBe("-4 -4 57 57");
  });
});
