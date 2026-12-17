import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { Role } from '../../common/enums/role.enum.js';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface.js';
import { ADMIN_PREFIX } from '../../common/routes.js';
import { CreateScheduledChangeDto } from './dto/create-scheduled-change.dto.js';
import { ScheduledChangesService } from './scheduled-changes.service.js';
import type { ScheduledChangeView } from './scheduled-changes.service.js';

/** Reading is open to every signed-in user (a viewer sees what is planned); changing it needs the admin role. */
@Controller(
  `${ADMIN_PREFIX}/projects/:projectKey/flags/:flagKey/environments/:environmentKey/schedule`,
)
export class ScheduledChangesController {
  constructor(private readonly changes: ScheduledChangesService) {}

  @Post()
  @Roles(Role.Admin)
  create(
    @Param('projectKey') projectKey: string,
    @Param('flagKey') flagKey: string,
    @Param('environmentKey') environmentKey: string,
    @Body() dto: CreateScheduledChangeDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<ScheduledChangeView> {
    return this.changes.create(projectKey, flagKey, environmentKey, dto, actor);
  }

  @Get()
  list(
    @Param('projectKey') projectKey: string,
    @Param('flagKey') flagKey: string,
    @Param('environmentKey') environmentKey: string,
  ): Promise<ScheduledChangeView[]> {
    return this.changes.list(projectKey, flagKey, environmentKey);
  }

  @Delete(':id')
  @Roles(Role.Admin)
  @HttpCode(204)
  cancel(
    @Param('projectKey') projectKey: string,
    @Param('flagKey') flagKey: string,
    @Param('environmentKey') environmentKey: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<void> {
    return this.changes.cancel(projectKey, flagKey, environmentKey, id, actor);
  }
}
