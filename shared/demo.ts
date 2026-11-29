/** What the sign-in page needs without loading the database engine. These accounts and this data are invented. */
export const DEMO_PIN = '246810';

export const DEMO_ACCOUNTS = [
  {
    username: 'wanjiru',
    label: 'Agent (Wanjiru)',
    note: 'Creates contracts, takes desk cash, approves off-days, works the call list',
  },
  {
    username: 'juma',
    label: 'Rider (Juma)',
    note: 'His own contract: days to own, pay by prompt, report a garage week',
  },
  {
    username: 'amos',
    label: 'Rider (Amos)',
    note: 'No contract yet: the agent makes one in the guided path, then Amos pays',
  },
  {
    username: 'mercy',
    label: 'Manager (Mercy)',
    note: 'Set-up, dashboard, approvals, default decisions, demo clock',
  },
  {
    username: 'peter',
    label: 'Second manager (Peter)',
    note: 'The second person a default decision needs',
  },
  { username: 'faith', label: 'Auditor (Faith)', note: 'Read only: dashboard, contracts, records' },
] as const;

/** Demo riders' phone numbers, shown only in the demo so a visitor can act as the rider who confirms a contract. */
export const DEMO_RIDER_PHONES: Record<string, string> = {
  'Amos Demo': '0700 000 102',
};
