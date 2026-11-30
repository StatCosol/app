import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class CreateLawSourceDto {
  @IsString() @MinLength(3) @MaxLength(200) label!: string;
  @IsString() @MaxLength(2000) url!: string;
  @IsOptional() @IsIn(['LISTING', 'DOCUMENT']) kind?: 'LISTING' | 'DOCUMENT';
  @IsOptional()
  @IsIn(['CENTRAL', 'STATE', 'EPFO', 'ESIC', 'GAZETTE', 'OTHER'])
  category?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z]{2,3}$/) stateCode?:
    | string
    | null;
}

export class UpdateLawSourceDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(200) label?: string;
  @IsOptional() @IsString() @MaxLength(2000) url?: string;
  @IsOptional() @IsIn(['LISTING', 'DOCUMENT']) kind?: 'LISTING' | 'DOCUMENT';
  @IsOptional()
  @IsIn(['CENTRAL', 'STATE', 'EPFO', 'ESIC', 'GAZETTE', 'OTHER'])
  category?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z]{2,3}$/) stateCode?:
    | string
    | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class AddAllowedHostDto {
  @IsString() @MaxLength(253) host!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class ApproveWageRowDto {
  @IsString() @Matches(/^[A-Za-z]{2,3}$/) stateCode!: string;
  @IsIn(['UNSKILLED', 'SEMI_SKILLED', 'SKILLED', 'HIGHLY_SKILLED'])
  skillCategory!: string;
  @IsOptional() @IsString() @MaxLength(120) scheduledEmployment?: string | null;
  @IsOptional() @IsString() @MaxLength(80) zone?: string | null;
  @IsOptional() @IsString() @MaxLength(160) occupation?: string | null;
  @IsOptional()
  @IsIn(['UNSPECIFIED', 'BASIC_ONLY', 'TOTAL'])
  rateType?: 'UNSPECIFIED' | 'BASIC_ONLY' | 'TOTAL';
  @IsNumber() @IsPositive() monthlyWage!: number;
  @IsOptional() @IsNumber() @IsPositive() dailyWage?: number | null;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveFrom?: string;
}

/** Approve as proposed, or edit-then-approve by sending the corrected fields. */
export class ApproveProposalDto {
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveDate?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ApproveWageRowDto)
  wageRows?: ApproveWageRowDto[];
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsOptional() @IsString() @MaxLength(300) title?: string;
}

export class RejectProposalDto {
  @IsString() @MinLength(3) @MaxLength(2000) note!: string;
}

export class UpdateContentChangeRequestDto {
  @IsIn(['OPEN', 'IN_PROGRESS', 'DONE', 'DROPPED']) status!: string;
  @IsOptional() @IsString() @MaxLength(2000) resolutionNote?: string;
}
