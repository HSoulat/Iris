/**
 * Development accounts of feature 014 (data-model.md, "Development account"). Passwords and
 * TOTP secrets default to the published values and can be overridden by the environment; they are published in
 * docs/development/getting-started.md and defined in services/identity/src/identity/dev_accounts.py.
 */
export type DevAccountKey = 'owner' | 'professor' | 'student1' | 'student2';

export type DevAccount = {
  key: DevAccountKey;
  email: string;
  password: string;
  /** Base32 TOTP secret; only staff accounts have a second factor. */
  totpSecret: string | null;
  staff: boolean;
};

const EMAILS: Record<DevAccountKey, string> = {
  owner: 'owner@dev.iris.test',
  professor: 'professor@dev.iris.test',
  student1: 'student1@dev.iris.test',
  student2: 'student2@dev.iris.test',
};

// Published development credentials (copied from services/identity/src/identity/dev_accounts.py;
// the environment variables override them).
const FALLBACK: Record<DevAccountKey, { password: string; totpSecret: string | null }> = {
  owner: { password: 'Iris-Owner-Dev-2026!', totpSecret: 'JFZGS42EMV3E653OMVZE65DQGI3A' },
  professor: {
    password: 'Iris-Professor-Dev-2026!',
    totpSecret: 'JFZGS42EMV3FA4TPMZSXG43POJHXI4BSGY',
  },
  student1: { password: 'Iris-Student1-Dev-2026!', totpSecret: null },
  student2: { password: 'Iris-Student2-Dev-2026!', totpSecret: null },
};

export function devAccount(key: DevAccountKey): DevAccount {
  const suffix = key.toUpperCase();
  const staff = key === 'owner' || key === 'professor';
  const password = process.env[`IRIS_DEV_PASSWORD_${suffix}`] || FALLBACK[key].password;
  const totpSecret = staff
    ? process.env[`IRIS_DEV_TOTP_${suffix}`] || FALLBACK[key].totpSecret
    : null;
  if (!password) {
    throw new Error(`Set IRIS_DEV_PASSWORD_${suffix} (see docs/development/getting-started.md)`);
  }
  return { key, email: EMAILS[key], password, totpSecret, staff };
}
