// The public demo's shared login and connector details (DEMO_MODE, docs/demo.md), above the sign-in form.
// They are public on purpose: the demo's space is emptied and seeded again on a schedule.

import type { DemoInfoDTO } from '@shared/types';
import { FormNotice } from './AuthLayout';

/** How often the demo resets, for people: "every hour", "every 30 minutes". */
export function resetEvery(minutes: number): string {
  if (minutes === 60) return 'every hour';
  if (minutes % 60 === 0) return `every ${minutes / 60} hours`;
  return `every ${minutes} minutes`;
}

export function DemoHint({ demo }: { demo: DemoInfoDTO }) {
  const mcpUrl = `${window.location.origin}/api/mcp`;
  return (
    <FormNotice>
      <p className="font-medium">This is a public demo.</p>
      <p className="mt-1">
        Sign in with <code>{demo.email}</code> and the password <code>{demo.password}</code>. Everyone shares the account, and the demo
        is reset {resetEvery(demo.resetMinutes)}: anything you change will be gone then.
      </p>
      <details className="mt-2">
        <summary className="cursor-pointer">Connect an AI assistant</summary>
        <p className="mt-1">
          Add a custom connector (remote MCP) with the URL <code className="break-all">{mcpUrl}</code> and the request header{' '}
          <code>Authorization</code> with the value <code>Bearer</code> (a space after it) and then{' '}
          <code className="break-all">{demo.token}</code>.
        </p>
      </details>
    </FormNotice>
  );
}
