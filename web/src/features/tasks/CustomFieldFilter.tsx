// The list toolbar's filter on custom number fields (GEN-274 step 3): per field a minimum, a maximum (both
// inclusive) and "Has no value". Shown only when the space has a field; the filters are the list's own and are
// not saved.

import { ListFilter } from 'lucide-react';
import { useId, useState } from 'react';
import type { CustomFilter } from '@shared/schemas';
import type { FieldDefDTO } from '@shared/types';
import { Button, Checkbox, Field, Input, Popover } from '../../components/ui';
import { customInputText, parseCustomInput } from './customFieldInput';

export interface CustomFieldFilterProps {
  fields: readonly FieldDefDTO[];
  value: readonly CustomFilter[];
  onChange: (next: CustomFilter[]) => void;
}

/** Replace the entry of `key` (dropped when it constrains nothing). */
export function withCustomFilter(list: readonly CustomFilter[], entry: CustomFilter): CustomFilter[] {
  const rest = list.filter((c) => c.key !== entry.key);
  const empty = entry.min === undefined && entry.max === undefined && entry.hasValue === undefined;
  return empty ? rest : [...rest, entry];
}

export function CustomFieldFilter({ fields, value, onChange }: CustomFieldFilterProps) {
  const active = value.length;
  return (
    <Popover
      title="Filter by fields"
      className="w-80 p-3"
      trigger={
        <Button
          size="sm"
          variant={active > 0 ? 'secondary' : 'ghost'}
          hideLabelOnMobile
          icon={<ListFilter />}
          aria-label={active > 0 ? `Field filters: ${active} active` : 'Field filters'}
        >
          {active > 0 ? `Fields (${active})` : 'Fields'}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        {fields.map((def) => (
          <FieldFilterRow
            key={def.id}
            def={def}
            entry={value.find((c) => c.key === def.key)}
            onChange={(entry) => onChange(withCustomFilter(value, entry))}
          />
        ))}
        {active > 0 && (
          <Button size="sm" variant="ghost" onClick={() => onChange([])}>
            Clear field filters
          </Button>
        )}
      </div>
    </Popover>
  );
}

function FieldFilterRow({ def, entry, onChange }: { def: FieldDefDTO; entry: CustomFilter | undefined; onChange: (entry: CustomFilter) => void }) {
  const uid = useId();
  const [min, setMin] = useState(customInputText(entry?.min));
  const [max, setMax] = useState(customInputText(entry?.max));
  const [error, setError] = useState<string | null>(null);
  const noValue = entry?.hasValue === false;

  const commit = (nextMin: string, nextMax: string) => {
    const a = parseCustomInput(nextMin);
    const b = parseCustomInput(nextMax);
    if (!a.ok || !b.ok) {
      setError(a.ok ? (b.ok ? null : b.error) : a.error);
      return;
    }
    setError(null);
    onChange({
      key: def.key,
      ...(a.value !== null && { min: a.value }),
      ...(b.value !== null && { max: b.value }),
      ...(entry?.hasValue !== undefined && { hasValue: entry.hasValue }),
    });
  };

  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="text-[13px] font-medium text-fg">{def.name}</legend>
      <div className="flex gap-2">
        <Field label="Min" htmlFor={`${uid}-min`} error={error} className="flex-1">
          <Input
            id={`${uid}-min`}
            size="sm"
            inputMode="decimal"
            autoComplete="off"
            value={min}
            disabled={noValue}
            aria-label={`${def.name} minimum`}
            onChange={(e) => {
              setMin(e.target.value);
              commit(e.target.value, max);
            }}
          />
        </Field>
        <Field label="Max" htmlFor={`${uid}-max`} className="flex-1">
          <Input
            id={`${uid}-max`}
            size="sm"
            inputMode="decimal"
            autoComplete="off"
            value={max}
            disabled={noValue}
            aria-label={`${def.name} maximum`}
            onChange={(e) => {
              setMax(e.target.value);
              commit(min, e.target.value);
            }}
          />
        </Field>
      </div>
      <Checkbox
        label="Has no value"
        checked={noValue}
        onCheckedChange={(checked) => {
          // "No value" and a bound can't both hold: turning it on clears the bounds.
          if (checked) {
            setMin('');
            setMax('');
            setError(null);
            onChange({ key: def.key, hasValue: false });
          } else {
            onChange({ key: def.key, ...(entry?.min !== undefined && { min: entry.min }), ...(entry?.max !== undefined && { max: entry.max }) });
          }
        }}
      />
    </fieldset>
  );
}
