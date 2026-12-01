import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ACTION_TYPES,
  CHANNELS,
  MAX_ACTIONS_PER_RUN,
  PRIORITIES,
  RECIPIENT_ROLES,
  TRIGGER_TYPES,
} from './rule.types';
import type {
  ActionType,
  Channel,
  Priority,
  RecipientRole,
  TriggerType,
} from './rule.types';

export class RuleTriggerDto {
  @IsIn(TRIGGER_TYPES)
  type!: TriggerType;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  days?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(28)
  dayOfMonth?: number;
}

export class RuleConditionsDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  branchIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(10, { each: true })
  stateCodes?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  categories?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  documentTypes?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsIn(PRIORITIES, { each: true })
  priorities?: string[];
}

export class RuleActionDto {
  @IsIn(ACTION_TYPES)
  type!: ActionType;

  @IsOptional()
  @IsIn(RECIPIENT_ROLES)
  recipientRole?: RecipientRole;

  @IsOptional()
  @IsUUID()
  recipientUserId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @IsIn(CHANNELS, { each: true })
  channels?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  dueInDays?: number;

  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: Priority;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  message?: string;
}

export class RuleStepDto {
  @IsInt()
  @Min(0)
  @Max(365)
  afterDays!: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => RuleActionDto)
  actions!: RuleActionDto[];
}

export class SaveRuleDto {
  @IsOptional()
  @IsUUID()
  clientId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ValidateNested()
  @Type(() => RuleTriggerDto)
  trigger!: RuleTriggerDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => RuleConditionsDto)
  conditions?: RuleConditionsDto;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => RuleStepDto)
  steps!: RuleStepDto[];

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'runAt must be HH:MM (24-hour, India time)',
  })
  runAt?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_ACTIONS_PER_RUN)
  maxActionsPerRun?: number;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  templateKey?: string;

  /** Required on update: the version the editor loaded (optimistic locking). */
  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;
}

export class RuleEnabledDto {
  @IsBoolean()
  enabled!: boolean;

  @IsInt()
  @Min(1)
  version!: number;
}

export class RuleRunDto {
  /** Client-generated id; repeating it returns the earlier run instead of running twice. */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,80}$/)
  requestId!: string;
}

export class RuleListQueryDto {
  @IsOptional()
  @IsUUID()
  clientId?: string;
}

export class RuleOptionsQueryDto {
  @IsOptional()
  @IsUUID()
  clientId?: string;
}

/** Narrow the channel list for the type-checker; validation already restricted it. */
export function channelsOf(action: { channels?: string[] }): Channel[] {
  return (action.channels?.length ? action.channels : ['IN_APP']).filter(
    (c): c is Channel => (CHANNELS as readonly string[]).includes(c),
  );
}
