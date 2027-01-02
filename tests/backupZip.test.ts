// Automated tests for the backup zip reader/resolver (bun test).
// Covers the nested-restore cases fixed 2026-12-26: a backup
// re-zipped inside a folder, and a backup zip zipped again.
import { describe, expect, test } from "bun:test";
import {
  assertBackupWithinImportLimits,
  createZip,
  readZip,
  resolveZipBackup,
  resolveZipBackupDeep,
} from "../client/src/backupZip";
import { crc32 } from "../server/src/zipWriter";

const encoder = new TextEncoder();

function backupData() {
  return {
    app: "名片快手",
    version: 4,
    cards: [
      {
        fn: "王小明",
        originalImageFile: "images/card-0001.jpg",
        displayImageFile: null,
      },
    ],
  };
}

async function flatBackupZip(): Promise<Blob> {
  return createZip([
    {
      name: "data.json",
      data: encoder.encode(JSON.stringify(backupData())),
      compress: true,
    },
    { name: "images/card-0001.jpg", data: new Uint8Array([1, 2, 3, 4]) },
  ]);
}

describe("crc32 chunked continuation", () => {
  test("crc32(b, crc32(a)) equals crc32 of the concatenation", () => {
    const a = encoder.encode("名片快手備份");
    const b = new Uint8Array([1, 2, 3, 4, 5]);
    const whole = new Uint8Array(a.length + b.length);
    whole.set(a);
    whole.set(b, a.length);
    expect(crc32(b, crc32(a))).toBe(crc32(whole));
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
});

describe("resolveZipBackup", () => {
  test("flat backup resolves photo references", async () => {
    const files = await readZip(await flatBackupZip());
    const data = resolveZipBackup(files) as {
      cards: { originalImage?: { dataBase64: string } }[];
    };
    expect(data.cards[0]?.originalImage?.dataBase64).toBe(
      btoa("\x01\x02\x03\x04"),
    );
  });

  test("backup inside a folder resolves photos relative to it", async () => {
    const blob = await createZip([
      {
        name: "名片快手備份/data.json",
        data: encoder.encode(JSON.stringify(backupData())),
        compress: true,
      },
      {
        name: "名片快手備份/images/card-0001.jpg",
        data: new Uint8Array([9, 8, 7]),
      },
    ]);
    const data = resolveZipBackup(await readZip(blob)) as {
      cards: { originalImage?: { dataBase64: string } }[];
    };
    expect(data.cards[0]?.originalImage?.dataBase64).toBe(btoa("\x09\x08\x07"));
  });

  test("backslash entry names resolve", async () => {
    const files = new Map<string, Uint8Array>([
      ["data.json", encoder.encode(JSON.stringify(backupData()))],
      ["images\\card-0001.jpg", new Uint8Array([5, 6])],
    ]);
    const data = resolveZipBackup(files) as {
      cards: { originalImage?: { dataBase64: string } }[];
    };
    expect(data.cards[0]?.originalImage?.dataBase64).toBe(btoa("\x05\x06"));
  });

  // Code review 2026-12-26 item 2: a card whose display photo
  // cannot be rebuilt from original + cropQuad (orientation-
  // corrected / deskewed / manually rotated) exports BOTH photos;
  // import must restore the display photo as-is, not re-warp.
  test("both-photos entry resolves original and display", async () => {
    const data = {
      app: "名片快手",
      version: 4,
      cards: [
        {
          fn: "王小明",
          originalImageFile: "images/card-0001.jpg",
          displayImageFile: "images/card-0001-display.jpg",
          cropQuad: [
            { x: 0.1, y: 0.1 },
            { x: 0.9, y: 0.1 },
            { x: 0.9, y: 0.9 },
            { x: 0.1, y: 0.9 },
          ],
        },
      ],
    };
    const blob = await createZip([
      {
        name: "data.json",
        data: encoder.encode(JSON.stringify(data)),
        compress: true,
      },
      { name: "images/card-0001.jpg", data: new Uint8Array([1, 2, 3]) },
      {
        name: "images/card-0001-display.jpg",
        data: new Uint8Array([4, 5, 6, 7]),
      },
    ]);
    const resolved = resolveZipBackup(await readZip(blob)) as {
      cards: {
        originalImage?: { dataBase64: string };
        image?: { dataBase64: string };
      }[];
    };
    expect(resolved.cards[0]?.originalImage?.dataBase64).toBe(
      btoa("\x01\x02\x03"),
    );
    expect(resolved.cards[0]?.image?.dataBase64).toBe(
      btoa("\x04\x05\x06\x07"),
    );
  });

  // Original photo unfetchable at export: the entry carries only
  // the display photo (cropQuad null), never the display photo
  // masquerading as the original — import restores it as display.
  test("display-only entry resolves as display photo", async () => {
    const data = {
      app: "名片快手",
      version: 4,
      cards: [
        {
          fn: "王小明",
          originalImageFile: null,
          displayImageFile: "images/card-0001-display.jpg",
          cropQuad: null,
        },
      ],
    };
    const blob = await createZip([
      {
        name: "data.json",
        data: encoder.encode(JSON.stringify(data)),
        compress: true,
      },
      {
        name: "images/card-0001-display.jpg",
        data: new Uint8Array([8, 9]),
      },
    ]);
    const resolved = resolveZipBackup(await readZip(blob)) as {
      cards: {
        originalImage?: { dataBase64: string };
        image?: { dataBase64: string };
        cropQuad: unknown;
      }[];
    };
    expect(resolved.cards[0]?.originalImage).toBeUndefined();
    expect(resolved.cards[0]?.image?.dataBase64).toBe(btoa("\x08\x09"));
    expect(resolved.cards[0]?.cropQuad).toBeNull();
  });

  test("missing photo fails loudly", async () => {
    const blob = await createZip([
      {
        name: "data.json",
        data: encoder.encode(JSON.stringify(backupData())),
      },
    ]);
    const files = await readZip(blob);
    expect(() => resolveZipBackup(files)).toThrow("缺少照片檔案");
  });
});

describe("resolveZipBackupDeep", () => {
  test("zip inside a zip unwraps", async () => {
    const inner = new Uint8Array(await (await flatBackupZip()).arrayBuffer());
    const outer = await createZip([
      { name: "名片快手備份-20261226.zip", data: inner },
    ]);
    const data = (await resolveZipBackupDeep(await readZip(outer))) as {
      cards: { fn: string; originalImage?: { dataBase64: string } }[];
    };
    expect(data.cards[0]?.fn).toBe("王小明");
    expect(data.cards[0]?.originalImage?.dataBase64).toBe(
      btoa("\x01\x02\x03\x04"),
    );
  });

  test("plain backup passes through", async () => {
    const data = (await resolveZipBackupDeep(
      await readZip(await flatBackupZip()),
    )) as { cards: unknown[] };
    expect(data.cards.length).toBe(1);
  });
});

// Code review 2026-12-26 batch: nested-folder photo references,
// decompression size guard, duplicate filename handling.
describe("zip hardening", () => {
  test("createZip refuses duplicate entry names", async () => {
    await expect(
      createZip([
        { name: "images/card-0001.jpg", data: new Uint8Array([1]) },
        { name: "images/card-0001.jpg", data: new Uint8Array([2]) },
      ]),
    ).rejects.toThrow("檔名重複");
  });

  test("readZip rejects duplicate names with different bytes", async () => {
    const blob = await createZip([
      { name: "images/card-0001.jpg", data: new Uint8Array([1, 2, 3]) },
      { name: "images/card-0002.jpg", data: new Uint8Array([4, 5, 6]) },
    ]);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Rename the second entry onto the first (same length, so
    // local + central headers stay valid; CRC covers data only).
    const needle = encoder.encode("card-0002");
    const replacement = encoder.encode("card-0001");
    for (let i = 0; i + needle.length <= bytes.length; i++) {
      if (needle.every((byte, j) => bytes[i + j] === byte)) {
        bytes.set(replacement, i);
      }
    }
    await expect(
      readZip(new Blob([bytes as BlobPart], { type: "application/zip" })),
    ).rejects.toThrow("重複檔案");
  });

  test("readZip de-duplicates identical duplicate entries", async () => {
    const blob = await createZip([
      { name: "images/card-0001.jpg", data: new Uint8Array([1, 2, 3]) },
      { name: "images/card-0002.jpg", data: new Uint8Array([1, 2, 3]) },
    ]);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const needle = encoder.encode("card-0002");
    const replacement = encoder.encode("card-0001");
    for (let i = 0; i + needle.length <= bytes.length; i++) {
      if (needle.every((byte, j) => bytes[i + j] === byte)) {
        bytes.set(replacement, i);
      }
    }
    const files = await readZip(
      new Blob([bytes as BlobPart], { type: "application/zip" }),
    );
    expect(files.size).toBe(1);
    expect(files.get("images/card-0001.jpg")).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  test("normalised name collision with different bytes fails", () => {
    const files = new Map<string, Uint8Array>([
      ["data.json", encoder.encode(JSON.stringify(backupData()))],
      ["images/card-0001.jpg", new Uint8Array([1])],
      ["images\\card-0001.jpg", new Uint8Array([2])],
    ]);
    expect(() => resolveZipBackup(files)).toThrow("重複檔案");
  });

  test("inflate aborts when output passes the declared size", async () => {
    // 1 MB of zeros deflates tiny; lie about the uncompressed
    // size in both headers so the streaming cap must stop it.
    const blob = await createZip([
      {
        name: "data.json",
        data: new Uint8Array(1024 * 1024),
        compress: true,
      },
    ]);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    view.setUint32(22, 10, true); // local header uncompressed size
    const central = bytes.findIndex(
      (_, i) =>
        view.getUint32(i, true) === 0x02014b50,
    );
    view.setUint32(central + 24, 10, true); // central uncompressed size
    await expect(
      readZip(new Blob([bytes as BlobPart], { type: "application/zip" })),
    ).rejects.toThrow("解壓後大小異常");
  });

  test("photo references resolve in re-zipped forms", async () => {
    const forms: [string, string][] = [
      // [reference in data.json, actual entry name]
      ["./images/card-0001.jpg", "備份/images/card-0001.jpg"],
      ["備份/images/card-0001.jpg", "備份/images/card-0001.jpg"],
      ["card-0001.jpg", "備份/images/card-0001.jpg"],
      ["images/card-0001.jpg", "備份/photos/card-0001.jpg"],
      ["images/card-0001.jpg", "other/images/card-0001.jpg"],
    ];
    for (const [ref, entryName] of forms) {
      const data = {
        app: "名片快手",
        version: 4,
        cards: [{ fn: "王小明", originalImageFile: ref }],
      };
      const blob = await createZip([
        {
          name: "備份/data.json",
          data: encoder.encode(JSON.stringify(data)),
          compress: true,
        },
        { name: entryName, data: new Uint8Array([7, 7]) },
      ]);
      const resolved = resolveZipBackup(await readZip(blob)) as {
        cards: { originalImage?: { dataBase64: string } }[];
      };
      expect(resolved.cards[0]?.originalImage?.dataBase64).toBe(
        btoa("\x07\x07"),
      );
    }
  });

  test("ambiguous same-name photos fail loudly", async () => {
    const blob = await createZip([
      {
        name: "data.json",
        data: encoder.encode(JSON.stringify(backupData())),
        compress: true,
      },
      { name: "a/images/card-0001.jpg", data: new Uint8Array([1]) },
      { name: "b/images/card-0001.jpg", data: new Uint8Array([2]) },
    ]);
    const files = await readZip(blob);
    expect(() => resolveZipBackup(files)).toThrow("同名照片");
  });

  test("two backups side by side fail instead of picking one", async () => {
    const blob = await createZip([
      {
        name: "backup-a/data.json",
        data: encoder.encode(JSON.stringify(backupData())),
      },
      {
        name: "backup-b/data.json",
        data: encoder.encode(JSON.stringify(backupData())),
      },
    ]);
    const files = await readZip(blob);
    expect(() => resolveZipBackup(files)).toThrow("多份 data.json");
  });

  test("macOS sidecars are ignored", async () => {
    const blob = await createZip([
      {
        name: "data.json",
        data: encoder.encode(JSON.stringify(backupData())),
        compress: true,
      },
      { name: "images/card-0001.jpg", data: new Uint8Array([3]) },
      { name: "__MACOSX/._data.json", data: new Uint8Array([0, 5]) },
      { name: "images/._card-0001.jpg", data: new Uint8Array([0, 5]) },
    ]);
    const resolved = resolveZipBackup(await readZip(blob)) as {
      cards: { originalImage?: { dataBase64: string } }[];
    };
    expect(resolved.cards[0]?.originalImage?.dataBase64).toBe(btoa("\x03"));
  });
});

// Streaming batched import (2026-12-28 user「先做串流分批匯入
// ＋月備份瘦身」): openZipBackup reads the index + data.json
// only and resolves photo references up front; photo bytes are
// read per batch via readPhotoBase64.
import { openZipBackup, openZipIndex } from "../client/src/backupZip";

describe("openZipBackup (streaming)", () => {
  test("resolves cards and photo entries without inlining bytes", async () => {
    const stream = await openZipBackup(await flatBackupZip(), 5000);
    expect(stream.cards).toHaveLength(1);
    const photos = stream.photos[0];
    expect(photos?.original?.entryName).toBe("images/card-0001.jpg");
    expect(photos?.original?.size).toBe(4);
    expect(photos?.display).toBeNull();
    expect(photos?.thumbnail).toBeNull();
    expect(
      await stream.readPhotoBase64(photos?.original as never),
    ).toBe(btoa("\x01\x02\x03\x04"));
  });

  test("folder backup with thumbnail reference resolves", async () => {
    const data = {
      app: "名片快手",
      version: 4,
      cards: [
        {
          fn: "王小明",
          originalImageFile: "images/card-0001.jpg",
          displayImageFile: null,
          thumbnailImageFile: "images/card-0001-thumb.jpg",
        },
      ],
    };
    const blob = await createZip([
      {
        name: "備份/data.json",
        data: encoder.encode(JSON.stringify(data)),
        compress: true,
      },
      { name: "備份/images/card-0001.jpg", data: new Uint8Array([1, 2]) },
      {
        name: "備份/images/card-0001-thumb.jpg",
        data: new Uint8Array([3]),
      },
    ]);
    const stream = await openZipBackup(blob, 5000);
    expect(stream.photos[0]?.thumbnail?.entryName).toBe(
      "備份/images/card-0001-thumb.jpg",
    );
    expect(
      await stream.readPhotoBase64(stream.photos[0]?.thumbnail as never),
    ).toBe(btoa("\x03"));
  });

  test("missing photo fails at open, before any batch", async () => {
    const blob = await createZip([
      {
        name: "data.json",
        data: encoder.encode(JSON.stringify(backupData())),
      },
    ]);
    await expect(openZipBackup(blob, 5000)).rejects.toThrow("缺少照片檔案");
  });

  test("card ceiling fails at open", async () => {
    await expect(openZipBackup(await flatBackupZip(), 0)).rejects.toThrow(
      "超過 0 張",
    );
  });

  test("zip inside a zip unwraps by slice", async () => {
    const inner = new Uint8Array(await (await flatBackupZip()).arrayBuffer());
    const outer = await createZip([
      { name: "名片快手備份-20261228.zip", data: inner },
    ]);
    const stream = await openZipBackup(outer, 5000);
    expect(stream.cards).toHaveLength(1);
    expect(
      await stream.readPhotoBase64(stream.photos[0]?.original as never),
    ).toBe(btoa("\x01\x02\x03\x04"));
  });

  test("corrupt stored inner zip fails CRC at unwrap, not later", async () => {
    // readEntryBlob stored 路徑驗 CRC（2027-01-02 code
    // review 殘餘項）：內層 zip 以 stored 形式包在外層，
    // 翻一個內層 byte，外層條目 CRC 即不符，開啟時就
    // 以校驗失敗拒絕，不把損壞的內層當備份繼續讀。
    const inner = new Uint8Array(await (await flatBackupZip()).arrayBuffer());
    const outer = await createZip([
      { name: "名片快手備份-20261228.zip", data: inner },
    ]);
    const bytes = new Uint8Array(await outer.arrayBuffer());
    const at = bytes.findIndex((_, i) =>
      inner.slice(0, 16).every((b, j) => bytes[i + j] === b),
    );
    expect(at).toBeGreaterThan(0);
    bytes[at + 100] = (bytes[at + 100] ?? 0) ^ 0xff;
    await expect(
      openZipBackup(
        new Blob([bytes as BlobPart], { type: "application/zip" }),
        5000,
      ),
    ).rejects.toThrow("校驗失敗");
  });

  test("corrupt photo bytes fail on read with the entry name", async () => {
    const blob = await flatBackupZip();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Photo payload [1,2,3,4] stored verbatim; flip one byte so
    // the CRC-32 check must catch it when the batch reads it.
    const at = bytes.findIndex(
      (_, i) =>
        bytes[i] === 1 && bytes[i + 1] === 2 && bytes[i + 2] === 3 &&
        bytes[i + 3] === 4,
    );
    expect(at).toBeGreaterThan(0);
    bytes[at] = 99;
    const stream = await openZipBackup(
      new Blob([bytes as BlobPart], { type: "application/zip" }),
      5000,
    );
    await expect(
      stream.readPhotoBase64(stream.photos[0]?.original as never),
    ).rejects.toThrow("校驗失敗");
  });

  test("index alone lists entries and declared sizes", async () => {
    const index = await openZipIndex(await flatBackupZip());
    expect(index.entries.map((e) => e.name).sort()).toEqual([
      "data.json",
      "images/card-0001.jpg",
    ]);
    expect(index.totalDeclaredBytes).toBeGreaterThan(4);
  });

  test("local header name differing from central directory is corrupt", async () => {
    // 同長度竄改第一個 entry 的 local 檔名（data.json →
    // xata.json），central 目錄不動：讀取時比對不一致，
    // 視為損壞而非把 bytes 當 data.json 讀入（2027-01-02）。
    const blob = await flatBackupZip();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const nameAt = 30; // first local header: 30-byte fixed part, then name
    expect(new TextDecoder().decode(bytes.subarray(nameAt, nameAt + 9))).toBe(
      "data.json",
    );
    bytes[nameAt] = "x".charCodeAt(0);
    const index = await openZipIndex(
      new Blob([bytes as BlobPart], { type: "application/zip" }),
    );
    const dataEntry = index.entries.find((e) => e.name === "data.json");
    expect(dataEntry).toBeDefined();
    await expect(index.readEntry(dataEntry as never)).rejects.toThrow(
      "損壞",
    );
  });
});

describe("backup import-limit pre-check (2026-12-28 review P1)", () => {
  test("rejects too many entries, oversized entry, oversized total", () => {
    const many = Array.from({ length: 16001 }, (_, i) => ({
      name: `images/card-${i}.jpg`,
      data: new Uint8Array(1),
    }));
    expect(() => assertBackupWithinImportLimits(many)).toThrow("匯入上限");
    expect(() =>
      assertBackupWithinImportLimits([
        { name: "images/big.jpg", data: new Uint8Array(64 * 1024 * 1024 + 1) },
      ]),
    ).toThrow("64MB");
    const chunk = new Uint8Array(60 * 1024 * 1024);
    const total = Array.from({ length: 11 }, (_, i) => ({
      name: `images/card-${i}.jpg`,
      data: chunk,
    }));
    expect(() => assertBackupWithinImportLimits(total)).toThrow("600MB");
    expect(() =>
      assertBackupWithinImportLimits([
        { name: "data.json", data: encoder.encode("{}") },
      ]),
    ).not.toThrow();
  });
});

describe("crafted zip header bounds", () => {
  async function mutatedZip(
    mutate: (bytes: Uint8Array, view: DataView, central: number) => void,
  ): Promise<Blob> {
    const blob = await flatBackupZip();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let central = -1;
    for (let i = 0; i + 4 <= bytes.length; i++) {
      if (view.getUint32(i, true) === 0x02014b50) {
        central = i;
        break;
      }
    }
    expect(central).toBeGreaterThan(0);
    mutate(bytes, view, central);
    return new Blob([bytes as BlobPart], { type: "application/zip" });
  }

  test("huge compressed segment with tiny declared size is rejected at index", async () => {
    const blob = await mutatedZip((_bytes, view, central) => {
      view.setUint32(central + 20, 300 * 1024 * 1024, true);
    });
    await expect(openZipIndex(blob)).rejects.toThrow("損壞");
  });

  test("central extra/comment overrunning the directory is rejected", async () => {
    const blob = await mutatedZip((_bytes, view, central) => {
      view.setUint16(central + 30, 0xffff, true); // extra length
    });
    await expect(openZipIndex(blob)).rejects.toThrow("損壞");
  });

  test("unsupported compression method is rejected at index", async () => {
    const blob = await mutatedZip((_bytes, view, central) => {
      view.setUint16(central + 10, 99, true);
    });
    await expect(openZipIndex(blob)).rejects.toThrow("損壞");
  });
});
