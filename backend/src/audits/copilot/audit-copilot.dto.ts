import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class CopilotDecisionDto {
  @IsIn(['ACCEPT', 'REJECT']) decision: 'ACCEPT' | 'REJECT';

  /** Checklist: the auditor's (possibly edited) decision. */
  @IsOptional()
  @IsIn(['COMPLIED', 'NON_COMPLIED', 'NOT_APPLICABLE', 'NEEDS_EVIDENCE'])
  status?: string;

  /** Checklist: the auditor's (possibly edited) remark. */
  @IsOptional() @IsString() @MinLength(5) @MaxLength(10000) remarks?: string;

  @IsOptional() @IsBoolean() automationReviewed?: boolean;

  /** Observation text or executive summary as the auditor saved it. */
  @IsOptional() @IsString() @MaxLength(20000) text?: string;

  @IsOptional() @IsIn(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']) risk?: string;
  @IsOptional() @IsString() @MaxLength(2000) clause?: string;
  @IsOptional() @IsString() @MaxLength(5000) recommendation?: string;
}

export class CopilotBulkDecisionItemDto extends CopilotDecisionDto {
  @IsUUID() suggestionId: string;
}

export class CopilotBulkDecisionDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => CopilotBulkDecisionItemDto)
  items: CopilotBulkDecisionItemDto[];
}

export class CopilotChecklistDto {
  @IsOptional() @IsIn(['ONLINE', 'OFFLINE']) mode?: 'ONLINE' | 'OFFLINE';
  @IsOptional() @IsString() @MaxLength(5000) brief?: string;
}
