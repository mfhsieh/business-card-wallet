// QR Code 編碼（自組位元流，2026-12-26 使用者「請換函式庫或自己
// 組裝 QR 位元流」）：先前 react-qr-code（qr.js）不支援 ECI 段，中文
// vCard 以 UTF-8 位元組塞進 Byte 模式、靠掃描器猜編碼。此編碼器在
// Byte 段之前寫入 ECI 段（模式 0111＋指定值 26 = UTF-8），掃描器
// 讀到標頭即知用 UTF-8 解碼，不再靠猜。錯誤修正等級維持 L（與先前
// 相同，容量／密度不變），版本 1–40 自動選最小可容納者。
//
// 顯示、PNG、SVG 共用同一矩陣：App 以 <svg viewBox="0 0 N N"> 畫出
// 模組格，addQrQuietZone（vcard.ts）擴出單一 4 模組白色靜區，PNG 由
// 該 SVG 光柵化、SVG 直接序列化該節點，三者內容一致。

export interface QrMatrix {
  /** QR 版本 1–40。 */
  version: number;
  /** 每邊模組數（version × 4 + 17），不含靜區。 */
  size: number;
  /** modules[y][x]，true = 深色模組。 */
  modules: boolean[][];
}

// 版本 40、等級 L 的資料 codewords = 2956。位元流固定開銷：ECI 段
// 4＋8 位元、Byte 模式 4 位元、字元數 16 位元（版本 ≥10），合計
// 32 位元，所以 UTF-8 內容上限 = (2956×8 − 32) / 8 = 2952 bytes
// （無 ECI 時為 2953，多出的 ECI 標頭吃掉 1 byte）。
export const QR_MAX_PAYLOAD_BYTES = 2952;

// 等級 L 每區塊 ECC codewords 與區塊數（版本 1–40，ISO/IEC 18004
// 表格；與先前 qr.js 的 RS_BLOCK_TABLE L 列逐一核對一致）。
const ECC_CODEWORDS_PER_BLOCK_L = [
  7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28,
  28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  30, 30,
];
const NUM_BLOCKS_L = [
  1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12,
  12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
];
// 對齊圖案中心座標（版本 1 無對齊圖案）。匯出供測試的獨立解碼器
// 重建功能模組圖（tests/qrCode.test.ts）。
export const QR_ALIGNMENT_POSITIONS: number[][] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130],
  [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142],
  [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150],
  [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162],
  [6, 26, 54, 82, 110, 138, 166],
  [6, 30, 58, 86, 114, 142, 170],
];

// GF(256)，本原多項式 x^8+x^4+x^3+x^2+1 (0x11D)，生成元 2。
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255] ?? 0;
}

function gfMultiply(x: number, y: number): number {
  if (x === 0 || y === 0) return 0;
  return GF_EXP[(GF_LOG[x] ?? 0) + (GF_LOG[y] ?? 0)] ?? 0;
}

// Reed–Solomon 生成多項式 ∏(x − α^i)，i = 0..degree−1，回傳係數
// （最高次項的 1 省略，順序由高至低）。
function reedSolomonDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j] ?? 0, root);
      if (j + 1 < result.length) result[j] = (result[j] ?? 0) ^ (result[j + 1] ?? 0);
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function reedSolomonRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ (result.shift() ?? 0);
    result.push(0);
    for (let i = 0; i < divisor.length; i++) {
      result[i] = (result[i] ?? 0) ^ gfMultiply(divisor[i] ?? 0, factor);
    }
  }
  return result;
}

// 該版本扣除功能圖案後可放資料＋ECC 的總位元數（不含餘數位元）。
function numRawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function numDataCodewords(version: number): number {
  return (
    Math.floor(numRawDataModules(version) / 8) -
    (ECC_CODEWORDS_PER_BLOCK_L[version - 1] ?? 0) *
      (NUM_BLOCKS_L[version - 1] ?? 0)
  );
}

class BitBuffer {
  bits: number[] = [];
  append(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
      this.bits.push((value >>> i) & 1);
    }
  }
  get length(): number {
    return this.bits.length;
  }
}

// 資料 codewords：ECI 段（可選，測試對照用）＋ Byte 段＋終止符＋
// 補齊至 byte 邊界＋ 0xEC/0x11 交替填充。
function buildDataCodewords(
  bytes: Uint8Array,
  version: number,
  withEci: boolean,
): number[] {
  const capacityBits = numDataCodewords(version) * 8;
  const buffer = new BitBuffer();
  if (withEci) {
    buffer.append(0b0111, 4); // ECI 模式指示符
    buffer.append(26, 8); // ECI 指定值 26 = UTF-8（<128 用 1 byte）
  }
  buffer.append(0b0100, 4); // Byte 模式指示符
  buffer.append(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) buffer.append(byte, 8);
  // 終止符最多 4 位元，再補 0 至 byte 邊界。
  buffer.append(0, Math.min(4, capacityBits - buffer.length));
  buffer.append(0, (8 - (buffer.length % 8)) % 8);
  for (let pad = 0xec; buffer.length < capacityBits; pad ^= 0xec ^ 0x11) {
    buffer.append(pad, 8);
  }
  const codewords: number[] = [];
  for (let i = 0; i < buffer.bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | (buffer.bits[i + j] ?? 0);
    codewords.push(byte);
  }
  return codewords;
}

// 切區塊、逐塊算 ECC、資料與 ECC 分別交錯，得到最終 codeword 流。
function addEccAndInterleave(data: number[], version: number): number[] {
  const numBlocks = NUM_BLOCKS_L[version - 1] ?? 1;
  const eccPerBlock = ECC_CODEWORDS_PER_BLOCK_L[version - 1] ?? 0;
  const rawCodewords = Math.floor(numRawDataModules(version) / 8);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLength = Math.floor(rawCodewords / numBlocks);
  const divisor = reedSolomonDivisor(eccPerBlock);
  const blocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < numBlocks; i++) {
    const dataLength =
      shortBlockLength - eccPerBlock + (i >= numShortBlocks ? 1 : 0);
    const blockData = data.slice(offset, offset + dataLength);
    offset += dataLength;
    const ecc = reedSolomonRemainder(blockData, divisor);
    // 短區塊在交錯時少一個資料位置，以佔位符對齊（交錯時跳過）。
    if (i < numShortBlocks) blockData.push(-1);
    blocks.push([...blockData, ...ecc]);
  }
  const result: number[] = [];
  const maxLength = Math.max(...blocks.map((block) => block.length));
  for (let i = 0; i < maxLength; i++) {
    for (const block of blocks) {
      const value = block[i];
      if (value !== undefined && value !== -1) result.push(value);
    }
  }
  return result;
}

function getBit(value: number, index: number): boolean {
  return ((value >>> index) & 1) !== 0;
}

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

// 遮罩評分（ISO 四規則）：同色長條、2×2 同色塊、類定位圖案、
// 深淺比例。只影響選哪個遮罩，不影響正確性——掃描器由格式資訊
// 讀出遮罩編號。
function penaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;
  // 規則一：列與行中長度 ≥5 的同色連續段。
  for (let y = 0; y < size; y++) {
    let runColor = modules[y]?.[0];
    let runLength = 1;
    for (let x = 1; x < size; x++) {
      if (modules[y]?.[x] === runColor) {
        runLength++;
      } else {
        if (runLength >= 5) score += 3 + (runLength - 5);
        runColor = modules[y]?.[x];
        runLength = 1;
      }
    }
    if (runLength >= 5) score += 3 + (runLength - 5);
  }
  for (let x = 0; x < size; x++) {
    let runColor = modules[0]?.[x];
    let runLength = 1;
    for (let y = 1; y < size; y++) {
      if (modules[y]?.[x] === runColor) {
        runLength++;
      } else {
        if (runLength >= 5) score += 3 + (runLength - 5);
        runColor = modules[y]?.[x];
        runLength = 1;
      }
    }
    if (runLength >= 5) score += 3 + (runLength - 5);
  }
  // 規則二：2×2 同色塊（重疊計數）。
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const color = modules[y]?.[x];
      if (
        color === modules[y]?.[x + 1] &&
        color === modules[y + 1]?.[x] &&
        color === modules[y + 1]?.[x + 1]
      ) {
        score += 3;
      }
    }
  }
  // 規則三：1011101 前或後接四個淺色模組（類定位圖案）。
  const patterns = ["00001011101", "10111010000"];
  for (let y = 0; y < size; y++) {
    const row = (modules[y] ?? []).map((dark) => (dark ? "1" : "0")).join("");
    for (const pattern of patterns) {
      let index = row.indexOf(pattern);
      while (index !== -1) {
        score += 40;
        index = row.indexOf(pattern, index + 1);
      }
    }
  }
  for (let x = 0; x < size; x++) {
    let column = "";
    for (let y = 0; y < size; y++) column += modules[y]?.[x] ? "1" : "0";
    for (const pattern of patterns) {
      let index = column.indexOf(pattern);
      while (index !== -1) {
        score += 40;
        index = column.indexOf(pattern, index + 1);
      }
    }
  }
  // 規則四：深色模組比例偏離 50% 的程度，每 5% 加 10 分。
  let dark = 0;
  for (const row of modules) {
    for (const module of row) if (module) dark++;
  }
  const total = size * size;
  const deviation = Math.abs(dark * 20 - total * 10);
  score += Math.max(0, Math.ceil(deviation / total) - 1) * 10;
  return score;
}

export interface EncodeQrOptions {
  /** 是否寫入 ECI 26 標頭（預設 true；false 僅供測試對照舊函式庫）。 */
  eci?: boolean;
  /** 強制遮罩 0–7（預設依評分自動選；僅供測試對照）。 */
  mask?: number;
}

/**
 * 把文字以 UTF-8 編碼為 QR 矩陣（ECI 26 標頭＋Byte 段、等級 L）。
 * 內容超過容量（>2952 bytes）回傳 null，呼叫端顯示改用 .VCF 的提示。
 */
export function encodeQrUtf8(
  text: string,
  options: EncodeQrOptions = {},
): QrMatrix | null {
  const withEci = options.eci ?? true;
  const bytes = new TextEncoder().encode(text);
  // 選最小可容納版本。
  let version = 0;
  for (let candidate = 1; candidate <= 40; candidate++) {
    const usedBits =
      (withEci ? 12 : 0) + 4 + (candidate <= 9 ? 8 : 16) + bytes.length * 8;
    if (usedBits <= numDataCodewords(candidate) * 8) {
      version = candidate;
      break;
    }
  }
  if (version === 0) return null;

  const dataCodewords = buildDataCodewords(bytes, version, withEci);
  const allCodewords = addEccAndInterleave(dataCodewords, version);
  const size = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  const setFunction = (x: number, y: number, dark: boolean): void => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const row = modules[y];
    const functionRow = isFunction[y];
    if (row && functionRow) {
      row[x] = dark;
      functionRow[x] = true;
    }
  };

  // 時序圖案。
  for (let i = 0; i < size; i++) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }
  // 定位圖案（含分隔帶）。
  const drawFinder = (centerX: number, centerY: number): void => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        setFunction(centerX + dx, centerY + dy, distance !== 2 && distance !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);
  // 對齊圖案（跳過與定位圖案重疊的三個角）。
  const alignPositions = QR_ALIGNMENT_POSITIONS[version - 1] ?? [];
  for (let i = 0; i < alignPositions.length; i++) {
    for (let j = 0; j < alignPositions.length; j++) {
      const skip =
        (i === 0 && j === 0) ||
        (i === 0 && j === alignPositions.length - 1) ||
        (i === alignPositions.length - 1 && j === 0);
      if (skip) continue;
      const centerX = alignPositions[j] ?? 0;
      const centerY = alignPositions[i] ?? 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunction(
            centerX + dx,
            centerY + dy,
            Math.max(Math.abs(dx), Math.abs(dy)) !== 1,
          );
        }
      }
    }
  }
  // 版本資訊（版本 ≥7）：18 位元，兩處各放一份。
  if (version >= 7) {
    let remainder = version;
    for (let i = 0; i < 12; i++) {
      remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    }
    const bits = (version << 12) | remainder;
    for (let i = 0; i < 18; i++) {
      const dark = getBit(bits, i);
      setFunction(size - 11 + (i % 3), Math.floor(i / 3), dark);
      setFunction(Math.floor(i / 3), size - 11 + (i % 3), dark);
    }
  }
  // 格式資訊：先以遮罩 0 佔位標記功能模組，選定遮罩後重寫。
  const drawFormatBits = (mask: number): void => {
    // 等級 L 的格式位元 = 01。
    const data = (0b01 << 3) | mask;
    let remainder = data;
    for (let i = 0; i < 10; i++) {
      remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    }
    const bits = ((data << 10) | remainder) ^ 0x5412;
    for (let i = 0; i <= 5; i++) setFunction(8, i, getBit(bits, i));
    setFunction(8, 7, getBit(bits, 6));
    setFunction(8, 8, getBit(bits, 7));
    setFunction(7, 8, getBit(bits, 8));
    for (let i = 9; i < 15; i++) setFunction(14 - i, 8, getBit(bits, i));
    for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, getBit(bits, i));
    for (let i = 8; i < 15; i++) {
      setFunction(8, size - 15 + i, getBit(bits, i));
    }
    setFunction(8, size - 8, true); // 固定深色模組
  };
  drawFormatBits(0);

  // 資料放置：右下角起、兩欄一組蛇行向上（跳過時序欄 6），
  // 每組先右欄後左欄；超出資料的餘數位元填 0（仍套遮罩）。
  const placeData = (mask: number): void => {
    const maskFunction = MASK_FUNCTIONS[mask] ?? MASK_FUNCTIONS[0];
    let bitIndex = 0;
    const totalBits = allCodewords.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vertical = 0; vertical < size; vertical++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vertical : vertical;
          if (isFunction[y]?.[x]) continue;
          let dark = false;
          if (bitIndex < totalBits) {
            dark = getBit(allCodewords[bitIndex >>> 3] ?? 0, 7 - (bitIndex & 7));
            bitIndex++;
          }
          if (maskFunction?.(x, y)) dark = !dark;
          const row = modules[y];
          if (row) row[x] = dark;
        }
      }
    }
  };

  if (options.mask !== undefined) {
    placeData(options.mask);
    drawFormatBits(options.mask);
  } else {
    let bestMask = 0;
    let bestScore = Infinity;
    let bestModules: boolean[][] | null = null;
    for (let mask = 0; mask < 8; mask++) {
      placeData(mask);
      drawFormatBits(mask);
      const score = penaltyScore(modules);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
        bestModules = modules.map((row) => [...row]);
      }
    }
    void bestMask;
    if (bestModules) {
      for (let y = 0; y < size; y++) {
        const source = bestModules[y];
        const target = modules[y];
        if (source && target) {
          for (let x = 0; x < size; x++) target[x] = source[x] ?? false;
        }
      }
    }
  }

  return { version, size, modules };
}

/**
 * 深色模組的 SVG path（同列連續模組合併為一段），座標系為模組格：
 * 搭配 viewBox="0 0 N N"，一單位一模組。
 */
export function qrSvgPath(modules: boolean[][]): string {
  let path = "";
  for (let y = 0; y < modules.length; y++) {
    const row = modules[y] ?? [];
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      let end = x;
      while (end < row.length && row[end]) end++;
      const length = end - x;
      path += `M${x} ${y}h${length}v1h${-length}z`;
      x = end;
    }
  }
  return path;
}
