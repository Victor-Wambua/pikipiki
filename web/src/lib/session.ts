import { api, setCsrf } from './api.ts';
import type { Role } from '../../../shared/permissions.ts';
import { can, type Permission } from '../../../shared/permissions.ts';

export interface Me {
  user: { id: number | null; name: string; role: Role; riderId: number | null };
  csrf: string;
  today: string;
  demo: boolean;
  /** Days the demo clock is ahead of the real date. 0 when it has not been moved. */
  demoOffsetDays: number;
  allowScenarios: boolean;
  idleTimeoutMs: number;
}

let me: Me | null = null;

export const current = (): Me | null => me;
export const role = (): Role | null => me?.user.role ?? null;
export const allowed = (p: Permission): boolean => !!me && can(me.user.role, p);

export async function restore(): Promise<Me | null> {
  try {
    me = await api.get<Me>('/api/auth/me');
    setCsrf(me.csrf);
  } catch {
    me = null;
  }
  return me;
}

export async function signIn(username: string, pin: string): Promise<Me> {
  await api.post<{ csrf: string }>('/api/auth/login', { username, pin });
  const m = await restore();
  if (!m) throw new Error('Sign-in did not start a session.');
  return m;
}

export async function signOut(): Promise<void> {
  try {
    await api.post('/api/auth/logout', {});
  } finally {
    me = null;
    setCsrf('');
  }
}

export const clearLocal = (): void => {
  me = null;
  setCsrf('');
};
