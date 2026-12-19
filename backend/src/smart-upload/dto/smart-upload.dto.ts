import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const SMART_UPLOAD_MAX_FILES = 50;

/** Multipart fields sent with the files when staging a batch. */
export class StageSmartUploadDto {
  /** CRM only: the client the files are for. */
  @IsOptional()
  @IsUUID()
  companyId?: string;

  /** Optional: restrict the AI to one of the caller's branches. */
  @IsOptional()
  @IsUUID()
  branchId?: string;
}

export class SmartUploadDecisionDto {
  @IsUUID()
  fileId: string;

  @IsIn(['FILE', 'REJECT'])
  action: 'FILE' | 'REJECT';

  @IsOptional()
  @IsUUID()
  branchId?: string;

  /** returnCode (branch/CRM) or docType (contractor). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  itemCode?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2020)
  @Max(2050)
  periodYear?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  periodMonth?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  periodQuarter?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2)
  periodHalf?: number;

  /** Contractor documents: title shown to reviewers. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class CommitSmartUploadDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SMART_UPLOAD_MAX_FILES)
  @ValidateNested({ each: true })
  @Type(() => SmartUploadDecisionDto)
  items: SmartUploadDecisionDto[];
}
