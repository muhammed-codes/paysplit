import { percentOf, type DestinationType, type RuleMethod } from '@paysplit/contracts';

export interface AllocRule {
  id: string;
  name: string;
  method: RuleMethod;
  value: number;
  priority: number;
  createdAt: Date;
  destinationType: DestinationType;
  destinationId: string;
}

export interface Allocation {
  rule: AllocRule;
  amountKobo: number;
  status: 'ALLOCATE' | 'SKIPPED_INSUFFICIENT_FUNDS';
}

/** Priority 1 runs first; equal priority runs in creation order (PRD FR-17). */
export function orderRules<T extends Pick<AllocRule, 'priority' | 'createdAt' | 'id'>>(rules: T[]): T[] {
  return [...rules].sort((a, b) => a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
}

/**
 * Pure allocation (PRD FR-18/19). Percentages are of the original salary and round down to the kobo.
 * A rule that does not fit in what is left is skipped whole (no partial payments) and later rules still run.
 */
export function allocate(salaryKobo: number, availableKobo: number, rules: AllocRule[]): { allocations: Allocation[]; remainingKobo: number } {
  let remaining = Math.min(salaryKobo, availableKobo);
  const allocations: Allocation[] = [];
  for (const rule of orderRules(rules)) {
    const amount = rule.method === 'FIXED' ? rule.value : percentOf(salaryKobo, rule.value);
    if (amount <= 0) continue;
    if (amount > remaining) {
      allocations.push({ rule, amountKobo: amount, status: 'SKIPPED_INSUFFICIENT_FUNDS' });
      continue;
    }
    remaining -= amount;
    allocations.push({ rule, amountKobo: amount, status: 'ALLOCATE' });
  }
  return { allocations, remainingKobo: remaining };
}
