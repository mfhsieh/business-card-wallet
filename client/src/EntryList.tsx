// 電話／Email 等多筆欄位編輯元件（原 App.tsx 拆分，行為不變）。
import { Plus, X } from "lucide-react";

export type EntryListItem = { type: string; value: string; ext?: string };

export function EntryList(props: {
  title: string;
  entries: EntryListItem[];
  typeOptions: { value: string; label: string }[];
  defaultType: string;
  withExt?: boolean;
  // Server entry-value limit for this kind (phone/fax 200,
  // email/url 500): the input cap must match, or a value the form
  // accepts fails save validation (code review 2026-12-26).
  valueMaxLength: number;
  inputType?: string;
  placeholder?: string;
  inputClass: string;
  labelClass: string;
  onChange: (entries: EntryListItem[]) => void;
}) {
  const shown =
    props.entries.length > 0
      ? props.entries
      : [{ type: props.defaultType, value: "", ext: "" }];
  const update = (index: number, patch: Partial<EntryListItem>) =>
    props.onChange(shown.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)));
  const remove = (index: number) =>
    props.onChange(shown.filter((_, i) => i !== index));
  // Server cap is 20 entries per kind (cardFields); stop at the
  // cap in the UI instead of letting the whole save fail at
  // validation time (2026-12-27 code review P3).
  const atCap = shown.length >= 20;
  const add = () => {
    if (atCap) return;
    props.onChange([...shown, { type: props.defaultType, value: "", ext: "" }]);
  };
  return (
    <div>
      <span className={props.labelClass}>{props.title}</span>
      <div className="space-y-6">
        {shown.map((entry, index) => (
          // Conventional reading order: type → value → extension.
          // Phone: type + delete on the first row, value (wide) +
          // extension (narrow) on the second, so the number stays
          // fully visible. Desktop: everything on one row.
          <div key={index} className="flex flex-wrap items-center gap-2">
            <select
              aria-label={`${props.title}類型`}
              className="w-36 shrink-0 rounded-t-xl rounded-b-sm border-b-2 border-[var(--border)] bg-[var(--bg)]/70 px-4 py-3 text-base font-bold text-[var(--text)] outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/25"
              value={entry.type}
              onChange={(e) => update(index, { type: e.target.value })}
            >
              {props.typeOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <input
              aria-label={props.title}
              type={props.inputType ?? "text"}
              placeholder={props.placeholder ?? ""}
              maxLength={props.valueMaxLength}
              className={`${props.inputClass} order-3 min-w-0 flex-[1_1_10rem] sm:order-none sm:flex-[1_1_0%]`}
              value={entry.value}
              onChange={(e) => update(index, { value: e.target.value })}
            />
            {props.withExt && (
              <input
                aria-label={`${props.title}分機`}
                placeholder="分機"
                maxLength={50}
                className="tnum order-4 w-[5.5rem] shrink-0 rounded-t-xl rounded-b-sm border-b-2 border-[var(--border)] bg-[var(--bg)]/70 px-4 py-3 text-base text-[var(--text)] outline-none placeholder:text-[var(--placeholder)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/25 sm:order-none sm:w-32"
                value={entry.ext ?? ""}
                onChange={(e) => update(index, { ext: e.target.value })}
              />
            )}
            <button
              type="button"
              aria-label={`刪除${props.title}`}
              onClick={() => remove(index)}
              className="order-2 ml-auto flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] sm:order-none sm:ml-0"
            >
              <X size={20} />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={add}
        disabled={atCap}
        className="mt-2 inline-flex min-h-12 items-center gap-1 px-2 py-2 text-base font-bold text-[var(--accent)] disabled:cursor-not-allowed disabled:text-[var(--dim)]"
      >
        <Plus size={18} /> 新增{props.title}
        {atCap ? "（已達 20 筆上限）" : ""}
      </button>
    </div>
  );
}

