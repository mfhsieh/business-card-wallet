// UTF-8 byte length for payload/volume estimates (2027-01-02
// code review 剩餘項：分卷與匯入批次以字串 .length 估算，
// 中文一字 3 bytes，估算偏低可能讓單卷／單批超過目標）。
// Shared by client and server so both estimate identically.
const encoder = new TextEncoder();
export function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}
export function jsonByteLength(value: unknown): number {
  const text = JSON.stringify(value);
  return text === undefined ? 0 : utf8ByteLength(text);
}
