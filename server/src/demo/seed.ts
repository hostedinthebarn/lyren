// The demo space's content (docs/demo.md): a made-up company, three projects with milestones, epics,
// tasks that wait on each other, comments and work logs. Nothing here is real: names, products and dates
// are invented, and dates are relative to the day the space is seeded. It is written with the same code
// as first-run sample data (services/sampleData.ts), so a demo space looks like a real one.

import type { Db } from '../db';
import { buildSampleData, type SampleProject } from '../services/sampleData';

const STORE: SampleProject = {
  key: 'SHOP',
  name: 'Online Store Launch',
  description:
    'Open the Fernhill Outfitters web shop.\n\n' +
    '- **Goal:** first orders by the end of the launch milestone\n' +
    '- **Owner:** the e-commerce team',
  color: '#6366f1',
  createdDaysAgo: 40,
  milestones: [
    { name: 'Soft launch', description: 'Shop open to friends and family, with test orders.', status: 'active', start: -35, due: 14 },
    { name: 'Public launch', description: 'Open to everyone, with the launch campaign running.', status: 'planned', start: 15, due: 45 },
  ],
  epics: [
    { name: 'Catalogue', milestone: 'Soft launch', color: '#ec4899', status: 'in_progress', start: -35, due: 7 },
    { name: 'Checkout', milestone: 'Soft launch', color: '#f59e0b', status: 'in_progress', start: -20, due: 12 },
    { name: 'Shipping', milestone: 'Public launch', color: '#06b6d4', status: 'open', start: 10, due: 40 },
  ],
  tasks: [
    {
      title: 'Photograph the first 40 products',
      epic: 'Catalogue',
      status: 'done',
      priority: 3,
      due: -14,
      estimate: 8,
      createdDaysAgo: 38,
      closedDaysAgo: 15,
      comments: [{ body: 'Tents and stoves are done. Boots next week, the light is better in the morning.', daysAgo: 22 }],
      worklogs: [{ day: -20, minutes: 240, note: 'Studio day: tents and stoves' }],
    },
    {
      title: 'Write product descriptions',
      epic: 'Catalogue',
      status: 'doing',
      priority: 3,
      due: 3,
      estimate: 6,
      createdDaysAgo: 30,
      blockedBy: ['Photograph the first 40 products'],
      comments: [{ body: 'Using the size guide from the print catalogue as the template. 22 of 40 written.', daysAgo: 3 }],
      worklogs: [
        { day: -3, minutes: 90, note: 'Stoves and cookware' },
        { day: -1, minutes: 120, note: 'Sleeping bags' },
      ],
    },
    {
      title: 'Set up the payment provider',
      epic: 'Checkout',
      status: 'done',
      priority: 4,
      due: -8,
      estimate: 5,
      createdDaysAgo: 28,
      closedDaysAgo: 9,
      worklogs: [{ day: -10, minutes: 150, note: 'Test keys, webhook, refunds flow' }],
    },
    {
      title: 'Build the checkout page',
      epic: 'Checkout',
      status: 'review',
      priority: 4,
      due: 2,
      estimate: 8,
      createdDaysAgo: 24,
      blockedBy: ['Set up the payment provider'],
      comments: [
        { body: 'Ready for a look. Address validation still accepts a blank second line, which is fine.', daysAgo: 2 },
        { body: 'Tried it on a phone: the pay button sits under the keyboard. Moving it up.', daysAgo: 1 },
      ],
      worklogs: [{ day: -4, minutes: 300, note: 'Form, totals, error states' }],
    },
    {
      title: 'Test orders with five volunteers',
      epic: 'Checkout',
      status: 'todo',
      priority: 3,
      due: 10,
      estimate: 3,
      createdDaysAgo: 12,
      blockedBy: ['Build the checkout page', 'Write product descriptions'],
      tags: ['quick win'],
    },
    {
      title: 'Compare carriers for oversized items',
      epic: 'Shipping',
      status: 'todo',
      priority: 2,
      due: 20,
      estimate: 4,
      createdDaysAgo: 9,
      comments: [{ body: 'Tents and kayak paddles are the problem: both go oversize on two of the three carriers.', daysAgo: 5 }],
    },
    {
      title: 'Add the shipping rate table to checkout',
      epic: 'Shipping',
      status: 'backlog',
      priority: 2,
      due: 28,
      estimate: 5,
      createdDaysAgo: 9,
      blockedBy: ['Compare carriers for oversized items', 'Build the checkout page'],
    },
    {
      title: 'Cart total is wrong with two discount codes',
      epic: 'Checkout',
      status: 'doing',
      priority: 4,
      due: 1,
      estimate: 2,
      createdDaysAgo: 3,
      tags: ['bug'],
      comments: [{ body: 'Codes are applied one after the other, so the second takes a percentage of the already reduced total.', daysAgo: 1 }],
    },
  ],
};

const MARKETING: SampleProject = {
  key: 'MKT',
  name: 'Spring Campaign',
  description: 'Email, social and in-store posters for the spring camping season.',
  color: '#10b981',
  createdDaysAgo: 25,
  milestones: [{ name: 'Campaign live', description: 'First email out, posters up.', status: 'active', start: -20, due: 21 }],
  epics: [
    { name: 'Email', milestone: 'Campaign live', color: '#a855f7', status: 'in_progress', start: -15, due: 18 },
    { name: 'In store', milestone: 'Campaign live', color: '#84cc16', status: 'open', start: 0, due: 21 },
  ],
  tasks: [
    {
      title: 'Agree the campaign message',
      epic: 'Email',
      status: 'done',
      priority: 3,
      due: -12,
      createdDaysAgo: 24,
      closedDaysAgo: 13,
      comments: [{ body: 'Going with "First night out" for the tents and "Better coffee at camp" for the stoves.', daysAgo: 14 }],
      worklogs: [{ day: -14, minutes: 60, note: 'Workshop with the shop team' }],
    },
    {
      title: 'Draft the three launch emails',
      epic: 'Email',
      status: 'doing',
      priority: 3,
      due: 6,
      estimate: 4,
      createdDaysAgo: 14,
      blockedBy: ['Agree the campaign message'],
      worklogs: [{ day: -2, minutes: 75, note: 'Email one, subject lines' }],
    },
    {
      title: 'Print posters for the shop windows',
      epic: 'In store',
      status: 'todo',
      priority: 2,
      due: 14,
      estimate: 2,
      createdDaysAgo: 8,
      blockedBy: ['Agree the campaign message'],
      tags: ['quick win'],
    },
    {
      title: 'Schedule the first email send',
      epic: 'Email',
      status: 'backlog',
      priority: 2,
      due: 16,
      createdDaysAgo: 8,
      blockedBy: ['Draft the three launch emails'],
    },
    { title: 'Ask the outdoor club for a guest post', status: 'backlog', priority: 1, createdDaysAgo: 6, tags: ['idea'] },
  ],
};

const WAREHOUSE: SampleProject = {
  key: 'OPS',
  name: 'Warehouse Move',
  description: 'Move stock and packing from the old unit to the new one without missing a shipping day.',
  color: '#f97316',
  createdDaysAgo: 50,
  milestones: [
    { name: 'New unit ready', description: 'Shelving up, power and network in.', status: 'completed', start: -50, due: -10 },
    { name: 'Stock moved', description: 'Everything on the new shelves, old unit handed back.', status: 'active', start: -9, due: 12 },
  ],
  epics: [
    { name: 'Fit-out', milestone: 'New unit ready', color: '#64748b', status: 'done', start: -50, due: -10 },
    { name: 'The move', milestone: 'Stock moved', color: '#ef4444', status: 'in_progress', start: -9, due: 12 },
  ],
  tasks: [
    {
      title: 'Install racking in the new unit',
      epic: 'Fit-out',
      status: 'done',
      priority: 3,
      due: -20,
      estimate: 16,
      createdDaysAgo: 48,
      closedDaysAgo: 21,
      worklogs: [{ day: -22, minutes: 480, note: 'Two bays of heavy racking' }],
    },
    {
      title: 'Label every shelf location',
      epic: 'Fit-out',
      status: 'done',
      priority: 2,
      due: -12,
      estimate: 4,
      createdDaysAgo: 30,
      closedDaysAgo: 13,
      blockedBy: ['Install racking in the new unit'],
    },
    {
      title: 'Move fast sellers first',
      epic: 'The move',
      status: 'doing',
      priority: 4,
      due: 4,
      estimate: 10,
      createdDaysAgo: 12,
      blockedBy: ['Label every shelf location'],
      comments: [{ body: 'Top 60 products are across. Keep a few of each at the old unit until Friday.', daysAgo: 2 }],
      worklogs: [{ day: -2, minutes: 360, note: 'Second van load' }],
    },
    {
      title: 'Move slow sellers and seasonal stock',
      epic: 'The move',
      status: 'todo',
      priority: 2,
      due: 9,
      estimate: 12,
      createdDaysAgo: 12,
      blockedBy: ['Move fast sellers first'],
    },
    {
      title: 'Hand back the old unit',
      epic: 'The move',
      status: 'todo',
      priority: 3,
      due: 12,
      createdDaysAgo: 12,
      blockedBy: ['Move slow sellers and seasonal stock'],
      comments: [{ body: 'Landlord inspection is booked for the morning of the 12th.', daysAgo: 6 }],
    },
  ],
};

/** The demo projects, in the order they appear in the space. */
export const DEMO_PROJECTS: readonly SampleProject[] = [STORE, MARKETING, WAREHOUSE];

/**
 * The demo space's content, authored by `userId` (a row of the space's users mirror). Runs inside the
 * caller's transaction; `today` is the day the dates are relative to (default: today, UTC).
 */
export function createDemoData(db: Db, userId: number, today?: string): void {
  buildSampleData(db, userId, today, DEMO_PROJECTS);
}
