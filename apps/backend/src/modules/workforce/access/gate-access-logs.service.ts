import { HttpStatus, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { GateAccessLogsQuery, GateAccessLogsResponse } from '@smartsite/contracts';
import { uuid } from '../../../common/configuration/commands.js';
import { PublicHttpException } from '../../../common/http/public-http-exception.js';
import { GateAccessLogEntity } from '../../../database/entities/gate-access-log.entity.js';
import { SiteEntity } from '../../../database/entities/site.entity.js';
import { UserRole } from '../../../database/entities/user.entity.js';
import type { WorkforceActor } from '../directory/contractor-operations.service.js';

/** Read-only history; does not evaluate identity, authorize passage or record attendance. */
@Injectable()
export class GateAccessLogsService {
  constructor(private readonly dataSource: DataSource) {}

  async list(
    actor: WorkforceActor,
    siteId: string,
    gateId: string,
    query: GateAccessLogsQuery = { offset: 0, limit: 50 },
  ): Promise<GateAccessLogsResponse> {
    uuid(siteId);
    const allowed = actor.roleAssignments.some(
      ({ role, siteId: assignedSiteId }) =>
        assignedSiteId === siteId &&
        (role === UserRole.SECURITY_OFFICER || role === UserRole.SITE_MANAGER),
    );
    if (actor.mustChangePassword || !allowed)
      throw new PublicHttpException(HttpStatus.FORBIDDEN, {
        code: 'FORBIDDEN',
        message: 'Gate operator access is required',
      });
    uuid(gateId);
    if (!(await this.dataSource.getRepository(SiteEntity).existsBy({ id: siteId })))
      throw new PublicHttpException(HttpStatus.NOT_FOUND, {
        code: 'NOT_FOUND',
        message: 'Not found',
      });
    const logs = await this.dataSource.getRepository(GateAccessLogEntity).find({
      where: { siteId, gateId },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: query.offset,
      take: query.limit + 1,
    });
    return {
      hasMore: logs.length > query.limit,
      items: logs.slice(0, query.limit).map((log) => ({
        id: log.id,
        method: log.method,
        createdAt: log.createdAt.toISOString(),
        gateId: log.gateId,
        direction: log.direction,
        workerId: log.workerId,
        userId: log.userId,
        workerName: log.workerName,
        workerExternalId: log.workerExternalId,
        contractorName: log.contractorName,
        username: log.username,
        decision: log.decision,
      })),
    };
  }
}
