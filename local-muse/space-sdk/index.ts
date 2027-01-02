import { z } from "zod";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

export { z };

export type Viewer = {
  isOwner: boolean;
  onBehalfOf?: string | null;
};

export type BlobsClient = {
  put(
    key: string,
    bytes: Uint8Array,
    opts?: { contentType?: string },
  ): Promise<void>;
  delete(key: string): Promise<void>;
  getUrl(key: string): Promise<string>;
};

export type InferenceImage = {
  dataBase64: string;
  mimeType: string;
};

export type InferenceCompleteOptions<T> = {
  schema: z.ZodType<T>;
  images?: InferenceImage[];
  timeout_secs?: number;
};

export type InferenceClient = {
  complete<T>(
    prompt: string,
    opts: InferenceCompleteOptions<T>,
  ): Promise<T>;
};

export type ToolClient = {
  web_search(
    query: string,
    opts?: Record<string, unknown>,
  ): Promise<{ content: unknown }>;
};

export type AgentClient = {
  spawnTask(
    prompt: string,
    opts?: Record<string, unknown>,
  ): Promise<{ ok: boolean }>;
};

export type PrivilegedContractDef<
  TReq extends z.ZodTypeAny = z.ZodTypeAny,
  TRes extends z.ZodTypeAny = z.ZodTypeAny,
> = {
  request: TReq;
  response: TRes;
  timeoutMs?: number;
};

export type NamedPrivilegedContract<
  TName extends string = string,
  TReq extends z.ZodTypeAny = z.ZodTypeAny,
  TRes extends z.ZodTypeAny = z.ZodTypeAny,
> = PrivilegedContractDef<TReq, TRes> & {
  name: TName;
};

export type PrivilegedContractsMap<
  T extends Record<string, PrivilegedContractDef>,
> = {
  [K in keyof T & string]: NamedPrivilegedContract<
    K,
    T[K]["request"],
    T[K]["response"]
  >;
};

export type PrivilegedHandlersMap<
  T extends Record<string, NamedPrivilegedContract>,
> = {
  [K in keyof T]: (
    args: z.infer<T[K]["request"]>,
  ) =>
    | z.infer<T[K]["response"]>
    | Promise<z.infer<T[K]["response"]>>;
};

export type SpaceDatabase<
  TSchema extends Record<string, unknown> = Record<string, never>,
> = BunSQLiteDatabase<TSchema> & {
  batch(statements: ReadonlyArray<any>): Promise<unknown[]>;
};

export type Ctx = {
  spaceDir: string;
  viewer?: Viewer | null;
  db<TSchema extends Record<string, unknown> = Record<string, never>>(): SpaceDatabase<TSchema>;
  blobs: BlobsClient;
  inference: InferenceClient;
  tool: ToolClient;
  agent: AgentClient;
  invalidateQueries(): void;
  executePrivileged<
    TReq extends z.ZodTypeAny,
    TRes extends z.ZodTypeAny,
  >(
    contract: NamedPrivilegedContract<string, TReq, TRes>,
    args: z.input<TReq>,
  ): Promise<z.infer<TRes>>;
};

export type ActionDef<
  TReq extends z.ZodTypeAny = z.ZodTypeAny,
  TRes extends z.ZodTypeAny = z.ZodTypeAny,
> = {
  description?: string;
  privileged?: ReadonlyArray<NamedPrivilegedContract<any, any, any>>;
  request: TReq;
  response: TRes;
  handler: (
    ctx: Ctx,
    args: z.infer<TReq>,
  ) => Promise<z.infer<TRes>> | z.infer<TRes>;
};

export type ActionsModule = Record<string, ActionDef<any, any>>;

export function defineAction<
  TReq extends z.ZodTypeAny,
  TRes extends z.ZodTypeAny,
>(def: ActionDef<TReq, TRes>): ActionDef<TReq, TRes> {
  return def;
}

export function definePrivilegedContracts<
  T extends Record<string, PrivilegedContractDef>,
>(defs: T): PrivilegedContractsMap<T> {
  const out = {} as Record<string, NamedPrivilegedContract>;
  for (const [name, def] of Object.entries(defs)) {
    out[name] = { ...def, name };
  }
  return out as PrivilegedContractsMap<T>;
}

export function definePrivilegedHandlers<
  T extends Record<string, NamedPrivilegedContract>,
>(
  _contracts: T,
  handlers: PrivilegedHandlersMap<T>,
): PrivilegedHandlersMap<T> {
  return handlers;
}
