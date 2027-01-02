// Prioritize (HL-6): pick the tasks of a project or epic, answer "which first?" pairs, read the order, and (admins)
// apply it as priority_rank. It never touches `rank`, the board's drag order.
//
// A set lives on the server from the moment it is made, so closing the dialog loses nothing: the first screen lists
// unfinished sets to continue, which is also how a member's answers reach an admin who applies them.
//
// Voting (HL-10): every member answers on their own and the result pools everyone, each vote equal. Who voted is
// shown only when the project's setting says so; an admin changes it on the pick step.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PrioritizeItemDTO, PrioritizeSetDTO } from '@shared/types';
import { LIMITS } from '@shared/constants';
import {
  useConfirmPrioritizeResult,
  useCreatePrioritizeSet,
  usePrioritizeChoices,
  usePrioritizeNext,
  usePrioritizeProjectSettings,
  usePrioritizeResult,
  usePrioritizeSets,
  useRecordPrioritizeChoice,
  useSetPrioritizeProjectSettings,
  useUndoPrioritizeChoice,
} from '../../api/prioritize';
import { ApiError } from '../../api/client';
import { useTaskQuery } from '../../api/tasks';
import { useSpace } from '../../app/space';
import { Button, Checkbox, Dialog, Field, Input, toast, useConfirm } from '../../components/ui';
import { pluralize } from '../../lib/format';
import { hasSelectionDraft, latestChoice, selectionMessage, selectionState, votersNote } from './prioritizeModel';

export interface PrioritizeScope {
  projectId: number;
  /** Set for an epic's screen: only that epic's tasks are offered. */
  epicId?: number;
  /** The project's or epic's name: the set's default name. */
  label: string;
}

export interface PrioritizeDialogProps {
  open: boolean;
  onClose: () => void;
  scope: PrioritizeScope;
}

export function PrioritizeDialog({ open, onClose, scope }: PrioritizeDialogProps) {
  const [setId, setSetId] = useState<number | null>(null);
  // Only the pick step holds anything the server doesn't (a typed name, unticked tasks): answers are saved as they are
  // given. The X button, Escape and a click outside all land in `close`, so one check covers them.
  const [draft, setDraft] = useState(false);
  const confirm = useConfirm();
  const leave = () => {
    setSetId(null);
    setDraft(false);
    onClose();
  };
  const close = async () => {
    if (setId === null && draft) {
      const ok = await confirm({
        title: 'Discard this selection?',
        body: 'The name and the tasks you unticked are not saved yet.',
        confirmLabel: 'Discard',
        cancelLabel: 'Keep editing',
      });
      if (!ok) return;
    }
    leave();
  };
  return (
    <Dialog
      open={open}
      onClose={() => void close()}
      title="Prioritize"
      description={setId === null ? `Rank the open tasks of ${scope.label} by answering which of two comes first.` : undefined}
      size="lg"
    >
      {setId === null ? <SelectStep scope={scope} onStart={setSetId} onClose={() => void close()} onDraft={setDraft} /> : <LoopStep setId={setId} onBack={() => setSetId(null)} onClose={leave} />}
    </Dialog>
  );
}

// ---- Step 1: pick the tasks ------------------------------------------------------------------------------------

function SelectStep({
  scope,
  onStart,
  onClose,
  onDraft,
}: {
  scope: PrioritizeScope;
  onStart: (setId: number) => void;
  onClose: () => void;
  onDraft: (draft: boolean) => void;
}) {
  const query = useTaskQuery({
    filter: {
      projectIds: [scope.projectId],
      ...(scope.epicId !== undefined && { epicIds: [scope.epicId] }),
      statusCategories: ['backlog', 'unstarted', 'started'],
    },
    sort: { field: 'manual', dir: 'asc' },
    limit: LIMITS.queryLimitMax,
  });
  const create = useCreatePrioritizeSet();
  const sets = usePrioritizeSets();
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const [name, setName] = useState('');
  const { permissions } = useSpace();
  const voting = usePrioritizeProjectSettings(scope.projectId);
  const setVoting = useSetPrioritizeProjectSettings(scope.projectId);

  const tasks = useMemo(() => query.data?.tasks ?? [], [query.data]);
  const chosen = useMemo(() => tasks.filter((t) => !off.has(t.id)), [tasks, off]);
  const message = selectionMessage(chosen.length);
  // Every unfinished set, newest first: the list scrolls, nothing is cut off.
  const unfinished = (sets.data ?? []).filter((s) => s.confirmedAt === null).reverse();
  const dirty = hasSelectionDraft(name, off.size);
  useEffect(() => {
    onDraft(dirty);
    return () => onDraft(false);
  }, [dirty, onDraft]);

  const toggle = (id: number, on: boolean) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });

  const start = () =>
    create.mutate(
      { name: name.trim() || scope.label, scope: { type: 'tasks', taskIds: chosen.map((t) => t.id) } },
      { onSuccess: (set) => onStart(set.id), onError: (err) => toast.error(err) },
    );

  return (
    <div className="flex flex-col gap-4">
      {unfinished.length > 0 && (
        <section aria-label="Unfinished sets" className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
          <h3 className="text-xs font-medium text-fg-muted">Unfinished</h3>
          <div className="flex max-h-[25dvh] flex-col gap-1.5 overflow-y-auto">
            {unfinished.map((s) => (
              <div key={s.id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                <span className="shrink-0 text-xs text-fg-muted">
                  {pluralize(s.itemCount, 'task')} · {pluralize(s.voters, 'voter')} · you answered {s.myAnswered}
                </span>
                <Button size="sm" onClick={() => onStart(s.id)}>
                  Continue
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      <Field label="Name" hint="Shown on the cards, next to the rank.">
        <Input value={name} placeholder={scope.label} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </Field>

      <section aria-label="Voting" className="flex flex-col gap-1.5 rounded-lg border border-border p-3 text-sm">
        <p className="text-fg-muted">
          Every member of the space can answer these questions, and every vote counts the same. The result is the group's order.
        </p>
        {voting.data &&
          (permissions.manageStructure ? (
            <Checkbox
              checked={voting.data.namedVotes}
              disabled={setVoting.isPending}
              onCheckedChange={(on) => setVoting.mutate({ namedVotes: on }, { onError: (err) => toast.error(err) })}
              label="Show who voted in this project, for votes cast from now on (otherwise votes are anonymous)"
            />
          ) : (
            <p className="text-fg-muted">{voting.data.namedVotes ? 'This project shows who voted.' : 'Votes in this project are anonymous.'}</p>
          ))}
      </section>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="font-medium">Tasks to rank</span>
          <span className="flex items-center gap-2">
            <span className="tabular-nums text-fg-muted" data-testid="prioritize-count">
              {chosen.length} of {tasks.length} selected
            </span>
            {tasks.length > 0 && (
              // Every task starts ticked, so a long list must be clearable in one go (a set holds 40 at most).
              <Button size="sm" variant="ghost" onClick={() => setOff(new Set(chosen.length > 0 ? tasks.map((t) => t.id) : []))}>
                {chosen.length > 0 ? 'Select none' : 'Select all'}
              </Button>
            )}
          </span>
        </div>
        {query.isLoading ? (
          <p className="text-sm text-fg-muted">Loading the open tasks…</p>
        ) : query.isError ? (
          <p className="text-sm text-danger">Could not load the tasks.</p>
        ) : tasks.length === 0 ? (
          <p className="text-sm text-fg-muted">There are no open tasks here.</p>
        ) : (
          <ul className="max-h-[40dvh] divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {tasks.map((t) => (
              <li key={t.id} className="px-3 py-1.5">
                <Checkbox
                  checked={!off.has(t.id)}
                  onCheckedChange={(on) => toggle(t.id, on)}
                  label={
                    <span className="flex min-w-0 items-baseline gap-2 text-sm">
                      <span className="shrink-0 font-mono text-xs text-fg-muted">{t.ref}</span>
                      <span className="truncate">{t.title}</span>
                    </span>
                  }
                />
              </li>
            ))}
          </ul>
        )}
        {(query.data?.total ?? 0) > tasks.length && (
          <p role="status" className="text-sm text-warning">
            Only the first {tasks.length} of {query.data?.total} open tasks are listed. Rank an epic to reach the others.
          </p>
        )}
        {message && tasks.length > 0 && (
          <p role="status" className="text-sm text-warning">
            {message}
          </p>
        )}
      </div>

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={selectionState(chosen.length) !== 'ok'} loading={create.isPending} onClick={start}>
          Start
        </Button>
      </div>
    </div>
  );
}

// ---- Step 2: answer the pairs, then the result -----------------------------------------------------------------

function LoopStep({ setId, onBack, onClose }: { setId: number; onBack: () => void; onClose: () => void }) {
  const next = usePrioritizeNext(setId);
  const [showResult, setShowResult] = useState(false);
  if (next.isLoading) return <p className="text-sm text-fg-muted">Loading…</p>;
  if (next.isError || !next.data) return <p className="text-sm text-danger">Could not load the next question.</p>;
  if (next.data.done || next.data.pair === null || showResult) {
    return <ResultStep setId={setId} onBack={() => (showResult && next.data?.pair ? setShowResult(false) : onBack())} onClose={onClose} />;
  }
  return <AskStep setId={setId} pair={next.data.pair} answered={next.data.answered} voters={next.data.voters} onBack={onBack} onShowResult={() => setShowResult(true)} />;
}

/** Undo takes back the answer given last; the set's loop refetches, so the pair (or the result) updates itself. */
function useUndoLast(setId: number) {
  const undo = useUndoPrioritizeChoice(setId);
  const choices = usePrioritizeChoices(setId);
  const last = latestChoice(choices.data ?? []);
  const run = useCallback(() => {
    if (last) undo.mutate({ a: last.a, b: last.b }, { onError: (err) => toast.error(err) });
  }, [last, undo]);
  return { canUndo: last !== null, run, pending: undo.isPending };
}

function AskStep({
  setId,
  pair,
  answered,
  voters,
  onBack,
  onShowResult,
}: {
  setId: number;
  pair: [PrioritizeItemDTO, PrioritizeItemDTO];
  answered: number;
  voters: number;
  onBack: () => void;
  onShowResult: () => void;
}) {
  const record = useRecordPrioritizeChoice(setId);
  const undo = useUndoLast(setId);
  const [a, b] = pair;
  const busy = record.isPending || undo.pending;
  const answer = (winner: number | null) =>
    record.mutate({ a: a.taskId, b: b.taskId, winner }, { onError: (err) => toast.error(err) });

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-muted" data-testid="prioritize-progress">
        You have answered {pluralize(answered, 'pair')}
        {voters > 0 ? ` (${pluralize(voters, 'person', 'people')} so far)` : ''}. Which should come first?
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {[a, b].map((item) => (
          <button
            key={item.taskId}
            type="button"
            disabled={busy}
            onClick={() => answer(item.taskId)}
            className="flex min-h-24 flex-col items-start gap-1 rounded-lg border border-border bg-surface p-3 text-left shadow-card hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-60"
          >
            <span className="font-mono text-xs text-fg-muted">{item.ref}</span>
            <span className="text-sm font-medium [overflow-wrap:anywhere]">{item.title}</span>
            <span className="mt-auto text-xs text-accent">This one first</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={onBack}>
          Close set
        </Button>
        <Button disabled={busy || !undo.canUndo} onClick={undo.run}>
          Undo
        </Button>
        <span className="flex-1" />
        <Button disabled={busy} onClick={onShowResult}>
          Show result so far
        </Button>
        <Button disabled={busy} onClick={() => answer(null)}>
          Equal
        </Button>
      </div>
    </div>
  );
}

function ResultStep({ setId, onBack, onClose }: { setId: number; onBack: () => void; onClose: () => void }) {
  const result = usePrioritizeResult(setId);
  const confirmApply = useConfirmPrioritizeResult(setId);
  const confirm = useConfirm();
  const undo = useUndoLast(setId);
  const { permissions } = useSpace();
  const data = result.data;
  const set: PrioritizeSetDTO | undefined = data?.set;

  const apply = async () => {
    if (!data) return;
    const ok = await confirm({
      title: 'Apply as priority rank?',
      body: `This sets the priority rank of ${pluralize(data.items.filter((i) => !i.deleted).length, 'task')} to 1 to n in this order, and marks them as ranked by "${data.set.name}". It does not change the board order.${
        data.done ? '' : ' Some pairs are still unanswered, so the order is not settled yet.'
      }`,
      confirmLabel: 'Apply',
    });
    if (!ok) return;
    confirmApply.mutate(
      { allowIncomplete: data.done ? undefined : true },
      {
        onSuccess: () => {
          toast.success('Priority rank applied');
          onClose();
        },
        onError: (err) => toast.error(err instanceof ApiError && err.status === 409 ? 'Some pairs are still open.' : err),
      },
    );
  };

  if (result.isLoading) return <p className="text-sm text-fg-muted">Working out the order…</p>;
  if (result.isError || !data) return <p className="text-sm text-danger">Could not load the result.</p>;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-muted">
        {data.done ? 'The group order is settled.' : `${pluralize(set?.answered ?? 0, 'pair')} answered by the group so far; the order may still change.`}
        {set?.confirmedAt ? ' This result has been applied before.' : ''}
      </p>
      {set && <p className="text-sm text-fg-muted">{votersNote(set.voters, set.namedVotes)}</p>}
      <ol className="max-h-[45dvh] divide-y divide-border overflow-y-auto rounded-lg border border-border" aria-label="Result">
        {data.items.map((item) => (
          <li key={item.taskId} className="flex items-baseline gap-3 px-3 py-1.5 text-sm" data-testid="prioritize-result-item">
            <span className="w-8 shrink-0 text-right font-semibold tabular-nums">#{item.position}</span>
            <span className="shrink-0 font-mono text-xs text-fg-muted">{item.ref}</span>
            <span className="min-w-0 flex-1 truncate">{item.title}</span>
            {item.deleted && <span className="shrink-0 text-xs text-fg-muted">(deleted)</span>}
            {!item.deleted && item.ties > 0 && <span className="shrink-0 text-xs text-fg-muted">tied {item.ties}×</span>}
          </li>
        ))}
      </ol>
      {!permissions.prioritizeApply && (
        <p className="text-sm text-fg-muted">An admin applies the result to the tasks. Your answers are kept: they can open this set from Unfinished.</p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button disabled={undo.pending || confirmApply.isPending || !undo.canUndo} onClick={undo.run}>
          Undo last answer
        </Button>
        {permissions.prioritizeApply && (
          <Button variant="primary" loading={confirmApply.isPending} onClick={() => void apply()}>
            Apply as priority rank
          </Button>
        )}
      </div>
    </div>
  );
}
