import { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { ActionDef, ActionsModule } from "./index";

export const spaceQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      retry: 1,
    },
  },
});

export type ActionClient<T extends ActionsModule> = {
  [K in keyof T]: T[K] extends ActionDef<infer TReq, infer TRes>
    ? (args: z.input<TReq>) => Promise<z.output<TRes>>
    : never;
};

export type ApiRequest<
  TClient,
  K extends keyof TClient,
> = TClient[K] extends (args: infer TArgs) => Promise<any> ? TArgs : never;

export type ApiResponse<
  TClient,
  K extends keyof TClient,
> = TClient[K] extends (...args: any[]) => Promise<infer TRes> ? TRes : never;

export function createActionClient<T extends ActionsModule>(): ActionClient<T> {
  return new Proxy({} as ActionClient<T>, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return async (args: unknown) => {
        const res = await fetch("./actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: prop, args: args ?? {} }),
        });

        const shouldInvalidate = res.headers.get("X-Invalidate-Queries") === "1";
        let payload: unknown;
        try {
          payload = await res.json();
        } catch {
          throw new Error(`伺服器回應格式錯誤（HTTP ${res.status}）`);
        }

        if (!res.ok) {
          const msg =
            payload &&
            typeof payload === "object" &&
            "error" in payload &&
            typeof (payload as { error?: unknown }).error === "string"
              ? (payload as { error: string }).error
              : `請求失敗（HTTP ${res.status}）`;
          throw new Error(msg);
        }

        if (shouldInvalidate) {
          void spaceQueryClient.invalidateQueries();
        }

        return payload;
      };
    },
  });
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function SafeAreaTopScrim(_props: { backgroundColor?: string }) {
  return null;
}
