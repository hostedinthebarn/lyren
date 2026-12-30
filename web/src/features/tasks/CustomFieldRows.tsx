// The task detail's rows for the space's custom number fields (GEN-274 step 3): one editable number input a
// field. Empty clears the value. The shown value is always the task's own (read back after a save), and a
// viewer sees it read only. No card shows them.

import { useEffect, useState, type ReactNode } from 'react';
import type { FieldDefDTO, TaskDTO } from '@shared/types';
import { Input } from '../../components/ui';
import { customInputText, parseCustomInput } from './customFieldInput';

export interface CustomFieldRowsProps {
  defs: readonly FieldDefDTO[];
  task: TaskDTO;
  /** Saves `custom: { [key]: value }`. */
  onSave: (key: string, value: number | null) => void;
  readOnly: boolean;
  /** Wraps one row (label + control) in the panel's layout. */
  Row: (props: { label: string; children: ReactNode }) => ReactNode;
}

export function CustomFieldRows({ defs, task, onSave, readOnly, Row }: CustomFieldRowsProps) {
  return (
    <>
      {defs.map((def) => (
        <Row key={def.id} label={def.name}>
          <CustomFieldInput def={def} value={task.custom?.[def.key] ?? null} onSave={onSave} readOnly={readOnly} />
        </Row>
      ))}
    </>
  );
}

function CustomFieldInput({
  def,
  value,
  onSave,
  readOnly,
}: {
  def: FieldDefDTO;
  value: number | null;
  onSave: (key: string, value: number | null) => void;
  readOnly: boolean;
}) {
  const [draft, setDraft] = useState(() => customInputText(value));
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Follow the task's value (a save read back, another edit) unless the user is typing.
  useEffect(() => {
    if (!editing) setDraft(customInputText(value));
  }, [value, editing]);

  const commit = (text: string): boolean => {
    const r = parseCustomInput(text);
    if (!r.ok) {
      setError(r.error);
      return false;
    }
    setError(null);
    if (r.value !== value) onSave(def.key, r.value);
    return true;
  };

  return (
    <div className="min-w-0">
      <Input
        size="sm"
        value={draft}
        inputMode="decimal"
        autoComplete="off"
        aria-label={def.name}
        aria-invalid={error ? true : undefined}
        readOnly={readOnly}
        placeholder={def.name}
        onFocus={() => setEditing(true)}
        onChange={(e) => {
          setDraft(e.target.value);
          if (error) setError(null);
        }}
        onBlur={(e) => {
          if (readOnly) return;
          // Invalid text stays, with its error, instead of snapping back.
          if (commit(e.target.value)) setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !readOnly) commit(e.currentTarget.value);
        }}
      />
      {error && (
        <p role="alert" className="px-1 pt-0.5 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
