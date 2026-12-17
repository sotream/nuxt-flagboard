import type { AttributeValue, Condition, Rule } from '@flagboard/core';

export type EnvironmentKey = 'dev' | 'staging' | 'prod';
export const ENVIRONMENT_KEYS: EnvironmentKey[] = ['dev', 'staging', 'prod'];

/** The shapes the admin API returns (see apps/api). Dates arrive as ISO strings. */
export interface ProjectView {
  id: string;
  key: string;
  name: string;
  createdAt: string;
  environments: { id: string; key: EnvironmentKey }[];
}

export interface FlagEnvironmentView {
  environment: EnvironmentKey;
  enabled: boolean;
  rolloutPercentage: number;
  rules: Rule[];
  killSwitch: boolean;
  killReason: string | null;
  revision: number;
  updatedAt: string;
}

export interface FlagView {
  key: string;
  name: string;
  description: string;
  type: 'boolean' | 'string';
  onValue: boolean | string;
  offValue: boolean | string;
  clientVisible: boolean;
  archivedAt: string | null;
  createdAt: string;
  environments: FlagEnvironmentView[];
  /** Environments with changes waiting to run; the others are not listed. */
  pendingSchedules: PendingSchedule[];
}

export interface ApiKeyView {
  id: string;
  name: string;
  kind: 'server' | 'client';
  environment: EnvironmentKey;
  prefix: string;
  createdAt: string;
  revokedAt: string | null;
  createdByEmail: string | null;
}

export interface CreatedApiKey extends ApiKeyView {
  /** Shown once. */
  key: string;
}

export interface AuditEventView {
  id: string;
  action: string;
  actorId: string;
  actorEmail: string;
  flagKey: string | null;
  environmentKey: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: string;
}

export interface PendingSchedule {
  environment: EnvironmentKey;
  count: number;
  nextRunAt: string;
}

export interface ScheduledChangeView {
  id: string;
  runAt: string;
  enabled: boolean | null;
  rolloutPercentage: number | null;
  status: 'pending' | 'applied' | 'cancelled' | 'failed';
  createdByEmail: string;
  createdAt: string;
  finishedAt: string | null;
  failureReason: string | null;
}

export interface UserView {
  id: string;
  email: string;
  role: 'admin' | 'viewer';
  createdAt: string;
}

export interface UsersPage {
  items: UserView[];
  nextCursor: string | null;
}

export interface AuditPage {
  items: AuditEventView[];
  nextCursor: string | null;
}

export type { AttributeValue, Condition, Rule };
