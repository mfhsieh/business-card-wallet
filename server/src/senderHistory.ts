// 追蹤信署名（您的姓名／公司／職稱）的伺服器保存與歷史清單
// (2026-12-26 user「改存伺服器，跨裝置保留署名」+「使用者點至
// 文字框時，會顯示之前曾輸入過的值。每個值旁邊有 X，可以讓
// 使用者砍掉覺得不再需要保留的項目」).
//
// Previously the three fields lived only in localStorage
// (bce-sender-name/company/title), which this host proved may not
// survive the phone recreating the webview, and never crossed
// devices. Now the singleton sender_profile row (schema.ts) holds
// the current value per field plus a newest-first history per
// field (deduplicated, capped). The first load from a device that
// still has localStorage values migrates them (current + first
// history item); once the row exists it is authoritative and
// legacy values are ignored, so an item the user deleted cannot
// resurrect from a stale local copy. Signature data is the user's
// own: it is never written onto a card row and never included in
// backup export/import or monthly backups.

import { eq } from "drizzle-orm";
import { z, type Ctx } from "@hatch/space-sdk";
import * as schema from "./schema";

export const SENDER_FIELDS = ["name", "company", "title"] as const;
export type SenderField = (typeof SENDER_FIELDS)[number];

export const senderFieldSchema = z.enum(SENDER_FIELDS);

// Same limits as draftEmail's senderName/senderCompany/senderTitle.
export const SENDER_VALUE_LIMITS: Record<SenderField, number> = {
  name: 100,
  company: 200,
  title: 100,
};

export const SENDER_HISTORY_LIMIT = 10;

export interface SenderValues {
  name: string;
  company: string;
  title: string;
}

export interface SenderProfileData {
  current: SenderValues;
  history: Record<SenderField, string[]>;
}

export const senderProfileOut = z.object({
  current: z.object({
    name: z.string(),
    company: z.string(),
    title: z.string(),
  }),
  history: z.object({
    name: z.array(z.string()),
    company: z.array(z.string()),
    title: z.array(z.string()),
  }),
});

// Legacy localStorage values offered for one-time migration. The
// generous max lets an over-long old value reach the server, where
// normalizeSenderValue trims it to the field limit instead of the
// request failing validation and the value being lost.
export const legacySenderSchema = z.object({
  legacyName: z.string().max(500).default(""),
  legacyCompany: z.string().max(500).default(""),
  legacyTitle: z.string().max(500).default(""),
});

export function normalizeSenderValue(field: SenderField, value: string): string {
  return value.trim().slice(0, SENDER_VALUE_LIMITS[field]).trim();
}

export function parseSenderHistory(field: SenderField, raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const values: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string") continue;
    const value = normalizeSenderValue(field, item);
    if (value && !values.includes(value)) values.push(value);
    if (values.length >= SENDER_HISTORY_LIMIT) break;
  }
  return values;
}

// Newest first: re-using a value moves it back to the front instead
// of duplicating it; blank values never enter the history.
export function mergeSenderHistory(
  field: SenderField,
  history: string[],
  value: string,
): string[] {
  const normalized = normalizeSenderValue(field, value);
  const rest = history
    .map((item) => normalizeSenderValue(field, item))
    .filter((item) => item && item !== normalized);
  const merged = normalized ? [normalized, ...rest] : rest;
  // Dedupe defensively (stored JSON could predate a rule change).
  return [...new Set(merged)].slice(0, SENDER_HISTORY_LIMIT);
}

export function removeSenderHistory(
  field: SenderField,
  history: string[],
  value: string,
): string[] {
  const normalized = normalizeSenderValue(field, value);
  return history.filter(
    (item) => normalizeSenderValue(field, item) !== normalized,
  );
}

export function emptySenderProfile(): SenderProfileData {
  return {
    current: { name: "", company: "", title: "" },
    history: { name: [], company: [], title: [] },
  };
}

export function senderProfileFromLegacy(legacy: SenderValues): SenderProfileData {
  const profile = emptySenderProfile();
  for (const field of SENDER_FIELDS) {
    const value = normalizeSenderValue(field, legacy[field]);
    profile.current[field] = value;
    profile.history[field] = mergeSenderHistory(field, [], value);
  }
  return profile;
}

type SenderProfileRow = typeof schema.senderProfile.$inferSelect;

function rowToSenderProfile(row: SenderProfileRow): SenderProfileData {
  return {
    current: {
      name: normalizeSenderValue("name", row.name),
      company: normalizeSenderValue("company", row.company),
      title: normalizeSenderValue("title", row.title),
    },
    history: {
      name: parseSenderHistory("name", row.nameHistory),
      company: parseSenderHistory("company", row.companyHistory),
      title: parseSenderHistory("title", row.titleHistory),
    },
  };
}

function profileToRowValues(profile: SenderProfileData, now: Date) {
  return {
    id: 1,
    name: profile.current.name,
    company: profile.current.company,
    title: profile.current.title,
    nameHistory: JSON.stringify(profile.history.name),
    companyHistory: JSON.stringify(profile.history.company),
    titleHistory: JSON.stringify(profile.history.title),
    updatedAt: now,
  };
}

async function readSenderProfileRow(
  ctx: Ctx,
): Promise<SenderProfileRow | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.senderProfile)
    .where(eq(schema.senderProfile.id, 1));
  return row ?? null;
}

// Insert the singleton row if absent. Returns the stored profile:
// the inserted one, or the row another device created first.
async function insertSenderProfileIfAbsent(
  ctx: Ctx,
  profile: SenderProfileData,
): Promise<SenderProfileData> {
  const db = ctx.db<typeof schema>();
  const inserted = await db
    .insert(schema.senderProfile)
    .values(profileToRowValues(profile, new Date()))
    .onConflictDoNothing({ target: schema.senderProfile.id })
    .returning({ id: schema.senderProfile.id });
  if (inserted.length > 0) return profile;
  const row = await readSenderProfileRow(ctx);
  return row ? rowToSenderProfile(row) : profile;
}

// Update only the specified field(s)' current/history columns in a
// single SQL UPDATE, so saving one field on this device cannot
// overwrite an edit to another field made concurrently elsewhere.
async function updateSenderFieldsColumns(
  ctx: Ctx,
  profile: SenderProfileData,
  fields: readonly SenderField[],
): Promise<void> {
  if (fields.length === 0) return;
  const db = ctx.db<typeof schema>();
  const set: Partial<typeof schema.senderProfile.$inferInsert> = {
    updatedAt: new Date(),
  };
  for (const field of fields) {
    if (field === "name") {
      set.name = profile.current.name;
      set.nameHistory = JSON.stringify(profile.history.name);
    } else if (field === "company") {
      set.company = profile.current.company;
      set.companyHistory = JSON.stringify(profile.history.company);
    } else {
      set.title = profile.current.title;
      set.titleHistory = JSON.stringify(profile.history.title);
    }
  }
  await db
    .update(schema.senderProfile)
    .set(set)
    .where(eq(schema.senderProfile.id, 1));
}

async function updateSenderFieldColumns(
  ctx: Ctx,
  profile: SenderProfileData,
  field: SenderField,
): Promise<void> {
  await updateSenderFieldsColumns(ctx, profile, [field]);
}

function applySenderField(
  profile: SenderProfileData,
  field: SenderField,
  value: string,
  commitHistory: boolean,
): SenderProfileData {
  const normalized = normalizeSenderValue(field, value);
  return {
    current: { ...profile.current, [field]: normalized },
    history: {
      ...profile.history,
      [field]: commitHistory
        ? mergeSenderHistory(field, profile.history[field], normalized)
        : profile.history[field],
    },
  };
}

// Read the signature, migrating legacy localStorage values on the
// first load that has any. A load with no legacy values and no row
// yet returns empty WITHOUT creating the row, so opening the space
// on a fresh device first does not block the device that still
// holds the old local values from migrating them later.
function isEmptyProfile(profile: SenderProfileData): boolean {
  return SENDER_FIELDS.every(
    (field) =>
      !profile.current[field] && profile.history[field].length === 0,
  );
}

export async function loadSenderProfile(
  ctx: Ctx,
  legacy: SenderValues,
): Promise<SenderProfileData> {
  const row = await readSenderProfileRow(ctx);
  if (row) {
    const stored = rowToSenderProfile(row);
    // An all-empty row (created by a signature-less draft
    // before that path stopped inserting, or a cleared
    // signature with pruned history) must not block legacy
    // migration forever (2027-01-02 second residual review):
    // seed it from legacy values when it holds nothing.
    if (isEmptyProfile(stored)) {
      const seeded = senderProfileFromLegacy(legacy);
      if (!isEmptyProfile(seeded)) {
        const db = ctx.db<typeof schema>();
        await db
          .update(schema.senderProfile)
          .set(profileToRowValues(seeded, new Date()))
          .where(eq(schema.senderProfile.id, 1));
        return seeded;
      }
    }
    return stored;
  }
  const seeded = senderProfileFromLegacy(legacy);
  const hasLegacy = SENDER_FIELDS.some((field) => seeded.current[field]);
  if (!hasLegacy) return emptySenderProfile();
  return insertSenderProfileIfAbsent(ctx, seeded);
}

// Save one field's current value (typing, debounced by the client)
// and, when commitHistory is set (blur / picking a history item /
// Enter), record it at the front of that field's history. If the
// row does not exist yet, legacy values seed the other fields
// first so an early edit cannot lose the pending migration.
export async function saveSenderField(
  ctx: Ctx,
  field: SenderField,
  value: string,
  commitHistory: boolean,
  legacy: SenderValues,
): Promise<SenderProfileData> {
  const row = await readSenderProfileRow(ctx);
  if (row) {
    const stored = rowToSenderProfile(row);
    // Same empty-row legacy seeding as loadSenderProfile:
    // an early edit on an empty row keeps the other fields'
    // pending legacy values instead of losing them.
    const base = isEmptyProfile(stored)
      ? senderProfileFromLegacy(legacy)
      : stored;
    const profile = applySenderField(base, field, value, commitHistory);
    if (base !== stored) {
      // Persist the seeded legacy fields too, not just the
      // edited column.
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.senderProfile)
        .set(profileToRowValues(profile, new Date()))
        .where(eq(schema.senderProfile.id, 1));
    } else {
      await updateSenderFieldColumns(ctx, profile, field);
    }
    return profile;
  }
  const seeded = applySenderField(
    senderProfileFromLegacy(legacy),
    field,
    value,
    commitHistory,
  );
  const stored = await insertSenderProfileIfAbsent(ctx, seeded);
  if (stored === seeded) return stored;
  // Another device created the row first: apply this edit on top
  // of theirs instead of dropping it.
  const profile = applySenderField(stored, field, value, commitHistory);
  await updateSenderFieldColumns(ctx, profile, field);
  return profile;
}

// Delete one history item (the ✕ beside a value). Only the history
// entry goes: the current value in the text box is untouched, so
// pruning an old suggestion never blanks the signature in use.
export async function deleteSenderHistoryItem(
  ctx: Ctx,
  field: SenderField,
  value: string,
): Promise<SenderProfileData> {
  const row = await readSenderProfileRow(ctx);
  if (!row) return emptySenderProfile();
  const current = rowToSenderProfile(row);
  const profile: SenderProfileData = {
    current: current.current,
    history: {
      ...current.history,
      [field]: removeSenderHistory(field, current.history[field], value),
    },
  };
  await updateSenderFieldColumns(ctx, profile, field);
  return profile;
}

// Merge values used for a draft into the stored profile. A
// blank field means "not supplied" (an agent drafting without
// a signature), never "clear it": it keeps the stored current
// value and adds no history (2027-01-02 review residual — a
// signature-less draft silently erased the saved signature).
// Explicit clearing stays possible via saveSenderField, which
// is the user editing the field themselves.
export function mergeSenderValues(
  profile: SenderProfileData,
  values: SenderValues,
): SenderProfileData {
  let merged = profile;
  for (const field of SENDER_FIELDS) {
    if (!normalizeSenderValue(field, values[field])) continue;
    merged = applySenderField(merged, field, values[field], true);
  }
  return merged;
}

// Record the signature actually used to draft a follow-up email:
// non-blank current values plus a history entry per non-blank
// field. Runs inside draftEmail so the values are retained even if
// the client's own blur-save never landed. Returns the effective
// profile so a blank-supplied draft can still sign with the
// stored signature.
export async function recordSenderValues(
  ctx: Ctx,
  values: SenderValues,
): Promise<SenderProfileData> {
  const suppliedFields = SENDER_FIELDS.filter(
    (field) => normalizeSenderValue(field, values[field]) !== "",
  );
  const row = await readSenderProfileRow(ctx);
  const existing = row ? rowToSenderProfile(row) : emptySenderProfile();
  if (suppliedFields.length === 0) {
    return existing;
  }
  const profile = mergeSenderValues(existing, values);
  if (row) {
    // Only update supplied fields in a single UPDATE so concurrent edits
    // to other fields on another device are never overwritten.
    await updateSenderFieldsColumns(ctx, profile, suppliedFields);
    return profile;
  }
  const stored = await insertSenderProfileIfAbsent(ctx, profile);
  if (stored === profile) return stored;
  const merged = mergeSenderValues(stored, values);
  await updateSenderFieldsColumns(ctx, merged, suppliedFields);
  return merged;
}
