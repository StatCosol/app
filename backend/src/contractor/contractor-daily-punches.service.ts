import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';

interface DailyPunch {
  time: string;
  direction: string;
  decision: string;
  source: string;
}
export function dailyPunchFlags(punches: DailyPunch[]): string[] {
  const accepted = punches.filter((p) =>
    ['AUTO', 'REVIEW_APPROVED'].includes(p.decision),
  );
  if (!accepted.length) return ['No accepted punches'];
  const flags = new Set<string>();
  if (accepted.filter((p) => p.direction === 'AUTO').length % 2 !== 0)
    flags.add('Unpaired AUTO punch');
  let open: string | null = null;
  for (const p of accepted) {
    if (p.direction === 'AUTO') {
      flags.add('Unspecified direction (AUTO)');
      continue;
    }
    if (p.direction === 'IN') {
      if (open !== null) flags.add('Missing OUT');
      open = p.time;
    } else if (p.direction === 'OUT') {
      if (open === null) flags.add('Missing IN');
      else if (p.time <= open) {
        flags.add('Check punch order');
        continue;
      }
      open = null;
    } else flags.add('Unspecified direction');
  }
  if (open !== null) flags.add('Missing OUT');
  return [...flags];
}

// Both queries bind ownership to the signed-in contractor and current branch assignments.
const branchesSql = `SELECT DISTINCT b.id,b.branchname AS name
  FROM branch_contractor bc JOIN client_branches b ON b.id=bc.branch_id AND b.clientid=bc.client_id
  JOIN users u ON u.id=bc.contractor_user_id AND u.client_id=bc.client_id
  JOIN roles r ON r.id=u.role_id
  WHERE bc.contractor_user_id=$1 AND bc.client_id=$2 AND r.code='CONTRACTOR'
    AND u.is_active=true AND u.deleted_at IS NULL AND b.isactive=true AND b.isdeleted=false
  ORDER BY name,b.id`;

export const contractorDailyPunchesSql = `WITH roster AS (
  SELECT e.id,e.name,e.employee_code,b.branchname,e.branch_id
  FROM contractor_employees e
  JOIN client_branches b ON b.id=e.branch_id AND b.clientid=e.client_id
  JOIN users u ON u.id=e.contractor_user_id AND u.client_id=e.client_id
  JOIN roles r ON r.id=u.role_id
  WHERE e.contractor_user_id=$1 AND e.client_id=$2 AND r.code='CONTRACTOR'
    AND u.is_active=true AND u.deleted_at IS NULL AND b.isactive=true AND b.isdeleted=false
    AND EXISTS(SELECT 1 FROM branch_contractor bc WHERE bc.contractor_user_id=$1 AND bc.client_id=$2 AND bc.branch_id=e.branch_id)
    AND ($4::uuid IS NULL OR e.branch_id=$4)
    AND (e.date_of_joining IS NULL OR e.date_of_joining <= $3::date)
    AND (e.date_of_exit IS NULL OR e.date_of_exit >= $3::date)
    AND ((e.is_active=true AND e.status IN ('ACTIVE','PENDING_DELETE')) OR (e.status='LEFT' AND e.date_of_exit >= $3::date))
), page AS (SELECT * FROM roster ORDER BY name,id LIMIT 50 OFFSET $5)
SELECT (SELECT count(*)::int FROM roster) AS total,
  COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'name',e.name,'employeeCode',e.employee_code,
    'branchId',e.branch_id,'branchName',e.branchname,'punches',p.punches) ORDER BY e.name,e.id)
    FILTER(WHERE e.id IS NOT NULL),'[]'::jsonb) AS data
FROM page e LEFT JOIN LATERAL (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'time',to_char(p.punch_time AT TIME ZONE 'Asia/Kolkata','HH24:MI:SS'),
    'direction',p.direction,'decision',p.decision,
    'source',CASE WHEN p.match_score IS NOT NULL OR p.match_cosine IS NOT NULL OR NULLIF(p.embedding_model,'') IS NOT NULL OR NULLIF(p.photo_url,'') IS NOT NULL THEN 'FACE'
      WHEN p.device_id IS NULL OR p.device_id='00000000-0000-0000-0000-000000000000'::uuid THEN 'MANUAL' ELSE 'DEVICE' END
    ) ORDER BY p.punch_time,p.id),'[]'::jsonb) AS punches
  FROM contractor_biometric_punches p WHERE p.client_id=$2 AND p.contractor_employee_id=e.id
    AND COALESCE(p.branch_id,e.branch_id)=e.branch_id
    AND p.punch_time >= ($3::date::timestamp AT TIME ZONE 'Asia/Kolkata')
    AND p.punch_time < (($3::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata')
) p ON true`;

@Injectable()
export class ContractorDailyPunchesService {
  constructor(private readonly db: DataSource) {}
  async list(user: ReqUser, date: string, branchId?: string, offset = 0) {
    if (
      user.roleCode !== 'CONTRACTOR' ||
      !user.clientId ||
      !(user.userId || user.id)
    )
      throw new ForbiddenException('Contractor access required');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000)
      throw new BadRequestException('Invalid page offset');
    return this.db.transaction(async (tx) => {
      // No attendance sync, imports, approvals or source-data writes on this read path.
      await tx.query('SET TRANSACTION READ ONLY');
      const owner = [user.userId || user.id, user.clientId];
      const branches: { id: string; name: string }[] = await tx.query(
        branchesSql,
        owner,
      );
      if (branchId && !branches.some((b) => b.id === branchId))
        throw new ForbiddenException('Branch is outside your assignments');
      const [result] = await tx.query(contractorDailyPunchesSql, [
        ...owner,
        date,
        branchId || null,
        offset,
      ]);
      return {
        date,
        timeZone: 'Asia/Kolkata',
        branches,
        offset,
        total: result.total,
        hasMore: offset + result.data.length < result.total,
        data: result.data.map((row: { punches: DailyPunch[] }) => ({
          ...row,
          flags: dailyPunchFlags(row.punches),
        })),
      };
    });
  }
}
