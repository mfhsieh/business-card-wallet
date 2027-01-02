// Manual-export photo mode (2026-12-28 user「匯出加選項『含
// 原圖／僅裁切圖』，預設含原圖；僅裁切圖時不含原圖、檔案較小，
// 匯入照片延後照常」): cropped-only must not fetch or store the
// original, must label the file/package, and must still open
// through the deferred-photo import reader expecting just the
// display photo.
import { afterEach, describe, expect, test } from "bun:test";
import {
  backupFilename,
  backupSignature,
  buildBackupPackage,
} from "../client/src/backupPackage";
import { openZipBackup, readZip } from "../client/src/backupZip";
import { EMPTY, type Card } from "../client/src/cardTypes";
import { photoExpectOf } from "../client/src/importParse";

const DISPLAY_URL = "https://example.invalid/display.jpg";
const ORIGINAL_URL = "https://example.invalid/original.jpg";

function testCard(): Card {
  return {
    ...EMPTY,
    phones: [],
    faxes: [],
    emails: [],
    urls: [],
    name: "王小明",
    surname: "王",
    givenName: "小明",
    company: "範例公司",
    mobile: "",
    phone: "",
    fax: "",
    email: "",
    website: "",
    id: 1,
    backgroundSources: [],
    backgroundResearchStatus: "",
    backgroundResearchStartedAt: null,
    cropQuad: [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.1 },
      { x: 0.9, y: 0.9 },
      { x: 0.1, y: 0.9 },
    ],
    photoEnhanced: true,
    photoPending: false,
    imageUrl: DISPLAY_URL,
    thumbUrl: null,
    originalImageUrl: ORIGINAL_URL,
    version: 1,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:00.000Z",
  };
}

const realFetch = globalThis.fetch;
const realFileReader = (globalThis as { FileReader?: unknown }).FileReader;

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realFileReader === undefined) {
    delete (globalThis as { FileReader?: unknown }).FileReader;
  } else {
    (globalThis as { FileReader?: unknown }).FileReader = realFileReader;
  }
});

// imageUrlToBase64 reads the fetched blob through FileReader,
// which bun does not provide; a minimal stand-in keeps the real
// export path under test.
function stubPhotoFetch(fetched: string[]) {
  class FakeFileReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(blob: Blob) {
      void blob
        .arrayBuffer()
        .then((buffer) => {
          this.result = `data:image/jpeg;base64,${Buffer.from(buffer).toString("base64")}`;
          this.onload?.();
        })
        .catch(() => this.onerror?.());
    }
  }
  (globalThis as { FileReader?: unknown }).FileReader = FakeFileReader;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    fetched.push(url);
    return new Response(
      new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], {
        type: "image/jpeg",
      }),
    );
  }) as typeof fetch;
}

describe("export photo mode", () => {
  test("signature and filename distinguish the two modes", () => {
    const cards = [testCard()];
    expect(backupSignature(cards)).not.toBe(
      backupSignature(cards, "cropped-only"),
    );
    expect(backupFilename()).not.toContain("僅裁切圖");
    expect(backupFilename("cropped-only")).toContain("-僅裁切圖.zip");
    expect(backupFilename("with-original", 2, 3)).toContain("-第2卷-共3卷.zip");
    expect(backupFilename("with-original", 1, 1)).not.toContain("卷");
  });

  test("cropped-only stores no original and imports deferred as display-only", async () => {
    const fetched: string[] = [];
    stubPhotoFetch(fetched);
    const cards = [testCard()];
    const pkg = await buildBackupPackage(
      cards,
      backupSignature(cards, "cropped-only"),
      "cropped-only",
    );

    // The original was never even fetched.
    expect(fetched).toEqual([DISPLAY_URL]);
    expect(pkg.photoMode).toBe("cropped-only");
    expect(pkg.prefix).toContain("僅裁切圖，不含原圖");

    const files = await readZip(pkg.blob);
    expect([...files.keys()].sort()).toEqual([
      "contacts.vcf",
      "data.json",
      "images/card-0001-display.jpg",
    ]);
    const data = JSON.parse(
      new TextDecoder().decode(files.get("data.json")),
    ) as {
      photoMode: string;
      cards: {
        originalImageFile: string | null;
        displayImageFile: string | null;
        cropQuad: unknown;
        displayIsOriginal: boolean;
      }[];
    };
    expect(data.photoMode).toBe("cropped-only");
    expect(data.cards[0]?.originalImageFile).toBeNull();
    expect(data.cards[0]?.displayImageFile).toBe(
      "images/card-0001-display.jpg",
    );
    // No crop range rides along: import must not warp the
    // already-cropped photo a second time.
    expect(data.cards[0]?.cropQuad).toBeNull();
    expect(data.cards[0]?.displayIsOriginal).toBe(false);

    // Deferred import reads it as before, expecting (and later
    // filling) only the display photo plus regenerated thumbnail.
    const stream = await openZipBackup(pkg.blob, 5000);
    expect(stream.cards).toHaveLength(1);
    expect(stream.photos[0]?.original).toBeNull();
    expect(stream.photos[0]?.display?.entryName).toBe(
      "images/card-0001-display.jpg",
    );
    expect(
      photoExpectOf(
        { imageBase64: null, originalImageBase64: null, thumbImageBase64: null },
        {
          display: Boolean(stream.photos[0]?.display),
          original: Boolean(stream.photos[0]?.original),
          thumbnail: Boolean(stream.photos[0]?.thumbnail),
        },
      ),
    ).toEqual({ display: true, original: false, thumbnail: true });
  });
});
