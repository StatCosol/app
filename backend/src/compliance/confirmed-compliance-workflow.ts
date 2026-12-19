import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { assertClientRecord } from '../common/portal-client-scope';
import { ComplianceTask } from './entities/compliance-task.entity';
import { ComplianceEvidence } from './entities/compliance-evidence.entity';
import { ComplianceMcdItem } from './entities/compliance-mcd-item.entity';
import { NotificationEntity } from '../notifications/entities/notification.entity';
import { NotificationMessageEntity } from '../notifications/entities/notification-message.entity';
import { NotificationDigestService } from '../email/notification-digest.service';

export type ComplianceDecision = 'SUBMIT' | 'APPROVE' | 'CORRECTION';
export const isTestComplianceTask = (task: {
  title: string;
  description?: string | null;
}) =>
  [task.title, task.description].some((v) =>
    /^\s*(?:SYNTHETIC TEST ONLY|TEST ONLY)(?:[\s:_-]|$)/i.test(v || ''),
  );

/** Transactional equivalent of the portal submit/review stages, including the daily-summary outbox. */
export async function confirmedComplianceWorkflow(
  tx: EntityManager,
  user: ReqUser,
  taskId: number,
  decision: ComplianceDecision,
  remarks: string,
  previewOnly: boolean,
) {
  if (!tx.queryRunner?.isTransactionActive)
    throw new BadRequestException('An active transaction is required');
  if (
    !(decision === 'SUBMIT' ? ['CLIENT', 'CONTRACTOR'] : ['CRM']).includes(
      user.roleCode,
    )
  )
    throw new ForbiddenException(
      'Role cannot perform this compliance decision',
    );
  const repo = tx.getRepository(ComplianceTask);
  const task = await repo.findOne({
    where: { id: taskId },
    lock: { mode: 'pessimistic_write' },
  });
  if (!task) throw new NotFoundException('Compliance task not found');
  if (user.roleCode === 'CRM') {
    if (
      !(
        await tx.query(
          "SELECT 1 FROM client_assignments_current WHERE client_id=$1 AND assigned_to_user_id=$2 AND assignment_type='CRM'",
          [task.clientId, user.id],
        )
      ).length
    )
      throw new ForbiddenException('Client not assigned to this CRM');
  } else if (user.roleCode === 'CLIENT') {
    await assertClientRecord(tx, user, task.clientId, task.branchId);
    if (task.assignedToUserId)
      throw new ForbiddenException('Task assigned to contractor');
  } else {
    if (
      task.clientId !== user.clientId ||
      (task.assignedToUserId && task.assignedToUserId !== user.id)
    )
      throw new ForbiddenException('Task belongs to another contractor');
    if (
      task.branchId &&
      task.assignedToUserId !== user.id &&
      !(
        await tx.query(
          'SELECT 1 FROM user_branches WHERE user_id=$1 AND branch_id=$2',
          [user.id, task.branchId],
        )
      ).length
    )
      throw new ForbiddenException('Task branch is outside your scope');
  }
  if (
    !(
      decision === 'SUBMIT'
        ? ['PENDING', 'IN_PROGRESS', 'REJECTED', 'OVERDUE']
        : ['SUBMITTED']
    ).includes(task.status)
  )
    throw new BadRequestException('Task is not at the required workflow stage');
  if (!remarks.trim())
    throw new BadRequestException('Submission or review remarks are required');
  const evidence = await tx
    .getRepository(ComplianceEvidence)
    .find({ where: { taskId }, order: { id: 'ASC' } });
  const items = await tx
    .getRepository(ComplianceMcdItem)
    .createQueryBuilder('item')
    .where('item.task_id=:taskId', { taskId })
    .orderBy('item.id', 'ASC')
    .setLock('pessimistic_write')
    .getMany();
  if (decision === 'SUBMIT' && !evidence.some((e) => !!e.filePath))
    throw new BadRequestException(
      'Upload evidence through the existing document page before submitting',
    );
  if (decision !== 'CORRECTION') {
    if (
      items.some(
        (i) =>
          i.required &&
          !evidence.some((e) => e.mcdItemId === i.id && !!e.filePath),
      )
    )
      throw new BadRequestException(
        'Every required monthly item needs evidence',
      );
    if (
      decision === 'APPROVE' &&
      items.some(
        (i) => !['SUBMITTED', 'APPROVED', 'VERIFIED'].includes(i.status),
      )
    )
      throw new BadRequestException(
        'Monthly items must be submitted before approval',
      );
  }
  if (previewOnly) return { task, evidence, items };
  const status =
    decision === 'SUBMIT'
      ? 'SUBMITTED'
      : decision === 'APPROVE'
        ? 'APPROVED'
        : 'REJECTED';
  await repo.update(taskId, {
    status,
    remarks: remarks.trim(),
    ...(decision === 'APPROVE'
      ? { approvedByUserId: user.id, approvedAt: new Date() }
      : { approvedByUserId: null, approvedAt: null }),
    ...(decision === 'SUBMIT' &&
    user.roleCode === 'CONTRACTOR' &&
    !task.assignedToUserId
      ? { assignedToUserId: user.id }
      : {}),
  });
  for (const item of items)
    await tx.getRepository(ComplianceMcdItem).update(item.id, {
      status:
        decision === 'APPROVE'
          ? 'VERIFIED'
          : decision === 'CORRECTION'
            ? 'REJECTED'
            : 'SUBMITTED',
      remarks: remarks.trim(),
      verifiedByUserId: decision === 'APPROVE' ? user.id : null,
      verifiedAt: decision === 'APPROVE' ? new Date() : null,
    });
  if (task.branchId)
    await tx.query(
      "UPDATE ai_risk_assessments SET expires_at=now() WHERE assessment_type='BRANCH_RISK' AND input_data->>'branchId'=$1 AND expires_at>now()",
      [task.branchId],
    );
  // Test evidence never enters operational inboxes or email summaries.
  if (!isTestComplianceTask(task)) {
    const recipients: Array<{ id: string; email: string; role: string }> =
      decision === 'SUBMIT'
        ? await tx.query(
            "SELECT u.id,u.email,r.code AS role FROM client_assignments_current a JOIN users u ON u.id=a.assigned_to_user_id JOIN roles r ON r.id=u.role_id WHERE a.client_id=$1 AND a.assignment_type='CRM' AND r.code='CRM' AND u.is_active=true AND u.deleted_at IS NULL",
            [task.clientId],
          )
        : await tx.query(
            "SELECT u.id,u.email,r.code AS role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.client_id=$1 AND u.is_active=true AND u.deleted_at IS NULL AND ((u.id=$2 AND r.code='CONTRACTOR') OR ($2::uuid IS NULL AND r.code='CLIENT' AND (u.user_type='MASTER' OR EXISTS(SELECT 1 FROM user_branches ub WHERE ub.user_id=u.id AND ub.branch_id=$3))))",
            [task.clientId, task.assignedToUserId, task.branchId],
          );
    for (const recipient of recipients) {
      const title = `Compliance task #${task.id}: ${status}`;
      const message = `Task ${task.title} is now ${status}. Review the task for details.`;
      const ticket = await tx.save(
        NotificationEntity,
        tx.create(NotificationEntity, {
          createdByUserId: user.id,
          createdByRole: user.roleCode,
          assignedToUserId: recipient.id,
          assignedToRole: recipient.role,
          clientId: task.clientId,
          branchId: task.branchId,
          queryType: 'COMPLIANCE',
          subject: title,
          status: 'OPEN',
          priority: 2,
        }),
      );
      await tx.save(
        NotificationMessageEntity,
        tx.create(NotificationMessageEntity, {
          notificationId: ticket.id,
          senderUserId: user.id,
          message,
        }),
      );
      if (recipient.email)
        await new NotificationDigestService(tx.connection).enqueue(
          {
            to: recipient.email,
            category: 'Audit and compliance',
            subject: title,
            title,
            bodyHtml: `Compliance task #${task.id} is now ${status}. Open the task to read the review remarks.`,
          },
          new Date(),
          tx,
        );
    }
  }
  return { task: { ...task, status }, evidence, items };
}
