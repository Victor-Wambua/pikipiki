/** Every screen, with the account that can open it. Shared by the accessibility, layout and screenshot runs. */
export interface View {
  name: string;
  /** Demo username, or null for a visitor. */
  as: string | null;
  /** A path; `@Name` stands for the id of that rider's contract, which depends on the day the demo was seeded. */
  hash: string;
}

export const VIEWS: View[] = [
  { name: 'home', as: null, hash: '/' },
  { name: 'signin', as: null, hash: '/signin' },
  { name: 'rider-juma', as: 'juma', hash: '/me' },
  { name: 'rider-amos', as: 'amos', hash: '/me' },
  { name: 'calls', as: 'wanjiru', hash: '/calls' },
  { name: 'contracts', as: 'wanjiru', hash: '/contracts' },
  { name: 'contract-agent', as: 'wanjiru', hash: '/contracts/@Juma' },
  { name: 'new-contract', as: 'wanjiru', hash: '/contracts/new' },
  { name: 'requests', as: 'wanjiru', hash: '/requests' },
  { name: 'papers', as: 'wanjiru', hash: '/papers' },
  { name: 'dashboard', as: 'mercy', hash: '/dashboard' },
  { name: 'cases', as: 'mercy', hash: '/cases' },
  { name: 'exceptions', as: 'mercy', hash: '/exceptions' },
  { name: 'setup', as: 'mercy', hash: '/setup' },
  { name: 'records', as: 'mercy', hash: '/records' },
  { name: 'receipt', as: 'mercy', hash: '/receipt/1' },
  { name: 'statement', as: 'mercy', hash: '/contracts/@Juma/statement' },
  { name: 'transfer-note', as: 'mercy', hash: '/contracts/@Hassan/transfer' },
  { name: 'reminders', as: 'faith', hash: '/reminders' },
  { name: 'dashboard-auditor', as: 'faith', hash: '/dashboard' },
];

export const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920] as const;
