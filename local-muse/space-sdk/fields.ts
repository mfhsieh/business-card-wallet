import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { z } from "zod";
import type { ActionDef, ActionsModule } from "./index";

export type FieldHtmlProps = {
  maxLength?: number;
  minLength?: number;
};

type UnwrapZod<T> = T extends z.ZodOptional<infer Inner>
  ? UnwrapZod<Inner>
  : T extends z.ZodNullable<infer Inner>
    ? UnwrapZod<Inner>
    : T extends z.ZodDefault<infer Inner>
      ? UnwrapZod<Inner>
      : T;

type SchemaFields<T> = UnwrapZod<T> extends z.ZodObject<infer Shape>
  ? { [K in keyof Shape]: SchemaFields<Shape[K]> }
  : FieldHtmlProps;

export type ActionFieldsMap<T extends ActionsModule> = {
  [K in keyof T]: T[K] extends ActionDef<infer TReq, any>
    ? SchemaFields<TReq>
    : Record<string, FieldHtmlProps>;
};

function unwrapSchema(schema: any): any {
  let current = schema;
  while (current && typeof current === "object") {
    const def = current._zod?.def ?? current._def;
    if (!def) break;
    if (
      def.type === "optional" ||
      def.type === "nullable" ||
      def.type === "default" ||
      def.type === "readonly" ||
      def.type === "catch"
    ) {
      current = def.innerType;
      continue;
    }
    if (def.type === "pipe" && def.in) {
      current = def.in;
      continue;
    }
    break;
  }
  return current;
}

function extractFieldProps(schema: any): any {
  const unwrapped = unwrapSchema(schema);
  if (!unwrapped || typeof unwrapped !== "object") {
    return {};
  }
  const def = unwrapped._zod?.def ?? unwrapped._def;
  if (!def) return {};

  if (def.type === "object") {
    const shape =
      typeof def.shape === "function" ? def.shape() : (def.shape ?? {});
    const result: Record<string, any> = {};
    for (const [key, child] of Object.entries(shape)) {
      result[key] = extractFieldProps(child);
    }
    return result;
  }

  if (def.type === "string") {
    const props: FieldHtmlProps = {};
    if (typeof unwrapped.maxLength === "number" && Number.isFinite(unwrapped.maxLength)) {
      props.maxLength = unwrapped.maxLength;
    }
    if (typeof unwrapped.minLength === "number" && Number.isFinite(unwrapped.minLength)) {
      props.minLength = unwrapped.minLength;
    }
    if (Array.isArray(def.checks)) {
      for (const check of def.checks) {
        const cdef = check?._zod?.def ?? check;
        if (cdef?.check === "max_length" && typeof cdef.maximum === "number") {
          props.maxLength = cdef.maximum;
        } else if (cdef?.check === "min_length" && typeof cdef.minimum === "number") {
          props.minLength = cdef.minimum;
        }
      }
    }
    return props;
  }

  return {};
}

// Executed as a Bun macro at bundle time (`with { type: "macro" }`).
export function actionFields<T extends ActionsModule>(): ActionFieldsMap<T> {
  const actionsPath = fileURLToPath(
    new URL("../../server/src/actions.ts", import.meta.url),
  );
  const req = createRequire(import.meta.url);
  const mod = req(actionsPath) as { Actions?: ActionsModule };
  const actions = mod.Actions ?? {};
  const result: Record<string, any> = {};
  for (const [actionName, actionDef] of Object.entries(actions)) {
    result[actionName] = extractFieldProps(actionDef.request);
  }
  return result as ActionFieldsMap<T>;
}
