import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { FlagEnvironment } from './entities/flag-environment.entity.js';
import { Flag } from './entities/flag.entity.js';
import { FlagChangeBus } from './flag-change.bus.js';
import { FlagEnvironmentsController } from './flag-environments.controller.js';
import { FlagEnvironmentsService } from './flag-environments.service.js';
import { ScheduledChange } from './entities/scheduled-change.entity.js';
import { ScheduledChangesController } from './scheduled-changes.controller.js';
import { ScheduledChangesRunner } from './scheduled-changes.runner.js';
import { ScheduledChangesService } from './scheduled-changes.service.js';
import { FlagsController } from './flags.controller.js';
import { FlagsService } from './flags.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Flag, FlagEnvironment, ScheduledChange]),
    ProjectsModule,
    AuditModule,
  ],
  controllers: [FlagsController, FlagEnvironmentsController, ScheduledChangesController],
  providers: [
    FlagsService,
    FlagEnvironmentsService,
    FlagChangeBus,
    ScheduledChangesService,
    ScheduledChangesRunner,
  ],
  exports: [FlagsService, FlagChangeBus],
})
export class FlagsModule {}
