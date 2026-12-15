import { actualRegistrationSql } from '../common/actual-records';

const TODAY = "(NOW() AT TIME ZONE 'Asia/Kolkata')::date";

const ACTIVE_SCOPE = `COALESCE(br.status, 'ACTIVE') <> 'DELETED'
     AND eb.isactive = true AND eb.isdeleted = false AND ec.is_deleted = false
     AND ${actualRegistrationSql('br')}`;

/**
 * Registration renewals, read from the registrations themselves and the renewal
 * filing raised for each expiry. The registration_expiry_tasks table these
 * screens used to read has never had a writer, so they always showed nothing.
 *
 * One row for each registration that is expired or expires within 60 days (the
 * same window as "expiring soon" and the filing generator), and one completed
 * row for each earlier expiry whose registration now runs longer.
 */
export const REGISTRATION_EXPIRY_SOURCE = `(
  SELECT br.id, br.id AS registration_id, br.client_id, br.branch_id,
         br.type AS registration_name, br.registration_number,
         br.expiry_date, (br.expiry_date - ${TODAY}) AS days_before_expiry,
         CASE
           WHEN cr.status = 'NOT_APPLICABLE' THEN 'CANCELLED'
           WHEN br.expiry_date < ${TODAY} THEN 'OVERDUE'
           WHEN cr.status IS NULL OR cr.status = 'PENDING' THEN 'PENDING'
           ELSE 'IN_PROGRESS'
         END AS status,
         NULL::date AS renewal_date, br.remarks AS notes, cr.id AS filing_id,
         COALESCE(cr.status = 'SUBMITTED' AND cr.ack_file_path IS NULL, false) AS proof_pending
    FROM branch_registrations br
    JOIN client_branches eb ON eb.id = br.branch_id AND eb.clientid = br.client_id
    JOIN clients ec ON ec.id = br.client_id
    LEFT JOIN registration_renewal_links l
      ON l.registration_id = br.id AND l.expiry_date = br.expiry_date
    LEFT JOIN compliance_returns cr ON cr.id = l.filing_id AND cr.is_deleted = false
   WHERE br.expiry_date <= ${TODAY} + 60
     AND ${ACTIVE_SCOPE}
  UNION ALL
  SELECT l.filing_id, br.id, br.client_id, br.branch_id,
         br.type, br.registration_number,
         l.expiry_date, (l.expiry_date - ${TODAY}),
         'COMPLETED', br.expiry_date, br.remarks, l.filing_id,
         COALESCE(done.status = 'SUBMITTED' AND done.ack_file_path IS NULL, false)
    FROM registration_renewal_links l
    JOIN branch_registrations br ON br.id = l.registration_id
    LEFT JOIN compliance_returns done ON done.id = l.filing_id AND done.is_deleted = false
    JOIN client_branches eb ON eb.id = br.branch_id AND eb.clientid = br.client_id
    JOIN clients ec ON ec.id = br.client_id
   WHERE br.expiry_date > l.expiry_date
     AND ${ACTIVE_SCOPE}
)`;
