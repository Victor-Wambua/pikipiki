/** The chart of accounts: a handful, because the journal only has to explain lease-to-own contracts. */
export const ACCOUNTS = {
  cash: '1000',
  receivable: '1100',
  defaulted: '1150',
  overpaid: '2100',
  sales: '4000',
  financeCharge: '4100',
  lateFees: '4200',
  waivers: '4900',
} as const;

export type AccountId = (typeof ACCOUNTS)[keyof typeof ACCOUNTS];

export const ACCOUNT_NAME: Record<AccountId, string> = {
  '1000': 'Cash and M-Pesa received',
  '1100': 'Contracts receivable',
  '1150': 'Defaulted balances (still owed)',
  '2100': 'Overpayments held for a rider',
  '4000': 'Bike sales (cash price)',
  '4100': 'Finance charge income',
  '4200': 'Late fee income',
  '4900': 'Late fees waived',
};
