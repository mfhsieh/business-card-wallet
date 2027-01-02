import { z } from "zod";
import type { InferenceCompleteOptions } from "./space-sdk/index";
import {
  mockInferenceComplete,
  mockSpawnTask,
  mockWebSearch,
} from "./mockAi";

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

export type AiMode = "mock" | "gemini";

export function getAiConfig(): {
  mode: AiMode;
  geminiApiKey: string;
  geminiModel: string;
} {
  const requested = (process.env.AI_MODE || "").trim().toLowerCase();
  const geminiApiKey = (process.env.GEMINI_API_KEY || "").trim();
  const geminiModel =
    (process.env.GEMINI_MODEL || "").trim() || DEFAULT_GEMINI_MODEL;

  if (requested === "mock") {
    return { mode: "mock", geminiApiKey, geminiModel };
  }
  if (requested === "gemini" || geminiApiKey.length > 0) {
    return { mode: "gemini", geminiApiKey, geminiModel };
  }
  return { mode: "mock", geminiApiKey, geminiModel };
}

/**
 * 將 Zod v4 產生的 JSON Schema 清理成 Gemini `responseSchema`
 * 可接受的子集（移除 $schema、additionalProperties、default）。
 */
function sanitizeForGeminiSchema(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(sanitizeForGeminiSchema);
  }
  if (!node || typeof node !== "object") {
    return node;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (
      key === "$schema" ||
      key === "additionalProperties" ||
      key === "default"
    ) {
      continue;
    }
    out[key] = sanitizeForGeminiSchema(value);
  }
  return out;
}

function stripJsonCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match?.[1]?.trim() ?? trimmed;
}

type GeminiResponse = {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
    finishReason?: string;
    groundingMetadata?: {
      groundingChunks?: Array<{
        web?: { uri?: string; title?: string };
      }>;
      groundingSupports?: Array<{
        segment?: { text?: string };
        groundingChunkIndices?: number[];
      }>;
    };
  }>;
};

async function callGemini(
  body: Record<string, unknown>,
  apiKey: string,
  model: string,
  timeoutMs: number,
): Promise<GeminiResponse> {
  if (!apiKey) {
    throw new Error(
      "AI_MODE=gemini，但尚未設定 GEMINI_API_KEY 環境變數（請在 .env 中填入）。",
    );
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Gemini API 呼叫失敗（HTTP ${res.status}）：${errText.slice(0, 400)}`,
    );
  }

  return (await res.json()) as GeminiResponse;
}

function extractText(payload: GeminiResponse): string {
  const candidate = payload.candidates?.[0];
  return (candidate?.content?.parts ?? [])
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
}

function extractGroundedResults(
  payload: GeminiResponse,
  maxResults = 10,
): Array<{ title: string; url: string; snippet: string }> {
  const candidate = payload.candidates?.[0];
  const meta = candidate?.groundingMetadata;
  const chunks = meta?.groundingChunks ?? [];
  const supports = meta?.groundingSupports ?? [];

  const snippetsByChunk = new Map<number, string[]>();
  for (const sup of supports) {
    const segText = sup.segment?.text?.trim();
    if (!segText) continue;
    for (const idx of sup.groundingChunkIndices ?? []) {
      const list = snippetsByChunk.get(idx) ?? [];
      if (!list.includes(segText)) list.push(segText);
      snippetsByChunk.set(idx, list);
    }
  }

  const fallbackText = extractText(payload).slice(0, 500);
  const seen = new Set<string>();
  const results: Array<{ title: string; url: string; snippet: string }> = [];

  for (let i = 0; i < chunks.length; i++) {
    const web = chunks[i]?.web;
    const url = web?.uri?.trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = web?.title?.trim() || url;
    const snippet = (snippetsByChunk.get(i) ?? []).join(" ").slice(0, 800) || fallbackText;
    results.push({ title, url, snippet });
    if (results.length >= maxResults) break;
  }

  return results;
}

async function geminiInferenceComplete<T>(
  prompt: string,
  opts: InferenceCompleteOptions<T>,
  apiKey: string,
  model: string,
): Promise<T> {
  const rawSchema = z.toJSONSchema(opts.schema);
  const responseSchema = sanitizeForGeminiSchema(rawSchema);

  const parts: Array<Record<string, unknown>> = [];
  if (opts.images?.length) {
    for (const img of opts.images) {
      parts.push({
        inline_data: {
          mime_type: img.mimeType,
          data: img.dataBase64,
        },
      });
    }
  }
  parts.push({ text: prompt });

  const timeoutMs = Math.max(5_000, (opts.timeout_secs ?? 120) * 1000);
  const payload = await callGemini(
    {
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema,
        temperature: 0.1,
      },
    },
    apiKey,
    model,
    timeoutMs,
  );

  const rawText = extractText(payload);
  if (!rawText) {
    throw new Error(
      `Gemini 未回傳內容（finishReason: ${payload.candidates?.[0]?.finishReason ?? "unknown"}）。`,
    );
  }

  const parsedJson: unknown = JSON.parse(stripJsonCodeFence(rawText));
  return opts.schema.parse(parsedJson);
}

export async function aiInferenceComplete<T>(
  prompt: string,
  opts: InferenceCompleteOptions<T>,
): Promise<T> {
  const cfg = getAiConfig();
  if (cfg.mode === "gemini") {
    return geminiInferenceComplete(
      prompt,
      opts,
      cfg.geminiApiKey,
      cfg.geminiModel,
    );
  }
  return mockInferenceComplete(prompt, opts);
}

export async function aiWebSearch(
  query: string,
  opts?: Record<string, unknown>,
): Promise<{ content: unknown }> {
  const cfg = getAiConfig();
  if (cfg.mode !== "gemini") {
    return mockWebSearch(query, opts);
  }

  const prompt = [
    "請使用 Google 搜尋查詢以下關鍵字的公開資料，以繁體中文簡要彙整事實與來源：",
    query,
  ].join("\n");

  const payload = await callGemini(
    {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { temperature: 0.1 },
    },
    cfg.geminiApiKey,
    cfg.geminiModel,
    60_000,
  );

  const rawMax =
    typeof opts?.max_results === "number" && Number.isFinite(opts.max_results)
      ? Math.max(1, Math.min(20, Math.floor(opts.max_results)))
      : 10;
  const results = extractGroundedResults(payload, rawMax);
  return { content: { results } };
}

export type InvokeActionFn = (
  actionName: string,
  args: Record<string, unknown>,
) => Promise<any>;

const deepResearchSummarySchema = z.object({
  background: z.string(),
  sources: z.array(
    z.object({
      title: z.string(),
      url: z.string(),
    }),
  ),
});

const inFlightTasks = new Set<string>();

function extractCardIdFromPrompt(prompt: string): number | null {
  const m = prompt.match(/id\s+(\d+)/);
  return m?.[1] ? Number(m[1]) : null;
}

function extractAttemptStartedAt(prompt: string): string | undefined {
  // Match the last occurrence so untrusted card JSON earlier in the prompt
  // cannot spoof the trailing attemptStartedAt instruction.
  const matches = [...prompt.matchAll(/attemptStartedAt\s*帶入「([^」]+)」/g)];
  const last = matches[matches.length - 1];
  return last?.[1]?.trim() || undefined;
}

async function runDeepResearchTask(
  prompt: string,
  invokeAction: InvokeActionFn,
  apiKey: string,
  model: string,
): Promise<void> {
  const cardId = extractCardIdFromPrompt(prompt);
  if (!cardId) {
    console.warn("[local-muse/agent] 無法從 prompt 解析名片 id，略過深入查詢。");
    return;
  }
  const attemptStartedAt = extractAttemptStartedAt(prompt);

  try {
    // 1. 先用 Gemini + Google Search Grounding 收集公開資料
    const grounded = await callGemini(
      {
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `${prompt}\n\n（註：目前無法直接呼叫 saveBackgroundResearch，請直接用繁體中文回覆查詢到的「人物」與「公司」兩段背景摘要及來源重點。）`,
              },
            ],
          },
        ],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.1 },
      },
      apiKey,
      model,
      120_000,
    );

    const reportText = extractText(grounded);
    const groundedSources = extractGroundedResults(grounded, 12);

    // 2. 整理成符合 saveBackgroundResearch 規格的結構化 JSON
    const formatted = await geminiInferenceComplete(
      [
        "請依據以下查詢報告與來源清單，整理成 JSON：{ background, sources }。",
        "規則：",
        "- background 分「人物」與「公司」兩段（段落以這兩個詞開頭），每段 2–4 句，段與段空一行，句末以 [編號] 標註來源；查無時分別寫「查無這位聯絡人的公開資料。」或「查無這家公司的公開資料。」。",
        "- 字形：「臺」一律寫「台」（聯絡人姓名除外）。",
        "- sources 只能從下方來源清單逐字複製 url 與 title，不要捏造網址。",
        "",
        "【查詢報告】",
        reportText || "（查無相關公開資料）",
        "",
        "【來源清單】",
        groundedSources.length > 0
          ? groundedSources
              .map((s, i) => `[${i + 1}] ${s.title} | ${s.url}\n${s.snippet}`)
              .join("\n")
          : "（無來源）",
      ].join("\n"),
      {
        schema: deepResearchSummarySchema,
        timeout_secs: 60,
      },
      apiKey,
      model,
    );

    await invokeAction("saveBackgroundResearch", {
      id: cardId,
      background: formatted.background,
      sources: formatted.sources,
      ...(attemptStartedAt ? { attemptStartedAt } : {}),
    });
    console.log(`[local-muse/agent] 已寫回名片 #${cardId} 背景深入查詢結果。`);
  } catch (err) {
    // Do not overwrite the card with a fake "查無公開資料" on transient API
    // failure; let researchLifecycle's timeout/retryable-failure flow handle it.
    console.error(`[local-muse/agent] 名片 #${cardId} 深入查詢失敗：`, err);
  }
}

async function runMonthlyBackupSlimTask(
  prompt: string,
  invokeAction: InvokeActionFn,
): Promise<void> {
  const monthKey = prompt.match(/monthKey:\s*"(\d{4}-\d{2})"/)?.[1];
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 12; i++) {
      const prime = await invokeAction("primeSlimPlanCache", {});
      if ((prime?.remaining ?? 0) <= 0) break;
    }
    const created = await invokeAction("createMonthlyBackup", {
      force: true,
      continuation: true,
      ...(monthKey ? { monthKey } : {}),
    });
    if ((created?.slimPending ?? 0) <= 0) {
      console.log(
        `[local-muse/agent] 月備份瘦身完成（slimDropped: ${created?.slimDropped ?? 0}）。`,
      );
      return;
    }
  }
}

export function createAiSpawnTask(invokeAction: InvokeActionFn) {
  return async (
    prompt: string,
    opts?: Record<string, unknown>,
  ): Promise<{ ok: boolean }> => {
    const cfg = getAiConfig();
    if (cfg.mode !== "gemini") {
      return mockSpawnTask(prompt, opts);
    }

    const expectsAction =
      typeof opts?.expectsAction === "string" ? opts.expectsAction : "";
    const dedupeKey =
      typeof opts?.dedupeKey === "string" ? opts.dedupeKey : "";

    if (dedupeKey && inFlightTasks.has(dedupeKey)) {
      return { ok: true };
    }

    const run = async () => {
      try {
        if (expectsAction === "saveBackgroundResearch") {
          await runDeepResearchTask(
            prompt,
            invokeAction,
            cfg.geminiApiKey,
            cfg.geminiModel,
          );
        } else if (expectsAction === "createMonthlyBackup") {
          await runMonthlyBackupSlimTask(prompt, invokeAction);
        } else {
          console.warn(
            `[local-muse/agent] 未支援的 expectsAction：${expectsAction || "(none)"}`,
          );
        }
      } finally {
        if (dedupeKey) inFlightTasks.delete(dedupeKey);
      }
    };

    if (
      expectsAction === "saveBackgroundResearch" ||
      expectsAction === "createMonthlyBackup"
    ) {
      if (dedupeKey) inFlightTasks.add(dedupeKey);
      void run().catch((err) => {
        console.error("[local-muse/agent] 背景任務執行失敗：", err);
      });
      return { ok: true };
    }

    return { ok: false };
  };
}
