import type { InferenceCompleteOptions } from "./space-sdk/index";

function getShapeKeys(schema: any): string[] {
  const def = schema?._zod?.def ?? schema?._def;
  if (!def) return [];
  if (def.type === "object") {
    const shape =
      typeof def.shape === "function" ? def.shape() : (def.shape ?? {});
    return Object.keys(shape);
  }
  return [];
}

function tryExtractJsonFromPrompt(prompt: string): Record<string, any> | null {
  const lines = prompt.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        return JSON.parse(trimmed) as Record<string, any>;
      } catch {
        // ignore non-JSON line
      }
    }
  }
  return null;
}

export async function mockInferenceComplete<T>(
  prompt: string,
  opts: InferenceCompleteOptions<T>,
): Promise<T> {
  const keys = new Set(getShapeKeys(opts.schema));

  // 1. 名片方向判斷 (detectOrientation)
  if (keys.has("rotationDegrees")) {
    return opts.schema.parse({
      rotationDegrees: 0,
      confidence: "high",
      note: "（本機 Mock AI）預設判斷為正向 0°。",
    });
  }

  // 2. 名片辨識 (recognizeCard / recheckCards)
  if (keys.has("isBusinessCard")) {
    return opts.schema.parse({
      isBusinessCard: true,
      name: "王小明",
      surname: "王",
      givenName: "小明",
      middleName: "",
      namePrefix: "",
      nameSuffix: "",
      nameEn: "Xiao-Ming Wang",
      surnameEn: "Wang",
      givenNameEn: "Xiao-Ming",
      company: "範例科技股份有限公司",
      department: "產品研發處",
      title: "資深專案經理",
      companyEn: "Example Tech Co., Ltd.",
      departmentEn: "Product R&D Division",
      titleEn: "Senior Project Manager",
      taxId: "12345678",
      phones: [
        { type: "cell", value: "+886-912-345-678", ext: "" },
        { type: "work", value: "+886-2-2345-6789", ext: "101" },
      ],
      faxes: [{ type: "work", value: "+886-2-2345-6790", ext: "" }],
      emails: [{ type: "work", value: "xiaoming.wang@example.com" }],
      urls: [{ type: "work", value: "www.example.com" }],
      poBox: "",
      extendedAddress: "範例金融大樓",
      streetAddress: "範例路一段100號5樓",
      district: "大安區",
      city: "台北市",
      postalCode: "106",
      country: "台灣",
      extraInfo: "備註：本筆資料由本機 Mock AI 產生，供介面測試使用。",
      note: "（本機 Mock AI 辨識結果）",
    });
  }

  // 3. 追蹤信草稿 (draftEmail)
  if (keys.has("subject") && keys.has("body")) {
    const data = tryExtractJsonFromPrompt(prompt);
    const recipientName = data?.recipient?.name || "您好";
    const recipientTitle = data?.recipient?.title || "";
    const recipientCompany = data?.recipient?.company || "";
    const purpose =
      data?.purpose || "感謝先前交換名片，期待後續保持聯繫與交流合作。";
    const senderName = data?.sender?.name || "[您的姓名]";
    const senderSig = [data?.sender?.company, data?.sender?.title]
      .filter(Boolean)
      .join(" ");

    const greeting =
      recipientName === "（未知姓名）"
        ? "您好："
        : `${recipientName}${recipientTitle ? ` ${recipientTitle}` : ""} 您好：`;

    const subject = recipientCompany
      ? `很高興認識您——關於後續交流（${recipientCompany}）`
      : "很高興認識您，期待後續保持聯繫";

    const body = [
      greeting,
      "",
      `很高興有機會與您交換名片並認識您。${purpose}`,
      "",
      "若接下來有合適的時間，非常歡迎再約時間進一步交流討論，也祝您近日工作順心。",
      "",
      "敬祝 商祺",
      senderName,
      senderSig || "[您的公司／職稱]",
      "",
      "（此草稿由本機 Mock AI 產生）",
    ].join("\n");

    return opts.schema.parse({ subject, body });
  }

  // 4. 背景摘要整理 (researchBackground)
  if (keys.has("summary")) {
    return opts.schema.parse({
      summary: [
        "【人物背景】",
        "目前為本機 Mock AI 模擬環境，尚未連接真實網路搜尋與語言模型，因此僅顯示模擬摘要。",
        "",
        "【公司背景】",
        "待接入真實 LLM API（如 Gemini／OpenAI）與搜尋 API 後，即可自動整理公開資料與來源連結。",
      ].join("\n"),
    });
  }

  // 5. 產業標籤建議 (suggestIndustryTags)
  if (keys.has("tags") && keys.has("reason")) {
    return opts.schema.parse({
      tags: ["科技業"],
      reason: "（本機 Mock AI）依公司與職稱資訊模擬建議科技業標籤。",
    });
  }

  throw new Error(
    `[mockAi] 尚未支援的 inference schema：${[...keys].join(", ") || "(unknown)"}`,
  );
}

export async function mockWebSearch(
  query: string,
  _opts?: Record<string, unknown>,
): Promise<{ content: unknown }> {
  return {
    content: {
      results: [
        {
          title: `${query} - 公開資料（本機 Mock 搜尋結果）`,
          url: "https://example.com/mock-search-result",
          snippet: `這是針對「${query}」的本機模擬搜尋摘要，供驗證背景查詢流程使用。`,
        },
      ],
    },
  };
}

export async function mockSpawnTask(
  _prompt: string,
  _opts?: Record<string, unknown>,
): Promise<{ ok: boolean }> {
  return { ok: false };
}
