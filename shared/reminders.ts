/** Reminder wording. Drafts only: nothing is ever sent, there is no SMS integration. */
export const REMINDER_KINDS = ['due_soon', 'overdue', 'papers_expiring', 'papers_lapsed'] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

export const REMINDER_LABEL: Record<ReminderKind, string> = {
  due_soon: 'Payment due soon',
  overdue: 'Payment overdue',
  papers_expiring: 'Bike papers expiring',
  papers_lapsed: 'Bike papers lapsed',
};

export const DEFAULT_REMINDER: Record<ReminderKind, string> = {
  due_soon:
    'Hello {name}. Your Pikipiki payment of KES {amount} for {bike} is due on {due}. Pay in the app or ask your agent. Days to own: {daysToOwn}.',
  overdue:
    'Hello {name}. KES {amount} is overdue on contract {contract}, the oldest since {due} ({days} days). Please pay in the app or call your agent to agree a plan.',
  papers_expiring:
    'Hello {name}. The {paper} for {bike} expires on {due}. Please renew it and tell your agent the new date.',
  papers_lapsed:
    'Hello {name}. The {paper} for {bike} ran out on {due}. Please renew it as soon as you can and tell your agent the new date.',
};

export function renderReminder(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m);
}
