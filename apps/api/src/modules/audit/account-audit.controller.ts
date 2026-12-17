import { Controller, Get, Query } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { Role } from '../../common/enums/role.enum.js';
import { ADMIN_PREFIX } from '../../common/routes.js';
import { AuditService } from './audit.service.js';
import { ListAccountAuditQuery } from './dto/list-audit.query.js';

@Controller(`${ADMIN_PREFIX}/audit`)
export class AccountAuditController {
  constructor(private readonly audit: AuditService) {}

  /** User-management events. Admin only: they name accounts, which a viewer has no need to see. */
  @Get()
  @Roles(Role.Admin)
  list(@Query() query: ListAccountAuditQuery) {
    return this.audit.listAccount(query);
  }
}
