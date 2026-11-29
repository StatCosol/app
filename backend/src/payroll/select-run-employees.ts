import { BadRequestException } from '@nestjs/common';

/** Candidates have already been scoped to the client, branch and category. */
export function selectRunEmployees<T extends { id: string }>(
  candidates: T[],
  ids?: string[],
): T[] {
  if (ids === undefined) return candidates;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 500 ||
    new Set(ids).size !== ids.length
  )
    throw new BadRequestException(
      'Select between 1 and 500 distinct employees',
    );
  const allowed = new Set(candidates.map((employee) => employee.id));
  if (ids.some((id) => !allowed.has(id)))
    throw new BadRequestException(
      'Selected employees must be active and belong to this client, branch and payroll category',
    );
  const selected = new Set(ids);
  return candidates.filter((employee) => selected.has(employee.id));
}
