import { IsBoolean, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

export class CreateScheduledChangeDto {
  /** ISO 8601 with an explicit offset (`2026-12-20T09:00:00Z`), so a time never depends on the server's zone. */
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/, {
    message:
      'runAt must be an ISO 8601 date and time with an offset, for example 2026-12-20T09:00:00Z',
  })
  runAt!: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  rolloutPercentage?: number;
}
